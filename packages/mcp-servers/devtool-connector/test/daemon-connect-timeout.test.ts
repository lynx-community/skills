// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { ReadableStream, WritableStream } from "node:stream/web";
import { describe, test } from "node:test";
import { setImmediate as nextTick } from "node:timers/promises";
import { DAEMON_COMMAND_PATH_PREFIX } from "../src/daemon/protocol.ts";
import { DevtoolDaemon } from "../src/daemon/server.ts";
import { DaemonTransport } from "../src/transport/daemon.ts";
import type { Connection, Transport, TransportConnectOptions } from "../src/transport/transport.ts";

describe("DaemonTransport connection setup timeout", () => {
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
    const clients = await transport.listClients();

    t.assert.deepEqual(clients, []);
  });

  test("evicts pre-Register failed connections after clean disposal and allows reconnect", async (t) => {
    let port8901Ready = false;
    let generation = 0;
    const disposalCounts = new Map<number, number>();
    const gen1Disposed = Promise.withResolvers<void>();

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
        const gen = ++generation;
        disposalCounts.set(gen, 0);

        if (!port8901Ready) {
          return {
            readable: new ReadableStream<TOutput>({
              start(controller) {
                controller.close();
              },
            }),
            writable: new WritableStream<TInput>(),
            async [Symbol.asyncDispose]() {
              disposalCounts.set(gen, (disposalCounts.get(gen) ?? 0) + 1);
              if (gen === 1) {
                gen1Disposed.resolve();
              }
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
            disposalCounts.set(gen, (disposalCounts.get(gen) ?? 0) + 1);
            closeReadable?.();
          },
        };
      },
    };

    const daemon = new DevtoolDaemon([transportImpl]);
    const daemonPort = await daemon.start(0);

    const daemonTransport = new DaemonTransport(daemonPort);
    // Generation 1: pre-Register EOF disposes cleanly once before reconnect.
    t.assert.deepEqual(await daemonTransport.listClients(), []);
    await gen1Disposed.promise;
    await nextTick();
    t.assert.equal(disposalCounts.get(1), 1);

    // Generation 2: reconnect succeeds and stays active until daemon.close().
    port8901Ready = true;
    const clients = await daemonTransport.listClients();
    t.assert.equal(clients.length, 1);
    t.assert.equal(clients[0]?.id, "android:test-device:8901");
    t.assert.equal(disposalCounts.get(2), 0);

    // Closing daemon disposes generation 2 once and never re-disposes generation 1.
    await daemon.close();
    t.assert.equal(disposalCounts.get(1), 1);
    t.assert.equal(disposalCounts.get(2), 1);
  });

  test("reuses hung non-abortable connect across aborted HTTP command and fires onIdle promptly", async (t) => {
    const pendingConnect = Promise.withResolvers<Connection<unknown, unknown>>();
    let connectCalls = 0;
    const idleFired = Promise.withResolvers<void>();

    const hangingTransport: Transport = {
      id: "hanging-http",
      async close() {
        pendingConnect.reject(new Error("transport closed"));
      },
      async listAvailableTargets() {
        return [{ deviceId: "test-device", port: 8902 }];
      },
      async connect<TInput, TOutput>(options: TransportConnectOptions): Promise<Connection<TOutput, TInput>> {
        if (options.port === 8902) {
          connectCalls += 1;
          return await pendingConnect.promise as Connection<TOutput, TInput>;
        }
        throw new Error(`Connection refused on port ${options.port}`);
      },
    };

    const daemon = new DevtoolDaemon([hangingTransport], {
      idleTimeoutMs: 100,
      onIdle: () => idleFired.resolve(),
    });
    const daemonPort = await daemon.start(0);
    t.after(() => daemon.close());

    const commandUrl = `http://127.0.0.1:${daemonPort}${DAEMON_COMMAND_PATH_PREFIX}list-clients`;

    // 1st POST /command/list-clients aborted by HTTP client at ~80ms.
    const abortController = new AbortController();
    const timer = setTimeout(() => abortController.abort(), 80);
    await t.assert.rejects(
      fetch(commandUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
        signal: abortController.signal,
      }),
    );
    clearTimeout(timer);

    // 2nd POST /command/list-clients completes within setup timeout returning [].
    const response = await fetch(commandUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    t.assert.equal(response.status, 200);
    const payload = (await response.json()) as {
      ok: boolean;
      data?: { clients?: unknown[] };
      error?: { reason?: string };
    };
    if (payload.ok) {
      t.assert.deepEqual(payload.data?.clients ?? [], []);
    } else {
      t.assert.equal(payload.error?.reason, "no-clients");
    }
    t.assert.equal(connectCalls, 1);

    // onIdle fires promptly once no HTTP requests or WS clients remain.
    await Promise.race([
      idleFired.promise,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("onIdle did not fire promptly")), 1000)),
    ]);
  });

  test("unblocks subsequent listClients scans after a hung listAvailableTargets times out", async (t) => {
    const hungScan = Promise.withResolvers<Array<{ deviceId: string; port: number }>>();
    let scanCalls = 0;

    const flakyTransport: Transport = {
      id: "flaky-discovery",
      async close() {
        hungScan.resolve([]);
      },
      async listAvailableTargets() {
        scanCalls += 1;
        if (scanCalls === 1) {
          return await hungScan.promise;
        }
        return [{ deviceId: "dev-recovered", port: 8903 }];
      },
      async connect<TInput, TOutput>(options: TransportConnectOptions): Promise<Connection<TOutput, TInput>> {
        if (options.port !== 8903) {
          throw new Error(`Connection refused on port ${options.port}`);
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
                    id: 8903,
                    info: {
                      App: "RecoveredApp",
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

    const daemon = new DevtoolDaemon([flakyTransport], { controlTimeoutMs: 100 });
    const daemonPort = await daemon.start(0);
    t.after(() => daemon.close());

    const daemonTransport = new DaemonTransport(daemonPort);

    // Call #1 hits the discovery deadline and rejects instead of wedging forever.
    await t.assert.rejects(
      () => daemonTransport.listClients(),
      /Client discovery timed out/,
    );
    t.assert.equal(scanCalls, 1);

    // Call #2 starts a fresh scan and returns the discovered client.
    const clients = await daemonTransport.listClients();
    t.assert.equal(scanCalls, 2);
    t.assert.equal(clients.length, 1);
    t.assert.equal(clients[0]?.id, "flaky-discovery:dev-recovered:8903");
  });
});
