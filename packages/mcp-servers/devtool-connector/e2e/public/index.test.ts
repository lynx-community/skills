// Copyright 2025 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { ReadableStream } from "node:stream/web";
import type { TestContext } from "node:test";
import { ClientId, type Connector } from "../../src/index.ts";
import { getTestingSession, testWithClient } from "../../test/testWithClient.ts";

testWithClient("Connector", async (t, connector, client, target) => {
  const clientId = client.id;

  await t.test("sendMessage", async (t) => {
    await t.test("ListSession", async (t: TestContext) => {
      await getTestingSession(connector, clientId);

      const response = await connector.sendListSessionMessage(clientId);

      t.assert.ok(Array.isArray(response));
      t.assert.ok(response.length > 0);
    });

    await t.test("listClients", async (t) => {
      const clients = await connector.listClients();
      t.assert.equal(Array.isArray(clients), true);
      t.assert.equal(
        clients.every((client) => ClientId.deserialize(client.id) !== null),
        true,
      );
      t.assert.equal(
        clients.some(({ id }) => id === clientId),
        true,
      );
    });
  });

  await t.test("sendCDPMessage", async (t: TestContext) => {
    await t.test("DOM.getDocument", async (t) => {
      const session = await getTestingSession(connector, clientId);

      const result = await connector.sendCDPMessage<
        undefined,
        { root: unknown }
      >(clientId, session.session_id, "DOM.getDocument");

      t.assert.partialDeepStrictEqual(result, { root: {} });
    });

    await t.test("Runtime.evaluate without sessionId: 'Main'", async () => {
      const session = await getTestingSession(connector, clientId);

      const result = await connector.sendCDPMessage<
        { result: { value: unknown; type: "undefined" | "number" | "string" } },
        { expression: string }
      >(
        clientId,
        session.session_id,
        "Runtime.evaluate",
        { expression: "SystemInfo.runtimeType" },
        false,
      );

      t.assert.equal(result.result.type, "string");
      t.assert.equal(
        result.result.value,
        target.appPackageName === "Lynxtron" ? "v8" : "quickjs",
      );
    });
    await t.test("Runtime.evaluate with sessionId: 'Main'", async () => {
      const session = await getTestingSession(connector, clientId);

      const result = await connector.sendCDPMessage<
        {
          result: {
            description: string;
            value: unknown;
            type: "number" | "string";
          };
        },
        { expression: string }
      >(
        clientId,
        session.session_id,
        "Runtime.evaluate",
        { expression: "SystemInfo.runtimeType" },
        true,
      );

      t.assert.equal(result.result.type, "undefined");
      t.assert.equal(result.result.value, undefined);
    });

    await t.test("DOM.getDocument with invalid sessionId", async (t) => {
      await t.assert.rejects(
        () => connector.sendCDPMessage(clientId, -1, "DOM.getDocument"),
        {
          name: "Error",
          message: /^CDP request error: (?:Not implemented: DOM\.getDocument|'DOM\.getDocument' wasn't found)$/,
        },
      );
    });

    await t.test("non exist method without params", async (t: TestContext) => {
      const session = await getTestingSession(connector, clientId);

      await t.assert.rejects(
        () =>
          connector.sendCDPMessage(
            clientId,
            session.session_id,
            "DOM.nonExistMethod",
          ),
        {
          name: "Error",
          message: "CDP request error: Not implemented: DOM.nonExistMethod",
        },
      );
    });

    await t.test("non exist method", async (t: TestContext) => {
      const session = await getTestingSession(connector, clientId);

      await t.assert.rejects(
        () =>
          connector.sendCDPMessage(
            clientId,
            session.session_id,
            "DOM.nonExistMethod",
            {},
          ),
        {
          name: "Error",
          message: "CDP request error: Not implemented: DOM.nonExistMethod",
        },
      );
    });
  });

  await t.test("getGlobalSwitch", async (t) => {
    await t.test("enable_devtool", async (t) => {
      const response = await connector.getGlobalSwitch(
        clientId,
        "enable_devtool",
      );

      t.assert.equal(typeof response, "boolean");
    });

    await t.test("unknown key", async (t) => {
      // Newer LynxExample returns false for unknown keys; older Android builds never reply.
      try {
        const response = await connector.getGlobalSwitch(
          clientId,
          "unknown_key_v0" as never,
        );
        t.assert.equal(response, false);
      } catch (error) {
        t.assert.ok(error instanceof Error);
        t.assert.ok(
          error.name === "TimeoutError"
            || error.cause instanceof Error && error.cause.name === "TimeoutError",
          `An unsupported key should return false or time out: ${error.message}`,
        );
      }
    });
  });

  await t.test("setGlobalSwitch", async (t) => {
    await t.test("enable_devtool", async (t) => {
      await connector.setGlobalSwitch(clientId, "enable_devtool", true);
      const devtoolEnabled = await connector.getGlobalSwitch(
        clientId,
        "enable_devtool",
      );

      t.assert.equal(devtoolEnabled, true);
    });

    await t.test("unknown key", async () => {
      await connector.setGlobalSwitch(clientId, "unknown_key" as never, false);
    });
  });

  await t.test("sendStream", async (t) => {
    await t.test("timeout", { skip: true }, async (t) => {
      await t.assert.rejects(() =>
        connector.sendStream(clientId, new ReadableStream(), {
          signal: AbortSignal.timeout(100),
        })
      );
    });

    await t.test("Page.takeScreenshot", async (t: TestContext) => {
      const session = await getTestingSession(connector, clientId);
      const sessionId = session.session_id;
      const signal = AbortSignal.any([t.signal, AbortSignal.timeout(30_000)]);
      const startScreencastMessage = {
        method: "Page.startScreencast",
        params: {
          format: "jpeg",
          quality: 80,
          mode: "lynxview",
        },
      };

      const { promise, resolve } = Promise.withResolvers<{
        data: string;
        metadata: Record<string, number>;
      }>();
      let frameReceived = false;
      let wakeupTimer: ReturnType<typeof setTimeout> | undefined;

      await using stream = await connector.sendCDPStream(
        clientId,
        sessionId,
        new ReadableStream({
          async start(controller) {
            controller.enqueue(startScreencastMessage);
            // Native Lynx FrameCapturer throttles snapshots to 1s and can drop
            // an initial startScreencast on a static page; re-request once past 1s.
            wakeupTimer = setTimeout(() => {
              if (frameReceived || signal.aborted) return;
              try {
                controller.enqueue(startScreencastMessage);
              } catch {
                // Stream already closed.
              }
            }, 1_200);
            wakeupTimer.unref();

            try {
              await promise;
              controller.enqueue({
                method: "Page.stopScreencast",
              });
            } finally {
              if (wakeupTimer !== undefined) clearTimeout(wakeupTimer);
              controller.close();
            }
          },
        }),
        { signal },
      );

      try {
        for await (const { method, params } of stream) {
          if (method === "Page.screencastFrame") {
            frameReceived = true;
            if (wakeupTimer !== undefined) {
              clearTimeout(wakeupTimer);
              wakeupTimer = undefined;
            }
            resolve(params as never);
            break;
          }
        }
      } finally {
        if (wakeupTimer !== undefined) {
          clearTimeout(wakeupTimer);
          wakeupTimer = undefined;
        }
      }

      const { data, metadata } = await promise;

      t.assert.equal(typeof data, "string");
      t.assert.ok(data.length > 0, "Screenshot data should not be empty");
      // JPEG base64 starts with /9j/
      t.assert.ok(
        data.startsWith("/9j/"),
        "Screenshot data should be a JPEG image",
      );
      t.assert.ok(typeof metadata["timestamp"] === "number");
    });

    await t.test("Lynx.getScreenshot", async (t: TestContext) => {
      const session = await getTestingSession(connector, clientId);
      const sessionId = session.session_id;

      await using stream = await connector.sendCDPStream(
        clientId,
        sessionId,
        ReadableStream.from([{ method: "Lynx.getScreenshot" }]),
        {
          signal: AbortSignal.any([t.signal, AbortSignal.timeout(30_000)]),
        },
      );

      t.plan(3);
      for await (const { method, params } of stream) {
        if (method === "Lynx.screenshotCaptured") {
          const result = params as { data: string };
          t.assert.equal(typeof result.data, "string");
          t.assert.ok(
            result.data.length > 0,
            "Screenshot data should not be empty",
          );
          t.assert.ok(
            result.data.startsWith("/9j/"),
            "Screenshot data should be a JPEG image",
          );
          break;
        }
      }
    });
  });
});
