// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import assert from "node:assert/strict";
import { ReadableStream, WritableStream } from "node:stream/web";
import { describe, test } from "node:test";
import { ClientId, Connector } from "../src/index.ts";
import type { Transport } from "../src/transport/transport.ts";

describe("Connector.openClientSession", () => {
  test("exchanges Customized and raw envelopes over one transport connection via waitForCustomized and customized()", async () => {
    const written: unknown[] = [];
    let outputController!: ReadableStreamDefaultController<unknown>;
    let disposed = 0;

    const transport: Transport = {
      id: "android",
      async close() {},
      async listDevices() {
        return [{ id: "device-1", os: "Android" as const }];
      },
      async listAvailableApps() {
        return [];
      },
      async openApp() {},
      async connect() {
        return {
          readable: new ReadableStream<unknown>({
            start(controller) {
              outputController = controller;
            },
          }),
          writable: new WritableStream<unknown>({
            write(chunk) {
              written.push(chunk);
              outputController.enqueue({
                event: "Customized",
                data: {
                  type: "xdb_jsb",
                  data: {
                    session_id: 7,
                    message: JSON.stringify({ type: "get_logs", id: 1, data: ["ok"] }),
                  },
                },
              });
              outputController.enqueue({
                event: "Customized",
                data: {
                  type: "xdb_jsb",
                  data: {
                    session_id: 8,
                    message: JSON.stringify({ type: "get_logs", id: 2, data: ["other"] }),
                  },
                },
              });
            },
          }),
          async [Symbol.asyncDispose]() {
            disposed += 1;
            try {
              outputController.close();
            } catch {
              // Already closed.
            }
          },
        };
      },
    };

    const connector = new Connector([transport]);
    const clientId = ClientId.serialize("android", "device-1", 8901);
    const streamed: unknown[] = [];

    {
      await using session = await connector.openClientSession(clientId);
      const stream = session.customized("xdb_jsb", { sessionId: 7 });
      const waitReply = session.waitForCustomized<{ type: string; id: number; data: string[] }>("xdb_jsb", {
        sessionId: 7,
        id: 1,
      });
      session.sendCustomized("xdb_jsb", { type: "get_logs", id: 1 }, 7);
      const reply = await waitReply;
      assert.deepEqual(reply, { type: "get_logs", id: 1, data: ["ok"] });

      const first = await stream.next();
      assert.equal(first.done, false);
      streamed.push(first.value?.message);
      await stream.return?.();
    }

    assert.equal(disposed, 1);
    assert.deepEqual(written, [{
      event: "Customized",
      data: {
        type: "xdb_jsb",
        data: {
          session_id: 7,
          message: { type: "get_logs", id: 1 },
          client_id: 8901,
        },
        sender: 8901,
      },
      from: -1,
    }]);
    assert.deepEqual(streamed, [{ type: "get_logs", id: 1, data: ["ok"] }]);
  });

  test("rejects immediately without connecting when signal is already aborted", async () => {
    let connectCount = 0;
    const transport: Transport = {
      id: "android",
      async close() {},
      async listDevices() {
        return [{ id: "device-1", os: "Android" as const }];
      },
      async listAvailableApps() {
        return [];
      },
      async openApp() {},
      async connect() {
        connectCount += 1;
        throw new Error("should not connect");
      },
    };

    const connector = new Connector([transport]);
    const clientId = ClientId.serialize("android", "device-1", 8901);
    const abortReason = new Error("already aborted");

    await assert.rejects(
      connector.openClientSession(clientId, { signal: AbortSignal.abort(abortReason) }),
      abortReason,
    );
    assert.equal(connectCount, 0);
  });
});
