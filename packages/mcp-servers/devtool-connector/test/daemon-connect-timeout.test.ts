// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { ReadableStream, TransformStream, WritableStream } from "node:stream/web";
import { describe, test } from "node:test";
import { setImmediate as nextTick } from "node:timers/promises";
import { DeviceConnection } from "../src/daemon/device-connection.ts";
import { DevtoolDaemon } from "../src/daemon/server.ts";
import { DaemonTransport } from "../src/transport/daemon.ts";
import type { Connection, Transport, TransportConnectOptions } from "../src/transport/transport.ts";

describe("DaemonTransport connection setup timeout", () => {
  test("a stalled target listing does not block registration or close the healthy connection", async (t) => {
    const stalled = Promise.withResolvers<never[]>();
    let scanSignal: AbortSignal | undefined;
    let connectionSignal: AbortSignal | undefined;
    let connects = 0;
    const healthy: Transport = {
      id: "healthy",
      async close() {},
      async listAvailableTargets() {
        return [{ deviceId: "test-device", port: 8901 }];
      },
      async connect<TInput, TOutput>({ signal }: TransportConnectOptions) {
        connects++;
        const stream = new TransformStream<TInput, TOutput>({
          transform(_, controller) {
            controller.enqueue({ event: "Register", data: { info: { App: "Test" } } } as TOutput);
          },
        });
        connectionSignal = signal;
        return {
          readable: stream.readable,
          writable: stream.writable,
          async [Symbol.asyncDispose]() {
            await stream.writable.close();
          },
        };
      },
    };
    const daemon = new DevtoolDaemon([healthy, {
      ...healthy,
      id: "stalled",
      async listAvailableTargets(options) {
        scanSignal = options?.signal;
        return await stalled.promise;
      },
    }]);
    const port = await daemon.start(0);
    t.after(() => {
      stalled.resolve([]);
      return daemon.close();
    });
    const transport = new DaemonTransport(port);
    const clients = await transport.listClients();
    t.assert.deepEqual(clients.map(client => client.id), ["healthy:test-device:8901"]);
    t.assert.equal(scanSignal?.aborted, true);
    t.assert.equal(connectionSignal?.aborted, false);
    stalled.resolve([]);
    const nextClients = await transport.listClients();
    t.assert.deepEqual([...nextClients], [...clients]);
    t.assert.equal(connects, 1);
  });

  test("listClients returns when a daemon device port connect never settles", async (t) => {
    const pendingConnect = Promise.withResolvers<Connection<unknown, unknown>>();
    const hangingTransport: Transport = {
      id: "hanging",
      async close() {
        pendingConnect.reject(new Error("transport closed"));
      },
      async listAvailableTargets() {
        return [{ deviceId: "test-device", port: 8901 }];
      },
      async connect<TInput, TOutput>(options: TransportConnectOptions): Promise<Connection<TOutput, TInput>> {
        if (options.port === 8901) {
          return await pendingConnect.promise as Connection<TOutput, TInput>;
        }

        throw new Error(`Connection refused on port ${options.port}`);
      },
    };
    const daemon = new DevtoolDaemon([hangingTransport]);
    const daemonPort = await daemon.start(0);
    t.after(() => daemon.close());

    const transport = new DaemonTransport(daemonPort);
    t.assert.deepEqual(await transport.listClients(), []);
    // The first dial is still disposing and must not stall the next scan.
    t.assert.deepEqual(await transport.listClients(), []);
  });

  test("evicts pre-Register failed connections after clean disposal and allows reconnect", async (t) => {
    let port8901Ready = false;
    const disposalSettled = Promise.withResolvers<void>();
    let port8901FailedDisposals = 0;

    const originalDispose = DeviceConnection.prototype.dispose;
    let disposeCallsDuringClose = 0;
    let measuringClose = false;
    t.mock.method(DeviceConnection.prototype, "dispose", function(this: DeviceConnection) {
      if (measuringClose) {
        disposeCallsDuringClose += 1;
      }
      return originalDispose.call(this);
    });

    const transportImpl: Transport = {
      id: "android",
      async close() {},
      async listAvailableTargets() {
        return [{ deviceId: "test-device", port: 8901 }];
      },
      async connect<TInput, TOutput>(options: TransportConnectOptions): Promise<Connection<TOutput, TInput>> {
        if (options.port !== 8901) {
          throw new Error(`Connection refused on port ${options.port}`);
        }
        if (!port8901Ready) {
          return {
            readable: new ReadableStream<TOutput>({
              start(controller) {
                controller.close();
              },
            }),
            writable: new WritableStream<TInput>(),
            async [Symbol.asyncDispose]() {
              port8901FailedDisposals += 1;
              disposalSettled.resolve();
            },
          };
        }

        let enqueue: ((value: TOutput) => void) | undefined;
        let closeReadable: (() => void) | undefined;
        return {
          readable: new ReadableStream<TOutput>({
            start(controller) {
              enqueue = (v) => controller.enqueue(v);
              closeReadable = () => {
                try {
                  controller.close();
                } catch {
                  // ignore
                }
              };
            },
          }),
          writable: new WritableStream<TInput>({
            write(chunk) {
              const msg = chunk as { event?: string };
              if (msg.event === "Initialize") {
                enqueue?.({
                  event: "Register",
                  data: {
                    id: 8901,
                    info: {
                      App: "LynxExample",
                      AppVersion: "1.0.0",
                      deviceModel: "Pixel",
                      network: "WiFi",
                      osType: "Android",
                      osVersion: "14",
                      sdkVersion: "3.0.0",
                    },
                  },
                } as TOutput);
              }
            },
          }),
          async [Symbol.asyncDispose]() {
            closeReadable?.();
          },
        };
      },
    };

    const daemon = new DevtoolDaemon([transportImpl]);
    const daemonPort = await daemon.start(0);

    const daemonTransport = new DaemonTransport(daemonPort);
    t.assert.deepEqual(await daemonTransport.listClients(), []);
    await disposalSettled.promise;
    await nextTick();
    t.assert.equal(port8901FailedDisposals, 1);

    // Every failed pre-Register probe whose disposal succeeded must already be
    // removed from #deviceConnections before a reconnect or shutdown runs.
    measuringClose = true;
    await daemon.close();
    measuringClose = false;
    t.assert.equal(disposeCallsDuringClose, 0);

    // Verify a fresh daemon also reconnects cleanly after a pre-Register EOF.
    port8901Ready = false;
    const daemon2 = new DevtoolDaemon([transportImpl]);
    const daemonPort2 = await daemon2.start(0);
    t.after(() => daemon2.close());
    const daemonTransport2 = new DaemonTransport(daemonPort2);
    t.assert.deepEqual(await daemonTransport2.listClients(), []);
    port8901Ready = true;
    const clients = await daemonTransport2.listClients();
    t.assert.equal(clients.length, 1);
    t.assert.equal(clients[0]?.id, "android:test-device:8901");
  });
});
