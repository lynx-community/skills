// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import assert from "node:assert/strict";
import { TransformStream } from "node:stream/web";
import { describe, test } from "node:test";
import { DevtoolDaemon } from "../src/daemon/server.ts";
import { ClientId, Connector } from "../src/index.ts";
import { AndroidTransport } from "../src/transport/android.ts";
import { DaemonTransport } from "../src/transport/daemon.ts";
import { DesktopTransport } from "../src/transport/desktop.ts";
import { HDTTransport } from "../src/transport/hdt.ts";

import { LynxSimulatorTransport } from "../src/transport/simulator.ts";
import {
  type Connection,
  DEFAULT_AVAILABLE_PORTS,
  type Transport,
  type TransportConnectOptions,
  type TransportTarget,
} from "../src/transport/transport.ts";

function createFakeConnection(port: number): Connection<unknown, unknown> {
  const { readable: toDevice, writable: toDeviceWritable } = new TransformStream<unknown>();
  const { readable: fromDevice, writable: fromDeviceWritable } = new TransformStream<unknown>();
  const writer = fromDeviceWritable.getWriter();

  void (async () => {
    try {
      for await (const msg of toDevice) {
        const parsed = msg as Record<string, unknown>;
        if (parsed["event"] === "Initialize") {
          await writer.write({
            event: "Register",
            data: {
              id: port,
              info: {
                App: `App-${port}`,
                AppVersion: "1.0.0",
                AppProcessName: `com.example.app.${port}`,
                debugRouterId: String(port),
                debugRouterVersion: "1.0",
                deviceModel: "TestDevice",
                network: "USB",
                osVersion: "14",
                sdkVersion: "3.0",
              },
            },
          });
        } else if (
          parsed["event"] === "Customized"
          && typeof parsed["data"] === "object"
          && parsed["data"] !== null
        ) {
          const data = parsed["data"] as Record<string, unknown>;
          if (data["type"] === "SetGlobalSwitch") {
            await writer.write({
              event: "Customized",
              data: {
                type: "SetGlobalSwitch",
                ...(data["id"] === undefined ? {} : { id: data["id"] }),
                data: { client_id: port, session_id: -1, message: "true" },
                sender: port,
              },
            });
          } else if (data["type"] === "ListSession") {
            await writer.write({
              event: "Customized",
              data: {
                type: "SessionList",
                ...(data["id"] === undefined ? {} : { id: data["id"] }),
                data: [{ session_id: 1, type: "lynx", url: `https://example.test/${port}` }],
                sender: port,
              },
            });
          }
        }
      }
    } catch {
      // stream closed
    } finally {
      await writer.close().catch(() => {});
    }
  })();

  return {
    readable: fromDevice,
    writable: toDeviceWritable,
    async [Symbol.asyncDispose]() {
      await writer.close().catch(() => {});
    },
  };
}

describe("AndroidTransport.parseAvailablePortsFromProcNet", () => {
  test("returns listening IPv4/IPv6 ports while excluding established (01) ports and non-LISTEN states", () => {
    const output = [
      "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
      // 8901 (22C5): listening + no 01 -> available
      "   0: 00000000:22C5 00000000:0000 0A 00000000:00000000 00:00000000 00000000 10194 0 12345",
      // 8902 (22C6): listening + active 01 connection -> occupied, must be excluded
      "   1: 00000000:22C6 00000000:0000 0A 00000000:00000000 00:00000000 00000000 10195 0 12346",
      "   2: 0100007F:22C6 0100007F:A1B2 01 00000000:00000000 00:00000000 00000000 10195 0 12347",
      // 8903 (22C7) only appears as remote port on an outbound socket -> ignored
      "   3: 0100007F:A1B2 0100007F:22C7 01 00000000:00000000 00:00000000 00000000 2000  0 12348",
      // 8905 (22C9): listening + TIME_WAIT (06) from a closed client -> available
      "   4: 00000000:22C9 00000000:0000 0A 00000000:00000000 00:00000000 00000000 10196 0 12349",
      "   5: 0100007F:22C9 0100007F:B1C2 06 00000000:00000000 00:00000000 00000000 0     0 0",
      "  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
      // 8904 (22C8): IPv6 listening -> available
      "   0: 00000000000000000000000000000000:22c8 00000000000000000000000000000000:0000 0a 00000000:00000000 00:00000000 00000000 10197 0 12350",
      // 8906 (22CA): IPv6 dual-stack listening + IPv4-mapped established -> occupied, excluded
      "   1: 00000000000000000000000000000000:22CA 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000 10198 0 12351",
      "   2: 0000000000000000FFFF00000100007F:22CA 0000000000000000FFFF00000100007F:C1D2 01 00000000:00000000 00:00000000 00000000 10198 0 12352",
    ].join("\r\n");

    assert.deepEqual(
      AndroidTransport.parseAvailablePortsFromProcNet(output, DEFAULT_AVAILABLE_PORTS),
      [8901, 8904, 8905],
    );
  });

  test("returns undefined when proc/net header is missing", () => {
    assert.equal(
      AndroidTransport.parseAvailablePortsFromProcNet("", DEFAULT_AVAILABLE_PORTS),
      undefined,
    );
    assert.equal(
      AndroidTransport.parseAvailablePortsFromProcNet(
        "cat: /proc/net/tcp: Permission denied\n",
        DEFAULT_AVAILABLE_PORTS,
      ),
      undefined,
    );
  });
});

describe("Transport capability decoupling & listAvailableTargets", () => {
  test("TargetTransport vs ClientTransport separation and removal of listDevices", async (t) => {
    const desktop = new DesktopTransport();
    const hdt = new HDTTransport(19783);
    const simulator = new LynxSimulatorTransport();
    const connector = new Connector([desktop]);

    assert.equal("listDevices" in connector, false);
    assert.equal("listDevices" in desktop, false);
    assert.equal("openApp" in connector, false);
    assert.equal("listAvailableApps" in connector, false);
    assert.equal("listClients" in desktop, false);
    assert.equal("listDevices" in hdt, false);
    assert.equal("listAvailableTargets" in hdt, false);
    assert.equal("listDevices" in simulator, false);
    assert.equal("listAvailableTargets" in simulator, false);

    assert.deepEqual(
      await desktop.listAvailableTargets(),
      DEFAULT_AVAILABLE_PORTS.map(port => ({ deviceId: "localhost", port })),
    );

    const prevPort = process.env["LYNX_DEBUG_ROUTER_PORT"];
    process.env["LYNX_DEBUG_ROUTER_PORT"] = "9123";
    t.after(() => {
      if (prevPort === undefined) delete process.env["LYNX_DEBUG_ROUTER_PORT"];
      else process.env["LYNX_DEBUG_ROUTER_PORT"] = prevPort;
    });
    assert.deepEqual(await desktop.listAvailableTargets(), [{ deviceId: "localhost", port: 9123 }]);
  });

  test("AndroidTransport.listAvailableTargets queries proc/net once per device, honors signal, and falls back on unreadable procfs", async () => {
    const transport = new AndroidTransport();
    const spawned: Array<{ serial: string; command: string | readonly string[] }> = [];
    let getDevicesCalls = 0;
    let closedCount = 0;

    Object.defineProperty(transport, "client", {
      value: {
        getDevices: async () => {
          getDevicesCalls += 1;
          return [{ serial: "dev-1" }, { serial: "dev-unreadable" }];
        },
        createAdb: async ({ serial }: { serial: string }) => ({
          subprocess: {
            noneProtocol: {
              spawn(command: string | readonly string[]) {
                spawned.push({ serial, command });
                const text = serial === "dev-1"
                  ? [
                    "  sl  local_address rem_address   st tx_queue rx_queue",
                    "   0: 00000000:22C5 00000000:0000 0A 00000000:00000000",
                    "   1: 00000000:22C6 00000000:0000 0A 00000000:00000000",
                    "   2: 0100007F:22C6 0100007F:9000 01 00000000:00000000",
                  ].join("\n")
                  : "cat: /proc/net/tcp: Permission denied\n";
                return {
                  wait: () => ({ toString: () => Promise.resolve(text) }),
                };
              },
            },
          },
          async close() {
            closedCount += 1;
          },
        }),
      },
    });

    const allTargets = await transport.listAvailableTargets();
    assert.equal(getDevicesCalls, 1);
    assert.equal(closedCount, 2);
    assert.deepEqual(spawned, [
      { serial: "dev-1", command: AndroidTransport.PROC_NET_COMMAND },
      { serial: "dev-unreadable", command: AndroidTransport.PROC_NET_COMMAND },
    ]);
    assert.deepEqual(allTargets, [
      { deviceId: "dev-1", port: 8901 },
      ...DEFAULT_AVAILABLE_PORTS.map(port => ({ deviceId: "dev-unreadable", port })),
    ]);

    const aborted = new AbortController();
    aborted.abort(new Error("caller canceled"));
    await assert.rejects(transport.listAvailableTargets({ signal: aborted.signal }), /caller canceled/u);
  });

  test("DevtoolDaemon preserves pooled clients, discovers new idle ports via DebugRouter, and never preempts externally occupied ports", async (t) => {
    const connectedPorts: number[] = [];
    // Simulate kernel TCP state:
    // - 8901: externally occupied (e.g. LDTC) -> st=0A + st=01 (never in daemon pool)
    // - 8902: initially idle -> st=0A, becomes st=01 once daemon connects
    // - 8903: launched later -> idle st=0A
    const externallyOccupied = new Set<number>([8901]);
    const daemonConnected = new Set<number>();
    const listeningPorts = new Set<number>([8901, 8902]);

    const transport: Transport = {
      id: "android",
      async close() {},
      async listAvailableTargets(): Promise<readonly TransportTarget[]> {
        return [...listeningPorts]
          .filter(port => !externallyOccupied.has(port) && !daemonConnected.has(port))
          .map(port => ({ deviceId: "pixel-9", port }));
      },
      async connect<TInput = unknown, TOutput = unknown>(
        options: TransportConnectOptions,
      ): Promise<Connection<TOutput, TInput>> {
        const port = Number(options.port);
        connectedPorts.push(port);
        daemonConnected.add(port);
        const conn = createFakeConnection(port) as Connection<TOutput, TInput>;
        return {
          readable: conn.readable,
          writable: conn.writable,
          async [Symbol.asyncDispose]() {
            daemonConnected.delete(port);
            await conn[Symbol.asyncDispose]();
          },
        };
      },
    };

    const daemon = new DevtoolDaemon([transport]);
    const daemonPort = await daemon.start(0);
    t.after(() => daemon.close());
    const connector = new Connector([new DaemonTransport(daemonPort)]);

    // 1st discovery: connects ONLY to idle 8902, gets authentic Register AppInfo, skips occupied 8901.
    const first = await connector.listClients();
    assert.deepEqual(connectedPorts, [8902]);
    assert.deepEqual(first.map(c => ({ id: c.id, app: c.info.App, sdk: c.info.sdkVersion })), [
      { id: "android:pixel-9:8902", app: "App-8902", sdk: "3.0" },
    ]);

    // 2nd discovery after 8903 launches: 8902 is now st=01 in kernel (so listAvailableTargets omits 8902),
    // yet DevtoolDaemon still reports 8902 from #deviceConnections and only probes newly available 8903!
    listeningPorts.add(8903);
    const second = await connector.listClients();
    assert.deepEqual(connectedPorts, [8902, 8903], "must not reconnect 8902 or preempt 8901");
    assert.deepEqual(second.map(c => c.id).sort(), [
      "android:pixel-9:8902",
      "android:pixel-9:8903",
    ]);

    // Explicit target connection (--client android:pixel-9:8901) still connects directly when requested.
    const sessions = await connector.sendListSessionMessage(ClientId.serialize("android", "pixel-9", 8901));
    assert.equal(connectedPorts.includes(8901), true);
    assert.deepEqual(sessions, [{ session_id: 1, type: "lynx", url: "https://example.test/8901" }]);
  });
});
