// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { WebSocket } from "ws";
import { DaemonLifecycle, DaemonManager } from "../src/daemon/manager.ts";
import {
  DAEMON_COMMAND_PROTOCOL_VERSION,
  DAEMON_LIFECYCLE_PROTOCOL_VERSION,
  DAEMON_PRODUCT,
  DAEMON_VERSION_PATH,
  DAEMON_WS_PATH,
} from "../src/daemon/protocol.ts";
import { DevtoolDaemon } from "../src/daemon/server.ts";
import { CONNECTOR_VERSION } from "../src/daemon/version.ts";

for (const origin of ["https://example.org", "null", "http://localhost:3000"]) {
  test(`public version discovery allows ${origin}, without opening control endpoints`, async t => {
    const daemon = new DevtoolDaemon([]);
    const port = await daemon.start(0);
    t.after(() => daemon.close());
    const base = `http://127.0.0.1:${port}`;
    const response = await fetch(base + DAEMON_VERSION_PATH, { headers: { origin } });
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    const metadata = await response.json();
    assert.equal(metadata.product, DAEMON_PRODUCT);
    assert.equal(metadata.version, CONNECTOR_VERSION);
    assert.equal(metadata.browserPreviewProtocol, undefined);
    const options = await fetch(base + DAEMON_VERSION_PATH, { method: "OPTIONS", headers: { origin } });
    assert.equal(options.status, 204);
    assert.equal(options.headers.get("access-control-allow-origin"), "*");
    assert.equal(options.headers.get("access-control-allow-methods"), "GET");
    const command = await fetch(base + "/command/list-clients", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(command.status, 403);
    assert.equal(command.headers.get("access-control-allow-origin"), null);
    const shutdown = await fetch(base + DAEMON_WS_PATH + "/shutdown", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ expectedInstanceId: metadata.instanceId }),
    });
    assert.equal(shutdown.status, 403);
    const socket = new WebSocket(`ws://127.0.0.1:${port}${DAEMON_WS_PATH}`, { origin });
    t.after(() => socket.terminate());
    await assert.rejects(
      new Promise<void>((resolve, reject) => {
        socket.once("open", resolve);
        socket.once("error", reject);
      }),
    );
  });
}

test("public lifecycle reuses its daemon but refuses both ensure and kill for another product", async t => {
  const daemon = new DevtoolDaemon([]);
  const port = await daemon.start(0);
  t.after(() => daemon.close());
  assert.equal(await DaemonManager.ensureRunning(port), `ws://127.0.0.1:${port}${DAEMON_WS_PATH}`);
  const other = new DaemonLifecycle({
    product: "other-connector",
    version: CONNECTOR_VERSION,
    lifecycleProtocol: 1,
    commandProtocol: 2,
  });
  await assert.rejects(other.ensureRunning(port), /Refusing to replace/);
  await assert.rejects(other.kill(port), /Refusing to stop another daemon product/);
  const versionResponse = await fetch(`http://127.0.0.1:${port}${DAEMON_VERSION_PATH}`);
  assert.equal(versionResponse.status, 200);
});

for (const outcome of ["recovered", "unresponsive", "another product", "invalid response"] as const) {
  test(`version probe after a busy listener: ${outcome}`, { timeout: 5_000 }, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const requests: string[] = [];
    const server = http.createServer((req, res) => {
      requests.push(`${req.method} ${req.url}`);
      if (requests.length <= 2 || outcome === "unresponsive") {
        // Model a live TCP listener that cannot finish its HTTP response.
        res.write("{");
        t.mock.timers.tick([1000, 3000, 5000][requests.length - 1]!);
        return;
      }
      if (outcome === "invalid response") {
        res.end("not JSON");
        return;
      }
      res.end(JSON.stringify({
        product: outcome === "another product" ? "other-connector" : DAEMON_PRODUCT,
        version: CONNECTOR_VERSION,
        instanceId: "busy-daemon",
        startedAt: 1,
        lifecycleProtocol: DAEMON_LIFECYCLE_PROTOCOL_VERSION,
        commandProtocol: DAEMON_COMMAND_PROTOCOL_VERSION,
      }));
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const result = new DaemonLifecycle().ensureRunning(address.port);
    if (outcome === "recovered") {
      assert.equal(await result, `ws://127.0.0.1:${address.port}${DAEMON_WS_PATH}`);
    } else {
      const expected = outcome === "another product"
        ? /Refusing to replace/
        : outcome === "invalid response"
        ? /unknown process/
        : /version probe timed out/;
      await assert.rejects(result, expected);
    }
    assert.deepEqual(requests, Array(3).fill(`GET ${DAEMON_VERSION_PATH}`));
    assert.ok(server.listening);
  });
}
