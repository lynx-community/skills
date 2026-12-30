// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import {
  Cause,
  Config,
  type Context,
  type Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Queue,
  Schema,
  Scope,
  Stream,
} from "effect";
import net from "node:net";
import { type RawData, WebSocket } from "ws";
import type { ClientTarget } from "../client-id.ts";
import { takeoverDebugRouterLock } from "../takeover.ts";
import {
  type Connection as LegacyConnection,
  DEFAULT_AVAILABLE_PORTS,
  type ListAvailableTargetsOptions,
  Platform,
  type TargetTransport,
  type Transport,
  type TransportConnectOptions,
  type TransportTarget,
} from "../transport/transport.ts";
import { toLegacyConnection } from "./bridge.ts";
import { makeConnectionPool } from "./connection-pool.ts";
import { connect, type MessageConnection, type ProtocolConnection, type RawConnection } from "./connection.ts";
import {
  EffectConnector,
  EffectConnectorError,
  type LayerFromTransportsOptions,
  makeEffectConnector,
} from "./connector.ts";
import type { PeertalkError } from "./peertalk.ts";

export class EffectTransportError
  extends Schema.TaggedError<EffectTransportError, { readonly brand: unique symbol }>()("EffectTransportError", {
    reason: Schema.Literals([
      "InvalidTarget",
      "ConnectFailed",
      "ConnectTimeout",
      "ReadFailed",
      "WriteFailed",
    ]),
    transportId: Schema.String,
    deviceId: Schema.String,
    port: Schema.Union([Schema.Finite, Schema.String]),
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  })
{}

export interface EffectTargetConnectOptions {
  readonly deviceId: string;
  readonly port: ClientTarget;
  readonly setupTimeout?: Duration.Input;
}

export interface EffectTargetTransport {
  readonly id: string;
  readonly persistent?: boolean;
  readonly listAvailableTargets: Effect.Effect<ReadonlyArray<TransportTarget>, EffectTransportError>;
  readonly connectRaw: (
    options: EffectTargetConnectOptions,
  ) => Effect.Effect<RawConnection<EffectTransportError>, EffectTransportError, Scope.Scope>;
  readonly connectProtocol: (
    options: EffectTargetConnectOptions,
  ) => Effect.Effect<ProtocolConnection["Service"], EffectTransportError | PeertalkError, Scope.Scope>;
  readonly close: Effect.Effect<void>;
}

export interface ConnectTcpRawOptions {
  readonly transportId: string;
  readonly host: string;
  readonly port: number;
  readonly deviceId: string;
  readonly setupTimeout?: Duration.Input;
}

export interface ConnectWebSocketMessagesOptions {
  readonly transportId?: string;
  readonly deviceId?: string;
  readonly port?: ClientTarget;
  readonly setupTimeout?: Duration.Input;
}

export interface DesktopEffectTransportOptions {
  readonly takeoverHDT?: boolean;
  readonly resolvePorts?: () => ReadonlyArray<number>;
}

function formatErrorMessage(cause: unknown): string {
  if (typeof cause === "object" && cause !== null && "message" in cause && typeof cause.message === "string") {
    return cause.message;
  }
  return String(cause);
}

function safeSchemaPort(port: ClientTarget): number | string {
  return typeof port === "number" && !Number.isFinite(port) ? String(port) : port;
}

function parseNumericPort(
  transportId: string,
  deviceId: string,
  port: ClientTarget,
): Effect.Effect<number, EffectTransportError> {
  const numeric = typeof port === "number"
    ? port
    : /^\d+$/u.test(port)
    ? Number(port)
    : Number.NaN;
  if (!Number.isInteger(numeric) || numeric < 1 || numeric > 65535) {
    return Effect.fail(
      EffectTransportError.make({
        reason: "InvalidTarget",
        transportId,
        deviceId,
        port: safeSchemaPort(port),
        message: `Transport "${transportId}" requires a numeric port in 1..65535, got: ${String(port)}`,
      }),
    );
  }
  return Effect.succeed(numeric);
}

/**
 * Opens an Effect-native TCP `RawConnection` backed directly by `node:net`.
 *
 * The dial is interruptible, socket destruction is bound to the surrounding `Scope`,
 * `readable` emits raw `Uint8Array` chunks and ends cleanly on EOF, and `write`
 * respects TCP backpressure (`drain`).
 */
export const connectTcpRaw: (
  options: ConnectTcpRawOptions,
) => Effect.Effect<RawConnection<EffectTransportError>, EffectTransportError, Scope.Scope> = Effect.fn(
  "EffectTransport.connectTcpRaw",
)(function*(options: ConnectTcpRawOptions): Effect.fn.Return<
  RawConnection<EffectTransportError>,
  EffectTransportError,
  Scope.Scope
> {
  const makeClose = (socket: net.Socket): Effect.Effect<void> => {
    let closed = false;
    return Effect.suspend(() => {
      if (closed || socket.closed) {
        closed = true;
        return Effect.void;
      }
      closed = true;
      return Effect.callback<void>(resume => {
        if (socket.closed) {
          resume(Effect.void);
          return;
        }
        const onClose = () => {
          resume(Effect.void);
        };
        socket.once("close", onClose);
        socket.destroy();
        return Effect.sync(() => {
          socket.off("close", onClose);
        });
      });
    }).pipe(Effect.uninterruptible);
  };

  const numericPort = yield* parseNumericPort(options.transportId, options.deviceId, options.port);
  const scope = yield* Scope.Scope;
  let retainedSocketError: Error | undefined;

  const { socket, close } = yield* Effect.uninterruptibleMask(restore =>
    Effect.gen(function*() {
      const candidate = yield* Effect.try({
        try: () => net.createConnection({ host: options.host, port: numericPort }),
        catch: cause =>
          EffectTransportError.make({
            reason: "InvalidTarget",
            transportId: options.transportId,
            deviceId: options.deviceId,
            port: safeSchemaPort(options.port),
            message: `Invalid TCP target ${options.host}:${String(options.port)}: ${formatErrorMessage(cause)}`,
            cause,
          }),
      });
      candidate.setNoDelay(true);
      // Lifetime error listener prevents uncaught Node EventEmitter 'error' crashes
      // between TCP connect and stream subscription or after writer interruption.
      candidate.on("error", err => {
        retainedSocketError ??= err;
      });

      const closeSocket = makeClose(candidate);
      yield* Scope.addFinalizer(scope, closeSocket);

      const waitConnect = Effect.callback<void, EffectTransportError>(resume => {
        let settled = false;
        const cleanup = () => {
          candidate.off("connect", onConnect);
          candidate.off("error", onDialError);
          candidate.off("close", onDialClose);
        };
        const onConnect = () => {
          if (settled) return;
          settled = true;
          cleanup();
          resume(Effect.void);
        };
        const onDialError = (cause: Error) => {
          if (settled) return;
          settled = true;
          cleanup();
          resume(
            Effect.fail(
              EffectTransportError.make({
                reason: "ConnectFailed",
                transportId: options.transportId,
                deviceId: options.deviceId,
                port: options.port,
                message: `Failed to connect TCP socket to ${options.host}:${options.port}: ${
                  formatErrorMessage(cause)
                }`,
                cause,
              }),
            ),
          );
        };
        const onDialClose = () => {
          if (settled) return;
          settled = true;
          cleanup();
          resume(
            Effect.fail(
              EffectTransportError.make({
                reason: "ConnectFailed",
                transportId: options.transportId,
                deviceId: options.deviceId,
                port: options.port,
                message: `TCP socket to ${options.host}:${options.port} closed before connect completed`,
              }),
            ),
          );
        };

        if (retainedSocketError !== undefined) {
          onDialError(retainedSocketError);
          return;
        }
        if (!candidate.connecting && !candidate.destroyed) {
          onConnect();
          return;
        }

        candidate.once("connect", onConnect);
        candidate.once("error", onDialError);
        candidate.once("close", onDialClose);

        return Effect.sync(() => {
          if (!settled) {
            settled = true;
            cleanup();
          }
        });
      });

      const boundedWait = options.setupTimeout === undefined
        ? waitConnect
        : waitConnect.pipe(
          Effect.timeoutOrElse({
            duration: options.setupTimeout,
            orElse: () =>
              Effect.fail(
                EffectTransportError.make({
                  reason: "ConnectTimeout",
                  transportId: options.transportId,
                  deviceId: options.deviceId,
                  port: options.port,
                  message: `Timed out connecting TCP socket to ${options.host}:${options.port}`,
                }),
              ),
          }),
        );

      yield* restore(boundedWait).pipe(
        Effect.onError(() => closeSocket),
      );

      return { socket: candidate, close: closeSocket };
    })
  );

  const readable: Stream.Stream<Uint8Array, EffectTransportError> = Stream.callback<
    Uint8Array,
    EffectTransportError
  >(
    Effect.fnUntraced(function*(queue) {
      if (retainedSocketError !== undefined) {
        Queue.failCauseUnsafe(
          queue,
          Cause.fail(
            EffectTransportError.make({
              reason: "ReadFailed",
              transportId: options.transportId,
              deviceId: options.deviceId,
              port: options.port,
              message: `TCP read failed on ${options.host}:${options.port}: ${formatErrorMessage(retainedSocketError)}`,
              cause: retainedSocketError,
            }),
          ),
        );
        return;
      }
      if (socket.destroyed || socket.readableEnded) {
        Queue.endUnsafe(queue);
        return;
      }

      let errored = false;

      const onData = (chunk: Buffer | string) => {
        const bytes = typeof chunk === "string"
          ? new TextEncoder().encode(chunk)
          : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        Queue.offerUnsafe(queue, bytes);
      };

      const onEnd = () => {
        if (!errored) {
          Queue.endUnsafe(queue);
        }
      };

      const onClose = () => {
        if (!errored) {
          Queue.endUnsafe(queue);
        }
      };

      const onError = (cause: Error) => {
        errored = true;
        Queue.failCauseUnsafe(
          queue,
          Cause.fail(
            EffectTransportError.make({
              reason: "ReadFailed",
              transportId: options.transportId,
              deviceId: options.deviceId,
              port: options.port,
              message: `TCP read failed on ${options.host}:${options.port}: ${formatErrorMessage(cause)}`,
              cause,
            }),
          ),
        );
      };

      yield* Effect.acquireRelease(
        Effect.sync(() => {
          socket.on("data", onData);
          socket.once("end", onEnd);
          socket.once("close", onClose);
          socket.once("error", onError);
        }),
        () =>
          Effect.sync(() => {
            if (!socket.destroyed) {
              socket.pause();
            }
            socket.off("data", onData);
            socket.off("end", onEnd);
            socket.off("close", onClose);
            socket.off("error", onError);
          }),
      );
    }),
  );

  const write = (bytes: Uint8Array): Effect.Effect<void, EffectTransportError> =>
    Effect.callback<void, EffectTransportError>(resume => {
      if (retainedSocketError !== undefined) {
        resume(
          Effect.fail(
            EffectTransportError.make({
              reason: "WriteFailed",
              transportId: options.transportId,
              deviceId: options.deviceId,
              port: options.port,
              message: `TCP write failed on ${options.host}:${options.port}: ${
                formatErrorMessage(retainedSocketError)
              }`,
              cause: retainedSocketError,
            }),
          ),
        );
        return;
      }
      if (socket.destroyed || !socket.writable) {
        resume(
          Effect.fail(
            EffectTransportError.make({
              reason: "WriteFailed",
              transportId: options.transportId,
              deviceId: options.deviceId,
              port: options.port,
              message: `TCP socket to ${options.host}:${options.port} is not writable`,
            }),
          ),
        );
        return;
      }

      let settled = false;
      let writeCallbackDone = false;
      let needsDrain = false;
      let drained = false;

      const cleanup = () => {
        socket.off("drain", onDrain);
        socket.off("error", onError);
        socket.off("close", onClose);
      };

      const finishSuccess = () => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        resume(Effect.void);
      };

      const finishFailure = (message: string, cause?: unknown) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        resume(
          Effect.fail(
            EffectTransportError.make({
              reason: "WriteFailed",
              transportId: options.transportId,
              deviceId: options.deviceId,
              port: options.port,
              message,
              ...(cause === undefined ? {} : { cause }),
            }),
          ),
        );
      };

      const onDrain = () => {
        drained = true;
        if (writeCallbackDone) {
          finishSuccess();
        }
      };

      const onError = (cause: Error) => {
        finishFailure(`TCP write failed on ${options.host}:${options.port}: ${formatErrorMessage(cause)}`, cause);
      };

      const onClose = () => {
        finishFailure(`TCP socket to ${options.host}:${options.port} closed during write`);
      };

      socket.once("error", onError);
      socket.once("close", onClose);

      const canContinue = socket.write(bytes, err => {
        if (err) {
          finishFailure(`TCP write failed on ${options.host}:${options.port}: ${formatErrorMessage(err)}`, err);
          return;
        }
        writeCallbackDone = true;
        if (!needsDrain || drained) {
          finishSuccess();
        }
      });

      if (!canContinue) {
        needsDrain = true;
        socket.once("drain", onDrain);
      }

      return Effect.sync(() => {
        if (!settled) {
          settled = true;
          cleanup();
        }
      });
    });

  return { readable, write, close };
});

const NORMAL_WS_CLOSE_CODES = new Set([1000, 1001, 1005]);

function stringifyWebSocketData(data: RawData | string): string {
  if (typeof data === "string") {
    return data;
  }
  if (Buffer.isBuffer(data)) {
    return data.toString("utf8");
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString("utf8");
  }
  return Buffer.from(data).toString("utf8");
}

function createWebSocketCloseError(
  code: number,
  reason: Buffer,
): (Error & { readonly code: number; readonly reason: string }) | undefined {
  if (NORMAL_WS_CLOSE_CODES.has(code)) {
    return undefined;
  }
  const text = reason.toString("utf8");
  return Object.assign(
    new Error(`WebSocket closed abnormally (${code})${text ? `: ${text}` : ""}`),
    { code, reason: text },
  );
}

/**
 * Opens an Effect-native WebSocket `MessageConnection` backed directly by `ws`.
 *
 * Registers its `Scope` finalizer before awaiting `'open'` so fiber interruption
 * during the handshake immediately terminates/closes the WebSocket. Retains any
 * `'error'` or abnormal `'close'` emitted before stream subscription so consumers
 * observe a typed `EffectTransportError(ReadFailed)` instead of silent EOF.
 */
export const connectWebSocketMessages: (
  url: string,
  options?: ConnectWebSocketMessagesOptions,
) => Effect.Effect<MessageConnection<EffectTransportError>, EffectTransportError, Scope.Scope> = Effect.fn(
  "EffectTransport.connectWebSocketMessages",
)(function*(
  url: string,
  options?: ConnectWebSocketMessagesOptions,
): Effect.fn.Return<
  MessageConnection<EffectTransportError>,
  EffectTransportError,
  Scope.Scope
> {
  const transportId = options?.transportId ?? "websocket";
  const deviceId = options?.deviceId ?? "localhost";
  const port = options?.port ?? url;

  const makeClose = (ws: WebSocket): Effect.Effect<void> => {
    let closed = false;
    return Effect.suspend(() => {
      if (closed || ws.readyState === WebSocket.CLOSED) {
        closed = true;
        return Effect.void;
      }
      closed = true;
      if (ws.readyState === WebSocket.CONNECTING) {
        return Effect.sync(() => {
          ws.terminate();
        });
      }
      return Effect.callback<void>(resume => {
        if (ws.readyState === WebSocket.CLOSED) {
          resume(Effect.void);
          return;
        }
        const onClose = () => {
          resume(Effect.void);
        };
        ws.once("close", onClose);
        try {
          ws.resume();
        } catch {
          // ignore
        }
        ws.close();
        return Effect.sync(() => {
          ws.off("close", onClose);
        });
      }).pipe(
        Effect.timeoutOrElse({
          duration: "200 millis",
          orElse: () =>
            Effect.sync(() => {
              try {
                ws.terminate();
              } catch {
                // ignore
              }
            }),
        }),
      );
    }).pipe(Effect.uninterruptible);
  };

  const scope = yield* Scope.Scope;
  const WS_HIGH_WATER_MARK = 256;
  const WS_LOW_WATER_MARK = 64;
  const inboundQueue = yield* Queue.unbounded<unknown, EffectTransportError | Cause.Done>();
  let retainedError: Error | undefined;
  let queueTerminated = false;
  let bufferedCount = 0;
  let wsPaused = false;

  const failInboundOnce = (err: EffectTransportError) => {
    if (queueTerminated) return;
    queueTerminated = true;
    Queue.failCauseUnsafe(inboundQueue, Cause.fail(err));
  };
  const endInboundOnce = () => {
    if (queueTerminated) return;
    queueTerminated = true;
    Queue.endUnsafe(inboundQueue);
  };

  const { ws, close } = yield* Effect.uninterruptibleMask(restore =>
    Effect.gen(function*() {
      const candidate = yield* Effect.try({
        try: () => new WebSocket(url),
        catch: cause =>
          EffectTransportError.make({
            reason: "ConnectFailed",
            transportId,
            deviceId,
            port,
            message: `Failed to connect WebSocket to ${url}: ${formatErrorMessage(cause)}`,
            cause,
          }),
      });

      // Lifetime listeners prevent uncaught Node EventEmitter 'error' crashes,
      // buffer early frames arriving between HTTP 101 upgrade and stream subscription,
      // and retain errors/abnormal closes.
      candidate.on("message", (data: RawData) => {
        if (queueTerminated) return;
        let parsed: unknown;
        try {
          parsed = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown))(
            stringifyWebSocketData(data),
          );
        } catch (cause) {
          failInboundOnce(
            EffectTransportError.make({
              reason: "ReadFailed",
              transportId,
              deviceId,
              port,
              message: `Failed to parse WebSocket JSON message from ${url}: ${formatErrorMessage(cause)}`,
              cause,
            }),
          );
          return;
        }
        Queue.offerUnsafe(inboundQueue, parsed);
        bufferedCount += 1;
        if (bufferedCount >= WS_HIGH_WATER_MARK && !wsPaused && candidate.readyState === WebSocket.OPEN) {
          wsPaused = true;
          candidate.pause();
        }
      });

      candidate.on("error", err => {
        retainedError ??= err;
        failInboundOnce(
          EffectTransportError.make({
            reason: "ReadFailed",
            transportId,
            deviceId,
            port,
            message: `WebSocket read failed on ${url}: ${formatErrorMessage(err)}`,
            cause: err,
          }),
        );
      });

      candidate.on("close", (code, reason) => {
        const closeErr = createWebSocketCloseError(code, reason);
        if (closeErr !== undefined) {
          retainedError ??= closeErr;
          failInboundOnce(
            EffectTransportError.make({
              reason: "ReadFailed",
              transportId,
              deviceId,
              port,
              message: `WebSocket read failed on ${url}: ${closeErr.message}`,
              cause: closeErr,
            }),
          );
        } else {
          endInboundOnce();
        }
      });

      const closeSocket = makeClose(candidate);
      yield* Scope.addFinalizer(scope, closeSocket);

      const waitOpen = Effect.callback<void, EffectTransportError>(resume => {
        let settled = false;
        const cleanup = () => {
          candidate.off("open", onOpen);
          candidate.off("error", onDialError);
          candidate.off("close", onDialClose);
        };
        const onOpen = () => {
          if (settled) return;
          settled = true;
          cleanup();
          resume(Effect.void);
        };
        const onDialError = (cause: Error) => {
          if (settled) return;
          settled = true;
          cleanup();
          resume(
            Effect.fail(
              EffectTransportError.make({
                reason: "ConnectFailed",
                transportId,
                deviceId,
                port,
                message: `Failed to connect WebSocket to ${url}: ${formatErrorMessage(cause)}`,
                cause,
              }),
            ),
          );
        };
        const onDialClose = (code: number, reason: Buffer) => {
          if (settled) return;
          settled = true;
          cleanup();
          const closeErr = createWebSocketCloseError(code, reason);
          resume(
            Effect.fail(
              EffectTransportError.make({
                reason: "ConnectFailed",
                transportId,
                deviceId,
                port,
                message: `WebSocket to ${url} closed before open completed${
                  closeErr !== undefined ? `: ${closeErr.message}` : ""
                }`,
                ...(closeErr === undefined ? {} : { cause: closeErr }),
              }),
            ),
          );
        };

        if (retainedError !== undefined) {
          onDialError(retainedError);
          return;
        }
        if (candidate.readyState === WebSocket.OPEN) {
          onOpen();
          return;
        }
        if (candidate.readyState === WebSocket.CLOSING || candidate.readyState === WebSocket.CLOSED) {
          onDialClose(1006, Buffer.alloc(0));
          return;
        }

        candidate.once("open", onOpen);
        candidate.once("error", onDialError);
        candidate.once("close", onDialClose);

        return Effect.sync(() => {
          if (!settled) {
            settled = true;
            cleanup();
          }
        });
      });

      const boundedWait = options?.setupTimeout === undefined
        ? waitOpen
        : waitOpen.pipe(
          Effect.timeoutOrElse({
            duration: options.setupTimeout,
            orElse: () =>
              Effect.fail(
                EffectTransportError.make({
                  reason: "ConnectTimeout",
                  transportId,
                  deviceId,
                  port,
                  message: `Timed out connecting WebSocket to ${url}`,
                }),
              ),
          }),
        );

      yield* restore(boundedWait).pipe(
        Effect.onError(() => closeSocket),
      );

      return { ws: candidate, close: closeSocket };
    })
  );

  const readable: Stream.Stream<unknown, EffectTransportError> = Stream.fromQueue(inboundQueue).pipe(
    Stream.tap(() =>
      Effect.sync(() => {
        if (bufferedCount > 0) {
          bufferedCount -= 1;
        }
        if (wsPaused && bufferedCount <= WS_LOW_WATER_MARK && ws.readyState === WebSocket.OPEN) {
          wsPaused = false;
          ws.resume();
        }
      })
    ),
  );

  const write = (message: unknown): Effect.Effect<void, EffectTransportError> =>
    Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(message).pipe(
      Effect.mapError(cause =>
        EffectTransportError.make({
          reason: "WriteFailed",
          transportId,
          deviceId,
          port,
          message: `Failed to serialize WebSocket message for ${url}: ${formatErrorMessage(cause)}`,
          cause,
        })
      ),
      Effect.flatMap(serialized =>
        Effect.callback<void, EffectTransportError>(resume => {
          if (retainedError !== undefined) {
            resume(
              Effect.fail(
                EffectTransportError.make({
                  reason: "WriteFailed",
                  transportId,
                  deviceId,
                  port,
                  message: `WebSocket write failed on ${url}: ${formatErrorMessage(retainedError)}`,
                  cause: retainedError,
                }),
              ),
            );
            return;
          }
          if (ws.readyState !== WebSocket.OPEN) {
            resume(
              Effect.fail(
                EffectTransportError.make({
                  reason: "WriteFailed",
                  transportId,
                  deviceId,
                  port,
                  message: `WebSocket to ${url} is not open`,
                }),
              ),
            );
            return;
          }

          let settled = false;
          ws.send(serialized, err => {
            if (settled) return;
            settled = true;
            if (err) {
              resume(
                Effect.fail(
                  EffectTransportError.make({
                    reason: "WriteFailed",
                    transportId,
                    deviceId,
                    port,
                    message: `WebSocket write failed on ${url}: ${formatErrorMessage(err)}`,
                    cause: err,
                  }),
                ),
              );
              return;
            }
            resume(Effect.void);
          });

          return Effect.sync(() => {
            settled = true;
          });
        })
      ),
    );

  return { readable, write, close };
});

/**
 * Pure Effect-native Desktop (`127.0.0.1`) Peertalk transport.
 */
export function makeDesktopEffectTransport(
  options: DesktopEffectTransportOptions = {},
): EffectTargetTransport {
  const takeoverHDT = options.takeoverHDT !== false;

  const listAvailableTargets: Effect.Effect<ReadonlyArray<TransportTarget>, EffectTransportError> =
    options.resolvePorts !== undefined
      ? Effect.sync(() => options.resolvePorts!().map(port => ({ deviceId: "localhost", port })))
      : Effect.gen(function*() {
        const maybePort = yield* Config.option(Config.String("LYNX_DEBUG_ROUTER_PORT")).pipe(
          Effect.orElseSucceed(() => Option.none<string>()),
        );
        if (Option.isSome(maybePort) && /^\d+$/u.test(maybePort.value)) {
          const port = Number(maybePort.value);
          if (Number.isInteger(port) && port >= 1 && port <= 65535) {
            return [{ deviceId: "localhost", port }];
          }
        }
        return DEFAULT_AVAILABLE_PORTS.map(port => ({ deviceId: "localhost", port }));
      });

  const validateAndConnectRaw = (
    connectOptions: EffectTargetConnectOptions,
  ): Effect.Effect<
    { readonly raw: RawConnection<EffectTransportError>; readonly numericPort: number },
    EffectTransportError,
    Scope.Scope
  > =>
    Effect.gen(function*() {
      if (connectOptions.deviceId !== "localhost") {
        return yield* EffectTransportError.make({
          reason: "InvalidTarget",
          transportId: Platform.Desktop,
          deviceId: connectOptions.deviceId,
          port: safeSchemaPort(connectOptions.port),
          message: `DesktopEffectTransport only supports 'localhost' deviceId, got: ${connectOptions.deviceId}`,
        });
      }
      const numericPort = yield* parseNumericPort(Platform.Desktop, connectOptions.deviceId, connectOptions.port);
      const raw = yield* connectTcpRaw({
        transportId: Platform.Desktop,
        host: "127.0.0.1",
        port: numericPort,
        deviceId: connectOptions.deviceId,
        ...(connectOptions.setupTimeout === undefined ? {} : { setupTimeout: connectOptions.setupTimeout }),
      });
      return { raw, numericPort };
    });

  const connectRaw = (
    connectOptions: EffectTargetConnectOptions,
  ): Effect.Effect<RawConnection<EffectTransportError>, EffectTransportError, Scope.Scope> =>
    validateAndConnectRaw(connectOptions).pipe(Effect.map(({ raw }) => raw));

  const connectProtocol = (
    connectOptions: EffectTargetConnectOptions,
  ): Effect.Effect<ProtocolConnection["Service"], EffectTransportError | PeertalkError, Scope.Scope> =>
    Effect.gen(function*() {
      const { raw, numericPort } = yield* validateAndConnectRaw(connectOptions);
      if (takeoverHDT) {
        yield* Effect.promise(() => takeoverDebugRouterLock());
      }
      const connection = yield* connect(Effect.succeed(raw), { maxPayloadSize: 512 * 1024 * 1024 });
      return {
        ...connection,
        protocolClientId: numericPort,
      };
    });

  return {
    id: Platform.Desktop,
    listAvailableTargets,
    connectRaw,
    connectProtocol,
    close: Effect.void,
  };
}

/**
 * Adapts an `EffectTargetTransport` into a legacy `TargetTransport` so `Connector`,
 * `DevtoolDaemon`, and `makeEffectConnector` can consume Effect-native transports.
 */
export function toLegacyTargetTransport(
  effectTransport: EffectTargetTransport,
  context?: Context.Context<never>,
): TargetTransport {
  const runPromise = context !== undefined ? Effect.runPromiseWith(context) : Effect.runPromise;
  const transport: TargetTransport = {
    id: effectTransport.id,
    ...(effectTransport.persistent === undefined ? {} : { persistent: effectTransport.persistent }),
    async listAvailableTargets(options?: ListAvailableTargetsOptions): Promise<readonly TransportTarget[]> {
      options?.signal?.throwIfAborted();
      try {
        return await runPromise(
          Effect.scoped(effectTransport.listAvailableTargets),
          options?.signal ? { signal: options.signal } : undefined,
        );
      } catch (err) {
        options?.signal?.throwIfAborted();
        throw err;
      }
    },
    async connect<TInput = unknown, TOutput = unknown>(
      options: TransportConnectOptions,
    ): Promise<LegacyConnection<TOutput, TInput>> {
      options.signal?.throwIfAborted();
      const scope = Scope.makeUnsafe();
      try {
        const legacyConn = await runPromise(
          Effect.gen(function*() {
            const protocolConn = yield* effectTransport.connectProtocol({
              deviceId: options.deviceId,
              port: options.port,
            });
            return yield* toLegacyConnection<TInput, TOutput>(protocolConn, {
              owned: true,
              onDispose: Scope.close(scope, Exit.void),
            });
          }).pipe(Effect.provideService(Scope.Scope, scope)),
          options.signal ? { signal: options.signal } : undefined,
        );
        return legacyConn;
      } catch (err) {
        await runPromise(Scope.close(scope, Exit.void)).catch(() => {});
        options.signal?.throwIfAborted();
        throw err;
      }
    },
    async close(): Promise<void> {
      await runPromise(effectTransport.close);
    },
  };
  return transport;
}

/**
 * Builds an `EffectConnector` `Layer` backed directly by `EffectTargetTransport`
 * instances, preserving native Effect context/cancellation during discovery and
 * connecting via `effectTransport.connectProtocol` without WebStreams.
 */
export function layerConnectorFromEffectTransports(
  effectTransports: ReadonlyArray<EffectTargetTransport>,
  options: LayerFromTransportsOptions = {},
): Layer.Layer<EffectConnector, EffectConnectorError> {
  return Layer.effect(
    EffectConnector,
    Effect.gen(function*() {
      const layerContext = yield* Effect.context<never>();
      const transportMap = new Map<Transport, EffectTargetTransport>();
      const adaptedTransports: TargetTransport[] = [];
      for (const effectTransport of effectTransports) {
        const adapted = toLegacyTargetTransport(effectTransport, layerContext);
        transportMap.set(adapted, effectTransport);
        adaptedTransports.push(adapted);
      }

      const pool = options.pool
        ?? (options.connectTarget === undefined
          ? yield* makeConnectionPool({
            setupTimeout: options.setupTimeout ?? "5 seconds",
            registerTimeout: options.registerTimeout ?? options.identifyTimeout ?? "2500 millis",
            idleGrace: options.idleGrace ?? "30 seconds",
          })
          : undefined);

      const listAvailableTargets = (
        transport: TargetTransport,
      ): Effect.Effect<ReadonlyArray<TransportTarget>, EffectConnectorError> => {
        const effectTransport = transportMap.get(transport);
        if (effectTransport !== undefined) {
          return Effect.scoped(effectTransport.listAvailableTargets).pipe(
            Effect.mapError(cause =>
              EffectConnectorError.make({
                reason: "DiscoveryFailed",
                transportId: effectTransport.id,
                message: `TargetTransport discovery failed: ${cause.message}`,
                cause,
              })
            ),
          );
        }
        return Effect.tryPromise({
          try: signal => transport.listAvailableTargets({ signal }),
          catch: cause =>
            EffectConnectorError.make({
              reason: "DiscoveryFailed",
              transportId: transport.id,
              message: `TargetTransport discovery failed: ${formatErrorMessage(cause)}`,
              cause,
            }),
        });
      };

      const service = yield* makeEffectConnector(adaptedTransports, {
        ...options,
        ...(pool === undefined ? {} : { pool }),
        listAvailableTargets: options.listAvailableTargets ?? listAvailableTargets,
      });

      if (options.closeTransportsOnRelease === true) {
        yield* Effect.addFinalizer(() =>
          Effect.forEach(
            effectTransports,
            effectTransport => effectTransport.close.pipe(Effect.ignoreCause),
            { concurrency: "unbounded", discard: true },
          )
        );
      }

      return service;
    }),
  );
}
