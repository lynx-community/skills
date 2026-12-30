// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Cause, ConfigProvider, Effect, Exit, Fiber, Layer, Scope, Stream } from "effect";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DevtoolDaemon } from "../src/daemon/server.ts";
import * as Cdp from "../src/effect/cdp.ts";
import { ProtocolConnection } from "../src/effect/connection.ts";
import { EffectConnector } from "../src/effect/connector.ts";
import {
  connectTcpRaw,
  EffectTransportError,
  layerConnectorFromEffectTransports,
  makeDesktopEffectTransport,
  toLegacyTargetTransport,
} from "../src/effect/transport.ts";
import { DaemonTransport } from "../src/transport/daemon.ts";
import { encodePeertalkMessage } from "../src/transport/peertalk.ts";

interface PeertalkServerController {
  readonly port: number;
  readonly sockets: Set<net.Socket>;
  close(): Promise<void>;
}

/**
 * Starts a real ephemeral loopback TCP server speaking 20-byte Peertalk frames.
 */
async function startPeertalkServer(
  onMessage: (message: unknown, socket: net.Socket) => void,
): Promise<PeertalkServerController> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer(socket => {
    socket.setNoDelay(true);
    sockets.add(socket);
    socket.once("close", () => {
      sockets.delete(socket);
    });

    let buffer = Buffer.alloc(0);
    socket.on("data", chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 20) {
        const messageLength = buffer.readUInt32BE(12);
        const payloadSize = buffer.readUInt32BE(16);
        const frameSize = 20 + payloadSize;
        if (messageLength !== payloadSize + 4 && messageLength !== frameSize) {
          socket.destroy(new Error(`Invalid Peertalk frame length: ${messageLength}`));
          return;
        }
        if (buffer.length < frameSize) {
          break;
        }
        const payload = buffer.subarray(20, frameSize).toString("utf8");
        buffer = buffer.subarray(frameSize);
        onMessage(JSON.parse(payload), socket);
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  assert(address !== null && typeof address !== "string");

  return {
    port: address.port,
    sockets,
    close: async () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>(resolve => {
        server.close(() => resolve());
      });
    },
  };
}

function sendPeertalk(socket: net.Socket, message: unknown): void {
  socket.write(encodePeertalkMessage(message));
}

async function getClosedEphemeralPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address !== null && typeof address !== "string");
  const { port } = address;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

test("connectTcpRaw + DesktopEffectTransport decodes split and coalesced Peertalk frames and multiplexes out-of-order Cdp.request", async t => {
  const heldRequests: Array<{ id: number; method: string; sessionId: number; socket: net.Socket }> = [];

  const server = await startPeertalkServer((raw, socket) => {
    const msg = raw as {
      event?: string;
      data?: { type?: string; data?: { message?: string; session_id?: number } };
    };
    if (msg.event === "Customized" && msg.data?.type === "CDP") {
      const rawCdp = msg.data.data?.message;
      const cdp = (typeof rawCdp === "string" ? JSON.parse(rawCdp) : rawCdp) as { id: number; method: string };
      const sessionId = msg.data.data?.session_id ?? 1;
      heldRequests.push({ id: cdp.id, method: cdp.method, sessionId, socket });

      if (heldRequests.length === 2) {
        const [first, second] = heldRequests;
        assert(first !== undefined && second !== undefined);

        // Send the SECOND response FIRST, split across tiny partial TCP chunks (splitting the 20-byte header and payload).
        const secondFrame = Buffer.from(
          encodePeertalkMessage({
            event: "Customized",
            data: {
              type: "CDP",
              data: {
                session_id: second.sessionId,
                message: JSON.stringify({ id: second.id, result: { order: "second-first", method: second.method } }),
              },
            },
          }),
        );

        // Coalesce an unrelated notification frame + the FIRST response into a single TCP write.
        const extraNotice = Buffer.from(
          encodePeertalkMessage({
            event: "Customized",
            data: {
              type: "CDP",
              data: {
                session_id: first.sessionId,
                message: JSON.stringify({ method: "Runtime.consoleAPICalled", params: { type: "log" } }),
              },
            },
          }),
        );
        const firstFrame = Buffer.from(
          encodePeertalkMessage({
            event: "Customized",
            data: {
              type: "CDP",
              data: {
                session_id: first.sessionId,
                message: JSON.stringify({ id: first.id, result: { order: "first-second", method: first.method } }),
              },
            },
          }),
        );

        const parts = [
          secondFrame.subarray(0, 7),
          secondFrame.subarray(7, 20),
          secondFrame.subarray(20, 29),
          secondFrame.subarray(29),
        ];

        let idx = 0;
        const pump = () => {
          if (idx < parts.length) {
            socket.write(parts[idx]!);
            idx += 1;
            setImmediate(pump);
          } else {
            socket.write(Buffer.concat([extraNotice, firstFrame]));
          }
        };
        setImmediate(pump);
      }
    }
  });
  t.after(() => server.close());

  const transport = makeDesktopEffectTransport({
    takeoverHDT: false,
    resolvePorts: () => [server.port],
  });

  const [res1, res2] = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function*() {
        const protocol = yield* transport.connectProtocol({
          deviceId: "localhost",
          port: server.port,
        });
        return yield* Effect.all(
          [
            Cdp.request(1, "Runtime.evaluate", { params: { expression: "1" } }),
            Cdp.request(1, "Page.getResourceTree"),
          ],
          { concurrency: "unbounded" },
        ).pipe(Effect.provideService(ProtocolConnection, protocol));
      }),
    ),
  );

  assert.deepEqual(res1, { order: "first-second", method: "Runtime.evaluate" });
  assert.deepEqual(res2, { order: "second-first", method: "Page.getResourceTree" });
});

test("failed TCP connect fails with EffectTransportError(ConnectFailed) and does NOT overwrite LatestDriverProcess", async t => {
  const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "effect-transport-home-"));
  const debugRouterDir = path.join(tempHome, ".DebugRouterConnector");
  const latestFile = path.join(debugRouterDir, "LatestDriverProcess");
  await fs.mkdir(debugRouterDir, { recursive: true });
  await fs.writeFile(latestFile, "sentinel-pid", "utf-8");

  const prevHome = process.env["HOME"];
  const prevUserProfile = process.env["USERPROFILE"];
  process.env["HOME"] = tempHome;
  process.env["USERPROFILE"] = tempHome;
  t.after(async () => {
    if (prevHome === undefined) {
      delete process.env["HOME"];
    } else {
      process.env["HOME"] = prevHome;
    }
    if (prevUserProfile === undefined) {
      delete process.env["USERPROFILE"];
    } else {
      process.env["USERPROFILE"] = prevUserProfile;
    }
    await fs.rm(tempHome, { recursive: true, force: true });
  });

  const closedPort = await getClosedEphemeralPort();
  const transport = makeDesktopEffectTransport({
    takeoverHDT: true,
    resolvePorts: () => [closedPort],
  });

  const exit = await Effect.runPromiseExit(
    Effect.scoped(
      transport.connectProtocol({
        deviceId: "localhost",
        port: closedPort,
      }),
    ),
  );

  assert(Exit.isFailure(exit));
  const err = await Effect.runPromise(
    Effect.scoped(
      transport.connectProtocol({
        deviceId: "localhost",
        port: closedPort,
      }),
    ).pipe(Effect.flip),
  );
  assert(err instanceof EffectTransportError);
  assert.equal(err.reason, "ConnectFailed");
  assert.equal(err.transportId, "desktop");
  assert.equal(err.deviceId, "localhost");
  assert.equal(err.port, closedPort);

  // LatestDriverProcess must NOT have been overwritten on failed TCP connect.
  const contentAfterFail = await fs.readFile(latestFile, "utf-8");
  assert.equal(contentAfterFail, "sentinel-pid");
});

test("invalid desktop target fails with EffectTransportError(InvalidTarget)", async () => {
  const transport = makeDesktopEffectTransport({ takeoverHDT: false });

  const badDevice = await Effect.runPromise(
    Effect.scoped(transport.connectRaw({ deviceId: "remote-host", port: 8901 })).pipe(Effect.flip),
  );
  assert(badDevice instanceof EffectTransportError);
  assert.equal(badDevice.reason, "InvalidTarget");

  const badPort = await Effect.runPromise(
    Effect.scoped(transport.connectRaw({ deviceId: "localhost", port: "not-a-port" })).pipe(Effect.flip),
  );
  assert(badPort instanceof EffectTransportError);
  assert.equal(badPort.reason, "InvalidTarget");
});

test("interrupting a TCP dial or closing its Scope destroys the socket cleanly", async t => {
  let serverClosedSocket = false;
  let serverAcceptedResolve: (() => void) | undefined;
  const serverAccepted = new Promise<void>(resolve => {
    serverAcceptedResolve = resolve;
  });
  let serverClosedResolve: (() => void) | undefined;
  const serverClosed = new Promise<void>(resolve => {
    serverClosedResolve = resolve;
  });

  const server = net.createServer(socket => {
    serverAcceptedResolve?.();
    socket.once("close", () => {
      serverClosedSocket = true;
      serverClosedResolve?.();
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address !== null && typeof address !== "string");
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  // 1. Scope release destroys the connected socket cleanly.
  await Effect.runPromise(
    Effect.gen(function*() {
      const scope = yield* Scope.make();
      yield* connectTcpRaw({
        transportId: "desktop",
        host: "127.0.0.1",
        port: address.port,
        deviceId: "localhost",
      }).pipe(Effect.provideService(Scope.Scope, scope));
      yield* Effect.promise(() => serverAccepted);
      yield* Scope.close(scope, Exit.void);
    }),
  );
  await serverClosed;
  assert.equal(serverClosedSocket, true);

  // 2. Interrupting a hanging/slow dial fiber terminates promptly without leaking.
  const dialExit = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function*() {
        const fiber = yield* Effect.forkScoped(
          connectTcpRaw({
            transportId: "desktop",
            host: "192.0.2.1",
            port: 65000,
            deviceId: "localhost",
            setupTimeout: "5 seconds",
          }),
        );
        yield* Effect.sleep("20 millis");
        yield* Fiber.interrupt(fiber);
        return yield* Fiber.await(fiber);
      }),
    ),
  );
  assert(Exit.isFailure(dialExit));
});

test("layerConnectorFromEffectTransports discovers loopback Peertalk server and runs DebugRouter.listSessions + Cdp.request", async t => {
  const server = await startPeertalkServer((raw, socket) => {
    const msg = raw as {
      event?: string;
      data?: {
        id?: number;
        type?: string;
        data?: { message?: string; session_id?: number };
      };
    };

    if (msg.event === "Initialize") {
      sendPeertalk(socket, {
        event: "Register",
        data: {
          id: server.port,
          info: {
            debugRouterId: "dr-loopback-1",
            App: "EffectDesktopApp",
            AppVersion: "1.0.0",
            deviceModel: "LoopbackHost",
            osType: "Linux",
          },
        },
      });
      return;
    }

    if (msg.event === "Customized" && msg.data?.type === "ListSession") {
      sendPeertalk(socket, {
        event: "Customized",
        data: {
          type: "SessionList",
          id: msg.data.id,
          data: [
            { session_id: 7, type: "lynx", url: "https://example.com/card.js" },
          ],
        },
      });
      return;
    }

    if (msg.event === "Customized" && msg.data?.type === "CDP") {
      const rawCdp = msg.data.data?.message;
      const cdp = (typeof rawCdp === "string" ? JSON.parse(rawCdp) : rawCdp) as { id: number; method: string };
      sendPeertalk(socket, {
        event: "Customized",
        data: {
          type: "CDP",
          data: {
            session_id: msg.data.data?.session_id ?? 7,
            message: JSON.stringify({
              id: cdp.id,
              result: { value: "pong-from-effect-tcp" },
            }),
          },
        },
      });
    }
  });
  t.after(() => server.close());

  const desktopTransport = makeDesktopEffectTransport({
    takeoverHDT: false,
    resolvePorts: () => [server.port],
  });

  const layer = layerConnectorFromEffectTransports([desktopTransport], {
    closeTransportsOnRelease: true,
  });

  const result = await Effect.runPromise(
    Effect.gen(function*() {
      const connector = yield* EffectConnector;
      const clients = yield* connector.listClients;
      assert.equal(clients.length, 1);
      const client = clients[0]!;
      assert.equal(client.info["App"], "EffectDesktopApp");

      const sessions = yield* client.debugRouter.listSessions;
      const cdpResult = yield* client.cdp.request(7, "Runtime.evaluate", {
        params: { expression: "'ping'" },
      });
      return { sessions, cdpResult };
    }).pipe(Effect.provide(layer)),
  );

  assert.equal(result.sessions.length, 1);
  assert.equal(result.sessions[0]!.sessionId, 7);
  assert.equal(result.sessions[0]!.url, "https://example.com/card.js");
  assert.deepEqual(result.cdpResult, { value: "pong-from-effect-tcp" });
});

test("toLegacyTargetTransport integrates seamlessly with DevtoolDaemon (listClients + subscribe)", async t => {
  const server = await startPeertalkServer((raw, socket) => {
    const msg = raw as {
      event?: string;
      data?: {
        id?: number;
        type?: string;
        data?: { message?: string; session_id?: number };
      };
    };

    if (msg.event === "Initialize") {
      sendPeertalk(socket, {
        event: "Register",
        data: {
          client_id: server.port,
          info: {
            App: "DaemonEffectApp",
            AppVersion: "2.0.0",
          },
        },
      });
      return;
    }

    if (msg.event === "Customized" && msg.data?.type === "CDP") {
      const cdp = JSON.parse(msg.data.data?.message ?? "{}") as { id: number };
      sendPeertalk(socket, {
        event: "Customized",
        data: {
          type: "CDP",
          data: {
            session_id: msg.data.data?.session_id ?? 1,
            message: JSON.stringify({
              id: cdp.id,
              result: { ok: true },
            }),
          },
        },
      });
    }
  });
  t.after(() => server.close());

  const legacyTransport = toLegacyTargetTransport(
    makeDesktopEffectTransport({
      takeoverHDT: false,
      resolvePorts: () => [server.port],
    }),
  );

  const daemon = new DevtoolDaemon([legacyTransport]);
  const daemonPort = await daemon.start(0);
  t.after(() => daemon.close());

  const daemonTransport = new DaemonTransport(daemonPort);
  t.after(() => daemonTransport.close());

  const clients = await daemonTransport.listClients();
  assert.equal(clients.length, 1);
  assert.equal(clients[0]!.info["App"], "DaemonEffectApp");

  const conn = await daemonTransport.connect({
    transportId: "desktop",
    deviceId: "localhost",
    port: server.port,
  });
  t.after(() => conn[Symbol.asyncDispose]());

  const reader = conn.readable.getReader();
  const writer = conn.writable.getWriter();
  try {
    await writer.write({
      event: "Customized",
      data: {
        type: "CDP",
        sender: server.port,
        data: {
          session_id: 1,
          message: JSON.stringify({ id: 42, method: "Runtime.enable" }),
        },
      },
    });

    // Read until we receive the CDP response (skipping any Register event pushed on subscribe).
    let matched: unknown;
    for (let i = 0; i < 5; i++) {
      const { value, done } = await reader.read();
      assert.equal(done, false);
      const envelope = value as { event?: string; data?: { type?: string; data?: { message?: string } } };
      if (envelope.event === "Customized" && envelope.data?.type === "CDP") {
        matched = JSON.parse(envelope.data.data?.message ?? "{}");
        break;
      }
    }
    assert.deepEqual(matched, { id: 42, result: { ok: true } });
  } finally {
    reader.releaseLock();
    writer.releaseLock();
  }
});

test("survives peer TCP reset before readable subscribes and closes custom effectTransports on layer release", async t => {
  let peerSocket: net.Socket | undefined;
  const resetServer = net.createServer(socket => {
    peerSocket = socket;
  });
  await new Promise<void>(resolve => resetServer.listen(0, "127.0.0.1", resolve));
  t.after(() => resetServer.close());
  const resetPort = (resetServer.address() as net.AddressInfo).port;

  let customClosed = 0;
  const baseDesktop = makeDesktopEffectTransport({
    takeoverHDT: false,
    resolvePorts: () => [resetPort],
  });
  const countedTransport = {
    ...baseDesktop,
    close: Effect.sync(() => {
      customClosed += 1;
    }),
  };

  // 1. Peer RST before readable subscription must not trigger uncaught 'error' and surfaces typed error or EOF.
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function*() {
        const raw = yield* countedTransport.connectRaw({
          deviceId: "localhost",
          port: resetPort,
        });
        // Trigger peer TCP RST strictly after connect succeeds and before readable subscribes.
        peerSocket?.resetAndDestroy();
        yield* Effect.promise(() => new Promise(resolve => setTimeout(resolve, 25)));
        const readExit = yield* raw.readable.pipe(Stream.runCollect, Effect.exit);
        assert.equal(
          Exit.isFailure(readExit) || (Exit.isSuccess(readExit) && readExit.value.length === 0),
          true,
        );
      }),
    ),
  );

  // 2. layerConnectorFromEffectTransports with closeTransportsOnRelease invokes effectTransport.close.
  await Effect.runPromise(
    Effect.scoped(
      Layer.build(
        layerConnectorFromEffectTransports([countedTransport], {
          closeTransportsOnRelease: true,
        }),
      ),
    ),
  );
  assert.equal(customClosed, 1);
});

test("toLegacyTargetTransport aborts a stalled write promptly via writable.abort and releases transport Scope", async () => {
  let writeStarted!: () => void;
  const writeStartedPromise = new Promise<void>(resolve => {
    writeStarted = resolve;
  });
  let writeInterrupted = false;
  let scopeReleased = false;

  const stalledTransport = {
    id: "stalled-effect",
    listAvailableTargets: Effect.succeed([{ deviceId: "localhost", port: 9900 }]),
    connectRaw: () =>
      Effect.gen(function*() {
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            scopeReleased = true;
          })
        );
        return {
          readable: Stream.never,
          write: () =>
            Effect.sync(() => {
              writeStarted();
            }).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  writeInterrupted = true;
                })
              ),
            ),
          close: Effect.void,
        };
      }),
    connectProtocol: () =>
      Effect.gen(function*() {
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            scopeReleased = true;
          })
        );
        return {
          protocolClientId: 9900,
          send: () =>
            Effect.sync(() => {
              writeStarted();
            }).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  writeInterrupted = true;
                })
              ),
            ),
          request: () => Effect.never,
          isClosed: Effect.succeed(false),
          closed: Effect.never,
          subscribe: Effect.succeed(Stream.never),
        };
      }),
    close: Effect.void,
  };

  const legacyTransport = toLegacyTargetTransport(stalledTransport);
  const conn = await legacyTransport.connect({ deviceId: "localhost", port: 9900 });
  const writer = conn.writable.getWriter();

  let writeRejected = false;
  const writePromise = writer.write({ hello: "stalled" }).catch(() => {
    writeRejected = true;
  });

  await writeStartedPromise;
  await writer.abort(new Error("abort stalled write")).catch(() => {});
  await writePromise;

  assert.equal(writeRejected, true);
  assert.equal(writeInterrupted, true);
  assert.equal(scopeReleased, true);
});

test("connectTcpRaw and DesktopEffectTransport reject NaN, -1, 0, and 65536 via typed EffectTransportError without Die", async () => {
  const desktop = makeDesktopEffectTransport({ takeoverHDT: false });

  for (const invalidPort of [Number.NaN, -1, 0, 65536, Number.POSITIVE_INFINITY]) {
    const rawExit = await Effect.runPromiseExit(
      Effect.scoped(
        connectTcpRaw({
          transportId: "desktop",
          host: "127.0.0.1",
          port: invalidPort,
          deviceId: "localhost",
        }),
      ),
    );
    assert.equal(Exit.isFailure(rawExit), true);
    if (Exit.isFailure(rawExit)) {
      assert.equal(Cause.hasDies(rawExit.cause), false);
      const squashed = Cause.squash(rawExit.cause);
      assert.ok(squashed instanceof EffectTransportError);
      assert.equal(squashed.reason, "InvalidTarget");
    }

    const desktopExit = await Effect.runPromiseExit(
      Effect.scoped(
        desktop.connectRaw({
          deviceId: "localhost",
          port: invalidPort,
        }),
      ),
    );
    assert.equal(Exit.isFailure(desktopExit), true);
    if (Exit.isFailure(desktopExit)) {
      assert.equal(Cause.hasDies(desktopExit.cause), false);
      const squashed = Cause.squash(desktopExit.cause);
      assert.ok(squashed instanceof EffectTransportError);
      assert.equal(squashed.reason, "InvalidTarget");
    }
  }
});

test("layerConnectorFromEffectTransports preserves injected ConfigProvider and cancels slow target enumeration with finalizers", async () => {
  const closedPort = await getClosedEphemeralPort();
  const customConfig = ConfigProvider.fromUnknown({
    LYNX_DEBUG_ROUTER_PORT: String(closedPort),
  });

  const desktop = makeDesktopEffectTransport({ takeoverHDT: false });
  const directTargets = await Effect.runPromise(
    desktop.listAvailableTargets.pipe(Effect.provide(ConfigProvider.layer(customConfig))),
  );
  assert.deepEqual(directTargets, [{ deviceId: "localhost", port: closedPort }]);

  const dialedPorts: Array<number | string> = [];
  const layer = layerConnectorFromEffectTransports([desktop], {
    connectTarget: (_transport, target) =>
      Effect.sync(() => {
        dialedPorts.push(target.port);
      }).pipe(
        Effect.andThen(
          Effect.fail(
            EffectTransportError.make({
              reason: "ConnectFailed",
              transportId: "desktop",
              deviceId: target.deviceId,
              port: target.port,
              message: "ECONNREFUSED",
            }),
          ),
        ),
      ) as never,
  });

  const listed = await Effect.runPromise(
    Effect.gen(function*() {
      const connector = yield* EffectConnector;
      return yield* connector.listClients;
    }).pipe(Effect.provide(layer), Effect.provide(ConfigProvider.layer(customConfig))),
  );
  assert.deepEqual(listed, []);
  assert.deepEqual(dialedPorts, [closedPort]);

  // Cancelling listClients at 40ms interrupts a 150ms native listAvailableTargets Effect and runs its finalizer!
  let finalizerRan = false;
  let completedLate = false;
  let connectAttempted = false;
  const slowTransport = {
    id: "slow-enum",
    listAvailableTargets: Effect.acquireUseRelease(
      Effect.void,
      () =>
        Effect.sleep("150 millis").pipe(
          Effect.andThen(
            Effect.sync(() => {
              completedLate = true;
              return [{ deviceId: "localhost", port: closedPort }] as const;
            }),
          ),
        ),
      () =>
        Effect.sync(() => {
          finalizerRan = true;
        }),
    ),
    connectRaw: desktop.connectRaw,
    connectProtocol: (opts: { readonly deviceId: string; readonly port: number | string }) =>
      Effect.sync(() => {
        connectAttempted = true;
      }).pipe(Effect.andThen(desktop.connectProtocol(opts))),
    close: Effect.void,
  };

  const slowLayer = layerConnectorFromEffectTransports([slowTransport]);
  await Effect.runPromise(
    Effect.gen(function*() {
      const connector = yield* EffectConnector;
      const timedOut = yield* connector.listClients.pipe(Effect.timeoutOption("40 millis"));
      assert.equal(timedOut._tag, "None");
      yield* Effect.sleep("140 millis");
    }).pipe(Effect.provide(slowLayer)),
  );
  assert.equal(finalizerRan, true);
  assert.equal(completedLate, false);
  assert.equal(connectAttempted, false);
});
