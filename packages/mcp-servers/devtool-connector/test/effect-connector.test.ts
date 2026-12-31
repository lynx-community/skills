// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Cause, Effect, Exit, Fiber, Layer, Schema, Scope, Stream } from "effect";
import assert from "node:assert/strict";
import { ReadableStream, WritableStream } from "node:stream/web";
import { describe, it } from "node:test";
import { ClientId, type ClientTarget } from "../src/client-id.ts";
import { DevtoolDaemon } from "../src/daemon/server.ts";
import { connectLegacyTransport } from "../src/effect/bridge.ts";
import {
  EffectConnector,
  EffectConnectorError,
  layerFromTransports,
  layerScopedTransports,
  makeEffectConnector,
} from "../src/effect/connector.ts";
import * as DebugRouter from "../src/effect/debug-router.ts";
import { DaemonTransport } from "../src/transport/daemon.ts";
import { HDTTransport } from "../src/transport/hdt.ts";
import type {
  Client,
  ClientTransport,
  Connection as LegacyConnection,
  TargetTransport,
  TransportConnectOptions,
  TransportTarget,
} from "../src/transport/transport.ts";

interface MockConnectionHandle {
  readonly connection: LegacyConnection<unknown, unknown>;
  readonly sent: unknown[];
  readonly push: (message: unknown) => void;
  readonly closeRemote: () => void;
  readonly isDisposed: () => boolean;
}

function createMockLegacyConnection(
  onWrite?: (message: unknown, push: (response: unknown) => void) => void,
): MockConnectionHandle {
  const sent: unknown[] = [];
  let controller!: ReadableStreamDefaultController<unknown>;
  let disposed = false;

  const readable = new ReadableStream<unknown>({
    start(ctrl) {
      controller = ctrl;
    },
  });

  const push = (message: unknown) => {
    if (!disposed) {
      controller.enqueue(message);
    }
  };

  const closeRemote = () => {
    if (!disposed) {
      try {
        controller.close();
      } catch {
        // Already closed.
      }
    }
  };

  const writable = new WritableStream<unknown>({
    write(chunk) {
      sent.push(chunk);
      onWrite?.(chunk, push);
    },
  });

  const connection: LegacyConnection<unknown, unknown> = {
    readable,
    writable,
    async [Symbol.asyncDispose]() {
      if (disposed) return;
      disposed = true;
      try {
        controller.close();
      } catch {
        // Ignore if already closed/errored.
      }
    },
  };

  return {
    connection,
    sent,
    push,
    closeRemote,
    isDisposed: () => disposed,
  };
}

function makeFakeDaemonTransport(overrides: {
  listClients: () => Promise<Client[]>;
  connect?: (options: TransportConnectOptions) => Promise<LegacyConnection<unknown, unknown>>;
}): DaemonTransport {
  const transport = Object.create(DaemonTransport.prototype) as DaemonTransport;
  Object.defineProperties(transport, {
    id: { value: "daemon", enumerable: true },
    listClients: { value: overrides.listClients, enumerable: true },
    connect: {
      value: overrides.connect ?? (async () => createMockLegacyConnection().connection),
      enumerable: true,
    },
    close: { value: async () => {}, enumerable: true },
  });
  return transport;
}

function makeFakeHDTTransport(overrides: {
  id?: string;
  listClients: () => Promise<Client[]>;
  connect?: (options: TransportConnectOptions) => Promise<LegacyConnection<unknown, unknown>>;
}): HDTTransport {
  const transport = Object.create(HDTTransport.prototype) as HDTTransport;
  Object.defineProperties(transport, {
    id: { value: overrides.id ?? "hdt", enumerable: true },
    listClients: { value: overrides.listClients, enumerable: true },
    connect: {
      value: overrides.connect ?? (async () => createMockLegacyConnection().connection),
      enumerable: true,
    },
    close: { value: async () => {}, enumerable: true },
  });
  return transport;
}

function makeClientTransport(overrides: {
  id: string;
  listClients: () => Promise<Client[]>;
  connect?: (options: TransportConnectOptions) => Promise<LegacyConnection<unknown, unknown>>;
  close?: () => Promise<void>;
}): ClientTransport {
  return {
    id: overrides.id,
    listClients: overrides.listClients,
    connect: (overrides.connect ?? (async () => createMockLegacyConnection().connection)) as ClientTransport["connect"],
    close: overrides.close ?? (async () => {}),
  };
}

function makeTargetTransport(overrides: {
  id: string;
  listAvailableTargets: () => Promise<readonly TransportTarget[]>;
  connect: (options: TransportConnectOptions) => Promise<LegacyConnection<unknown, unknown>>;
  close?: () => Promise<void>;
}): TargetTransport {
  return {
    id: overrides.id,
    listAvailableTargets: overrides.listAvailableTargets,
    connect: overrides.connect as TargetTransport["connect"],
    close: overrides.close ?? (async () => {}),
  };
}

describe("EffectConnector", () => {
  it("fails with ConflictingTransports when mixing DaemonTransport with other transports", async () => {
    const daemon = makeFakeDaemonTransport({ listClients: async () => [] });
    const other = makeClientTransport({ id: "custom", listClients: async () => [] });

    const exit = await Effect.runPromiseExit(makeEffectConnector([daemon, other]));
    assert.equal(Exit.isFailure(exit), true);
    if (Exit.isFailure(exit)) {
      const error = Cause.squash(exit.cause);
      assert.equal(error instanceof EffectConnectorError, true);
      if (error instanceof EffectConnectorError) {
        assert.equal(error.reason, "ConflictingTransports");
      }
    }
  });

  describe("discovery authority hierarchy", () => {
    it("respects empty result from sole DaemonTransport", async () => {
      const daemon = makeFakeDaemonTransport({ listClients: async () => [] });
      const clients = await Effect.runPromise(
        Effect.gen(function*() {
          const connector = yield* makeEffectConnector([daemon]);
          return yield* connector.listClients;
        }),
      );
      assert.deepEqual(clients, []);
    });

    it("propagates DaemonTransport failure immediately with DiscoveryFailed and preserves cause", async () => {
      const lifecycleError = new Error("DaemonLifecycleError: daemon crashed");
      const daemon = makeFakeDaemonTransport({
        listClients: async () => {
          throw lifecycleError;
        },
      });

      const exit = await Effect.runPromiseExit(
        Effect.gen(function*() {
          const connector = yield* makeEffectConnector([daemon]);
          return yield* connector.listClients;
        }),
      );
      assert.equal(Exit.isFailure(exit), true);
      if (Exit.isFailure(exit)) {
        const error = Cause.squash(exit.cause);
        assert.equal(error instanceof EffectConnectorError, true);
        if (error instanceof EffectConnectorError) {
          assert.equal(error.reason, "DiscoveryFailed");
          assert.equal(error.cause, lifecycleError);
        }
      }
    });

    it("suppresses unscoped TargetTransport when HDTTransport returns clients, and falls back when HDT is empty", async () => {
      let unscopedCalled = false;
      let specScopedCalled = false;
      const hdtClientId = ClientId.serialize("hdt", "hdt-dev", 8900);

      const hdt = makeFakeHDTTransport({
        id: "hdt",
        listClients: async () => [{ id: hdtClientId, info: { debugRouterId: "dr-hdt", App: "HdtApp" } }],
      });

      const extraClientId = ClientId.serialize("sim", "sim-1", "page-1");
      const extraClientTransport = makeClientTransport({
        id: "sim",
        listClients: async () => [
          { id: extraClientId, info: { debugRouterId: "dr-sim", App: "SimApp" } },
        ],
      });

      const unscopedTarget = makeTargetTransport({
        id: "adb",
        listAvailableTargets: async () => {
          unscopedCalled = true;
          return [{ deviceId: "dev-1", port: 8901 }];
        },
        connect: async () => {
          throw new Error("should not be called");
        },
      });

      const specScopedTarget = makeTargetTransport({
        id: "adb:127.0.0.1:5555",
        listAvailableTargets: async () => {
          specScopedCalled = true;
          return [{ deviceId: "dev-spec", port: 8902 }];
        },
        connect: async ({ port }) => {
          const mock = createMockLegacyConnection((msg, push) => {
            if (typeof msg === "object" && msg !== null && (msg as { event?: string }).event === "Initialize") {
              push({
                event: "Register",
                data: {
                  id: port,
                  info: { debugRouterId: "dr-spec", App: "SpecApp" },
                },
              });
            }
          });
          return mock.connection;
        },
      });

      const clients = await Effect.runPromise(
        Effect.gen(function*() {
          const connector = yield* makeEffectConnector([
            hdt,
            extraClientTransport,
            unscopedTarget,
            specScopedTarget,
          ]);
          return yield* connector.listClients;
        }),
      );

      assert.equal(unscopedCalled, false);
      assert.equal(specScopedCalled, true);
      assert.equal(clients.length, 3);
      assert.deepEqual(
        clients.map(c => c.id),
        [hdtClientId, extraClientId, ClientId.serialize("adb:127.0.0.1:5555", "dev-spec", 8902)],
      );
      assert.equal(clients[0]?.info["App"], "HdtApp");
      assert.equal(clients[1]?.info["App"], "SimApp");
      assert.equal(clients[2]?.info["App"], "SpecApp");

      // Empty HDT falls back to local unscoped TargetTransport
      let fallbackUnscopedCalled = false;
      const emptyHdt = makeFakeHDTTransport({ id: "hdt", listClients: async () => [] });
      const fallbackTarget = makeTargetTransport({
        id: "adb",
        listAvailableTargets: async () => {
          fallbackUnscopedCalled = true;
          return [];
        },
      });
      await Effect.runPromise(
        Effect.gen(function*() {
          const connector = yield* makeEffectConnector([emptyHdt, fallbackTarget]);
          return yield* connector.listClients;
        }),
      );
      assert.equal(fallbackUnscopedCalled, true);
    });

    it("falls back to unscoped TargetTransport probing via DebugRouter.identify when HDTTransport rejects, ignoring refused ports", async () => {
      const hdt = makeFakeHDTTransport({
        id: "hdt",
        listClients: async () => {
          throw new Error("HDT unavailable");
        },
      });

      const unscopedTarget = makeTargetTransport({
        id: "adb",
        listAvailableTargets: async () => [
          { deviceId: "dev-1", port: 8901 },
          { deviceId: "dev-1", port: 8902 },
        ],
        connect: async ({ port }) => {
          if (port === 8901) {
            throw new Error("ECONNREFUSED");
          }
          const mock = createMockLegacyConnection((msg, push) => {
            if (typeof msg === "object" && msg !== null && (msg as { event?: string }).event === "Initialize") {
              push({
                event: "Register",
                data: {
                  id: port,
                  info: { debugRouterId: "dr-8902", App: "FallbackApp" },
                },
              });
            }
          });
          return mock.connection;
        },
      });

      const clients = await Effect.runPromise(
        Effect.gen(function*() {
          const connector = yield* makeEffectConnector([hdt, unscopedTarget]);
          return yield* connector.listClients;
        }),
      );

      assert.equal(clients.length, 1);
      assert.equal(clients[0]?.id, ClientId.serialize("adb", "dev-1", 8902));
      assert.equal(clients[0]?.info["App"], "FallbackApp");
    });
  });

  it("coalesces concurrent listClients calls into a single underlying transport scan", async () => {
    let scanCount = 0;
    const clientId = ClientId.serialize("custom", "dev-1", 8901);
    const transport = makeClientTransport({
      id: "custom",
      listClients: async () => {
        scanCount += 1;
        await new Promise(resolve => setTimeout(resolve, 30));
        return [{ id: clientId, info: { debugRouterId: "dr-1" } }];
      },
    });

    const results = await Effect.runPromise(
      Effect.gen(function*() {
        const connector = yield* makeEffectConnector([transport]);
        return yield* Effect.all(
          [connector.listClients, connector.listClients, connector.listClients],
          { concurrency: "unbounded" },
        );
      }),
    );

    assert.equal(scanCount, 1);
    assert.equal(results.length, 3);
    for (const list of results) {
      assert.equal(list.length, 1);
      assert.equal(list[0]?.id, clientId);
    }
  });

  it("fails with InvalidClientId for malformed clientId and TransportNotFound for unknown transport", async () => {
    const transport = makeClientTransport({ id: "custom", listClients: async () => [] });

    const invalidExit = await Effect.runPromiseExit(
      Effect.gen(function*() {
        const connector = yield* makeEffectConnector([transport]);
        return yield* connector.client("not-a-valid-id");
      }),
    );
    assert.equal(Exit.isFailure(invalidExit), true);
    if (Exit.isFailure(invalidExit)) {
      const error = Cause.squash(invalidExit.cause);
      assert.equal(error instanceof EffectConnectorError, true);
      if (error instanceof EffectConnectorError) {
        assert.equal(error.reason, "InvalidClientId");
        assert.equal(error.clientId, "not-a-valid-id");
      }
    }

    const missingTransportExit = await Effect.runPromiseExit(
      Effect.gen(function*() {
        const connector = yield* makeEffectConnector([transport]);
        return yield* connector.client(ClientId.serialize("unknown", "dev-1", 8901));
      }),
    );
    assert.equal(Exit.isFailure(missingTransportExit), true);
    if (Exit.isFailure(missingTransportExit)) {
      const error = Cause.squash(missingTransportExit.cause);
      assert.equal(error instanceof EffectConnectorError, true);
      if (error instanceof EffectConnectorError) {
        assert.equal(error.reason, "TransportNotFound");
        assert.equal(error.transportId, "unknown");
      }
    }
  });

  it("executes withClient and bound client namespaces end-to-end and keeps cdp.subscribe connection alive for its Scope", async () => {
    const handles: MockConnectionHandle[] = [];
    const clientId = ClientId.serialize("mock", "dev-1", 8901);

    const transport = makeClientTransport({
      id: "mock",
      listClients: async () => [{ id: clientId, info: { debugRouterId: "dr-mock" } }],
      connect: async ({ port }: { port: ClientTarget }) => {
        const handle = createMockLegacyConnection((msg, push) => {
          if (typeof msg !== "object" || msg === null) return;
          const record = msg as {
            event?: string;
            data?: {
              type?: string;
              id?: number;
              data?: {
                session_id?: number;
                message?: { id?: number; method?: string; params?: unknown };
              };
            };
          };
          if (record.event !== "Customized" || !record.data) return;

          if (record.data.type === "ListSession") {
            push({
              event: "Customized",
              data: {
                type: "SessionList",
                ...(record.data.id === undefined ? {} : { id: record.data.id }),
                data: [{ session_id: 7, type: "lynx", url: "https://example.com/app.js" }],
              },
            });
            return;
          }

          if (record.data.type === "CDP") {
            const inner = record.data.data?.message;
            if (!inner) return;
            if (inner.method === "Runtime.evaluate") {
              push({
                event: "Customized",
                data: {
                  type: "CDP",
                  data: {
                    client_id: port,
                    session_id: record.data.data?.session_id ?? 7,
                    message: {
                      id: inner.id,
                      result: { value: 42 },
                    },
                  },
                },
              });
              return;
            }
            if (inner.method === "Page.startScreencast") {
              push({
                event: "Customized",
                data: {
                  type: "CDP",
                  data: {
                    client_id: port,
                    session_id: record.data.data?.session_id ?? 7,
                    message: {
                      method: "Page.screencastFrame",
                      params: { data: "base64-jpeg-frame" },
                    },
                  },
                },
              });
              return;
            }
            if (inner.method === "Page.screencastFrameAck" || inner.method === "Page.stopScreencast") {
              push({
                event: "Customized",
                data: {
                  type: "CDP",
                  data: {
                    client_id: port,
                    session_id: record.data.data?.session_id ?? 7,
                    message: {
                      id: inner.id,
                      result: {},
                    },
                  },
                },
              });
              return;
            }
          }

          if (record.data.type === "App") {
            const inner = record.data.data?.message;
            if (!inner) return;
            push({
              event: "Customized",
              data: {
                type: "App",
                data: {
                  client_id: port,
                  session_id: -1,
                  message: {
                    id: inner.id,
                    result: { code: 0, payload: "ok" },
                  },
                },
              },
            });
          }
        });
        handles.push(handle);
        return handle.connection;
      },
    });

    const program = Effect.gen(function*() {
      const connector = yield* EffectConnector;
      const client = yield* connector.client(clientId);

      // 1. withClient + DebugRouter.listSessions
      const sessionsViaWithClient = yield* connector.withClient(clientId, DebugRouter.listSessions());
      assert.equal(sessionsViaWithClient.length, 1);
      assert.equal(sessionsViaWithClient[0]?.sessionId, 7);

      // 2. client.debugRouter.listSessions
      const sessions = yield* client.debugRouter.listSessions;
      assert.equal(sessions[0]?.url, "https://example.com/app.js");

      // 3. client.cdp.request
      const cdpResult = yield* client.cdp.request(7, "Runtime.evaluate", {
        params: { expression: "40 + 2" },
        schema: Schema.Struct({ value: Schema.Int }),
      });
      assert.equal(cdpResult.value, 42);

      // 4. client.app.request
      const appResult = yield* client.app.request("App.ping", {
        schema: Schema.Struct({ code: Schema.Int, payload: Schema.String }),
      });
      assert.equal(appResult.payload, "ok");

      // 5. client.screenshot.capture
      const shot = yield* client.screenshot.capture(7);
      assert.equal(shot.data, "base64-jpeg-frame");

      // 6. client.cdp.subscribe keeps connection alive for the full Scope and disposes cleanly on close
      const subScope = yield* Scope.make();
      const events = yield* client.cdp.subscribe("Console.messageAdded", { sessionId: 7 }).pipe(
        Effect.provideService(Scope.Scope, subScope),
      );
      const subHandle = handles[handles.length - 1]!;
      assert.equal(subHandle.isDisposed(), false);

      const collectedFiber = yield* events.pipe(
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );
      // Allow subscription fiber to start pulling.
      yield* Effect.yieldNow;

      subHandle.push({
        event: "Customized",
        data: {
          type: "CDP",
          data: {
            client_id: 8901,
            session_id: 7,
            message: { method: "Console.messageAdded", params: { text: "one" } },
          },
        },
      });
      subHandle.push({
        event: "Customized",
        data: {
          type: "CDP",
          data: {
            client_id: 8901,
            session_id: 7,
            message: { method: "Console.messageAdded", params: { text: "two" } },
          },
        },
      });

      const collected = yield* Fiber.join(collectedFiber);
      assert.deepEqual(collected, [{ text: "one" }, { text: "two" }]);
      assert.equal(subHandle.isDisposed(), false);

      yield* Scope.close(subScope, Exit.void);
      return subHandle;
    });

    const subHandle = await Effect.runPromise(
      program.pipe(Effect.provide(layerFromTransports([transport]))),
    );
    assert.equal(subHandle.isDisposed(), true);
  });

  it("closes transports on release when using layerScopedTransports", async () => {
    let closed = false;
    const transport = makeClientTransport({
      id: "scoped",
      listClients: async () => [],
      close: async () => {
        closed = true;
      },
    });

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const ctx = yield* Layer.build(layerScopedTransports([transport]));
          assert.equal(closed, false);
          assert.ok(ctx);
        }),
      ),
    );
    assert.equal(closed, true);
  });

  it("operates over real DevtoolDaemon + DaemonTransport with identify and collision-free concurrent CDP requests", async () => {
    const cdpReceivedIds: number[] = [];
    const fakeAndroid: TargetTransport = {
      id: "android",
      close: async () => {},
      listAvailableTargets: async () => [{ deviceId: "pixel-9", port: 8912 }],
      connect: async <TInput, TOutput>(options: TransportConnectOptions) => {
        const handle = createMockLegacyConnection((message, push) => {
          const msg = message as {
            event?: string;
            data?: { type?: string; data?: { session_id?: number; message?: { id?: number; method?: string } } };
          };
          if (msg.event === "Initialize") {
            queueMicrotask(() => {
              push({
                event: "Register",
                data: {
                  id: Number(options.port),
                  info: { App: "DaemonBackedApp", osType: "Android", debugRouterId: "dr-pixel-9" },
                },
              });
            });
            return;
          }
          if (msg.event === "Customized" && msg.data?.type === "CDP") {
            const inner = msg.data.data?.message;
            if (inner?.id !== undefined) {
              cdpReceivedIds.push(inner.id);
              // Delay first reply slightly so both concurrent subscribers overlap on the daemon pool.
              setTimeout(() => {
                push({
                  event: "Customized",
                  data: {
                    type: "CDP",
                    data: {
                      client_id: options.port,
                      session_id: msg.data?.data?.session_id ?? -1,
                      message: { id: inner.id, result: { echoedMethod: inner.method } },
                    },
                  },
                });
              }, inner.method === "Runtime.slow" ? 25 : 5);
            }
          }
        });
        return handle.connection as LegacyConnection<TOutput, TInput>;
      },
    };

    const daemon = new DevtoolDaemon([fakeAndroid]);
    const daemonPort = await daemon.start(0);
    const daemonTransport = new DaemonTransport(daemonPort);

    try {
      await Effect.runPromise(
        Effect.gen(function*() {
          const connector = yield* EffectConnector;
          const discovered = yield* connector.listClients;
          assert.equal(discovered.length, 1);
          assert.equal(discovered[0]!.id, "android:pixel-9:8912");
          assert.ok(Array.isArray(discovered.transports));
          assert.ok(discovered.transports.includes("android"));

          const bound = yield* connector.client("android:pixel-9:8912");
          const info = yield* bound.debugRouter.identify;
          assert.equal(info.App, "DaemonBackedApp");

          // Two concurrent bound CDP requests open two DaemonTransport WS subscriptions to the same pooled target.
          const [slowRes, fastRes] = yield* Effect.all(
            [
              bound.cdp.request(3, "Runtime.slow", {
                schema: Schema.Struct({ echoedMethod: Schema.String }),
              }),
              bound.cdp.request(3, "Runtime.fast", {
                schema: Schema.Struct({ echoedMethod: Schema.String }),
              }),
            ],
            { concurrency: 2 },
          );

          assert.equal(slowRes.echoedMethod, "Runtime.slow");
          assert.equal(fastRes.echoedMethod, "Runtime.fast");
          assert.equal(new Set(cdpReceivedIds).size, 2);
        }).pipe(Effect.provide(layerScopedTransports([daemonTransport]))),
      );
    } finally {
      await daemon.close();
    }
  });

  it("fails direct discovery when all target probes stall and deduplicates duplicate client IDs first-wins", async () => {
    const stallingTarget: TargetTransport = {
      id: "stalled",
      close: async () => {},
      listAvailableTargets: async () => [{ deviceId: "dev-stall", port: 8999 }],
      connect: async <TInput, TOutput>() => {
        const handle = createMockLegacyConnection();
        // Never responds to Initialize -> Register times out.
        return handle.connection as LegacyConnection<TOutput, TInput>;
      },
    };

    const stallErr = await Effect.runPromise(
      Effect.gen(function*() {
        const connector = yield* makeEffectConnector([stallingTarget], { registerTimeout: "30 millis" });
        return yield* connector.listClients.pipe(Effect.flip);
      }),
    );
    assert.equal(stallErr.reason, "DiscoveryFailed");

    const dupA = makeClientTransport({
      id: "reg-a",
      listClients: async () => [{ id: "reg-a:dev:8901", info: { source: "first" } }],
    });
    const dupB = makeClientTransport({
      id: "reg-b",
      listClients: async () => [{ id: "reg-a:dev:8901", info: { source: "second" } }],
    });
    const deduped = await Effect.runPromise(
      Effect.gen(function*() {
        const connector = yield* makeEffectConnector([dupA, dupB]);
        return yield* connector.listClients;
      }),
    );
    assert.equal(deduped.length, 1);
    assert.equal(deduped[0]!.info.source, "first");
    assert.deepEqual(deduped.transports, ["reg-a", "reg-b"]);
  });
  it("keeps shared listClients discovery running when first waiter cancels and interrupts scan only when all waiters cancel", async () => {
    let scanCount = 0;
    const clientId = ClientId.serialize("custom", "dev-1", 8901);

    // (a) Waiter 1 cancels at 20ms while Waiter 2 succeeds at 80ms with only 1 underlying scan.
    const slowTransport = makeClientTransport({
      id: "custom",
      listClients: async () => {
        scanCount += 1;
        await new Promise(resolve => setTimeout(resolve, 80));
        return [{ id: clientId, info: { debugRouterId: "dr-1" } }];
      },
    });

    const resultA = await Effect.runPromise(
      Effect.gen(function*() {
        const connector = yield* makeEffectConnector([slowTransport]);
        const waiter1 = yield* connector.listClients.pipe(
          Effect.timeoutOption("20 millis"),
          Effect.forkChild,
        );
        const waiter2 = yield* connector.listClients.pipe(
          Effect.forkChild,
        );
        const [r1, r2] = yield* Effect.all([Fiber.join(waiter1), Fiber.join(waiter2)]);
        return { r1, r2 };
      }),
    );

    assert.equal(scanCount, 1);
    assert.equal(resultA.r1._tag, "None");
    assert.equal(resultA.r2.length, 1);
    assert.equal(resultA.r2[0]?.id, clientId);

    // (b) Both Waiter 1 and Waiter 2 cancel -> scan fiber is interrupted promptly and Waiter 3 starts a fresh scan.
    let probeStarts = 0;
    let probeInterrupted = false;
    const interruptibleTarget = makeTargetTransport({
      id: "adb",
      listAvailableTargets: async () => [{ deviceId: "dev-1", port: 8901 }],
      connect: async ({ port }) => {
        const handle = createMockLegacyConnection((msg, push) => {
          if (typeof msg === "object" && msg !== null && (msg as { event?: string }).event === "Initialize") {
            push({
              event: "Register",
              data: { id: port, info: { debugRouterId: "dr-fresh", App: "FreshApp" } },
            });
          }
        });
        return handle.connection;
      },
    });

    const waiter3Clients = await Effect.runPromise(
      Effect.gen(function*() {
        const connector = yield* makeEffectConnector([interruptibleTarget], {
          registerTimeout: "5 seconds",
          connectTarget: (transport, target) =>
            Effect.gen(function*() {
              const currentAttempt = ++probeStarts;
              if (currentAttempt === 1) {
                return yield* Effect.never.pipe(
                  Effect.onInterrupt(() =>
                    Effect.sync(() => {
                      probeInterrupted = true;
                    })
                  ),
                );
              }
              return yield* connectLegacyTransport(transport, {
                deviceId: target.deviceId,
                port: target.port,
              }).pipe(Effect.map(conn => ({ ...conn, protocolClientId: target.port })));
            }),
        });
        const w1 = yield* connector.listClients.pipe(Effect.forkChild);
        const w2 = yield* connector.listClients.pipe(Effect.forkChild);
        yield* Effect.sleep("20 millis");
        yield* Fiber.interrupt(w1);
        yield* Fiber.interrupt(w2);
        // Waiter 3 should start a fresh scan and succeed immediately.
        return yield* connector.listClients;
      }),
    );

    assert.equal(probeInterrupted, true);
    assert.equal(probeStarts, 2);
    assert.equal(waiter3Clients.length, 1);
    assert.equal(waiter3Clients[0]?.info["App"], "FreshApp");
  });

  it("distinguishes refused ports from ConnectTimeout, malformed Register, and partial availability during target probing", async () => {
    // 1. All ports refused -> []
    const allRefused = makeTargetTransport({
      id: "refused",
      listAvailableTargets: async () => [
        { deviceId: "dev-1", port: 8901 },
        { deviceId: "dev-1", port: 8902 },
      ],
      connect: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    const emptyList = await Effect.runPromise(
      Effect.gen(function*() {
        const connector = yield* makeEffectConnector([allRefused]);
        return yield* connector.listClients;
      }),
    );
    assert.deepEqual(emptyList, []);

    // 2. ConnectTimeout with 0 valid clients -> fails DiscoveryFailed preserving cause
    const connectTimeoutTarget = makeTargetTransport({
      id: "slow-dial",
      listAvailableTargets: async () => [{ deviceId: "dev-1", port: 8901 }],
      connect: async () => new Promise(() => {}),
    });
    const timeoutErr = await Effect.runPromise(
      Effect.gen(function*() {
        const connector = yield* makeEffectConnector([connectTimeoutTarget], {
          setupTimeout: "25 millis",
          registerTimeout: "5 seconds",
        });
        return yield* connector.listClients.pipe(Effect.flip);
      }),
    );
    assert.equal(timeoutErr.reason, "DiscoveryFailed");
    assert.ok(timeoutErr.cause !== undefined);

    // 3. Malformed Register with 0 valid clients -> fails DiscoveryFailed
    const malformedTarget = makeTargetTransport({
      id: "malformed",
      listAvailableTargets: async () => [{ deviceId: "dev-1", port: 8901 }],
      connect: async () => {
        const handle = createMockLegacyConnection((msg, push) => {
          if (typeof msg === "object" && msg !== null && (msg as { event?: string }).event === "Initialize") {
            push({ event: "Register", data: { id: "not-valid-info", info: 12345 } });
          }
        });
        return handle.connection;
      },
    });
    const malformedErr = await Effect.runPromise(
      Effect.gen(function*() {
        const connector = yield* makeEffectConnector([malformedTarget]);
        return yield* connector.listClients.pipe(Effect.flip);
      }),
    );
    assert.equal(malformedErr.reason, "DiscoveryFailed");
    assert.ok(malformedErr.cause !== undefined);

    // 4. 1 port ConnectTimeout + 1 port valid Register -> returns the 1 valid client
    const partialTarget = makeTargetTransport({
      id: "partial",
      listAvailableTargets: async () => [
        { deviceId: "dev-1", port: 8901 },
        { deviceId: "dev-1", port: 8902 },
      ],
      connect: async ({ port }) => {
        if (port === 8901) {
          return new Promise(() => {});
        }
        const handle = createMockLegacyConnection((msg, push) => {
          if (typeof msg === "object" && msg !== null && (msg as { event?: string }).event === "Initialize") {
            push({
              event: "Register",
              data: { id: port, info: { debugRouterId: "dr-ok", App: "HealthyApp" } },
            });
          }
        });
        return handle.connection;
      },
    });
    const partialClients = await Effect.runPromise(
      Effect.gen(function*() {
        const connector = yield* makeEffectConnector([partialTarget], {
          setupTimeout: "25 millis",
          registerTimeout: "200 millis",
        });
        return yield* connector.listClients;
      }),
    );
    assert.equal(partialClients.length, 1);
    assert.equal(partialClients[0]?.id, ClientId.serialize("partial", "dev-1", 8902));
    assert.equal(partialClients[0]?.info["App"], "HealthyApp");
  });

  it("shares a single physical connection across 10 concurrent direct-mode cdp.request calls with mid-flight cancellations", async () => {
    let connectCount = 0;
    let activeConnections = 0;
    const handles: MockConnectionHandle[] = [];
    const clientId = ClientId.serialize("exclusive", "dev-1", 8901);

    const exclusiveTransport = makeClientTransport({
      id: "exclusive",
      listClients: async () => [{ id: clientId, info: { debugRouterId: "dr-excl" } }],
      connect: async ({ port }: { port: ClientTarget }) => {
        connectCount += 1;
        activeConnections += 1;
        if (activeConnections > 1) {
          throw new Error(`Exclusive port violated: activeConnections=${activeConnections}`);
        }
        const handle = createMockLegacyConnection((msg, push) => {
          if (typeof msg !== "object" || msg === null) return;
          const record = msg as {
            event?: string;
            data?: {
              type?: string;
              data?: { session_id?: number; message?: { id?: number; method?: string; params?: { idx?: number } } };
            };
          };
          if (record.event === "Customized" && record.data?.type === "CDP") {
            const inner = record.data.data?.message;
            if (inner?.id !== undefined) {
              setTimeout(() => {
                push({
                  event: "Customized",
                  data: {
                    type: "CDP",
                    data: {
                      client_id: port,
                      session_id: record.data?.data?.session_id ?? 1,
                      message: { id: inner.id, result: { idx: inner.params?.idx ?? -1 } },
                    },
                  },
                });
              }, 35);
            }
          }
        });
        handles.push(handle);
        return handle.connection;
      },
    });

    const results = await Effect.runPromise(
      Effect.gen(function*() {
        const connector = yield* EffectConnector;
        const client = yield* connector.client(clientId);

        const fibers = yield* Effect.forEach(
          Array.from({ length: 10 }, (_, idx) => idx),
          idx =>
            client.cdp.request(1, "Runtime.evaluate", {
              params: { idx },
              schema: Schema.Struct({ idx: Schema.Int }),
            }).pipe(Effect.forkChild),
        );

        // Cancel 5 of the 10 calls mid-flight.
        yield* Effect.sleep("10 millis");
        yield* Effect.forEach(fibers.slice(0, 5), f => Fiber.interrupt(f), { concurrency: "unbounded" });

        // Remaining 5 must all succeed on the shared physical connection.
        return yield* Effect.forEach(fibers.slice(5), f => Fiber.join(f), { concurrency: "unbounded" });
      }).pipe(Effect.provide(layerFromTransports([exclusiveTransport]))),
    );

    assert.equal(connectCount, 1);
    assert.equal(handles.length, 1);
    assert.equal(handles[0]!.isDisposed(), true);
    assert.deepEqual(
      results.map(r => r.idx),
      [5, 6, 7, 8, 9],
    );
  });

  it("pins pooled connection with pool.lease during slow cdp.request longer than idleGrace", async () => {
    let disposedDuringRequest = false;
    let requestFinished = false;
    let connectCount = 0;
    const clientId = ClientId.serialize("slow-cdp", "dev-1", 8901);

    const transport: TargetTransport = {
      id: "slow-cdp",
      async close() {},
      async listAvailableTargets() {
        return [{ deviceId: "dev-1", port: 8901 }];
      },
      async connect<TInput, TOutput>({ port }: TransportConnectOptions) {
        connectCount += 1;
        const handle = createMockLegacyConnection((msg, push) => {
          if (typeof msg !== "object" || msg === null) return;
          const record = msg as {
            event?: string;
            data?: {
              type?: string;
              data?: { session_id?: number; message?: { id?: number; method?: string } };
            };
          };
          if (record.event === "Customized" && record.data?.type === "CDP") {
            const inner = record.data.data?.message;
            if (inner?.id !== undefined) {
              setTimeout(() => {
                push({
                  event: "Customized",
                  data: {
                    type: "CDP",
                    data: {
                      client_id: port,
                      session_id: record.data?.data?.session_id ?? 1,
                      message: { id: inner.id, result: { value: "ok-after-80ms" } },
                    },
                  },
                });
              }, 80);
            }
          }
        });
        const origDispose = handle.connection[Symbol.asyncDispose].bind(handle.connection);
        const wrapped: LegacyConnection<TOutput, TInput> = {
          readable: handle.connection.readable as ReadableStream<TOutput>,
          writable: handle.connection.writable as WritableStream<TInput>,
          async [Symbol.asyncDispose]() {
            if (!requestFinished) {
              disposedDuringRequest = true;
            }
            await origDispose();
          },
        };
        return wrapped;
      },
    };

    const result = await Effect.runPromise(
      Effect.gen(function*() {
        const connector = yield* makeEffectConnector([transport], {
          idleGrace: "20 millis",
        });
        const client = yield* connector.client(clientId);
        const res = yield* client.cdp.request(1, "Runtime.evaluate", {
          params: { expression: "'ok-after-80ms'" },
          schema: Schema.Struct({ value: Schema.String }),
        });
        requestFinished = true;
        return res;
      }),
    );

    assert.equal(connectCount, 1);
    assert.equal(disposedDuringRequest, false);
    assert.equal(result.value, "ok-after-80ms");
  });
});
