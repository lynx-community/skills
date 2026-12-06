// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import assert from "node:assert/strict";
import { ReadableStream, WritableStream } from "node:stream/web";
import { test } from "node:test";
import { DevtoolDaemon } from "../src/daemon/server.ts";
import { DaemonTransport } from "../src/transport/daemon.ts";
import type { App, Client, Connection, Device, OpenAppOptions, Transport } from "../src/transport/transport.ts";

class StalledDiscoveryTransport implements Transport {
  readonly id: string;
  listDevicesCalls = 0;
  listClientsCalls = 0;
  readonly #includeListClients: boolean;

  constructor(id: string, includeListClients = false) {
    this.id = id;
    this.#includeListClients = includeListClients;
    if (this.#includeListClients) {
      this.listClients = async (): Promise<Client[]> => {
        this.listClientsCalls += 1;
        return await new Promise<Client[]>(() => {});
      };
    }
  }

  listClients?: () => Promise<Client[]>;

  async close(): Promise<void> {}

  async listDevices(): Promise<Device[]> {
    this.listDevicesCalls += 1;
    return await new Promise<Device[]>(() => {});
  }

  async listAvailableApps(): Promise<App[]> {
    return [];
  }

  async openApp(): Promise<void> {}

  async connect<TInput = unknown, TOutput = unknown>(): Promise<Connection<TOutput, TInput>> {
    throw new Error("StalledDiscoveryTransport should not connect");
  }
}

class HealthyDeviceTransport implements Transport {
  readonly id = "healthy-device";
  openedPackageName: string | undefined;

  async close(): Promise<void> {}

  async listDevices(): Promise<Device[]> {
    return [{ id: "ios-device-1", os: "iOS" }];
  }

  async listAvailableApps(): Promise<App[]> {
    return [{ packageName: "com.lynx.LynxExample", isDebuggable: true }];
  }

  async openApp(_deviceId: string, packageName: string, _options?: OpenAppOptions): Promise<void> {
    this.openedPackageName = packageName;
  }

  async connect<TInput = unknown, TOutput = unknown>(): Promise<Connection<TOutput, TInput>> {
    let controllerRef: ReadableStreamDefaultController<TOutput> | undefined;
    const readable = new ReadableStream<TOutput>({
      start(controller) {
        controllerRef = controller;
      },
    });
    const writable = new WritableStream<TInput>({
      write(chunk) {
        const msg = chunk as { event?: string; data?: unknown };
        if (msg.event === "Initialize" && msg.data === 8901) {
          controllerRef?.enqueue({
            event: "Register",
            data: {
              id: 8901,
              info: {
                App: "LynxExample",
                AppProcessName: "com.lynx.LynxExample",
                AppVersion: "1.0.0",
                debugRouterId: "router-ios-1",
                debugRouterVersion: "1.0.0",
                deviceModel: "iPhone",
                network: "USB",
                osVersion: "18.0",
                sdkVersion: "3.0.0",
              },
            },
          } as TOutput);
        }
      },
    });
    return {
      readable,
      writable,
      async [Symbol.asyncDispose]() {
        try {
          controllerRef?.close();
        } catch {
          // already closed
        }
      },
    };
  }
}

test("DevtoolDaemon resolves device actions via Promise.any without waiting on earlier stalled transports", async (t) => {
  const stalled = new StalledDiscoveryTransport("stalled-adb");
  const healthy = new HealthyDeviceTransport();
  const daemon = new DevtoolDaemon([stalled, healthy]);
  const port = await daemon.start(0);
  t.after(() => daemon.close());

  const transport = new DaemonTransport(`ws://127.0.0.1:${port}/devtool/connector`);
  const startedAt = Date.now();
  const apps = await transport.listAvailableApps("ios-device-1");
  await transport.openApp("ios-device-1", "com.lynx.LynxExample");
  const elapsedMs = Date.now() - startedAt;

  assert.equal(stalled.listDevicesCalls >= 1, true);
  assert.deepEqual(apps, [{ packageName: "com.lynx.LynxExample", isDebuggable: true }]);
  assert.equal(healthy.openedPackageName, "com.lynx.LynxExample");
  assert.ok(elapsedMs < 1_500, `Expected fast parallel device resolution, took ${elapsedMs}ms`);
});

test("DevtoolDaemon bounds stalled listDevices and listClients transports during discovery", async (t) => {
  const originalSetTimeout = globalThis.setTimeout;
  t.mock.method(
    globalThis,
    "setTimeout",
    ((callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
      const adjustedDelay = delay === 2_500 ? 40 : delay;
      return originalSetTimeout(callback, adjustedDelay, ...args);
    }) as typeof setTimeout,
  );

  const stalledClientList = new StalledDiscoveryTransport("stalled-sandbox", true);
  const stalledDevice = new StalledDiscoveryTransport("stalled-hdc", false);
  const healthy = new HealthyDeviceTransport();
  const daemon = new DevtoolDaemon([stalledClientList, stalledDevice, healthy]);
  const port = await daemon.start(0);
  t.after(() => daemon.close());

  const transport = new DaemonTransport(`ws://127.0.0.1:${port}/devtool/connector`);
  const devices = await transport.listDevices();
  const clients = await transport.listClients();

  assert.deepEqual(devices, [{ id: "ios-device-1", os: "iOS" }]);
  assert.equal(clients.length, 1);
  assert.equal(clients[0]?.id, "healthy-device:ios-device-1:8901");
  assert.equal(stalledClientList.listClientsCalls, 1);
  assert.equal(stalledDevice.listDevicesCalls, 2);
});
