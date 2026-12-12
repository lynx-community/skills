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
      async listAvailableTargets() {
        return [{ deviceId: "device-1", port: 8901 }];
      },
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
      async listAvailableTargets() {
        return [{ deviceId: "device-1", port: 8901 }];
      },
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

  test("supports getGlobalSwitch, setGlobalSwitch, callApp, sub-openCDPSession, and setup-scoped connectTimeoutMs", async () => {
    let connectCount = 0;
    let disposeCount = 0;
    const switches = new Map<string, boolean>([["enable_debug_mode", false]]);

    const transport: Transport = {
      id: "android",
      async close() {},
      async listAvailableTargets() {
        return [{ deviceId: "device-1", port: 8901 }];
      },
      async connect() {
        connectCount += 1;
        let outputController!: ReadableStreamDefaultController<unknown>;
        return {
          readable: new ReadableStream<unknown>({
            start(c) {
              outputController = c;
            },
          }),
          writable: new WritableStream<unknown>({
            write(chunk) {
              const msg = chunk as {
                data?: {
                  id?: number;
                  type?: string;
                  data?: {
                    session_id?: number;
                    message?: Record<string, unknown>;
                  };
                };
              };
              const type = msg.data?.type;
              const inner = msg.data?.data?.message ?? {};
              if (type === "GetGlobalSwitch") {
                const key = String(inner["global_key"]);
                outputController.enqueue({
                  event: "Customized",
                  data: {
                    type: "GetGlobalSwitch",
                    id: msg.data?.id,
                    data: {
                      client_id: 8901,
                      session_id: -1,
                      message: { global_value: switches.get(key) ?? false },
                    },
                  },
                });
              } else if (type === "SetGlobalSwitch") {
                switches.set(String(inner["global_key"]), Boolean(inner["global_value"]));
                outputController.enqueue({
                  event: "Customized",
                  data: {
                    type: "SetGlobalSwitch",
                    id: msg.data?.id,
                    data: { client_id: 8901, session_id: -1, message: "{}" },
                  },
                });
              } else if (type === "App") {
                outputController.enqueue({
                  event: "Customized",
                  data: {
                    type: "App",
                    data: {
                      session_id: -1,
                      message: JSON.stringify({
                        id: inner["id"],
                        result: JSON.stringify({ code: 0, message: "ok", ip: "10.0.0.2" }),
                      }),
                    },
                  },
                });
              } else if (type === "CDP") {
                outputController.enqueue({
                  event: "Customized",
                  data: {
                    type: "CDP",
                    data: {
                      session_id: msg.data?.data?.session_id ?? -1,
                      message: JSON.stringify({
                        id: inner["id"],
                        result: { started: true },
                      }),
                    },
                  },
                });
              }
            },
          }),
          async [Symbol.asyncDispose]() {
            disposeCount += 1;
          },
        };
      },
    };

    const connector = new Connector([transport]);
    const clientId = ClientId.serialize("android", "device-1", 8901);

    {
      await using session = await connector.openClientSession(clientId, { connectTimeoutMs: 40 });
      assert.equal(await session.getGlobalSwitch("enable_debug_mode"), false);
      await session.setGlobalSwitch("enable_debug_mode", true);
      assert.equal(await session.getGlobalSwitch("enable_debug_mode"), true);

      // connectTimeoutMs must disarm once connected so later calls remain alive.
      await new Promise(resolve => setTimeout(resolve, 60));

      const appRes = await session.callApp<{ code: number; ip: string }>("App.RemoteIP");
      assert.equal(appRes.ip, "10.0.0.2");

      {
        await using cdp = session.openCDPSession(-1);
        const startRes = await cdp.call<{ started: boolean }>("Recording.start", {}, { timeoutMs: 200 });
        assert.deepEqual(startRes, { started: true });
      }

      // Closing the attached CDPSession must leave the parent ClientSession open.
      assert.equal(await session.getGlobalSwitch("enable_debug_mode"), true);
    }

    assert.equal(connectCount, 1);
    assert.equal(disposeCount, 1);

    // Hung transport.connect must reject promptly via connectTimeoutMs.
    const stalledTransport: Transport = {
      id: "android",
      async close() {},
      async listAvailableTargets() {
        return [{ deviceId: "device-2", port: 8901 }];
      },
      connect({ signal }) {
        return new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      },
    };
    const stalledConnector = new Connector([stalledTransport]);
    await assert.rejects(
      stalledConnector.openClientSession(ClientId.serialize("android", "device-2", 8901), {
        connectTimeoutMs: 25,
      }),
      /timeout/iu,
    );
  });
});
