// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  MutableRef,
  Option,
  Predicate,
  PubSub,
  Queue,
  Ref,
  Schema,
  Scope,
  Semaphore,
  Stream,
  type Take,
} from "effect";
import { nextRequestId } from "../request-id.ts";
import { decode, encode, type PeertalkCodecOptions, type PeertalkError } from "./peertalk.ts";

export type ProtocolClientId = string | number;

/** Maximum positive signed 32-bit integer accepted by native DebugRouter/CDP/App request `id` parsers. */
export const MAX_PROTOCOL_REQUEST_ID = 0x7FFF_FFFF;

const DEFAULT_SUBSCRIBER_BUFFER_CAPACITY = 4096;

const sharedRequestIdConnections = new WeakSet<object>();
const sharedConnectionLockKeys = new WeakMap<object, object>();

/**
 * Marks a Connection.request key as sharing an underlying broadcast transport
 * (such as DaemonTransport, HDTTransport, or ConnectionPool), switching request
 * ID allocation from per-connection 1..N to the process-wide 31-bit sequence.
 */
export function useSharedRequestIdSequence(connectionKey: object): void {
  sharedRequestIdConnections.add(connectionKey);
}

/**
 * Associates a virtual/leased `Connection.request` function with a shared physical
 * lock key so protocol-level mutexes (e.g. uncorrelated `GetGlobalSwitch`, `ListSession`,
 * `OpenCard`, `Screenshot.capture`) serialize across all borrowers of the same physical channel.
 */
export function shareConnectionLockKey(virtualRequestKey: object, physicalKey: object): void {
  sharedConnectionLockKeys.set(virtualRequestKey, physicalKey);
}

/** Resolves the shared physical lock key for a `Connection.request` key. */
export function resolveConnectionLockKey(requestKey: object): object {
  return sharedConnectionLockKeys.get(requestKey) ?? requestKey;
}

/**
 * Creates a per-connection request id allocator bounded to the signed 32-bit
 * positive integer range (`1..0x7FFF_FFFF`), wrapping back to `1` at the ceiling.
 */
export function makeRequestIdAllocator(initial = 1): (connectionKey: object) => Effect.Effect<number> {
  const counters = new WeakMap<object, MutableRef.MutableRef<number>>();
  const start = initial >= 1 && initial <= MAX_PROTOCOL_REQUEST_ID ? Math.trunc(initial) : 1;
  return (connectionKey: object) =>
    Effect.sync(() => {
      if (sharedRequestIdConnections.has(connectionKey)) {
        return nextRequestId();
      }
      let next = counters.get(connectionKey);
      if (next === undefined) {
        next = MutableRef.make(start);
        counters.set(connectionKey, next);
      }
      const id = MutableRef.get(next);
      MutableRef.set(next, id >= MAX_PROTOCOL_REQUEST_ID ? 1 : id + 1);
      return id;
    });
}

export interface OutboundCustomizedMessage<Type extends string, Data> {
  readonly event: "Customized";
  readonly data: {
    readonly type: Type;
    readonly data: Data;
    readonly sender: ProtocolClientId;
    readonly id?: number;
  };
}

export interface MakeCustomizedOptions {
  readonly id?: number;
  readonly sender?: ProtocolClientId;
}

/** Builds the shared outer envelope for an outbound DebugRouter Customized message. */
export function makeCustomizedEnvelope<Type extends string, Data>(
  protocolClientId: ProtocolClientId,
  type: Type,
  data: Data,
  options: MakeCustomizedOptions = {},
): OutboundCustomizedMessage<Type, Data> {
  return {
    event: "Customized",
    data: {
      type,
      data,
      sender: options.sender ?? protocolClientId,
      ...(options.id === undefined ? {} : { id: options.id }),
    },
  };
}

/**
 * A byte-stream connection (used by TCP/USB Peertalk transports).
 * `close` must not fail, must be idempotent, and must terminate `readable` and any write in progress.
 */
export interface RawConnection<E> {
  readonly readable: Stream.Stream<Uint8Array, E>;
  readonly write: (chunk: Uint8Array) => Effect.Effect<void, E>;
  readonly close: Effect.Effect<void>;
}

/**
 * A message-framed connection (used by WebSocket transports and legacy Transport bridges).
 * `close` must not fail, must be idempotent, and must terminate `readable` and any write in progress.
 */
export interface MessageConnection<E> {
  readonly readable: Stream.Stream<unknown, E>;
  readonly write: (message: unknown) => Effect.Effect<void, E>;
  readonly close: Effect.Effect<void>;
}

export class ConnectionClosed
  extends Schema.TaggedError<ConnectionClosed, { readonly brand: unique symbol }>()("ConnectionClosed", {
    message: Schema.String,
  })
{}

export class ConnectionTransportError
  extends Schema.TaggedError<ConnectionTransportError, { readonly brand: unique symbol }>()(
    "ConnectionTransportError",
    {
      operation: Schema.Literals(["read", "write"]),
      message: Schema.String,
      cause: Schema.Defect(),
    },
  )
{}

export type ConnectionError = PeertalkError | ConnectionClosed | ConnectionTransportError;

export type ResponseSelector<A> = (message: unknown) => Option.Option<A>;

export interface RequestOptions {
  /**
   * Optional `<Type>:<id>` correlation key for O(1) dispatch without scanning
   * unrelated pending requests when dozens of RPCs are in flight concurrently.
   */
  readonly correlationKey?: string;
  /**
   * Optional broadcast predicate (for example `SessionList` removing a `sessionId`).
   * When matched, resolves this request via `select` without stopping dispatch to
   * other co-waiting requests watching the same broadcast frame.
   */
  readonly broadcastMatch?: (message: unknown) => boolean;
  /**
   * Closes the connection if the caller is interrupted after the message was
   * written but before a response matched. Use this for responses that cannot
   * be correlated with a request id, so a late response cannot match a later request.
   */
  readonly closeOnInterruptAfterSend?: string;
}

export interface SubscribeOptions {
  /**
   * When `true`, uses an unbounded per-subscriber queue instead of the bounded
   * sliding PubSub so high-volume bursts (e.g. heap snapshot chunks) are never dropped.
   */
  readonly lossless?: boolean;
}

export type ConnectionSubscribe =
  & Effect.Effect<Stream.Stream<unknown, ConnectionError>, ConnectionError, Scope.Scope>
  & ((
    options?: SubscribeOptions,
  ) => Effect.Effect<Stream.Stream<unknown, ConnectionError>, ConnectionError, Scope.Scope>);

/** A multiplexed protocol connection whose lifetime is bounded by the surrounding Scope. */
export interface Connection {
  readonly send: (message: unknown) => Effect.Effect<void, ConnectionError>;
  readonly request: <A>(
    message: unknown,
    select: ResponseSelector<A>,
    options?: RequestOptions,
  ) => Effect.Effect<A, ConnectionError>;
  readonly isClosed: Effect.Effect<boolean>;
  readonly closed: Effect.Effect<never, ConnectionError>;
  readonly subscribe: ConnectionSubscribe;
}

/** The current logical DebugRouter endpoint, provided locally to protocol effects. */
export class ProtocolConnection extends Context.Service<
  ProtocolConnection,
  Connection & {
    /** Protocol-level `client_id` and `sender`, not the Connector `ClientId`. */
    readonly protocolClientId: ProtocolClientId;
  }
>()("@lynx-js/devtool-connector/effect/connection/ProtocolConnection") {}

interface PendingEntry {
  readonly correlationKey: string | undefined;
  readonly hasBroadcastMatch: boolean;
  readonly match: (message: unknown) => Effect.Effect<"none" | "consume" | "broadcast">;
}

export interface ConnectMessagesOptions<StreamError> {
  readonly mapReadError?: (error: StreamError) => ConnectionError;
  readonly mapWriteError?: (error: StreamError) => ConnectionError;
  readonly terminateOnWriteInterrupt?: boolean;
  readonly subscriberBufferCapacity?: number;
  readonly onClosed?: Effect.Effect<void>;
}

/**
 * Acquires a message-framed connection without performing any protocol handshake.
 * The connection and its single reader fiber are released with the surrounding Scope.
 */
export const connectMessages = Effect.fn("Connection.connectMessages")(
  function*<StreamError, AcquireError = StreamError, R = never>(
    acquire: Effect.Effect<MessageConnection<StreamError>, AcquireError, R>,
    options?: ConnectMessagesOptions<StreamError>,
  ): Effect.fn.Return<Connection, AcquireError, R | Scope.Scope> {
    let acquiredRaw: MessageConnection<StreamError> | undefined;
    let scopeClosed = false;
    yield* Effect.addFinalizer(() =>
      Effect.suspend(() => {
        scopeClosed = true;
        const current = acquiredRaw;
        acquiredRaw = undefined;
        return current === undefined ? Effect.void : current.close;
      })
    );
    const raw = yield* Effect.uninterruptibleMask(restore =>
      restore(acquire).pipe(
        Effect.flatMap(conn =>
          scopeClosed
            ? conn.close.pipe(Effect.andThen(Effect.interrupt))
            : Effect.sync(() => {
              acquiredRaw = conn;
              return conn;
            })
        ),
      )
    );

    const isOpen = yield* Ref.make(true);
    const closed = yield* Deferred.make<never, ConnectionError>();
    const writes = yield* Semaphore.make(1);
    const lifecycle = yield* Semaphore.make(1);
    const subscriberCapacity = options?.subscriberBufferCapacity ?? DEFAULT_SUBSCRIBER_BUFFER_CAPACITY;
    const messages = yield* PubSub.sliding<Take.Take<unknown, ConnectionError>>(subscriberCapacity);
    const losslessQueues = new Set<Queue.Queue<unknown, ConnectionError | Cause.Done>>();
    let subscriberCount = 0;

    // Indexed pending registries guarded by `lifecycle` semaphore:
    const correlatedPending = new Map<string, Set<PendingEntry>>();
    const broadcastWatchers = new Set<PendingEntry>();
    const generalPending = new Set<PendingEntry>();

    yield* Effect.addFinalizer(() => PubSub.shutdown(messages));

    const mapRead = options?.mapReadError ?? (cause => connectionTransportError("read", cause));
    const mapWrite = options?.mapWriteError ?? (cause => connectionTransportError("write", cause));
    const terminateOnWriteInterrupt = options?.terminateOnWriteInterrupt ?? true;
    const onClosed = options?.onClosed ?? Effect.void;

    const removePendingSync = (entry: PendingEntry): void => {
      if (entry.correlationKey !== undefined) {
        const bucket = correlatedPending.get(entry.correlationKey);
        if (bucket !== undefined) {
          bucket.delete(entry);
          if (bucket.size === 0) {
            correlatedPending.delete(entry.correlationKey);
          }
        }
      } else {
        generalPending.delete(entry);
      }
      if (entry.hasBroadcastMatch) {
        broadcastWatchers.delete(entry);
      }
    };

    const remove = (entry: PendingEntry): Effect.Effect<void> =>
      lifecycle.withPermit(Effect.sync(() => removePendingSync(entry)));

    const finishTermination = Effect.fn("Connection.terminate")(
      function*(cause: Cause.Cause<ConnectionError>): Effect.fn.Return<void> {
        const prettyCause = Cause.pretty(cause);
        yield* Effect.annotateCurrentSpan("connection.termination.cause", prettyCause);
        yield* connectionLog("Connection terminated", "connection.terminated", {
          "connection.cause": prettyCause,
        });
        yield* onClosed.pipe(Effect.ignore);
        yield* raw.close;
      },
    );

    const terminate = Effect.fnUntraced(
      function*(cause: Cause.Cause<ConnectionError>): Effect.fn.Return<void> {
        const first = yield* lifecycle.withPermit(
          Effect.gen(function*() {
            const wasOpen = yield* Ref.modify(
              isOpen,
              (current): readonly [boolean, boolean] => current ? [true, false] : [false, false],
            );
            if (wasOpen) {
              correlatedPending.clear();
              broadcastWatchers.clear();
              generalPending.clear();
              if (subscriberCount > 0) {
                yield* PubSub.publish(messages, Exit.failCause(cause));
              }
              if (losslessQueues.size > 0) {
                for (const queue of losslessQueues) {
                  yield* Queue.failCause(queue, cause);
                }
                losslessQueues.clear();
              }
              yield* Deferred.failCause(closed, cause);
            }
            return wasOpen;
          }),
        );

        if (first) {
          yield* finishTermination(cause);
        }
      },
      Effect.uninterruptible,
    );

    const dispatch = Effect.fnUntraced(
      function*(message: unknown): Effect.fn.Return<void> {
        yield* lifecycle.withPermit(
          Effect.gen(function*() {
            if (!(yield* Ref.get(isOpen))) {
              return;
            }

            if (subscriberCount > 0) {
              yield* PubSub.publish(messages, [message]);
            }
            if (losslessQueues.size > 0) {
              for (const queue of losslessQueues) {
                yield* Queue.offer(queue, message);
              }
            }

            const key = extractInboundCorrelationKey(message);
            if (key !== undefined) {
              const bucket = correlatedPending.get(key);
              if (bucket !== undefined) {
                for (const entry of [...bucket]) {
                  const outcome = yield* entry.match(message);
                  if (outcome !== "none") {
                    removePendingSync(entry);
                    if (outcome === "consume") {
                      return;
                    }
                  }
                }
              }
            }

            if (broadcastWatchers.size > 0) {
              for (const entry of [...broadcastWatchers]) {
                const outcome = yield* entry.match(message);
                if (outcome !== "none") {
                  removePendingSync(entry);
                  if (outcome === "consume") {
                    return;
                  }
                }
              }
            }

            if (generalPending.size > 0) {
              for (const entry of [...generalPending]) {
                const outcome = yield* entry.match(message);
                if (outcome !== "none") {
                  removePendingSync(entry);
                  if (outcome === "consume") {
                    return;
                  }
                }
              }
            }
          }),
        );
      },
    );

    const writeMessage = Effect.fnUntraced(
      function*(
        message: unknown,
        onBeforeWrite: Effect.Effect<void> = Effect.void,
      ): Effect.fn.Return<void, ConnectionError> {
        yield* writes.withPermit(
          Effect.gen(function*() {
            if (!(yield* Ref.get(isOpen))) {
              return yield* Deferred.await(closed);
            }

            yield* connectionLog("Connection write started", "connection.write.started");
            yield* Effect.uninterruptibleMask(restore =>
              onBeforeWrite.pipe(
                Effect.andThen(
                  restore(
                    raw.write(message).pipe(
                      Effect.mapError(mapWrite),
                      Effect.withSpan("Connection.write"),
                    ),
                  ),
                ),
                Effect.catchCauseIf(
                  cause => terminateOnWriteInterrupt || !Cause.hasInterruptsOnly(cause),
                  cause =>
                    terminate(cause).pipe(
                      Effect.andThen(Deferred.await(closed)),
                    ),
                ),
              )
            );
            yield* connectionLog("Connection write completed", "connection.write.completed");
          }),
        );
      },
    );

    const reader = raw.readable.pipe(
      Stream.mapError(mapRead),
      Stream.withSpan("Connection.reader"),
      Stream.runForEach(dispatch),
      Effect.matchCauseEffect({
        onFailure: terminate,
        onSuccess: () =>
          terminate(
            Cause.fail(ConnectionClosed.make({ message: "The remote endpoint closed the connection" })),
          ),
      }),
    );

    yield* Effect.forkScoped(reader);
    yield* Effect.addFinalizer(() =>
      terminate(Cause.fail(ConnectionClosed.make({ message: "The connection scope was closed" })))
    );
    yield* connectionLog("Connection opened", "connection.opened");

    const send = Effect.fn("Connection.send")(
      function*(message: unknown): Effect.fn.Return<void, ConnectionError> {
        yield* writeMessage(message);
      },
      Effect.withLogSpan("connection.send"),
    );

    const request = Effect.fn("Connection.request")(
      function*<A>(
        message: unknown,
        select: ResponseSelector<A>,
        requestOptions: RequestOptions = {},
      ): Effect.fn.Return<A, ConnectionError> {
        const response = yield* Deferred.make<A, ConnectionError>();
        let possiblySent = false;
        let matched = false;
        const broadcastMatch = requestOptions.broadcastMatch;

        const entry: PendingEntry = {
          correlationKey: requestOptions.correlationKey,
          hasBroadcastMatch: broadcastMatch !== undefined,
          match: incoming =>
            Effect.sync(() => {
              const isBroadcast = broadcastMatch?.(incoming) === true;
              const selected = select(incoming);
              return { isBroadcast, selected };
            }).pipe(
              Effect.flatMap(({ isBroadcast, selected }) => {
                if (Option.isNone(selected)) {
                  return Effect.succeed("none" as const);
                }
                matched = true;
                return Deferred.succeed(response, selected.value).pipe(
                  Effect.as(isBroadcast ? ("broadcast" as const) : ("consume" as const)),
                );
              }),
            ),
        };

        const operation = Effect.ensuring(
          Effect.gen(function*() {
            const registered = yield* lifecycle.withPermit(
              Effect.gen(function*() {
                if (!(yield* Ref.get(isOpen))) {
                  return false;
                }
                if (entry.correlationKey !== undefined) {
                  let bucket = correlatedPending.get(entry.correlationKey);
                  if (bucket === undefined) {
                    bucket = new Set();
                    correlatedPending.set(entry.correlationKey, bucket);
                  }
                  bucket.add(entry);
                } else {
                  generalPending.add(entry);
                }
                if (entry.hasBroadcastMatch) {
                  broadcastWatchers.add(entry);
                }
                return true;
              }),
            );
            if (!registered) {
              return yield* Deferred.await(closed);
            }

            yield* writeMessage(
              message,
              Effect.sync(() => {
                possiblySent = true;
              }),
            );

            const result = yield* Effect.raceFirst(Deferred.await(response), Deferred.await(closed));
            yield* connectionLog("Connection response matched", "request.response.matched");
            return result;
          }),
          remove(entry),
        );
        const closeReason = requestOptions.closeOnInterruptAfterSend;
        return yield* closeReason === undefined
          ? operation
          : operation.pipe(
            Effect.onInterrupt(() =>
              possiblySent && !matched
                ? terminate(Cause.fail(ConnectionClosed.make({ message: closeReason })))
                : Effect.void
            ),
          );
      },
      Effect.withLogSpan("connection.request"),
    );

    const subscribe = Effect.fn("Connection.subscribe")(
      function*(
        subscribeOptions?: SubscribeOptions,
      ): Effect.fn.Return<Stream.Stream<unknown, ConnectionError>, ConnectionError, Scope.Scope> {
        const parentScope = yield* Scope.Scope;
        if (subscribeOptions?.lossless === true) {
          const acquired = yield* lifecycle.withPermit(
            Effect.gen(function*() {
              if (!(yield* Ref.get(isOpen))) {
                return Option.none();
              }
              const subscriptionScope = yield* Scope.fork(parentScope);
              const queue = yield* Queue.unbounded<unknown, ConnectionError | Cause.Done>();
              losslessQueues.add(queue);
              yield* Scope.addFinalizer(
                subscriptionScope,
                lifecycle.withPermit(
                  Effect.sync(() => {
                    losslessQueues.delete(queue);
                  }).pipe(Effect.andThen(Queue.end(queue)), Effect.asVoid),
                ),
              );
              return Option.some({ queue, subscriptionScope });
            }),
          );
          if (Option.isNone(acquired)) {
            return yield* Deferred.await(closed);
          }
          return Stream.fromQueue(acquired.value.queue).pipe(
            Stream.ensuring(Scope.close(acquired.value.subscriptionScope, Exit.void)),
          );
        }

        const acquired = yield* lifecycle.withPermit(
          Effect.gen(function*() {
            if (!(yield* Ref.get(isOpen))) {
              return Option.none();
            }
            const subscriptionScope = yield* Scope.fork(parentScope);
            subscriberCount += 1;
            yield* Scope.addFinalizer(
              subscriptionScope,
              Effect.sync(() => {
                subscriberCount = Math.max(0, subscriberCount - 1);
              }),
            );
            const subscription = yield* PubSub.subscribe(messages).pipe(
              Effect.provideService(Scope.Scope, subscriptionScope),
            );
            return Option.some({ subscription, subscriptionScope });
          }),
        );
        if (Option.isNone(acquired)) {
          return yield* Deferred.await(closed);
        }
        return Stream.fromSubscription(acquired.value.subscription).pipe(
          Stream.flattenTake,
          Stream.ensuring(Scope.close(acquired.value.subscriptionScope, Exit.void)),
        );
      },
    );

    const defaultSubscribe = subscribe();
    const subscribeHandle = new Proxy(subscribe, {
      apply(_target, _thisArg, args: [SubscribeOptions?]) {
        return subscribe(args[0]);
      },
      get(_target, prop) {
        const value = Reflect.get(defaultSubscribe, prop, defaultSubscribe);
        return typeof value === "function" ? value.bind(defaultSubscribe) : value;
      },
      has(_target, prop) {
        return Reflect.has(defaultSubscribe, prop);
      },
      ownKeys() {
        return Reflect.ownKeys(defaultSubscribe);
      },
      getOwnPropertyDescriptor(_target, prop) {
        return Reflect.getOwnPropertyDescriptor(defaultSubscribe, prop);
      },
      getPrototypeOf() {
        return Reflect.getPrototypeOf(defaultSubscribe);
      },
    }) as unknown as ConnectionSubscribe;

    const isClosed = Ref.get(isOpen).pipe(Effect.map(open => !open));
    return { send, request, isClosed, subscribe: subscribeHandle, closed: Deferred.await(closed) };
  },
);

export interface ConnectOptions extends PeertalkCodecOptions {
  readonly onClosed?: Effect.Effect<void>;
  readonly subscriberBufferCapacity?: number;
}

/**
 * Acquires a Peertalk byte connection without performing any protocol handshake.
 * Frames outbound messages via `Peertalk.encode` and decodes inbound chunks via `Peertalk.decode`.
 */
export const connect = Effect.fn("Connection.connect")(
  function*<E, R>(
    acquire: Effect.Effect<RawConnection<E>, E, R>,
    options?: ConnectOptions,
  ): Effect.fn.Return<Connection, E, R | Scope.Scope> {
    return yield* connectMessages<ConnectionError, E, R>(
      acquire.pipe(
        Effect.map((raw): MessageConnection<ConnectionError> => ({
          readable: raw.readable.pipe(
            Stream.mapError(cause => connectionTransportError("read", cause)),
            Stream.pipeThroughChannel(decode<ConnectionTransportError>(options)),
          ),
          write: message =>
            encode(message, options).pipe(
              Effect.tap(frame => Effect.annotateCurrentSpan("connection.frame.bytes", frame.byteLength)),
              Effect.flatMap(frame =>
                raw.write(frame).pipe(
                  Effect.mapError(cause => connectionTransportError("write", cause)),
                )
              ),
            ),
          close: raw.close,
        })),
      ),
      {
        mapReadError: err => err,
        mapWriteError: err => err,
        ...(options?.onClosed === undefined ? {} : { onClosed: options.onClosed }),
        ...(options?.subscriberBufferCapacity === undefined
          ? {}
          : { subscriberBufferCapacity: options.subscriberBufferCapacity }),
      },
    );
  },
);

const JSON_LEADING_ID_RE = /^\s*\{\s*"id"\s*:\s*(\d+)/u;
const JSON_ANYWHERE_ID_RE = /"id"\s*:\s*(\d+)/u;

function extractInnerMessageId(inner: unknown): number | undefined {
  if (Predicate.isObject(inner) && typeof inner["id"] === "number" && Number.isInteger(inner["id"])) {
    return inner["id"];
  }
  if (typeof inner === "string") {
    const fast = JSON_LEADING_ID_RE.exec(inner);
    if (fast !== null) {
      return Number(fast[1]);
    }
    // CDP events (`{"method":"...","params":...}`) have no top-level `"id"`; skip full JSON parse unless `"id":` appears
    if (!JSON_ANYWHERE_ID_RE.test(inner)) {
      return undefined;
    }
    try {
      const parsed = JSON.parse(inner) as unknown;
      if (Predicate.isObject(parsed) && typeof parsed["id"] === "number" && Number.isInteger(parsed["id"])) {
        return parsed["id"];
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function extractInboundCorrelationKey(message: unknown): string | undefined {
  if (!Predicate.isObject(message) || message["event"] !== "Customized" || !Predicate.isObject(message["data"])) {
    return undefined;
  }
  const outer = message["data"];
  const type = outer["type"];
  if (type === "CDP" || type === "App") {
    const payload = outer["data"];
    if (!Predicate.isObject(payload)) {
      return undefined;
    }
    const id = extractInnerMessageId(payload["message"]);
    return id !== undefined ? `${type}:${id}` : undefined;
  }
  return undefined;
}

function connectionTransportError(
  operation: ConnectionTransportError["operation"],
  cause: unknown,
): ConnectionTransportError {
  const detail = typeof cause === "object" && cause !== null && "message" in cause
      && typeof cause.message === "string"
    ? cause.message
    : String(cause);
  return ConnectionTransportError.make({
    operation,
    message: `The connection transport failed during ${operation}: ${detail}`,
    cause,
  });
}

function connectionLog(
  message: string,
  event: string,
  annotations: Record<string, unknown> = {},
): Effect.Effect<void> {
  return Effect.logDebug(message).pipe(
    Effect.annotateLogs({
      "devtool.component": "connection",
      "devtool.event": event,
      ...annotations,
    }),
  );
}
