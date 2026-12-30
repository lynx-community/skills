// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Cause, Effect, Exit, Fiber, Option, Scope } from "effect";
import { TestClock } from "effect/testing";
import assert from "node:assert/strict";
import { ReadableStream, WritableStream } from "node:stream/web";
import { describe, it } from "node:test";
import * as Cdp from "../src/effect/cdp.ts";
import {
  type ConnectionPoolError,
  makeConnectionPool,
  type PooledConnectionSubscriber,
} from "../src/effect/connection-pool.ts";
import { ProtocolConnection } from "../src/effect/connection.ts";
import type {
  Connection as LegacyConnection,
  TargetTransport,
  TransportConnectOptions,
} from "../src/transport/transport.ts";
import type { AppInfo } from "../src/types.ts";

interface FakeDeviceConnection {
  readonly sent: unknown[];
  readonly pushInbound: (message: unknown) => void;
  readonly closeInbound: () => void;
  readonly errorInbound: (error: unknown) => void;
  readonly disposeStarted: Promise<void>;
  readonly finishDispose: () => void;
  readonly isDisposed: () => boolean;
}

interface FakeTransportOptions {
  readonly id?: string;
  readonly persistent?: boolean;
  readonly autoRegister?: boolean;
  readonly appInfo?: AppInfo;
  readonly autoRespondCdp?: boolean;
  readonly onConnect?: (
    options: TransportConnectOptions,
    device: FakeDeviceConnection,
    attempt: number,
  ) => Promise<void> | void;
  readonly disposeGate?: () => Promise<void>;
  readonly disposeError?: (attempt: number) => unknown;
}

const DEFAULT_APP_INFO: AppInfo = {
  App: "TestApp",
  AppVersion: "1.0.0",
  deviceModel: "Pixel",
  osType: "Android",
  sdkVersion: "3.0",
};

function createFakeTransport(options: FakeTransportOptions = {}): {
  readonly transport: TargetTransport;
  readonly devices: FakeDeviceConnection[];
  readonly connectCount: () => number;
} {
  const devices: FakeDeviceConnection[] = [];
  let connects = 0;

  const transport: TargetTransport = {
    id: options.id ?? "fake-usb",
    ...(options.persistent === undefined ? {} : { persistent: options.persistent }),
    async listAvailableTargets() {
      return [];
    },
    async close() {},
    async connect<TInput = unknown, TOutput = unknown>(
      connectOptions: TransportConnectOptions,
    ): Promise<LegacyConnection<TOutput, TInput>> {
      const attempt = ++connects;
      const sent: unknown[] = [];
      let controller!: ReadableStreamDefaultController<TOutput>;
      let disposed = false;
      let resolveDisposeStarted!: () => void;
      const disposeStarted = new Promise<void>(resolve => {
        resolveDisposeStarted = resolve;
      });
      let resolveDisposeGate!: () => void;
      const manualDisposeGate = new Promise<void>(resolve => {
        resolveDisposeGate = resolve;
      });

      const readable = new ReadableStream<TOutput>({
        start(c) {
          controller = c;
        },
      });

      const pushInbound = (message: unknown): void => {
        try {
          controller.enqueue(message as TOutput);
        } catch {
          // Stream already closed.
        }
      };

      const closeInbound = (): void => {
        try {
          controller.close();
        } catch {
          // Stream already closed.
        }
      };

      const errorInbound = (error: unknown): void => {
        try {
          controller.error(error);
        } catch {
          // Stream already closed.
        }
      };

      const device: FakeDeviceConnection = {
        sent,
        pushInbound,
        closeInbound,
        errorInbound,
        disposeStarted,
        finishDispose: () => resolveDisposeGate(),
        isDisposed: () => disposed,
      };
      devices.push(device);

      if (options.onConnect) {
        await options.onConnect(connectOptions, device, attempt);
      }

      const writable = new WritableStream<TInput>({
        write(chunk) {
          sent.push(chunk);
          const msg = chunk as {
            event?: unknown;
            data?: {
              type?: unknown;
              data?: { session_id?: number; message?: string | { id: number; method: string } };
            };
          };
          if (msg?.event === "Initialize" && options.autoRegister !== false) {
            queueMicrotask(() => {
              pushInbound({
                event: "Register",
                data: { info: options.appInfo ?? DEFAULT_APP_INFO },
              });
            });
          }
          if (
            options.autoRespondCdp
            && msg?.event === "Customized"
            && msg.data?.type === "CDP"
            && msg.data.data?.message !== undefined
          ) {
            const parsed = typeof msg.data.data.message === "string"
              ? JSON.parse(msg.data.data.message) as { id: number; method: string }
              : msg.data.data.message;
            queueMicrotask(() => {
              pushInbound({
                event: "Customized",
                data: {
                  type: "CDP",
                  data: {
                    session_id: msg.data?.data?.session_id ?? 1,
                    message: JSON.stringify({
                      id: parsed.id,
                      result: { echoedMethod: parsed.method, id: parsed.id },
                    }),
                  },
                },
              });
            });
          }
        },
      });

      const conn: LegacyConnection<TOutput, TInput> = {
        readable,
        writable,
        async [Symbol.asyncDispose]() {
          if (disposed) return;
          disposed = true;
          resolveDisposeStarted();
          if (options.disposeGate) {
            await options.disposeGate();
          } else {
            // Allow tests that don't set a custom disposeGate to finish immediately.
            void manualDisposeGate;
          }
          closeInbound();
          const err = options.disposeError?.(attempt);
          if (err !== undefined) {
            throw err;
          }
        },
      };

      return conn;
    },
  };

  return {
    transport,
    devices,
    connectCount: () => connects,
  };
}

describe("effect/connection-pool", () => {
  it("deduplicates concurrent acquire/use and multiplexes concurrent Cdp.request calls over one physical connection", async () => {
    const fake = createFakeTransport({ autoRespondCdp: true });

    const results = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const pool = yield* makeConnectionPool();
          const target = { transport: fake.transport, deviceId: "dev-1", port: 9001 };

          const [r1, r2, r3] = yield* Effect.all(
            [
              pool.use(target, Cdp.request(1, "Runtime.evaluate")),
              pool.use(target, Cdp.request(1, "DOM.getDocument")),
              pool.use(target, Cdp.request(1, "Page.reload")),
            ],
            { concurrency: "unbounded" },
          );

          assert.equal(fake.connectCount(), 1);
          assert.equal(pool.activeConnections().length, 1);
          assert.deepEqual(pool.activeConnections()[0]?.appInfo, DEFAULT_APP_INFO);
          return [r1, r2, r3];
        }),
      ),
    );

    assert.equal((results[0] as { echoedMethod: string }).echoedMethod, "Runtime.evaluate");
    assert.equal((results[1] as { echoedMethod: string }).echoedMethod, "DOM.getDocument");
    assert.equal((results[2] as { echoedMethod: string }).echoedMethod, "Page.reload");
  });

  it("keeps shared dial alive when one concurrent caller is interrupted", async () => {
    let releaseConnect!: () => void;
    const connectGate = new Promise<void>(resolve => {
      releaseConnect = resolve;
    });
    const fake = createFakeTransport({
      onConnect: async () => {
        await connectGate;
      },
    });

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const pool = yield* makeConnectionPool();
          const target = { transport: fake.transport, deviceId: "dev-2", port: 9002 };

          const fiber1 = yield* Effect.forkChild(pool.acquire(target));
          const fiber2 = yield* Effect.forkChild(pool.acquire(target));

          // Let both fibers reach the shared dial.
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          // Interrupt first caller while dial is still in flight.
          yield* Fiber.interrupt(fiber1);

          // Now complete the underlying connect.
          releaseConnect();

          const conn = yield* Fiber.join(fiber2);
          assert.equal(fake.connectCount(), 1);
          assert.equal(conn.isDisposed, false);
          assert.deepEqual(conn.appInfo, DEFAULT_APP_INFO);
        }),
      ),
    );
  });

  it("retires unsubscribed connection at 30 seconds and resets grace timer when re-leased at 29 seconds", async () => {
    const fake = createFakeTransport();

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const pool = yield* makeConnectionPool();
          const target = { transport: fake.transport, deviceId: "dev-3", port: 9003 };

          // Initial acquire with 0 subscribers schedules idle grace (30s).
          const conn1 = yield* pool.acquire(target);
          assert.equal(fake.connectCount(), 1);
          assert.equal(conn1.isDisposed, false);

          // Advance 29s: still active.
          yield* TestClock.adjust("29 seconds");
          assert.equal(conn1.isDisposed, false);
          assert.equal(pool.activeConnections().length, 1);

          // Re-lease at 29s, then release the lease scope -> resets grace timer to a fresh 30s.
          yield* Effect.scoped(
            Effect.gen(function*() {
              const leased = yield* pool.lease(target);
              assert.equal(leased, conn1);
              assert.equal(leased.subscriberCount, 1);
              // Advance 5s while leased -> must NOT retire.
              yield* TestClock.adjust("5 seconds");
              assert.equal(leased.isDisposed, false);
            }),
          );
          assert.equal(fake.connectCount(), 1);
          assert.equal(conn1.subscriberCount, 0);

          // Advance 29s after lease release: still active.
          yield* TestClock.adjust("29 seconds");
          assert.equal(conn1.isDisposed, false);

          // Advance final 1s -> hits 30s idle grace and retires.
          yield* TestClock.adjust("1 second");
          yield* Effect.yieldNow;
          assert.equal(conn1.isDisposed, true);
          assert.equal(pool.activeConnections().length, 0);
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    );
  });

  it("never retires persistent transport connections on idle grace", async () => {
    const fake = createFakeTransport({ persistent: true });

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const pool = yield* makeConnectionPool();
          const target = { transport: fake.transport, deviceId: "dev-4", port: 9004 };

          const conn = yield* pool.acquire(target);
          assert.equal(conn.isPersistent, true);

          yield* TestClock.adjust("5 minutes");
          assert.equal(conn.isDisposed, false);
          assert.equal(pool.activeConnections().length, 1);
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    );
  });

  it("waits for retiring generation disposal to finish before opening a replacement generation", async () => {
    let releaseFirstDispose!: () => void;
    const firstDisposeGate = new Promise<void>(resolve => {
      releaseFirstDispose = resolve;
    });
    let disposeCalls = 0;

    const fake = createFakeTransport({
      disposeGate: async () => {
        disposeCalls += 1;
        if (disposeCalls === 1) {
          await firstDisposeGate;
        }
      },
    });

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const pool = yield* makeConnectionPool();
          const target = { transport: fake.transport, deviceId: "dev-5", port: 9005 };

          const conn1 = yield* pool.acquire(target);
          assert.equal(fake.connectCount(), 1);

          // Trigger retirement by remote close (starts disposal, blocked on firstDisposeGate).
          fake.devices[0]!.closeInbound();
          yield* Effect.promise(() => fake.devices[0]!.disposeStarted);

          // Start acquiring replacement generation: must wait for first disposal before calling connect().
          const acquireFiber = yield* Effect.forkChild(pool.acquire(target));
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          assert.equal(fake.connectCount(), 1);

          // Release first generation's disposal -> replacement generation now connects.
          releaseFirstDispose();
          const conn2 = yield* Fiber.join(acquireFiber);
          assert.equal(fake.connectCount(), 2);
          assert.notEqual(conn2, conn1);
          assert.equal(conn2.isDisposed, false);
        }),
      ),
    );
  });

  it("poisons the key with DisposalFailed when pre-Register disposal throws and does not reconnect", async () => {
    const fake = createFakeTransport({
      autoRegister: false,
      disposeError: () => new Error("socket stuck"),
    });

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const pool = yield* makeConnectionPool({ registerTimeout: "100 millis" });
          const target = { transport: fake.transport, deviceId: "dev-6", port: 9006 };

          const firstFiber = yield* Effect.forkChild(Effect.exit(pool.acquire(target)));
          yield* Effect.yieldNow;
          yield* TestClock.adjust("100 millis");
          const firstExit = yield* Fiber.join(firstFiber);
          assert.equal(Exit.isFailure(firstExit), true);
          if (Exit.isFailure(firstExit)) {
            const err = Cause.squash(firstExit.cause) as ConnectionPoolError;
            assert.equal(err._tag, "ConnectionPoolError");
            assert.equal(err.reason, "RegisterTimeout");
          }

          // Allow disposal failure to settle.
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          // Subsequent acquire must fail closed with DisposalFailed without calling connect() again.
          const secondExit = yield* Effect.exit(pool.acquire(target));
          assert.equal(fake.connectCount(), 1);
          assert.equal(Exit.isFailure(secondExit), true);
          if (Exit.isFailure(secondExit)) {
            const err = Cause.squash(secondExit.cause) as ConnectionPoolError;
            assert.equal(err._tag, "ConnectionPoolError");
            assert.equal(err.reason, "DisposalFailed");
          }
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    );
  });

  it("aborts an in-flight connection before Initialize is sent and awaits disposal when pool scope closes", async () => {
    let connectAborted = false;
    let releaseConnect!: () => void;
    const connectGate = new Promise<void>(resolve => {
      releaseConnect = resolve;
    });
    let disposeFinished = false;
    let resolveDisposeDone!: () => void;
    const disposeDone = new Promise<void>(resolve => {
      resolveDisposeDone = resolve;
    });

    const fake = createFakeTransport({
      onConnect: async opts => {
        opts.signal?.addEventListener("abort", () => {
          connectAborted = true;
        });
        await connectGate;
      },
      disposeGate: async () => {
        await new Promise(resolve => setTimeout(resolve, 10));
        disposeFinished = true;
        resolveDisposeDone();
      },
    });

    await Effect.runPromise(
      Effect.gen(function*() {
        const poolScope = yield* Scope.make();
        const pool = yield* makeConnectionPool().pipe(Effect.provideService(Scope.Scope, poolScope));
        const target = { transport: fake.transport, deviceId: "dev-7", port: 9007 };

        const acquireFiber = yield* Effect.forkChild(Effect.exit(pool.acquire(target)));
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;

        // Close pool scope while transport.connect is still in flight.
        const closeFiber = yield* Effect.forkChild(Scope.close(poolScope, Exit.void));
        yield* Effect.yieldNow;

        assert.equal(connectAborted, true);

        // Simulate non-cooperative transport.connect resolving late.
        releaseConnect();

        yield* Fiber.join(closeFiber);
        const exit = yield* Fiber.join(acquireFiber);
        yield* Effect.promise(() => disposeDone);

        assert.equal(Exit.isFailure(exit), true);
        assert.equal(fake.devices[0]!.sent.length, 0);
        assert.equal(disposeFinished, true);
      }),
    );
  });

  it("filters ClientList frames from subscriber broadcasts while Register populates appInfo", async () => {
    const fake = createFakeTransport();

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const pool = yield* makeConnectionPool();
          const target = { transport: fake.transport, deviceId: "dev-8", port: 9008 };

          const conn = yield* pool.acquire(target);
          assert.deepEqual(conn.appInfo, DEFAULT_APP_INFO);

          const received: unknown[] = [];
          const sub: PooledConnectionSubscriber = {
            id: 1,
            send(message) {
              received.push(message);
            },
            close() {},
          };
          conn.addSubscriber(sub);

          // Push a ClientList frame (must be filtered) and a normal Customized frame (must be delivered).
          fake.devices[0]!.pushInbound({ event: "ClientList", data: { clients: [] } });
          fake.devices[0]!.pushInbound({ event: "Customized", data: { type: "Ping", data: { ok: true } } });

          // Let stream reader dispatch both frames.
          yield* Effect.promise(() => new Promise(resolve => setTimeout(resolve, 10)));

          assert.deepEqual(received, [
            { event: "Customized", data: { type: "Ping", data: { ok: true } } },
          ]);
          conn.removeSubscriber(1);
        }),
      ),
    );
  });

  it("disposes late non-cooperative setup-timeout connection once and blocks replacement until disposal finishes", async () => {
    const connectResolvers: Array<() => void> = [];
    let connectAttempts = 0;
    let disposeCalls = 0;
    let releaseFirstDispose!: () => void;
    const firstDisposeGate = new Promise<void>(resolve => {
      releaseFirstDispose = resolve;
    });
    let secondConnectStarted = false;

    const customTransport: TargetTransport = {
      id: "slow-setup",
      close: async () => {},
      listAvailableTargets: async () => [],
      connect: async <TInput, TOutput>(options: TransportConnectOptions) => {
        const attempt = ++connectAttempts;
        if (attempt === 1) {
          await new Promise<void>(resolve => {
            connectResolvers.push(resolve);
          });
        } else {
          secondConnectStarted = true;
        }
        let controller!: ReadableStreamDefaultController<unknown>;
        const readable = new ReadableStream<unknown>({
          start(c) {
            controller = c;
          },
        });
        const writable = new WritableStream<unknown>({
          write(chunk) {
            if (
              attempt === 2
              && typeof chunk === "object"
              && chunk !== null
              && (chunk as { event?: unknown }).event === "Initialize"
            ) {
              queueMicrotask(() => {
                controller.enqueue({
                  event: "Register",
                  data: { id: Number(options.port), info: DEFAULT_APP_INFO },
                });
              });
            }
          },
        });
        return {
          readable,
          writable,
          async [Symbol.asyncDispose]() {
            disposeCalls += 1;
            if (attempt === 1) {
              await firstDisposeGate;
            }
          },
        } as unknown as LegacyConnection<TOutput, TInput>;
      },
    };

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const pool = yield* makeConnectionPool({ setupTimeout: "20 millis" });
          const target = { transport: customTransport, deviceId: "dev-slow", port: 9010 };

          const firstErr = yield* pool.acquire(target).pipe(Effect.flip);
          assert.equal(firstErr.reason, "SetupTimeout");

          // Late resolution of first non-cooperative connect starts disposal once.
          connectResolvers[0]!();
          yield* Effect.promise(() => new Promise(resolve => setTimeout(resolve, 10)));
          assert.equal(disposeCalls, 1);

          // Replacement acquire must wait until first disposal finishes.
          const secondFiber = yield* pool.acquire(target).pipe(Effect.forkChild);
          yield* Effect.promise(() => new Promise(resolve => setTimeout(resolve, 10)));
          assert.equal(secondConnectStarted, false);

          releaseFirstDispose();
          const secondConn = yield* Fiber.join(secondFiber);
          assert.equal(secondConnectStarted, true);
          assert.equal(disposeCalls, 1);
          assert.deepEqual(secondConn.appInfo, DEFAULT_APP_INFO);
          yield* secondConn.dispose;
          assert.equal(disposeCalls, 2);
        }),
      ),
    );
  });

  it("awaits retirement disposal after write failure or explicit dispose before reconnecting, and survives caller write interruption", async () => {
    let attemptCount = 0;
    let releaseWriteBlock!: () => void;
    let failNextWrite = false;
    let releaseDisposeGate: (() => void) | null = null;
    let activeConnections = 0;
    let maxConcurrentPhysicalSockets = 0;

    const customTransport: TargetTransport = {
      id: "write-gate",
      close: async () => {},
      listAvailableTargets: async () => [],
      connect: async <TInput, TOutput>(options: TransportConnectOptions) => {
        attemptCount += 1;
        activeConnections += 1;
        maxConcurrentPhysicalSockets = Math.max(maxConcurrentPhysicalSockets, activeConnections);
        let controller!: ReadableStreamDefaultController<unknown>;
        const readable = new ReadableStream<unknown>({
          start(c) {
            controller = c;
          },
        });
        const writable = new WritableStream<unknown>({
          async write(chunk) {
            const msg = chunk as {
              event?: string;
              data?: { type?: string; data?: { session_id?: number; message?: { id?: number; method?: string } } };
            };
            if (msg.event === "Initialize") {
              queueMicrotask(() => {
                controller.enqueue({
                  event: "Register",
                  data: { id: Number(options.port), info: DEFAULT_APP_INFO },
                });
              });
              return;
            }
            if (failNextWrite) {
              failNextWrite = false;
              throw new Error("broken write pipe");
            }
            const cdpMsg = msg.data?.data?.message;
            if (cdpMsg?.method === "Slow.write") {
              await new Promise<void>(resolve => {
                releaseWriteBlock = resolve;
              });
            }
            if (cdpMsg?.id !== undefined) {
              queueMicrotask(() => {
                controller.enqueue({
                  event: "Customized",
                  data: {
                    type: "CDP",
                    data: {
                      client_id: options.port,
                      session_id: msg.data?.data?.session_id ?? -1,
                      message: { id: cdpMsg.id, result: { method: cdpMsg.method } },
                    },
                  },
                });
              });
            }
          },
        });
        return {
          readable,
          writable,
          async [Symbol.asyncDispose]() {
            if (releaseDisposeGate !== null) {
              await new Promise<void>(resolve => {
                const prev = releaseDisposeGate;
                releaseDisposeGate = () => {
                  prev?.();
                  resolve();
                };
              });
            }
            activeConnections -= 1;
          },
        } as unknown as LegacyConnection<TOutput, TInput>;
      },
    };

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const pool = yield* makeConnectionPool();
          const target = { transport: customTransport, deviceId: "dev-write", port: 9011 };

          // 1. Interrupting one pool.use caller during a blocked write must not poison the shared ProtocolConnection.
          const slowCaller = yield* pool.use(target, Cdp.request(1, "Slow.write")).pipe(Effect.forkChild);
          yield* Effect.promise(() => new Promise(resolve => setTimeout(resolve, 15)));
          const interruptFiber = yield* Fiber.interrupt(slowCaller).pipe(Effect.forkChild);
          releaseWriteBlock();
          yield* Fiber.join(interruptFiber);

          const healthyRes = (yield* pool.use(target, Cdp.request(1, "Fast.afterInterrupt"))) as { method: string };
          assert.equal(healthyRes.method, "Fast.afterInterrupt");
          assert.equal(attemptCount, 1);

          // 2. Real write failure retires and blocks replacement until disposal finishes.
          releaseDisposeGate = () => {};
          failNextWrite = true;
          const active = yield* pool.acquire(target);
          const sendErr = yield* active.send({ event: "Customized", data: { type: "CDP", data: {} } }).pipe(
            Effect.flip,
          );
          assert.equal(sendErr.reason, "ConnectFailed");

          const replacementFiber = yield* pool.acquire(target).pipe(Effect.forkChild);
          yield* Effect.promise(() => new Promise(resolve => setTimeout(resolve, 15)));
          assert.equal(attemptCount, 1);

          const unblock = releaseDisposeGate;
          releaseDisposeGate = null;
          unblock?.();

          const replaced = yield* Fiber.join(replacementFiber);
          assert.equal(attemptCount, 2);
          assert.equal(maxConcurrentPhysicalSockets, 1);
          yield* replaced.dispose;
        }),
      ),
    );
  });

  it("serializes uncorrelated closeOnInterruptAfterSend requests across concurrent pool.use callers with zero cross-talk", async () => {
    const receivedSwitchKeys: string[] = [];
    const replyResolvers: Array<(value: boolean) => void> = [];
    let controller!: ReadableStreamDefaultController<unknown>;

    const customTransport: TargetTransport = {
      id: "uncorrelated-serial",
      close: async () => {},
      listAvailableTargets: async () => [],
      connect: async <TInput, TOutput>(options: TransportConnectOptions) => {
        const readable = new ReadableStream<unknown>({
          start(c) {
            controller = c;
          },
        });
        const writable = new WritableStream<unknown>({
          write(chunk) {
            const msg = chunk as { event?: string; data?: { type?: string; data?: { key?: string } } };
            if (msg.event === "Initialize") {
              queueMicrotask(() => {
                controller.enqueue({
                  event: "Register",
                  data: { id: Number(options.port), info: DEFAULT_APP_INFO },
                });
              });
              return;
            }
            if (msg.event === "Customized" && msg.data?.type === "GetGlobalSwitch") {
              receivedSwitchKeys.push(String(msg.data.data?.key ?? ""));
              replyResolvers.push((value: boolean) => {
                // Legacy runtime omits data.id on GetGlobalSwitch replies.
                controller.enqueue({
                  event: "Customized",
                  data: {
                    type: "GetGlobalSwitch",
                    data: { global_value: value },
                  },
                });
              });
            }
          },
        });
        return {
          readable,
          writable,
          async [Symbol.asyncDispose]() {
            try {
              controller.close();
            } catch {
              // ignore
            }
          },
        } as unknown as LegacyConnection<TOutput, TInput>;
      },
    };

    const getSwitch = (key: string) =>
      Effect.gen(function*() {
        const conn = yield* ProtocolConnection;
        return yield* conn.request(
          { event: "Customized", data: { type: "GetGlobalSwitch", data: { key } } },
          (msg: unknown) => {
            const frame = msg as { event?: string; data?: { type?: string; data?: { global_value?: boolean } } };
            if (frame.event === "Customized" && frame.data?.type === "GetGlobalSwitch") {
              return Option.some(Boolean(frame.data.data?.global_value));
            }
            return Option.none();
          },
          { closeOnInterruptAfterSend: "GetGlobalSwitch interrupted after send" },
        );
      });

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const pool = yield* makeConnectionPool();
          const target = { transport: customTransport, deviceId: "dev-uncorr", port: 9012 };

          const firstFiber = yield* pool.use(target, getSwitch("switchA")).pipe(Effect.forkChild);
          yield* Effect.promise(() => new Promise(resolve => setTimeout(resolve, 10)));
          const secondFiber = yield* pool.use(target, getSwitch("switchB")).pipe(Effect.forkChild);
          yield* Effect.promise(() => new Promise(resolve => setTimeout(resolve, 10)));

          // Second caller must wait behind uncorrelatedLock before sending its frame.
          assert.deepEqual(receivedSwitchKeys, ["switchA"]);

          replyResolvers[0]!(true);
          const firstResult = yield* Fiber.join(firstFiber);
          assert.equal(firstResult, true);

          yield* Effect.promise(() => new Promise(resolve => setTimeout(resolve, 10)));
          assert.deepEqual(receivedSwitchKeys, ["switchA", "switchB"]);

          replyResolvers[1]!(false);
          const secondResult = yield* Fiber.join(secondFiber);
          assert.equal(secondResult, false);
        }),
      ),
    );
  });

  it("retires physical generation when uncorrelated request is interrupted after send and redials cleanly for next pool.use", async () => {
    let connectCount = 0;
    const controllers: ReadableStreamDefaultController<unknown>[] = [];

    const customTransport: TargetTransport = {
      id: "uncorrelated-interrupt",
      close: async () => {},
      listAvailableTargets: async () => [],
      connect: async <TInput, TOutput>(options: TransportConnectOptions) => {
        const gen = ++connectCount;
        let controller!: ReadableStreamDefaultController<unknown>;
        const readable = new ReadableStream<unknown>({
          start(c) {
            controller = c;
            controllers.push(c);
          },
        });
        const writable = new WritableStream<unknown>({
          write(chunk) {
            const msg = chunk as {
              event?: string;
              data?: { type?: string; data?: { session_id?: number; message?: string } };
            };
            if (msg.event === "Initialize") {
              queueMicrotask(() => {
                controller.enqueue({
                  event: "Register",
                  data: { id: Number(options.port), info: DEFAULT_APP_INFO },
                });
              });
              return;
            }
            if (msg.event === "Customized" && msg.data?.type === "CDP") {
              const rawCdp = msg.data.data?.message;
              const cdpMsg = (typeof rawCdp === "string" ? JSON.parse(rawCdp) : rawCdp) as {
                id: number;
                method: string;
              };
              queueMicrotask(() => {
                controller.enqueue({
                  event: "Customized",
                  data: {
                    type: "CDP",
                    data: {
                      client_id: options.port,
                      session_id: msg.data?.data?.session_id ?? -1,
                      message: { id: cdpMsg.id, result: { gen, method: cdpMsg.method } },
                    },
                  },
                });
              });
            }
          },
        });
        return {
          readable,
          writable,
          async [Symbol.asyncDispose]() {
            try {
              controller.close();
            } catch {
              // ignore
            }
          },
        } as unknown as LegacyConnection<TOutput, TInput>;
      },
    };

    const getSwitch = Effect.gen(function*() {
      const conn = yield* ProtocolConnection;
      return yield* conn.request(
        { event: "Customized", data: { type: "GetGlobalSwitch", data: { key: "k" } } },
        (msg: unknown) => {
          const frame = msg as { event?: string; data?: { type?: string; data?: { global_value?: boolean } } };
          if (frame.event === "Customized" && frame.data?.type === "GetGlobalSwitch") {
            return Option.some(Boolean(frame.data.data?.global_value));
          }
          return Option.none();
        },
        { closeOnInterruptAfterSend: "interrupted after send" },
      );
    });

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const pool = yield* makeConnectionPool();
          const target = { transport: customTransport, deviceId: "dev-redial", port: 9013 };

          const firstFiber = yield* pool.use(target, getSwitch).pipe(Effect.forkChild);
          yield* Effect.promise(() => new Promise(resolve => setTimeout(resolve, 15)));
          assert.equal(connectCount, 1);

          // Interrupt after send; physical generation 1 must retire immediately.
          yield* Fiber.interrupt(firstFiber);

          // Late ID-less reply on generation 1 cannot affect generation 2.
          try {
            controllers[0]?.enqueue({
              event: "Customized",
              data: { type: "GetGlobalSwitch", data: { global_value: true } },
            });
          } catch {
            // Generation 1 stream already closed.
          }

          // Subsequent correlated Cdp.request via pool.use must redial cleanly instead of failing with ConnectionClosed.
          const cdpRes = (yield* pool.use(target, Cdp.request(1, "Runtime.evaluate"))) as {
            gen: number;
            method: string;
          };
          assert.equal(connectCount, 2);
          assert.equal(cdpRes.gen, 2);
          assert.equal(cdpRes.method, "Runtime.evaluate");
        }),
      ),
    );
  });

  it("poisons the slot with DisposalFailed when post-Register asyncDispose throws on explicit dispose, idle eviction, or remote disconnect", async () => {
    const scenarios: Array<"explicit" | "idle" | "remote"> = ["explicit", "idle", "remote"];
    for (const scenario of scenarios) {
      const disposeCause = new Error(`post-register dispose failure (${scenario})`);
      const fake = createFakeTransport({
        disposeGate: async () => {
          throw disposeCause;
        },
      });

      const program = Effect.scoped(
        Effect.gen(function*() {
          const pool = yield* makeConnectionPool({ idleGrace: "30 seconds" });
          const target = { transport: fake.transport, deviceId: `dev-${scenario}`, port: 9020 };

          const first = yield* pool.acquire(target);
          assert.equal(fake.connectCount(), 1);

          if (scenario === "explicit") {
            yield* first.dispose;
          } else if (scenario === "idle") {
            yield* TestClock.adjust("30 seconds");
            yield* Effect.yieldNow;
          } else {
            fake.devices[0]!.closeInbound();
            yield* Effect.promise(() => fake.devices[0]!.disposeStarted);
          }

          const err = yield* pool.acquire(target).pipe(Effect.flip);
          assert.equal(err.reason, "DisposalFailed");
          assert.equal(err.cause, disposeCause);
          assert.equal(fake.connectCount(), 1);
        }),
      );

      await Effect.runPromise(
        scenario === "idle" ? program.pipe(Effect.provide(TestClock.layer())) : program,
      );
    }
  });

  it("closes pool scope promptly after SetupTimeout when transport.connect ignores AbortSignal and never settles", async () => {
    const hungTransport: TargetTransport = {
      id: "hung-usb",
      async listAvailableTargets() {
        return [];
      },
      async close() {},
      connect<TInput = unknown, TOutput = unknown>(): Promise<LegacyConnection<TOutput, TInput>> {
        return new Promise<LegacyConnection<TOutput, TInput>>(() => {});
      },
    };

    const startedAt = Date.now();
    const err = await Effect.runPromise(
      Effect.scoped(
        makeConnectionPool({ setupTimeout: "30 millis" }).pipe(
          Effect.flatMap(pool =>
            pool.acquire({ transport: hungTransport, deviceId: "d", port: 8901 }).pipe(Effect.flip)
          ),
        ),
      ),
    );
    const elapsedMs = Date.now() - startedAt;

    assert.equal(err.reason, "SetupTimeout");
    assert.ok(elapsedMs < 500, `expected Effect.scoped to exit in < 500ms, got ${elapsedMs}ms`);
  });

  it("enforces RegisterTimeout and retires silent non-HDT entry when requireRegister: true follows requireRegister: false", async () => {
    const fake = createFakeTransport({ autoRegister: false });

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const pool = yield* makeConnectionPool({ registerTimeout: "40 millis" });
          const baseTarget = { transport: fake.transport, deviceId: "dev-silent", port: 9021 };

          const rawEntry = yield* pool.acquire({ ...baseTarget, requireRegister: false });
          assert.equal(fake.connectCount(), 1);
          assert.equal(rawEntry.appInfo, null);
          assert.equal(rawEntry.isDisposed, false);

          const err = yield* pool.acquire({ ...baseTarget, requireRegister: true }).pipe(Effect.flip);
          assert.equal(err.reason, "RegisterTimeout");
          assert.equal(fake.connectCount(), 1);
          assert.equal(rawEntry.isDisposed, true);
          assert.equal(pool.findActive(rawEntry.key), undefined);
        }),
      ),
    );
  });

  it("upgrades unregistered non-HDT entry on requireRegister: true by sending Initialize and populating appInfo", async () => {
    let initializeCount = 0;
    let connectCount = 0;
    const customTransport: TargetTransport = {
      id: "upgrade-usb",
      async listAvailableTargets() {
        return [];
      },
      async close() {},
      async connect<TInput = unknown, TOutput = unknown>(
        options: TransportConnectOptions,
      ): Promise<LegacyConnection<TOutput, TInput>> {
        connectCount += 1;
        let controller!: ReadableStreamDefaultController<TOutput>;
        const readable = new ReadableStream<TOutput>({
          start(c) {
            controller = c;
          },
        });
        const writable = new WritableStream<TInput>({
          write(chunk) {
            if (
              typeof chunk === "object"
              && chunk !== null
              && (chunk as { event?: unknown }).event === "Initialize"
            ) {
              initializeCount += 1;
              if (initializeCount >= 2) {
                queueMicrotask(() => {
                  controller.enqueue({
                    event: "Register",
                    data: { id: Number(options.port), info: DEFAULT_APP_INFO },
                  } as TOutput);
                });
              }
            }
          },
        });
        return {
          readable,
          writable,
          async [Symbol.asyncDispose]() {},
        } as unknown as LegacyConnection<TOutput, TInput>;
      },
    };

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const pool = yield* makeConnectionPool({ registerTimeout: "1 second" });
          const baseTarget = { transport: customTransport, deviceId: "dev-upgrade", port: 9022 };

          const rawEntry = yield* pool.acquire({ ...baseTarget, requireRegister: false });
          assert.equal(connectCount, 1);
          assert.equal(rawEntry.appInfo, null);

          const registeredEntry = yield* pool.acquire({ ...baseTarget, requireRegister: true });
          assert.equal(connectCount, 1);
          assert.equal(registeredEntry, rawEntry);
          assert.ok(initializeCount >= 2);
          assert.deepEqual(registeredEntry.appInfo, DEFAULT_APP_INFO);
        }),
      ),
    );
  });
});
