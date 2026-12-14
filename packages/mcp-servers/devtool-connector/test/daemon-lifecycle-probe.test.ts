// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";
import { DaemonLifecycle, DaemonLifecycleError } from "../src/daemon/manager.ts";
import {
  DAEMON_COMMAND_PROTOCOL_VERSION,
  DAEMON_LIFECYCLE_PROTOCOL_VERSION,
  DAEMON_PRODUCT,
  DAEMON_VERSION_PATH,
  DAEMON_WS_PATH,
} from "../src/daemon/protocol.ts";
import { CONNECTOR_VERSION } from "../src/daemon/version.ts";

describe("DaemonLifecycle metadata probing", () => {
  test("retries transient unresponsive metadata probes before classifying port as unknown", async (t) => {
    let attempts = 0;
    const sockets = new Set<import("node:net").Socket>();
    const server = http.createServer((req, res) => {
      if (req.url === DAEMON_VERSION_PATH) {
        attempts += 1;
        if (attempts <= 2) {
          // Simulate a busy daemon that accepts TCP connections but exceeds the 1s HTTP probe timeout twice.
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          product: DAEMON_PRODUCT,
          version: CONNECTOR_VERSION,
          lifecycleProtocol: DAEMON_LIFECYCLE_PROTOCOL_VERSION,
          commandProtocol: DAEMON_COMMAND_PROTOCOL_VERSION,
          instanceId: "test-busy-daemon",
        }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    t.after(async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const { port } = server.address() as AddressInfo;
    const lifecycle = new DaemonLifecycle();
    const url = await lifecycle.ensureRunning(port);
    assert.equal(url, `ws://127.0.0.1:${port}${DAEMON_WS_PATH}`);
    assert.equal(attempts, 3);
  });

  test("fails fast when an HTTP server responds with non-daemon content", async (t) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not a connector daemon");
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    t.after(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const { port } = server.address() as AddressInfo;
    const lifecycle = new DaemonLifecycle();
    const startedAt = Date.now();
    await assert.rejects(
      lifecycle.ensureRunning(port),
      (error: unknown) =>
        error instanceof DaemonLifecycleError
        && error.message.includes(`Port ${port} is occupied by an unknown process`),
    );
    assert.ok(Date.now() - startedAt < 2_000, "non-daemon HTTP response should fail fast without grace wait");
  });
});
