// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DevtoolDaemon } from "../src/daemon/server.ts";
import { DaemonTransport } from "../src/transport/daemon.ts";
import type { Connection, TargetTransport, TransportTarget } from "../src/transport/transport.ts";

test("concurrent listClients calls share a single client discovery run", async (t) => {
  class SlowDiscoveryTransport implements TargetTransport {
    readonly id = "slow-discovery";
    listAvailableTargets(): Promise<readonly TransportTarget[]> {
      return new Promise((resolve) => setTimeout(() => resolve([{ deviceId: "device", port: 8901 }]), 10));
    }

    async close(): Promise<void> {}

    async connect<TInput = unknown, TOutput = unknown>(): Promise<Connection<TOutput, TInput>> {
      throw new Error("discovery should not need port probes");
    }
  }

  const deviceTransport = new SlowDiscoveryTransport();
  const daemon = new DevtoolDaemon([deviceTransport]);
  const port = await daemon.start(0);
  t.after(() => daemon.close());
  const transport = new DaemonTransport(`ws://127.0.0.1:${port}/devtool/connector`);
  const deviceDiscovery = t.mock.method(deviceTransport, "listAvailableTargets");

  // Empty because no port registers; the point is that discovery ran once.
  const results = await Promise.all([
    transport.listClients(),
    transport.listClients(),
    transport.listClients(),
  ]);

  assert.equal(results[0]?.transports?.includes(deviceTransport.id), true);
  assert.equal(deviceDiscovery.mock.callCount(), 1);
});
