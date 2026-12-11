// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import assert from "node:assert/strict";
import { TransformStream } from "node:stream/web";
import { describe, test } from "node:test";
import { DevtoolDaemon } from "../src/daemon/server.ts";
import { Connector } from "../src/index.ts";
import { AndroidTransport } from "../src/transport/android.ts";
import { DaemonTransport } from "../src/transport/daemon.ts";
import {
  DEFAULT_DISCOVERY_PORTS,
  parseListeningPortsFromProcNet,
  PROC_NET_LISTENING_PORTS_COMMAND,
  PROC_NET_LISTENING_PORTS_SENTINEL,
} from "../src/transport/discovery-ports.ts";
import type { Connection, Transport, TransportConnectOptions } from "../src/transport/transport.ts";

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
                App: "TestApp",
                AppVersion: "1.0.0",
                AppProcessName: "com.example.app",
                debugRouterId: "1",
                debugRouterVersion: "1.0",
                deviceModel: "TestDevice",
                network: "USB",
                osVersion: "11",
                sdkVersion: "1.0",
              },
            },
          });
        } else if (
          parsed["event"] === "Customized"
          && typeof parsed["data"] === "object"
          && parsed["data"] !== null
          && (parsed["data"] as Record<string, unknown>)["type"] === "SetGlobalSwitch"
        ) {
          await writer.write({
            event: "Customized",
            data: {
              type: "SetGlobalSwitch",
              data: { client_id: port, session_id: -1, message: "true" },
              sender: port,
            },
          });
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

describe("parseListeningPortsFromProcNet", () => {
  test("extracts listening IPv4 and IPv6 candidate ports while ignoring non-LISTEN states and remote ports", () => {
    const output = [
      "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
      "   0: 00000000:22C5 00000000:0000 0A 00000000:00000000 00:00000000 00000000 10194 0 12345",
      "   1: 0100007F:22C6 0100007F:9999 01 00000000:00000000 00:00000000 00000000 10194 0 12346",
      "   2: 0100007F:9999 0100007F:22C7 0A 00000000:00000000 00:00000000 00000000 10194 0 12347",
      "   3: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000 10194 0 12348",
      "  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
      "   0: 00000000000000000000000000000000:22c8 00000000000000000000000000000000:0000 0a 00000000:00000000 00:00000000 00000000 10194 0 12349",
      "   1: 00000000000000000000000000000000:22C5 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00:00000000 10194 0 12350",
      PROC_NET_LISTENING_PORTS_SENTINEL,
    ].join("\r\n");

    assert.deepEqual(
      parseListeningPortsFromProcNet(output, DEFAULT_DISCOVERY_PORTS),
      [8901, 8904],
    );
  });

  test("returns an empty array when proc/net tables are readable with no listening candidate ports", () => {
    const output = [
      "  sl  local_address rem_address   st tx_queue rx_queue",
      "   0: 00000000:15B3 00000000:0000 0A 00000000:00000000",
      PROC_NET_LISTENING_PORTS_SENTINEL,
    ].join("\n");

    assert.deepEqual(parseListeningPortsFromProcNet(output, DEFAULT_DISCOVERY_PORTS), []);
  });

  test("returns undefined when sentinel or proc/net header is missing", () => {
    assert.equal(
      parseListeningPortsFromProcNet("cat: /proc/net/tcp: Permission denied\n", DEFAULT_DISCOVERY_PORTS),
      undefined,
    );
    assert.equal(
      parseListeningPortsFromProcNet(
        "  sl  local_address rem_address st\n   0: 00000000:22C5 00000000:0000 0A\n",
        DEFAULT_DISCOVERY_PORTS,
      ),
      undefined,
    );
    assert.equal(
      parseListeningPortsFromProcNet(`${PROC_NET_LISTENING_PORTS_SENTINEL}\n`, DEFAULT_DISCOVERY_PORTS),
      undefined,
    );
  });
});

describe("AndroidTransport.listDiscoveryPorts", () => {
  test("queries /proc/net/tcp* in one ADB shell round-trip and closes the ADB session", async () => {
    const transport = new AndroidTransport();
    const spawned: Array<string | readonly string[]> = [];
    let closedCount = 0;

    const adb = {
      subprocess: {
        noneProtocol: {
          spawn(command: string | readonly string[]) {
            spawned.push(command);
            return {
              wait: () => ({
                toString: () =>
                  Promise.resolve(
                    [
                      "  sl  local_address rem_address   st tx_queue rx_queue",
                      "   0: 00000000:22C5 00000000:0000 0A 00000000:00000000",
                      PROC_NET_LISTENING_PORTS_SENTINEL,
                    ].join("\n"),
                  ),
              }),
            };
          },
        },
      },
      async close() {
        closedCount += 1;
      },
    };
    Object.defineProperty(transport, "client", {
      value: {
        createAdb: async () => adb,
      },
    });

    const ports = await transport.listDiscoveryPorts("[fdbd:dc01:fe:118d::1]:26391", DEFAULT_DISCOVERY_PORTS);
    assert.deepEqual(ports, [8901]);
    assert.deepEqual(spawned, [PROC_NET_LISTENING_PORTS_COMMAND]);
    assert.equal(closedCount, 1);
  });

  test("returns undefined and closes the ADB session when proc/net cannot be read", async () => {
    const transport = new AndroidTransport();
    let closedCount = 0;

    const adb = {
      subprocess: {
        noneProtocol: {
          spawn() {
            return {
              wait: () => ({
                toString: () => Promise.resolve("cat: /proc/net/tcp: Permission denied\n"),
              }),
            };
          },
        },
      },
      async close() {
        closedCount += 1;
      },
    };
    Object.defineProperty(transport, "client", {
      value: {
        createAdb: async () => adb,
      },
    });

    const ports = await transport.listDiscoveryPorts("device-1", DEFAULT_DISCOVERY_PORTS);
    assert.equal(ports, undefined);
    assert.equal(closedCount, 1);
  });

  test("returns undefined when createAdb rejects", async () => {
    const transport = new AndroidTransport();
    Object.defineProperty(transport, "client", {
      value: {
        createAdb: async () => {
          throw new Error("device offline");
        },
      },
    });

    const ports = await transport.listDiscoveryPorts("device-1", DEFAULT_DISCOVERY_PORTS);
    assert.equal(ports, undefined);
  });
});

describe("discovery port narrowing in daemon and direct connector", () => {
  test("DevtoolDaemon only connects to ports reported by listDiscoveryPorts", async (t) => {
    const probedPorts: number[] = [];
    const transport: Transport = {
      id: "narrow-android",
      async close() {},
      async listDevices() {
        return [{ id: "[fdbd:dc01:fe:118d::1]:26391", os: "Android" as const }];
      },
      async listDiscoveryPorts() {
        return [8901];
      },
      async listAvailableApps() {
        return [];
      },
      async openApp() {},
      async connect<TInput, TOutput>(options: TransportConnectOptions): Promise<Connection<TOutput, TInput>> {
        probedPorts.push(Number(options.port));
        if (options.port === 8901) {
          return createFakeConnection(8901) as Connection<TOutput, TInput>;
        }
        throw new Error(`Unexpected probe on port ${options.port}`);
      },
    };

    const daemon = new DevtoolDaemon([transport]);
    const daemonPort = await daemon.start(0);
    t.after(() => daemon.close());

    const daemonTransport = new DaemonTransport(daemonPort);
    const firstClients = await daemonTransport.listClients();
    assert.equal(firstClients.length, 1);
    assert.deepEqual(probedPorts, [8901]);

    // Subsequent discovery skips the already-connected port and never probes closed ports.
    const secondClients = await daemonTransport.listClients();
    assert.equal(secondClients.length, 1);
    assert.deepEqual(probedPorts, [8901]);
  });

  test("DevtoolDaemon skips all port connects when listDiscoveryPorts returns empty", async (t) => {
    let connectCalls = 0;
    const transport: Transport = {
      id: "empty-android",
      async close() {},
      async listDevices() {
        return [{ id: "device-idle", os: "Android" as const }];
      },
      async listDiscoveryPorts() {
        return [];
      },
      async listAvailableApps() {
        return [];
      },
      async openApp() {},
      async connect() {
        connectCalls += 1;
        throw new Error("should not connect");
      },
    };

    const daemon = new DevtoolDaemon([transport]);
    const daemonPort = await daemon.start(0);
    t.after(() => daemon.close());

    const daemonTransport = new DaemonTransport(daemonPort);
    const clients = await daemonTransport.listClients();
    assert.deepEqual(clients, []);
    assert.equal(connectCalls, 0);
  });

  test("DevtoolDaemon falls back to probing all candidate ports when listDiscoveryPorts fails", async (t) => {
    const probedPorts: number[] = [];
    const transport: Transport = {
      id: "fallback-android",
      async close() {},
      async listDevices() {
        return [{ id: "device-fallback", os: "Android" as const }];
      },
      async listDiscoveryPorts() {
        throw new Error("shell unavailable");
      },
      async listAvailableApps() {
        return [];
      },
      async openApp() {},
      async connect<TInput, TOutput>(options: TransportConnectOptions): Promise<Connection<TOutput, TInput>> {
        probedPorts.push(Number(options.port));
        if (options.port === 8903) {
          return createFakeConnection(8903) as Connection<TOutput, TInput>;
        }
        throw new Error(`Connection refused on port ${options.port}`);
      },
    };

    const daemon = new DevtoolDaemon([transport]);
    const daemonPort = await daemon.start(0);
    t.after(() => daemon.close());

    const daemonTransport = new DaemonTransport(daemonPort);
    const clients = await daemonTransport.listClients();
    assert.equal(clients.length, 1);
    assert.deepEqual(probedPorts.sort((a, b) => a - b), [...DEFAULT_DISCOVERY_PORTS]);
  });

  test("Connector direct mode narrows probes via listDiscoveryPorts and skips empty lists", async () => {
    const probedPorts: number[] = [];
    let currentPorts: readonly number[] | undefined = [8902];
    const transport: Transport = {
      id: "direct-narrow",
      async close() {},
      async listDevices() {
        return [{ id: "device-direct", os: "Android" as const }];
      },
      async listDiscoveryPorts() {
        return currentPorts;
      },
      async listAvailableApps() {
        return [];
      },
      async openApp() {},
      async connect<TInput, TOutput>(options: TransportConnectOptions): Promise<Connection<TOutput, TInput>> {
        probedPorts.push(Number(options.port));
        if (options.port === 8902) {
          return createFakeConnection(8902) as Connection<TOutput, TInput>;
        }
        throw new Error(`Connection refused on port ${options.port}`);
      },
    };

    const connector = new Connector([transport]);
    const found = await connector.listClients();
    assert.equal(found.length, 1);
    assert.deepEqual(probedPorts, [8902]);

    currentPorts = [];
    const empty = await connector.listClients();
    assert.deepEqual(empty, []);
    assert.deepEqual(probedPorts, [8902]);

    currentPorts = undefined;
    const fallback = await connector.listClients();
    assert.equal(fallback.length, 1);
    assert.equal(probedPorts.length, 1 + DEFAULT_DISCOVERY_PORTS.length);
  });
});
