// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { ReadableStream, WritableStream } from "node:stream/web";
import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import { listGlobalSwitches } from "../src/command/index.ts";
import { DevtoolDaemon } from "../src/daemon/server.ts";
import { ClientId, Connector } from "../src/index.ts";
import { DaemonTransport } from "../src/transport/daemon.ts";
import type {
  ClientTransport,
  Connection,
  TargetTransport,
  TransportConnectOptions,
} from "../src/transport/transport.ts";

class SetupAwareTransport implements TargetTransport {
  readonly id = "setup-aware";
  readonly #deviceId = "device under:test";
  readonly #ports = [8901, 8902];
  readonly setupRequests: { key: string; value: boolean; port: number }[] = [];
  connectCalls = 0;
  disposeCalls = 0;

  async close(): Promise<void> {}

  async listAvailableTargets() {
    return Array.from({ length: 10 }, (_, i) => ({ deviceId: this.#deviceId, port: 8901 + i }));
  }

  async connect(options: TransportConnectOptions): Promise<Connection<unknown, unknown>> {
    options.signal?.throwIfAborted();
    if (options.deviceId !== this.#deviceId) {
      throw new Error(`Unexpected deviceId: ${options.deviceId}`);
    }
    const numericPort = Number(options.port);

    let enqueueResponse: ((value: unknown) => void) | undefined;
    let closeReadable: (() => void) | undefined;
    this.connectCalls += 1;
    const dispose = () => {
      this.disposeCalls += 1;
      closeReadable?.();
    };

    const readable = new ReadableStream<unknown>({
      start(controller) {
        enqueueResponse = (value) => controller.enqueue(value);
        closeReadable = () => {
          try {
            controller.close();
          } catch {
            // Already cancelled.
          }
        };
      },
    });

    const writable = new WritableStream<unknown>({
      write: (chunk) => {
        if (this.#isExpectedInitialize(chunk, numericPort)) {
          enqueueResponse?.(this.#createRegisterResponse(numericPort));
          return;
        }

        const setupRequest = this.#getSetGlobalSwitchRequest(chunk);
        if (setupRequest) {
          this.setupRequests.push({ key: setupRequest.key, value: setupRequest.value, port: numericPort });
          enqueueResponse?.({
            event: "Customized",
            data: {
              type: "SetGlobalSwitch",
              ...(setupRequest.id === undefined ? {} : { id: setupRequest.id }),
              data: {
                client_id: numericPort,
                session_id: -1,
                message: "ok",
              },
            },
          });
          return;
        }

        const listSessionId = this.#getListSessionRequestId(chunk);
        if (listSessionId !== null) {
          enqueueResponse?.({
            event: "Customized",
            data: {
              type: "SessionList",
              ...(listSessionId === undefined ? {} : { id: listSessionId }),
              data: [{ session_id: 1, type: "lynx", url: "https://example.test/page" }],
            },
          });
          return;
        }

        if (this.#isOpenCard(chunk)) {
          enqueueResponse?.({
            event: "Customized",
            data: {
              type: "SessionList",
              data: [{ session_id: 2, type: "lynx", url: "https://example.test/opened" }],
            },
          });
          return;
        }

        closeReadable?.();
      },
      close: () => {
        closeReadable?.();
      },
    });

    return {
      readable,
      writable,
      async [Symbol.asyncDispose]() {
        dispose();
      },
    };
  }

  #createRegisterResponse(port: number) {
    return {
      event: "Register",
      data: {
        id: port,
        info: {
          App: `app-${port}`,
          AppVersion: "1.0.0",
          AppProcessName: `app-${port}`,
          debugRouterId: `router-${port}`,
          debugRouterVersion: "1.0.0",
          deviceModel: "fake-device",
          network: "wifi",
          osVersion: "1",
          sdkVersion: "1",
        },
      },
    };
  }

  #isExpectedInitialize(message: unknown, port: number): boolean {
    return this.#ports.includes(port)
      && typeof message === "object"
      && message !== null
      && "event" in message
      && message.event === "Initialize"
      && "data" in message
      && message.data === port;
  }

  #getSetGlobalSwitchRequest(message: unknown): { id?: number; key: string; value: boolean } | null {
    if (
      typeof message !== "object"
      || message === null
      || !("event" in message)
      || message.event !== "Customized"
      || !("data" in message)
      || typeof message.data !== "object"
      || message.data === null
      || !("type" in message.data)
      || message.data.type !== "SetGlobalSwitch"
      || !("data" in message.data)
      || typeof message.data.data !== "object"
      || message.data.data === null
      || !("message" in message.data.data)
      || typeof message.data.data.message !== "object"
      || message.data.data.message === null
      || !("global_key" in message.data.data.message)
      || typeof message.data.data.message.global_key !== "string"
      || !("global_value" in message.data.data.message)
      || typeof message.data.data.message.global_value !== "boolean"
    ) {
      return null;
    }

    const rawId = (message.data as { id?: unknown }).id;
    return {
      ...(typeof rawId === "number" ? { id: rawId } : {}),
      key: message.data.data.message.global_key,
      value: message.data.data.message.global_value,
    };
  }

  #getListSessionRequestId(message: unknown): number | undefined | null {
    if (
      typeof message !== "object"
      || message === null
      || (message as { event?: unknown }).event !== "Customized"
    ) {
      return null;
    }
    const data = (message as { data?: { id?: unknown; type?: unknown } }).data;
    if (data?.type !== "ListSession") return null;
    return typeof data.id === "number" ? data.id : undefined;
  }

  #isOpenCard(message: unknown): boolean {
    if (
      typeof message !== "object"
      || message === null
      || (message as { event?: unknown }).event !== "Customized"
    ) {
      return false;
    }
    const data = (message as { data?: { type?: unknown } }).data;
    return data?.type === "OpenCard";
  }
}

describe("Connector read-only discovery and openPage default switches", () => {
  test("direct listClients and session queries stay read-only while openPage enables default switches on one connection", async (t: TestContext) => {
    const transport = new SetupAwareTransport();
    const connector = new Connector([transport]);

    const clients = await connector.listClients();
    t.assert.deepStrictEqual(
      clients.map(client => client.id),
      [
        ClientId.serialize("setup-aware", "device under:test", 8901),
        ClientId.serialize("setup-aware", "device under:test", 8902),
      ],
    );
    t.assert.deepStrictEqual(transport.setupRequests, [], "listClients must not send SetGlobalSwitch");

    const client8901 = ClientId.serialize("setup-aware", "device under:test", 8901);
    const sessions = await connector.sendListSessionMessage(client8901);
    t.assert.equal(sessions.length, 1);
    t.assert.deepStrictEqual(transport.setupRequests, [], "sendListSessionMessage must not send SetGlobalSwitch");

    const connectsBeforeOpen = transport.connectCalls;
    const opened = await connector.openPage(client8901, "https://example.test/opened");
    t.assert.equal(opened.data.data[0]?.url, "https://example.test/opened");
    t.assert.equal(transport.connectCalls - connectsBeforeOpen, 1, "openPage must reuse one ClientSession");
    t.assert.deepStrictEqual(transport.setupRequests, [
      { key: "enable_devtool", value: true, port: 8901 },
      { key: "enable_quickjs_debug", value: true, port: 8901 },
    ]);
  });

  test("daemon listClients and session queries stay read-only while openPage enables default switches", async (t: TestContext) => {
    const transport = new SetupAwareTransport();
    const daemon = new DevtoolDaemon([transport]);
    const daemonPort = await daemon.start(0);
    t.after(() => daemon.close());

    const wsUrl = `ws://127.0.0.1:${daemonPort}/devtool/connector`;
    const connector = new Connector([new DaemonTransport(wsUrl)]);
    const clients = await connector.listClients();
    const client8901 = ClientId.serialize("setup-aware", "device under:test", 8901);

    t.assert.equal(clients.length, 2);
    t.assert.deepStrictEqual(transport.setupRequests, [], "daemon listClients must not send SetGlobalSwitch");

    const sessions = await connector.sendListSessionMessage(client8901);
    t.assert.equal(sessions.length, 1);
    t.assert.deepStrictEqual(transport.setupRequests, [], "daemon session queries must not send SetGlobalSwitch");

    const opened = await connector.openPage(client8901, "https://example.test/opened");
    t.assert.equal(opened.data.data[0]?.url, "https://example.test/opened");
    t.assert.deepStrictEqual(transport.setupRequests, [
      { key: "enable_devtool", value: true, port: 8901 },
      { key: "enable_quickjs_debug", value: true, port: 8901 },
    ]);
  });

  test("ClientTransport listClients and switch inspection never send implicit default switches", async (t: TestContext) => {
    const sentSwitches: { key: string; value: boolean }[] = [];
    let connectCalls = 0;
    const clientId = ClientId.serialize("multiplex", "dev", 8901);
    const transport: ClientTransport = {
      id: "multiplex",
      async close() {},
      async listClients() {
        return [{ id: clientId, info: {} }];
      },
      async connect() {
        connectCalls += 1;
        let enqueue!: (chunk: unknown) => void;
        const readable = new ReadableStream<unknown>({
          start(controller) {
            enqueue = chunk => controller.enqueue(chunk);
          },
        });
        const writable = new WritableStream<unknown>({
          write(chunk) {
            const msg = chunk as {
              data?: {
                id?: number;
                type?: string;
                data?: { message?: { global_key?: string; global_value?: boolean } };
              };
            };
            if (msg.data?.type === "GetGlobalSwitch") {
              enqueue({
                event: "Customized",
                data: {
                  type: "GetGlobalSwitch",
                  ...(msg.data.id === undefined ? {} : { id: msg.data.id }),
                  data: { client_id: 8901, session_id: -1, message: "false" },
                },
              });
              return;
            }
            if (msg.data?.type === "SetGlobalSwitch") {
              const key = msg.data.data?.message?.global_key ?? "";
              const value = Boolean(msg.data.data?.message?.global_value);
              sentSwitches.push({ key, value });
              enqueue({
                event: "Customized",
                data: {
                  type: "SetGlobalSwitch",
                  ...(msg.data.id === undefined ? {} : { id: msg.data.id }),
                  data: { client_id: 8901, session_id: -1, message: String(value) },
                },
              });
            }
          },
        });
        return { readable, writable, async [Symbol.asyncDispose]() {} };
      },
    };

    const connector = new Connector([transport]);
    const clients = await connector.listClients();
    t.assert.equal(clients.length, 1);
    t.assert.equal(connectCalls, 0, "ClientTransport listClients must not open setup connections");

    t.assert.equal(await connector.getGlobalSwitch(clientId, "enable_devtool"), false);
    const listed = await listGlobalSwitches(connector, clientId);
    t.assert.equal(listed.find(item => item.key === "enable_devtool")?.value, false);
    t.assert.deepStrictEqual(sentSwitches, []);

    await connector.setGlobalSwitch(clientId, "enable_devtool", false);
    t.assert.deepStrictEqual(sentSwitches, [{ key: "enable_devtool", value: false }]);
  });
});
