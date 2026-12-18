// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import {
  Cause,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import { ReadableStream, type ReadableStreamDefaultReader, type WritableStreamDefaultWriter } from "node:stream/web";
import { ClientId, type ClientTarget } from "../client-id.ts";
import { HDTTransport } from "../transport/hdt.ts";
import type { Connection as LegacyConnection, Transport } from "../transport/transport.ts";
import { type AppInfo, isInitializeResponse, type Response } from "../types.ts";
import {
  ConnectionTransportError,
  connectMessages,
  type MessageConnection,
  ProtocolConnection,
  shareConnectionLockKey,
  useSharedRequestIdSequence,
} from "./connection.ts";

export type ConnectionPoolErrorReason =
  | "Closed"
  | "SetupTimeout"
  | "RegisterTimeout"
  | "ConnectFailed"
  | "Disposed"
  | "DisposalFailed";

export class ConnectionPoolError extends Schema.TaggedError<ConnectionPoolError, { readonly brand: unique symbol }>()(
  "ConnectionPoolError",
  {
    key: Schema.String,
    reason: Schema.Literals([
      "Closed",
      "SetupTimeout",
      "RegisterTimeout",
      "ConnectFailed",
      "Disposed",
      "DisposalFailed",
    ]),
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

export interface ConnectionPoolOptions {
  readonly setupTimeout?: Duration.Input;
  readonly registerTimeout?: Duration.Input;
  readonly idleGrace?: Duration.Input;
}

export interface ConnectionPoolTarget {
  readonly transport: Transport;
  readonly deviceId: string;
  readonly port: ClientTarget;
  readonly requireRegister?: boolean;
}

export interface PooledConnectionSubscriber {
  readonly id: number;
  send(message: unknown): void;
  close(cause?: unknown): void;
}

export interface ConnectionPoolEntrySnapshot {
  readonly key: string;
  readonly transport: Transport;
  readonly deviceId: string;
  readonly port: ClientTarget;
  readonly appInfo: AppInfo | null;
  readonly isPersistent: boolean;
}

export interface PooledConnection {
  readonly key: string;
  readonly transport: Transport;
  readonly deviceId: string;
  readonly port: ClientTarget;
  readonly appInfo: AppInfo | null;
  readonly isPersistent: boolean;
  readonly isDisposed: boolean;
  readonly subscriberCount: number;
  readonly connection: ProtocolConnection["Service"];
  readonly send: (message: unknown) => Effect.Effect<void, ConnectionPoolError>;
  readonly addSubscriber: (subscriber: PooledConnectionSubscriber) => void;
  readonly removeSubscriber: (id: number) => void;
  readonly dispose: Effect.Effect<void>;
}

export interface ConnectionPoolService {
  readonly acquire: (target: ConnectionPoolTarget) => Effect.Effect<PooledConnection, ConnectionPoolError>;
  readonly lease: (
    target: ConnectionPoolTarget,
  ) => Effect.Effect<PooledConnection, ConnectionPoolError, Scope.Scope>;
  readonly use: <A, E, R>(
    target: ConnectionPoolTarget,
    program: Effect.Effect<A, E, R | ProtocolConnection>,
  ) => Effect.Effect<A, E | ConnectionPoolError, Exclude<Exclude<R, ProtocolConnection>, Scope.Scope>>;
  readonly findActive: (key: string) => PooledConnection | undefined;
  readonly activeConnections: () => ReadonlyArray<ConnectionPoolEntrySnapshot>;
  readonly entriesSnapshot: () => ReadonlyArray<ConnectionPoolEntrySnapshot>;
}

export class ConnectionPool extends Context.Service<ConnectionPool, ConnectionPoolService>()(
  "@lynx-js/devtool-connector/effect/connection-pool/ConnectionPool",
) {
  static readonly layer = (
    options?: ConnectionPoolOptions,
  ): Layer.Layer<ConnectionPool> => Layer.effect(ConnectionPool, makeConnectionPool(options));
}

const DEFAULT_SETUP_TIMEOUT: Duration.Input = "5 seconds";
const DEFAULT_REGISTER_TIMEOUT: Duration.Input = "2500 millis";
const DEFAULT_IDLE_GRACE: Duration.Input = "30 seconds";
const isConnectionPoolError = Schema.is(ConnectionPoolError);

function unwrapConnectError(err: unknown): unknown {
  return isConnectionPoolError(err) && err.reason === "ConnectFailed" && err.cause !== undefined
    ? err.cause
    : err;
}
export { unwrapConnectError };

interface KeySlot {
  readonly dialLock: Semaphore.Semaphore;
  inFlight: Deferred.Deferred<PooledConnectionImpl, ConnectionPoolError> | undefined;
  connecting: PooledConnectionImpl | undefined;
  active: PooledConnectionImpl | undefined;
  retiring: Promise<void> | undefined;
  pendingRawConnect: Promise<LegacyConnection<unknown, unknown>> | undefined;
  poisoned: ConnectionPoolError | undefined;
}

class PooledConnectionImpl implements PooledConnection {
  readonly key: string;
  readonly transport: Transport;
  readonly deviceId: string;
  readonly port: ClientTarget;
  readonly isPersistent: boolean;
  readonly uncorrelatedLock: Semaphore.Semaphore = Semaphore.makeUnsafe(1);
  readonly registeredDeferred: Deferred.Deferred<AppInfo, ConnectionPoolError>;
  registerInFlight: Deferred.Deferred<AppInfo, ConnectionPoolError> | undefined = undefined;

  #appInfo: AppInfo | null = null;
  #disposed = false;
  #subscribers = new Map<number, PooledConnectionSubscriber>();
  #writer: WritableStreamDefaultWriter<unknown> | null = null;
  #rawReader: ReadableStreamDefaultReader<unknown> | null = null;
  #legacyConn: LegacyConnection<unknown, unknown>;
  #connectionScope: Scope.Closeable;
  #effectConnection: ProtocolConnection["Service"];
  #inboundController: ReadableStreamDefaultController<unknown>;
  #disposePromise: Promise<void> | null = null;
  #readLoopPromise: Promise<void> | null = null;
  #registered = false;
  #onIdleSchedule: (entry: PooledConnectionImpl) => void;
  #onIdleCancel: (entry: PooledConnectionImpl) => void;
  #onRetiring: (entry: PooledConnectionImpl, disposePromise: Promise<void>) => void;

  constructor(params: {
    readonly key: string;
    readonly transport: Transport;
    readonly deviceId: string;
    readonly port: ClientTarget;
    readonly legacyConn: LegacyConnection<unknown, unknown>;
    readonly writer: WritableStreamDefaultWriter<unknown>;
    readonly connectionScope: Scope.Closeable;
    readonly effectConnection: ProtocolConnection["Service"];
    readonly inboundController: ReadableStreamDefaultController<unknown>;
    readonly registeredDeferred: Deferred.Deferred<AppInfo, ConnectionPoolError>;
    readonly onIdleSchedule: (entry: PooledConnectionImpl) => void;
    readonly onIdleCancel: (entry: PooledConnectionImpl) => void;
    readonly onRetiring: (entry: PooledConnectionImpl, disposePromise: Promise<void>) => void;
  }) {
    this.key = params.key;
    this.transport = params.transport;
    this.deviceId = params.deviceId;
    this.port = params.port;
    this.isPersistent = params.transport.persistent === true;
    this.#legacyConn = params.legacyConn;
    this.#writer = params.writer;
    this.#connectionScope = params.connectionScope;
    this.#effectConnection = params.effectConnection;
    this.#inboundController = params.inboundController;
    this.registeredDeferred = params.registeredDeferred;
    this.#onIdleSchedule = params.onIdleSchedule;
    this.#onIdleCancel = params.onIdleCancel;
    this.#onRetiring = params.onRetiring;
  }

  get appInfo(): AppInfo | null {
    return this.#appInfo;
  }

  get isDisposed(): boolean {
    return this.#disposed;
  }

  get subscriberCount(): number {
    return this.#subscribers.size;
  }

  get connection(): ProtocolConnection["Service"] {
    return this.#effectConnection;
  }

  setAppInfo(info: AppInfo): void {
    this.#appInfo = info;
  }

  markRegistered(): void {
    this.#registered = true;
  }

  get isRegistered(): boolean {
    return this.#registered;
  }

  setReadLoop(reader: ReadableStreamDefaultReader<unknown>, promise: Promise<void>): void {
    this.#rawReader = reader;
    this.#readLoopPromise = promise;
  }

  broadcast(message: unknown): void {
    try {
      this.#inboundController.enqueue(message);
    } catch {
      // Stream already closed.
    }
    for (const [, subscriber] of this.#subscribers) {
      try {
        subscriber.send(message);
      } catch {
        // Ignore subscriber send failures so other subscribers still receive frames.
      }
    }
  }

  addSubscriber = (subscriber: PooledConnectionSubscriber): void => {
    if (this.#disposed) {
      throw ConnectionPoolError.make({
        key: this.key,
        reason: "Disposed",
        message: `Device connection ${this.key} is no longer active`,
      });
    }
    this.#subscribers.set(subscriber.id, subscriber);
    this.#onIdleCancel(this);
  };

  removeSubscriber = (id: number): void => {
    this.#subscribers.delete(id);
    if (this.#subscribers.size === 0 && !this.#disposed && !this.isPersistent) {
      this.#onIdleSchedule(this);
    }
  };

  async writeRaw(message: unknown): Promise<void> {
    if (this.#disposed || !this.#writer) {
      throw ConnectionPoolError.make({
        key: this.key,
        reason: "Disposed",
        message: `Device connection ${this.key} is no longer active`,
      });
    }
    try {
      await this.#writer.write(message);
    } catch (err) {
      void this.terminateFromRemote(err, false).catch(() => {});
      throw err;
    }
  }

  send = (message: unknown): Effect.Effect<void, ConnectionPoolError> =>
    Effect.tryPromise({
      try: () => this.writeRaw(message),
      catch: cause =>
        isConnectionPoolError(cause)
          ? cause
          : ConnectionPoolError.make({
            key: this.key,
            reason: "ConnectFailed",
            message: `Failed to send message on device connection ${this.key}: ${formatErrorMessage(cause)}`,
            cause,
          }),
    });

  terminateFromRemote(cause?: unknown, readLoopEnded = true): Promise<void> {
    if (this.#disposed) {
      return this.#disposePromise ?? Promise.resolve();
    }
    this.#disposed = true;
    this.#onIdleCancel(this);
    const disposePromise = this.#startDisposal(!readLoopEnded);
    this.#onRetiring(this, disposePromise);
    this.#closeInbound(cause);
    this.#closeSubscribers(cause);
    return disposePromise;
  }

  disposeRaw(): Promise<void> {
    if (!this.#disposed) {
      this.#disposed = true;
      this.#onIdleCancel(this);
      const disposePromise = this.#startDisposal(true);
      this.#onRetiring(this, disposePromise);
      this.#closeInbound();
      this.#closeSubscribers();
      return disposePromise;
    }
    return this.#startDisposal(true);
  }

  readonly dispose: Effect.Effect<void> = Effect.suspend(() =>
    Effect.promise(() =>
      this.disposeRaw().catch(() => {
        // Swallow disposal errors for explicit dispose calls.
      })
    )
  );

  #closeInbound(cause?: unknown): void {
    try {
      if (cause !== undefined) {
        this.#inboundController.error(cause);
      } else {
        this.#inboundController.close();
      }
    } catch {
      // Already closed.
    }
  }

  #closeSubscribers(cause?: unknown): void {
    for (const [, subscriber] of this.#subscribers) {
      try {
        subscriber.close(cause);
      } catch {
        // Ignore subscriber close errors.
      }
    }
    this.#subscribers.clear();
  }

  #startDisposal(awaitReadLoop: boolean): Promise<void> {
    if (!this.#disposePromise) {
      this.#disposePromise = this.#runDisposal(awaitReadLoop);
    }
    return this.#disposePromise;
  }

  async #runDisposal(awaitReadLoop: boolean): Promise<void> {
    let disposeError: unknown;
    let disposeFailed = false;

    try {
      this.#writer?.releaseLock();
    } catch {
      // Writer may already be released or errored.
    }
    this.#writer = null;

    const reader = this.#rawReader;
    this.#rawReader = null;
    if (reader) {
      try {
        await reader.cancel();
      } catch {
        // Ignore reader cancel errors.
      }
      try {
        reader.releaseLock();
      } catch {
        // Reader may already be released.
      }
    }

    try {
      await this.#legacyConn[Symbol.asyncDispose]();
    } catch (err) {
      disposeFailed = true;
      disposeError = err;
    }

    try {
      await Effect.runPromise(Scope.close(this.#connectionScope, Exit.void));
    } catch {
      // Ignore scope close errors.
    }

    if (awaitReadLoop && !disposeFailed && this.#readLoopPromise) {
      await this.#readLoopPromise;
    }

    if (disposeFailed) {
      throw disposeError;
    }
  }
}

export const makeConnectionPool = (
  options?: ConnectionPoolOptions,
): Effect.Effect<ConnectionPoolService, never, Scope.Scope> =>
  Effect.gen(function*() {
    const poolScope = yield* Scope.Scope;
    const setupTimeout = Duration.fromInputUnsafe(options?.setupTimeout ?? DEFAULT_SETUP_TIMEOUT);
    const registerTimeout = Duration.fromInputUnsafe(options?.registerTimeout ?? DEFAULT_REGISTER_TIMEOUT);
    const idleGrace = Duration.fromInputUnsafe(options?.idleGrace ?? DEFAULT_IDLE_GRACE);

    let poolClosed = false;
    let nextLeaseSubId = -1;
    const slots = new Map<string, KeySlot>();
    const idleTimers = new Map<PooledConnectionImpl, Fiber.Fiber<void, never>>();
    const pendingDisposals = new Set<Promise<void>>();

    const poolContext = yield* Effect.context<never>();
    const runForkInPool = Effect.runForkWith(poolContext);

    const trackDisposal = (promise: Promise<void>): Promise<void> => {
      const tracked = promise.catch(() => {}).finally(() => {
        pendingDisposals.delete(tracked);
      });
      pendingDisposals.add(tracked);
      return promise;
    };

    const cancelIdleEffect = (entry: PooledConnectionImpl): Effect.Effect<void> =>
      Effect.suspend(() => {
        const fiber = idleTimers.get(entry);
        if (!fiber) return Effect.void;
        idleTimers.delete(entry);
        return Fiber.interrupt(fiber);
      });

    const scheduleIdleEffect = (entry: PooledConnectionImpl): Effect.Effect<void> =>
      Effect.gen(function*() {
        yield* cancelIdleEffect(entry);
        if (poolClosed || entry.isDisposed || entry.isPersistent || entry.subscriberCount > 0) {
          return;
        }
        const timerFiber = yield* Effect.sleep(idleGrace).pipe(
          Effect.andThen(
            Effect.suspend(() => {
              idleTimers.delete(entry);
              if (poolClosed || entry.isDisposed || entry.isPersistent || entry.subscriberCount > 0) {
                return Effect.void;
              }
              const disposePromise = entry.disposeRaw();
              return Effect.promise(() => disposePromise.catch(() => {}));
            }),
          ),
          Effect.forkIn(poolScope),
        );
        idleTimers.set(entry, timerFiber);
      });

    const enqueueIdleCancel = (entry: PooledConnectionImpl): void => {
      const fiber = idleTimers.get(entry);
      if (!fiber) return;
      idleTimers.delete(entry);
      runForkInPool(Fiber.interrupt(fiber));
    };

    const enqueueIdleSchedule = (entry: PooledConnectionImpl): void => {
      enqueueIdleCancel(entry);
      if (poolClosed || entry.isDisposed || entry.isPersistent || entry.subscriberCount > 0) {
        return;
      }
      runForkInPool(scheduleIdleEffect(entry));
    };

    // Pool shutdown finalizer: mark closed immediately, interrupt idle timers,
    // and await all active & retiring disposals.
    yield* Scope.addFinalizer(
      poolScope,
      Effect.gen(function*() {
        poolClosed = true;

        for (const [, fiber] of idleTimers) {
          yield* Fiber.interrupt(fiber);
        }
        idleTimers.clear();

        const disposals: Promise<void>[] = [];
        for (const [, slot] of slots) {
          if (slot.connecting && !slot.connecting.isDisposed) {
            disposals.push(slot.connecting.disposeRaw().catch(() => {}));
          }
          if (slot.active && !slot.active.isDisposed) {
            disposals.push(slot.active.disposeRaw().catch(() => {}));
          }
          if (slot.retiring) {
            disposals.push(slot.retiring.catch(() => {}));
          }
        }
        for (const pending of pendingDisposals) {
          disposals.push(pending);
        }
        yield* Effect.all(
          disposals.map(promise => Effect.promise(() => promise)),
          { concurrency: "unbounded", mode: "result" },
        );
      }),
    );

    const getOrCreateSlot = (key: string): KeySlot => {
      let slot = slots.get(key);
      if (!slot) {
        slot = {
          dialLock: Semaphore.makeUnsafe(1),
          inFlight: undefined,
          connecting: undefined,
          active: undefined,
          retiring: undefined,
          pendingRawConnect: undefined,
          poisoned: undefined,
        };
        slots.set(key, slot);
      }
      return slot;
    };

    const dialGeneration = (
      key: string,
      target: ConnectionPoolTarget,
      slot: KeySlot,
    ): Effect.Effect<PooledConnectionImpl, ConnectionPoolError> =>
      Effect.gen(function*() {
        // 1. Wait for any retiring generation disposal to finish before reconnecting.
        if (slot.retiring) {
          const retiring = slot.retiring;
          yield* Effect.promise(() => retiring.catch(() => {}));
          if (slot.retiring === retiring) {
            slot.retiring = undefined;
          }
        }
        if (slot.active && (slot.active.isDisposed || (yield* slot.active.connection.isClosed))) {
          const old = slot.active;
          yield* Effect.promise(() => old.disposeRaw().catch(() => {}));
          if (slot.active === old) {
            slot.active = undefined;
          }
        }

        if (slot.poisoned) {
          return yield* slot.poisoned;
        }
        if (poolClosed) {
          return yield* ConnectionPoolError.make({
            key,
            reason: "Closed",
            message: `Connection pool closed while acquiring device connection ${key}`,
          });
        }

        const requireRegister = target.requireRegister ?? !(target.transport instanceof HDTTransport);
        const setupMs = Math.round(Duration.toMillis(setupTimeout));
        const registerMs = Math.round(Duration.toMillis(registerTimeout));

        let rawConn: LegacyConnection<unknown, unknown> | undefined;
        let entry: PooledConnectionImpl | undefined;
        let connectPromise: Promise<LegacyConnection<unknown, unknown>> | undefined;
        let preRegisterDisposePromise: Promise<void> | undefined;

        const disposePreRegisterOnce = (): Promise<void> => {
          if (!entry && !rawConn) {
            if (connectPromise && slot.pendingRawConnect === connectPromise) {
              slot.pendingRawConnect = undefined;
            }
            return Promise.resolve();
          }
          preRegisterDisposePromise ??= (async () => {
            if (entry) {
              await entry.disposeRaw();
            } else if (rawConn) {
              await rawConn[Symbol.asyncDispose]();
            }
          })().catch((disposeErr: unknown) => {
            slot.poisoned ??= ConnectionPoolError.make({
              key,
              reason: "DisposalFailed",
              message: `Failed to dispose device connection ${key} after pre-Register failure: ${
                formatErrorMessage(disposeErr)
              }`,
              cause: disposeErr,
            });
          });
          slot.retiring = preRegisterDisposePromise;
          trackDisposal(preRegisterDisposePromise);
          return preRegisterDisposePromise;
        };

        const cleanupFailedPreRegister = (err: ConnectionPoolError): Effect.Effect<never, ConnectionPoolError> =>
          Effect.gen(function*() {
            const trackedDispose = disposePreRegisterOnce();

            // Wait for disposal if pool is closing so Scope.close observes completion.
            if (poolClosed) {
              yield* Effect.promise(() => trackedDispose);
            }

            return yield* err;
          });

        const registeredDeferred = yield* Deferred.make<AppInfo, ConnectionPoolError>();

        // 2. Dial transport, start reader, and send Initialize within setupTimeout.
        const setupEffect = Effect.gen(function*() {
          const conn = yield* Effect.tryPromise({
            try: async signal => {
              const reuseExisting = slot.pendingRawConnect !== undefined;
              const promise = reuseExisting
                ? slot.pendingRawConnect!
                : target.transport.connect({
                  deviceId: target.deviceId,
                  port: target.port,
                  signal,
                });
              connectPromise = promise;
              let claimed = true;

              const onAbort = () => {
                claimed = false;
                if (slot.pendingRawConnect === promise) {
                  slot.pendingRawConnect = undefined;
                }
              };
              if (signal.aborted) {
                onAbort();
              } else {
                signal.addEventListener("abort", onAbort, { once: true });
              }

              if (!reuseExisting) {
                slot.pendingRawConnect = promise;
                // Dispose late non-cooperative resolves once if no active dial claims them.
                // Do not track the unresolved connect() promise in pendingDisposals so pool
                // shutdown never hangs when a transport ignores AbortSignal.
                void promise.then(
                  resolved => {
                    if (slot.pendingRawConnect === promise) {
                      slot.pendingRawConnect = undefined;
                    }
                    if (!claimed || poolClosed) {
                      const disposeLate = Promise.resolve(resolved[Symbol.asyncDispose]()).catch(
                        (disposeErr: unknown) => {
                          slot.poisoned ??= ConnectionPoolError.make({
                            key,
                            reason: "DisposalFailed",
                            message: `Failed to dispose late device connection ${key}: ${
                              formatErrorMessage(disposeErr)
                            }`,
                            cause: disposeErr,
                          });
                        },
                      );
                      slot.retiring = disposeLate;
                      trackDisposal(disposeLate);
                    }
                  },
                  () => {
                    if (slot.pendingRawConnect === promise) {
                      slot.pendingRawConnect = undefined;
                    }
                  },
                );
              }

              try {
                const resolved = await promise;
                if (poolClosed || signal.aborted) {
                  throw ConnectionPoolError.make({
                    key,
                    reason: "Closed",
                    message: `Connection pool closed while acquiring device connection ${key}`,
                  });
                }
                rawConn = resolved;
                return resolved;
              } finally {
                signal.removeEventListener("abort", onAbort);
              }
            },
            catch: cause =>
              isConnectionPoolError(cause)
                ? cause
                : ConnectionPoolError.make({
                  key,
                  reason: "ConnectFailed",
                  message: `Failed to connect to device connection ${key}: ${formatErrorMessage(cause)}`,
                  cause,
                }),
          });

          if (poolClosed) {
            return yield* ConnectionPoolError.make({
              key,
              reason: "Closed",
              message: `Connection pool closed before Initialize for ${key}`,
            });
          }

          const connectionScope = yield* Scope.fork(poolScope);
          let inboundController!: ReadableStreamDefaultController<unknown>;
          const inboundStream = new ReadableStream<unknown>({
            start(c) {
              inboundController = c;
            },
          });

          const writer = yield* Effect.try({
            try: () => conn.writable.getWriter(),
            catch: cause =>
              ConnectionPoolError.make({
                key,
                reason: "ConnectFailed",
                message: `Failed to acquire writer for device connection ${key}: ${formatErrorMessage(cause)}`,
                cause,
              }),
          });

          const msgConn: MessageConnection<ConnectionTransportError> = {
            readable: Stream.fromReadableStream({
              evaluate: () => inboundStream as unknown as globalThis.ReadableStream<unknown>,
              onError: cause =>
                ConnectionTransportError.make({
                  operation: "read",
                  message: formatErrorMessage(cause),
                  cause,
                }),
            }),
            write: (message: unknown) =>
              Effect.tryPromise({
                try: () => entry!.writeRaw(message),
                catch: cause =>
                  ConnectionTransportError.make({
                    operation: "write",
                    message: formatErrorMessage(cause),
                    cause,
                  }),
              }),
            close: Effect.void,
          };

          const baseEffectConn = yield* connectMessages(Effect.succeed(msgConn), {
            terminateOnWriteInterrupt: false,
            onClosed: Effect.suspend(() => (entry && !entry.isDisposed ? entry.dispose : Effect.void)),
          }).pipe(
            Effect.provideService(Scope.Scope, connectionScope),
          );

          const wrappedRequest: ProtocolConnection["Service"]["request"] = (message, select, requestOptions) => {
            const req = baseEffectConn.request(message, select, requestOptions);
            if (requestOptions?.closeOnInterruptAfterSend !== undefined) {
              return entry!.uncorrelatedLock.withPermit(req);
            }
            return req;
          };

          const protocolConn: ProtocolConnection["Service"] = {
            ...baseEffectConn,
            request: wrappedRequest,
            protocolClientId: target.port,
          };

          const created = new PooledConnectionImpl({
            key,
            transport: target.transport,
            deviceId: target.deviceId,
            port: target.port,
            legacyConn: conn,
            writer,
            connectionScope,
            effectConnection: protocolConn,
            inboundController,
            registeredDeferred,
            onIdleSchedule: enqueueIdleSchedule,
            onIdleCancel: enqueueIdleCancel,
            onRetiring: (disposedEntry, disposePromise) => {
              const monitored = disposePromise.catch((disposeErr: unknown) => {
                slot.poisoned ??= ConnectionPoolError.make({
                  key,
                  reason: "DisposalFailed",
                  message: `Failed to dispose device connection ${key}: ${formatErrorMessage(disposeErr)}`,
                  cause: disposeErr,
                });
              });
              trackDisposal(monitored);
              slot.retiring = monitored;
              if (slot.connecting === disposedEntry) {
                slot.connecting = undefined;
              }
              if (slot.active === disposedEntry) {
                slot.active = undefined;
              }
            },
          });
          useSharedRequestIdSequence(wrappedRequest);
          shareConnectionLockKey(wrappedRequest, created);

          const rawReader = yield* Effect.try({
            try: () => conn.readable.getReader(),
            catch: cause =>
              ConnectionPoolError.make({
                key,
                reason: "ConnectFailed",
                message: `Failed to acquire reader for device connection ${key}: ${formatErrorMessage(cause)}`,
                cause,
              }),
          });

          entry = created;
          slot.connecting = created;

          // Start read loop BEFORE sending Initialize so zero-buffer TransformStreams
          // and synchronous Register replies never deadlock on backpressure.
          const readLoopPromise = (async () => {
            let readError: unknown;
            try {
              while (true) {
                const { done, value: message } = await rawReader.read();
                if (done) break;
                if (created.appInfo === null) {
                  const response = message as Response;
                  if (isInitializeResponse(response)) {
                    created.setAppInfo(response.data.info);
                    created.markRegistered();
                    Deferred.doneUnsafe(registeredDeferred, Exit.succeed(response.data.info));
                    continue;
                  }
                }

                if (isClientListMessage(message)) {
                  continue;
                }

                created.broadcast(message);
              }
            } catch (err) {
              readError = err;
            } finally {
              try {
                rawReader.releaseLock();
              } catch {
                // Already released during disposal.
              }
            }

            if (!created.isDisposed) {
              const closeErr = ConnectionPoolError.make({
                key,
                reason: "Disposed",
                message: created.appInfo === null
                  ? `Device connection ${key} closed before Register`
                  : `Device connection ${key} closed by remote`,
                ...(readError === undefined ? {} : { cause: readError }),
              });
              Deferred.doneUnsafe(registeredDeferred, Exit.fail(closeErr));
              void created.terminateFromRemote(readError).catch(() => {});
            }
          })();
          created.setReadLoop(rawReader, readLoopPromise);

          // Send Initialize handshake.
          yield* created.send({ event: "Initialize", data: target.port });
          return created;
        }).pipe(
          Effect.timeoutOrElse({
            duration: setupTimeout,
            orElse: () =>
              Effect.fail(
                ConnectionPoolError.make({
                  key,
                  reason: "SetupTimeout",
                  message: `Timed out setting up device connection ${key} after ${setupMs}ms`,
                }),
              ),
          }),
        );

        const setupResult = yield* Effect.result(setupEffect);
        if (setupResult._tag === "Failure") {
          return yield* cleanupFailedPreRegister(setupResult.failure);
        }

        const created = setupResult.success;

        // 4. Await Register frame if required.
        if (requireRegister) {
          const registerResult = yield* Effect.result(
            Deferred.await(registeredDeferred).pipe(
              Effect.timeoutOrElse({
                duration: registerTimeout,
                orElse: () =>
                  Effect.fail(
                    ConnectionPoolError.make({
                      key,
                      reason: "RegisterTimeout",
                      message: `Timed out waiting for Register from device connection ${key} after ${registerMs}ms`,
                    }),
                  ),
              }),
            ),
          );

          if (registerResult._tag === "Failure") {
            return yield* cleanupFailedPreRegister(registerResult.failure);
          }

          if (created.isDisposed) {
            return yield* cleanupFailedPreRegister(
              ConnectionPoolError.make({
                key,
                reason: "Disposed",
                message: `Device connection ${key} closed immediately after Register`,
              }),
            );
          }
        }

        if (poolClosed) {
          return yield* cleanupFailedPreRegister(
            ConnectionPoolError.make({
              key,
              reason: "Closed",
              message: `Connection pool closed while acquiring device connection ${key}`,
            }),
          );
        }

        if (target.transport instanceof HDTTransport) {
          created.markRegistered();
        }
        if (slot.connecting === created) {
          slot.connecting = undefined;
        }
        slot.active = created;

        if (created.subscriberCount === 0 && !created.isPersistent) {
          yield* scheduleIdleEffect(created);
        }

        return created;
      });

    const ensureRegistered = (
      entry: PooledConnectionImpl,
    ): Effect.Effect<PooledConnectionImpl, ConnectionPoolError> =>
      Effect.gen(function*() {
        if (entry.isRegistered) {
          return entry;
        }
        if (poolClosed) {
          return yield* ConnectionPoolError.make({
            key: entry.key,
            reason: "Closed",
            message: `Connection pool closed while registering device connection ${entry.key}`,
          });
        }
        if (entry.isDisposed) {
          return yield* ConnectionPoolError.make({
            key: entry.key,
            reason: "Disposed",
            message: `Device connection ${entry.key} is no longer active`,
          });
        }

        let regDeferred = entry.registerInFlight;
        if (!regDeferred) {
          const createdDeferred = yield* Deferred.make<AppInfo, ConnectionPoolError>();
          entry.registerInFlight = createdDeferred;
          regDeferred = createdDeferred;

          const registerMs = Math.round(Duration.toMillis(registerTimeout));
          const upgradeFiber = Effect.gen(function*() {
            yield* entry.send({ event: "Initialize", data: entry.port });
            const info = yield* Deferred.await(entry.registeredDeferred).pipe(
              Effect.timeoutOrElse({
                duration: registerTimeout,
                orElse: () =>
                  Effect.fail(
                    ConnectionPoolError.make({
                      key: entry.key,
                      reason: "RegisterTimeout",
                      message:
                        `Timed out waiting for Register from device connection ${entry.key} after ${registerMs}ms`,
                    }),
                  ),
              }),
            );
            if (entry.isDisposed) {
              return yield* ConnectionPoolError.make({
                key: entry.key,
                reason: "Disposed",
                message: `Device connection ${entry.key} closed immediately after Register`,
              });
            }
            if (poolClosed) {
              return yield* ConnectionPoolError.make({
                key: entry.key,
                reason: "Closed",
                message: `Connection pool closed while registering device connection ${entry.key}`,
              });
            }
            entry.setAppInfo(info);
            entry.markRegistered();
            return info;
          }).pipe(
            Effect.onExit(exit =>
              Effect.gen(function*() {
                if (entry.registerInFlight === createdDeferred) {
                  entry.registerInFlight = undefined;
                }
                if (Exit.isFailure(exit)) {
                  const disposePromise = entry.disposeRaw().catch(() => {});
                  if (poolClosed) {
                    yield* Effect.promise(() => disposePromise);
                  }
                  if (Cause.hasInterruptsOnly(exit.cause)) {
                    Deferred.doneUnsafe(
                      createdDeferred,
                      Exit.fail(
                        ConnectionPoolError.make({
                          key: entry.key,
                          reason: "Closed",
                          message: `Connection pool closed while registering device connection ${entry.key}`,
                        }),
                      ),
                    );
                  } else {
                    Deferred.doneUnsafe(createdDeferred, exit);
                  }
                } else {
                  Deferred.doneUnsafe(createdDeferred, exit);
                }
              })
            ),
            Effect.ignore,
          );
          yield* Effect.forkIn(upgradeFiber, poolScope);
        }

        yield* Deferred.await(regDeferred);
        return entry;
      });

    const acquire = (
      target: ConnectionPoolTarget,
    ): Effect.Effect<PooledConnection, ConnectionPoolError> =>
      Effect.gen(function*() {
        const key = ClientId.serialize(target.transport.id, target.deviceId, target.port);
        const requireRegister = target.requireRegister ?? !(target.transport instanceof HDTTransport);
        if (poolClosed) {
          return yield* ConnectionPoolError.make({
            key,
            reason: "Closed",
            message: `Connection pool closed while acquiring device connection ${key}`,
          });
        }

        const slot = getOrCreateSlot(key);
        if (slot.poisoned) {
          return yield* slot.poisoned;
        }
        if (slot.active && !slot.active.isDisposed && !(yield* slot.active.connection.isClosed)) {
          return requireRegister && !slot.active.isRegistered
            ? yield* ensureRegistered(slot.active)
            : slot.active;
        }
        if (slot.inFlight) {
          const joined = yield* Deferred.await(slot.inFlight);
          return requireRegister && !joined.isRegistered
            ? yield* ensureRegistered(joined)
            : joined;
        }

        const deferredOrExisting = yield* slot.dialLock.withPermit(
          Effect.gen(function*() {
            if (poolClosed) {
              return yield* ConnectionPoolError.make({
                key,
                reason: "Closed",
                message: `Connection pool closed while acquiring device connection ${key}`,
              });
            }
            if (slot.poisoned) {
              return yield* slot.poisoned;
            }
            if (slot.active) {
              if (!slot.active.isDisposed && !(yield* slot.active.connection.isClosed)) {
                return { _tag: "Active" as const, entry: slot.active };
              }
              if (!slot.active.isDisposed) {
                yield* slot.active.dispose;
              }
            }
            if (slot.inFlight) {
              return { _tag: "Wait" as const, deferred: slot.inFlight };
            }

            const deferred = yield* Deferred.make<PooledConnectionImpl, ConnectionPoolError>();
            slot.inFlight = deferred;

            const dialFiber = dialGeneration(key, target, slot).pipe(
              Effect.onInterrupt(() =>
                Effect.suspend(() => {
                  const connecting = slot.connecting;
                  if (!connecting) return Effect.void;
                  const disposePromise = connecting.disposeRaw();
                  return Effect.promise(() => disposePromise.catch(() => {}));
                })
              ),
              Effect.onExit(exit =>
                Effect.sync(() => {
                  if (slot.inFlight === deferred) {
                    slot.inFlight = undefined;
                  }
                  if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)) {
                    Deferred.doneUnsafe(
                      deferred,
                      Exit.fail(
                        ConnectionPoolError.make({
                          key,
                          reason: "Closed",
                          message: `Connection pool closed while acquiring device connection ${key}`,
                        }),
                      ),
                    );
                  } else {
                    Deferred.doneUnsafe(deferred, exit);
                  }
                })
              ),
              Effect.ignore,
            );
            yield* Effect.forkIn(dialFiber, poolScope);

            return { _tag: "Wait" as const, deferred };
          }),
        );

        const resolved = deferredOrExisting._tag === "Active"
          ? deferredOrExisting.entry
          : yield* Deferred.await(deferredOrExisting.deferred);
        return requireRegister && !resolved.isRegistered
          ? yield* ensureRegistered(resolved)
          : resolved;
      });

    const lease = (
      target: ConnectionPoolTarget,
    ): Effect.Effect<PooledConnection, ConnectionPoolError, Scope.Scope> =>
      Effect.gen(function*() {
        const callerScope = yield* Scope.Scope;
        const subId = nextLeaseSubId--;
        return yield* Effect.uninterruptibleMask(restore =>
          Effect.gen(function*() {
            let entry = (yield* restore(acquire(target))) as PooledConnectionImpl;
            while (entry.isDisposed || (yield* entry.connection.isClosed)) {
              if (!entry.isDisposed) {
                yield* entry.dispose;
              }
              entry = (yield* restore(acquire(target))) as PooledConnectionImpl;
            }
            entry.addSubscriber({
              id: subId,
              send() {},
              close() {},
            });
            yield* Scope.addFinalizer(
              callerScope,
              Effect.sync(() => {
                entry.removeSubscriber(subId);
              }),
            );
            return entry;
          })
        );
      });

    const use = <A, E, R>(
      target: ConnectionPoolTarget,
      program: Effect.Effect<A, E, R | ProtocolConnection>,
    ): Effect.Effect<A, E | ConnectionPoolError, Exclude<Exclude<R, ProtocolConnection>, Scope.Scope>> =>
      Effect.scoped(
        Effect.gen(function*() {
          const pooled = yield* lease(target);
          return yield* Effect.provideService(program, ProtocolConnection, pooled.connection);
        }),
      );

    const activeConnections = (): ReadonlyArray<ConnectionPoolEntrySnapshot> => {
      const result: ConnectionPoolEntrySnapshot[] = [];
      for (const [, slot] of slots) {
        const entry = slot.active;
        if (entry && !entry.isDisposed) {
          result.push({
            key: entry.key,
            transport: entry.transport,
            deviceId: entry.deviceId,
            port: entry.port,
            appInfo: entry.appInfo,
            isPersistent: entry.isPersistent,
          });
        }
      }
      return result;
    };

    const findActive = (key: string): PooledConnection | undefined => {
      const active = slots.get(key)?.active;
      return active && !active.isDisposed ? active : undefined;
    };

    return ConnectionPool.of({
      acquire,
      lease,
      use,
      findActive,
      activeConnections,
      entriesSnapshot: activeConnections,
    });
  });

function isClientListMessage(message: unknown): boolean {
  return typeof message === "object"
    && message !== null
    && (message as { event?: unknown }).event === "ClientList";
}

function formatErrorMessage(cause: unknown): string {
  if (cause instanceof Error) {
    return cause.message;
  }
  return String(cause);
}
