// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Cause, type Duration, Effect, Exit, Fiber, Layer, Queue, Schema, Scope, Stream } from "effect";
import { addAbortListener } from "node:events";
import { ReadableStream, WritableStream } from "node:stream/web";
import type { Connection as LegacyConnection, Transport } from "../transport/transport.ts";
import {
  type Connection,
  ConnectionClosed,
  type ConnectionError,
  ConnectionTransportError,
  connectMessages,
  type MessageConnection,
  type ProtocolClientId,
  ProtocolConnection,
  useSharedRequestIdSequence,
} from "./connection.ts";

export class LegacyTransportConnectError
  extends Schema.TaggedError<LegacyTransportConnectError, { readonly brand: unique symbol }>()(
    "LegacyTransportConnectError",
    {
      transportId: Schema.String,
      deviceId: Schema.String,
      port: Schema.Union([Schema.Finite, Schema.String]),
      reason: Schema.Literals(["ConnectFailed", "ConnectTimeout"]),
      message: Schema.String,
      cause: Schema.optionalKey(Schema.Defect()),
    },
  )
{}

export interface ConnectLegacyTransportOptions {
  readonly transportId?: string;
  readonly deviceId: string;
  readonly port: number | string;
  readonly setupTimeout?: Duration.Input;
}

export interface ProvideLegacyProtocolConnectionOptions extends ConnectLegacyTransportOptions {
  readonly protocolClientId?: ProtocolClientId;
}

export interface ToLegacyConnectionOptions {
  readonly onDispose?: Effect.Effect<void>;
  /**
   * Set `true` when this legacy adapter exclusively owns `connection` (such as
   * `toLegacyTargetTransport`). Aborting a write will interrupt the underlying
   * `connection.send` and terminate the owned connection immediately.
   *
   * Defaults to `false` (borrowed): aborting or disposing the adapter ends the
   * caller's pending `writer.write` promptly without interrupting or closing
   * the shared underlying `Connection`.
   */
  readonly owned?: boolean;
}

/**
 * Connects a legacy `Transport` and adapts it into an Effect `Connection` whose
 * lifetime is bounded by the surrounding `Scope.Scope`.
 *
 * The dial is interruptible: cancelling the caller fiber or hitting `setupTimeout`
 * aborts the dial `AbortSignal` immediately, and any non-cooperative `transport.connect`
 * that resolves late is disposed automatically. Once `transport.connect` succeeds,
 * the setup `AbortSignal` is never aborted.
 */
export function connectLegacyTransport(
  transport: Transport,
  options: ConnectLegacyTransportOptions,
): Effect.Effect<Connection, LegacyTransportConnectError, Scope.Scope> {
  return Effect.gen(function*() {
    const scope = yield* Scope.Scope;
    let resolvedConn: LegacyConnection<unknown, unknown> | undefined;
    let ownedByScope = false;

    const dial = Effect.tryPromise({
      try: async signal => {
        const connectOptions = {
          ...(options.transportId === undefined ? {} : { transportId: options.transportId }),
          deviceId: options.deviceId,
          port: options.port,
          signal,
        };
        const conn = await transport.connect(connectOptions);
        if (signal.aborted) {
          await disposeLegacyQuietly(conn);
          throw new Error("Legacy transport dial was aborted before handoff");
        }
        resolvedConn = conn;
        return conn;
      },
      catch: cause =>
        LegacyTransportConnectError.make({
          transportId: transport.id,
          deviceId: options.deviceId,
          port: options.port,
          reason: "ConnectFailed",
          message: `Failed to connect via transport "${transport.id}" to ${options.deviceId}:${String(options.port)}: ${
            formatErrorMessage(cause)
          }`,
          cause,
        }),
    });

    const boundedDial = options.setupTimeout === undefined
      ? dial
      : dial.pipe(
        Effect.timeoutOrElse({
          duration: options.setupTimeout,
          orElse: () =>
            Effect.fail(
              LegacyTransportConnectError.make({
                transportId: transport.id,
                deviceId: options.deviceId,
                port: options.port,
                reason: "ConnectTimeout",
                message: `Timed out connecting via transport "${transport.id}" to ${options.deviceId}:${
                  String(options.port)
                }`,
              }),
            ),
        }),
      );

    const acquired = yield* Effect.uninterruptibleMask(restore =>
      Effect.gen(function*() {
        const legacyConn = yield* restore(boundedDial).pipe(
          Effect.onExit(exit =>
            Exit.isFailure(exit) && resolvedConn !== undefined && !ownedByScope
              ? Effect.promise(() => disposeLegacyQuietly(resolvedConn!))
              : Effect.void
          ),
        );
        ownedByScope = true;

        let writer: WritableStreamDefaultWriter<unknown> | undefined;
        let closed = false;

        const close: Effect.Effect<void> = Effect.suspend(() => {
          if (closed) {
            return Effect.void;
          }
          closed = true;
          return Effect.promise(async () => {
            const currentWriter = writer;
            writer = undefined;
            try {
              currentWriter?.releaseLock();
            } catch {
              // Writer may already be released or errored.
            }
            await disposeLegacyQuietly(legacyConn);
          });
        }).pipe(Effect.uninterruptible);

        // Register scope cleanup before acquiring the writer so a locked stream still disposes.
        yield* Scope.addFinalizer(scope, close);
        writer = legacyConn.writable.getWriter();

        const messageConnection: MessageConnection<ConnectionTransportError> = {
          readable: Stream.fromReadableStream({
            evaluate: () => legacyConn.readable as unknown as globalThis.ReadableStream<unknown>,
            onError: cause => makeTransportError("read", cause),
          }),
          write: (message: unknown) =>
            Effect.suspend(() => {
              const currentWriter = writer;
              if (closed || currentWriter === undefined) {
                return Effect.fail(
                  makeTransportError("write", new Error("The legacy connection writer has been closed")),
                );
              }
              return Effect.tryPromise({
                try: () => currentWriter.write(message),
                catch: cause => makeTransportError("write", cause),
              });
            }),
          close,
        };
        return messageConnection;
      })
    );

    const connection = yield* connectMessages(Effect.succeed(acquired), {
      mapReadError: err => err,
      mapWriteError: err => err,
    });
    useSharedRequestIdSequence(connection.request);
    return connection;
  });
}

/**
 * Convenience `Layer` providing `ProtocolConnection` backed by a legacy `Transport`.
 */
export function provideLegacyProtocolConnection(
  transport: Transport,
  options: ProvideLegacyProtocolConnectionOptions,
): Layer.Layer<ProtocolConnection, LegacyTransportConnectError> {
  return Layer.effect(
    ProtocolConnection,
    connectLegacyTransport(transport, options).pipe(
      Effect.map(connection => ({
        ...connection,
        protocolClientId: options.protocolClientId ?? options.port,
      })),
    ),
  );
}

/**
 * Adapts an Effect `Connection` back into a legacy WebStream-based `Connection`.
 *
 * - Clean `ConnectionClosed` terminates `readable` with `{ done: true }`, whereas
 *   protocol/transport read failures (`PeertalkError`, `ConnectionTransportError`)
 *   reject `reader.read()` with the typed error before closing the subscription scope.
 * - Calling `[Symbol.asyncDispose]`, `writable.close()`, `writable.abort()`, or
 *   `readable.cancel()` converges idempotently on closing the adapter's child scopes.
 */
export function toLegacyConnection<TInput = unknown, TOutput = unknown>(
  connection: Connection,
  options?: ToLegacyConnectionOptions,
): Effect.Effect<LegacyConnection<TOutput, TInput>, ConnectionError, Scope.Scope> {
  return Effect.gen(function*() {
    const context = yield* Effect.context<never>();
    const runPromise = Effect.runPromiseWith(context);
    const parentScope = yield* Scope.Scope;
    const subscriptionScope = yield* Scope.fork(parentScope);
    const abortScope = yield* Scope.fork(parentScope);
    const owned = options?.owned === true;

    const adapterAbortSignal = yield* Effect.abortSignal.pipe(
      Effect.provideService(Scope.Scope, abortScope),
    );
    let disposed = false;
    let disposePromise: Promise<void> | undefined;

    let closeStarted = false;
    const closeSubscription: Effect.Effect<void> = Effect.suspend(() => {
      if (closeStarted) {
        return Effect.void;
      }
      closeStarted = true;
      disposed = true;
      return Scope.close(subscriptionScope, Exit.void).pipe(
        Effect.andThen(options?.onDispose ?? Effect.void),
      );
    }).pipe(Effect.uninterruptible);
    yield* Scope.addFinalizer(parentScope, closeSubscription);

    const dispose = (): Promise<void> => {
      disposed = true;
      disposePromise ??= runPromise(
        Scope.close(abortScope, Exit.void).pipe(
          Effect.andThen(closeSubscription),
        ),
      );
      return disposePromise;
    };

    const subscribed = yield* connection.subscribe.pipe(
      Effect.provideService(Scope.Scope, subscriptionScope),
    );
    const readQueue = yield* Queue.unbounded<unknown, ConnectionError | Cause.Done>();
    yield* Scope.addFinalizer(
      subscriptionScope,
      Queue.end(readQueue).pipe(Effect.asVoid),
    );

    yield* subscribed.pipe(
      Stream.catchTag("ConnectionClosed", () => Stream.empty),
      Stream.runForEach(item => Queue.offer(readQueue, item)),
      Effect.matchCauseEffect({
        onFailure: cause => Queue.failCause(readQueue, cause).pipe(Effect.asVoid),
        onSuccess: () => Queue.end(readQueue).pipe(Effect.asVoid),
      }),
      Effect.forkIn(subscriptionScope),
    );

    const readable = new ReadableStream<TOutput>({
      async pull(controller) {
        const exit = await runPromise(Effect.exit(Queue.take(readQueue)));
        if (Exit.isSuccess(exit)) {
          controller.enqueue(exit.value as TOutput);
          return;
        }
        const error = Cause.squash(exit.cause);
        if (disposed || Cause.isDone(error)) {
          controller.close();
          await dispose();
          return;
        }
        controller.error(error);
        await dispose();
      },
      async cancel() {
        await dispose();
      },
    });

    const writable = new WritableStream<TInput>({
      async write(chunk, controller) {
        if (disposed || adapterAbortSignal.aborted) {
          throw ConnectionClosed.make({ message: "The legacy connection adapter was disposed" });
        }
        const controllerSignal = (controller as WritableStreamDefaultController & { readonly signal: AbortSignal })
          .signal;
        const writeSignal = AbortSignal.any([controllerSignal, adapterAbortSignal]);
        using _onControllerAbort = addAbortListener(controllerSignal, () => {
          void dispose();
        });

        if (owned) {
          await runPromise(connection.send(chunk), { signal: writeSignal });
          return;
        }

        // Borrowed mode: run physical `connection.send` in `parentScope` so aborting or
        // disposing this borrower resolves promptly without terminating `connection`.
        const sendProgram = Effect.gen(function*() {
          const sendFiber = yield* Effect.forkIn(
            Effect.uninterruptible(connection.send(chunk)),
            parentScope,
          );
          return yield* Fiber.join(sendFiber);
        });
        await runPromise(sendProgram, { signal: writeSignal });
      },
      async close() {
        await dispose();
      },
      async abort() {
        await dispose();
      },
    });

    return {
      readable,
      writable,
      async [Symbol.asyncDispose]() {
        await dispose();
      },
    };
  });
}

async function disposeLegacyQuietly(conn: LegacyConnection<unknown, unknown>): Promise<void> {
  try {
    await conn[Symbol.asyncDispose]();
  } catch {
    // Ignore cleanup errors during close.
  }
}

function makeTransportError(
  operation: ConnectionTransportError["operation"],
  cause: unknown,
): ConnectionTransportError {
  return ConnectionTransportError.make({
    operation,
    message: `The legacy connection transport failed during ${operation}: ${formatErrorMessage(cause)}`,
    cause,
  });
}

function formatErrorMessage(cause: unknown): string {
  if (typeof cause === "object" && cause !== null && "message" in cause && typeof cause.message === "string") {
    return cause.message;
  }
  return String(cause);
}
