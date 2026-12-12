// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { ReadableStream, WritableStream } from "node:stream/web";
import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import { DeviceConnection } from "../src/daemon/device-connection.ts";
import { DevtoolDaemon } from "../src/daemon/server.ts";
import { ClientId, Connector, listGlobalSwitches } from "../src/index.ts";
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
  readonly messagesByConnection = new Map<number, { kind: string; port: number }[]>();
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
    const connectionId = ++this.connectCalls;
    const dispose = () => {
      this.disposeCalls += 1;
      closeReadable?.();
    };
    const messages: { kind: string; port: number }[] = [];
    this.messagesByConnection.set(connectionId, messages);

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
          messages.push({ kind: "Initialize", port: numericPort });
          enqueueResponse?.(this.#createRegisterResponse(numericPort));
          return;
        }

        const setupRequest = this.#getSetGlobalSwitchRequest(chunk);
        if (setupRequest) {
          messages.push({ kind: setupRequest.key, port: numericPort });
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
          messages.push({ kind: "ListSession", port: numericPort });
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
}

describe("Client default switch initialization", () => {
  test("listClients stays read-only and initializes switches once on first session use", async (t: TestContext) => {
    const transport = new SetupAwareTransport();
    const connector = new Connector([transport]);

    const clients = await connector.listClients();
    const client8901 = ClientId.serialize("setup-aware", "device under:test", 8901);
    const client8902 = ClientId.serialize("setup-aware", "device under:test", 8902);

    t.assert.deepStrictEqual(clients.map(({ id }) => id).sort(), [client8901, client8902]);
    t.assert.deepStrictEqual(transport.setupRequests, [], "discovery must not mutate global switches");
    t.assert.equal(transport.connectCalls, 10);
    t.assert.equal(transport.disposeCalls, 10);

    // Repeating listClients remains pure discovery.
    await connector.listClients();
    t.assert.deepStrictEqual(transport.setupRequests, []);

    // First session on 8901 initializes default switches on the same connection before ListSession.
    const sessions = await connector.sendListSessionMessage(client8901);
    t.assert.equal(sessions.length, 1);
    t.assert.deepStrictEqual(transport.setupRequests, [
      { key: "enable_devtool", value: true, port: 8901 },
      { key: "enable_quickjs_debug", value: true, port: 8901 },
    ]);

    // Subsequent sessions on 8901 do not resend default switches.
    await connector.sendListSessionMessage(client8901);
    t.assert.equal(transport.setupRequests.length, 2);
  });

  test("listClients-capable transports initialize switches lazily on first session", async (t: TestContext) => {
    let connectCalls = 0;
    const setupKeys: string[] = [];
    const clientId = ClientId.serialize("multiplex", "dev", 8901);
    const transport: ClientTransport = {
      id: "multiplex",
      async close() {},
      async listClients() {
        return [{ id: clientId, info: {} }];
      },
      async connect() {
        connectCalls += 1;
        let enqueue!: (value: unknown) => void;
        const readable = new ReadableStream<unknown>({
          start(controller) {
            enqueue = value => controller.enqueue(value);
          },
        });
        const writable = new WritableStream<unknown>({
          write(chunk) {
            const msg = chunk as {
              data?: { id?: number; type?: string; data?: { message?: { global_key?: string } } };
            };
            if (msg.data?.type === "SetGlobalSwitch") {
              const key = msg.data.data?.message?.global_key;
              if (key) setupKeys.push(key);
              enqueue({
                event: "Customized",
                data: {
                  type: "SetGlobalSwitch",
                  ...(msg.data.id === undefined ? {} : { id: msg.data.id }),
                  data: { client_id: 8901, session_id: -1, message: "ok" },
                },
              });
              return;
            }
            if (msg.data?.type === "ListSession") {
              enqueue({
                event: "Customized",
                data: {
                  type: "SessionList",
                  ...(msg.data.id === undefined ? {} : { id: msg.data.id }),
                  data: [],
                },
              });
            }
          },
        });
        return {
          readable,
          writable,
          async [Symbol.asyncDispose]() {},
        };
      },
    };

    const connector = new Connector([transport]);
    const clients = await connector.listClients();
    t.assert.equal(clients.length, 1);
    t.assert.equal(connectCalls, 0, "listClients must not open a setup session");
    t.assert.deepStrictEqual(setupKeys, []);

    await connector.sendListSessionMessage(clientId);
    t.assert.equal(connectCalls, 1, "switches and ListSession share one ClientSession");
    t.assert.deepStrictEqual(setupKeys, ["enable_devtool", "enable_quickjs_debug"]);

    await connector.sendListSessionMessage(clientId);
    t.assert.equal(setupKeys.length, 2, "switches are sent only once");
  });

  test("daemon listClients stays read-only and initializes switches once per pooled DeviceConnection", async (t: TestContext) => {
    const transport = new SetupAwareTransport();
    const daemon = new DevtoolDaemon([transport]);
    const daemonPort = await daemon.start(0);
    t.after(() => daemon.close());

    const wsUrl = `ws://127.0.0.1:${daemonPort}/devtool/connector`;
    const connectorA = new Connector([new DaemonTransport(wsUrl)]);
    const clients = await connectorA.listClients();
    const client8901 = ClientId.serialize("setup-aware", "device under:test", 8901);

    t.assert.equal(clients.length, 2);
    t.assert.deepStrictEqual(transport.setupRequests, [], "daemon listClients must not send SetGlobalSwitch");

    // Separate Connector instance (simulating a second CLI process) still gets one-time switch setup via Daemon.
    const connectorB = new Connector([new DaemonTransport(wsUrl)]);
    const sessions = await connectorB.sendListSessionMessage(client8901);
    t.assert.equal(sessions.length, 1);
    t.assert.deepStrictEqual(transport.setupRequests, [
      { key: "enable_devtool", value: true, port: 8901 },
      { key: "enable_quickjs_debug", value: true, port: 8901 },
    ]);

    const connectorC = new Connector([new DaemonTransport(wsUrl)]);
    await connectorC.sendListSessionMessage(client8901);
    t.assert.equal(transport.setupRequests.length, 2);
  });

  test("global-switch inspection and mutation skip default switch initialization", async (t: TestContext) => {
    const sentSwitches: { key: string; value: boolean }[] = [];
    const clientId = ClientId.serialize("multiplex", "dev", 8901);
    const transport: ClientTransport = {
      id: "multiplex",
      async close() {},
      async listClients() {
        return [{ id: clientId, info: {} }];
      },
      async connect() {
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
    await connector.listClients();

    t.assert.equal(await connector.getGlobalSwitch(clientId, "enable_devtool"), false);
    const listed = await listGlobalSwitches(connector, clientId);
    t.assert.equal(listed.find(item => item.key === "enable_devtool")?.value, false);
    t.assert.deepStrictEqual(sentSwitches, [], "reading switches must not send default SetGlobalSwitch");

    await connector.setGlobalSwitch(clientId, "enable_devtool", false);
    t.assert.deepStrictEqual(sentSwitches, [{ key: "enable_devtool", value: false }]);
  });

  test("openClientSession closes the session and throws if signal aborts during default switch setup", async (t: TestContext) => {
    let closedCount = 0;
    let firstAttempt = true;
    const abortController = new AbortController();
    const clientId = ClientId.serialize("multiplex", "dev", 8901);
    const transport: ClientTransport = {
      id: "multiplex",
      async close() {},
      async listClients() {
        return [{ id: clientId, info: {} }];
      },
      async connect() {
        let enqueue!: (chunk: unknown) => void;
        const readable = new ReadableStream<unknown>({
          start(controller) {
            enqueue = chunk => controller.enqueue(chunk);
          },
        });
        const writable = new WritableStream<unknown>({
          write(chunk) {
            const msg = chunk as { data?: { id?: number; type?: string } };
            if (msg.data?.type === "SetGlobalSwitch") {
              if (firstAttempt) {
                firstAttempt = false;
                abortController.abort(new Error("caller aborted setup"));
                return;
              }
              enqueue({
                event: "Customized",
                data: {
                  type: "SetGlobalSwitch",
                  ...(msg.data.id === undefined ? {} : { id: msg.data.id }),
                  data: { client_id: 8901, session_id: -1, message: "true" },
                },
              });
            }
          },
        });
        return {
          readable,
          writable,
          async [Symbol.asyncDispose]() {
            closedCount += 1;
          },
        };
      },
    };

    const connector = new Connector([transport]);
    await connector.listClients();

    await t.assert.rejects(
      () => connector.openClientSession(clientId, { signal: abortController.signal }),
      /caller aborted setup/,
    );
    t.assert.equal(closedCount, 1, "aborted setup must dispose the underlying connection");

    await using retrySession = await connector.openClientSession(clientId);
    void retrySession;
    t.assert.equal(closedCount, 1);
  });

  test("DeviceConnection expires unanswered internal switch IDs so legacy un-IDed responses are delivered", async (t: TestContext) => {
    let enqueue!: (chunk: unknown) => void;
    const transport: ClientTransport = {
      id: "legacy",
      async close() {},
      async listClients() {
        return [];
      },
      async connect() {
        let closeStream!: () => void;
        const readable = new ReadableStream<unknown>({
          start(controller) {
            enqueue = chunk => controller.enqueue(chunk);
            closeStream = () => {
              try {
                controller.close();
              } catch {
                // Already closed.
              }
            };
          },
        });
        const writable = new WritableStream<unknown>({ write() {} });
        return {
          readable,
          writable,
          async [Symbol.asyncDispose]() {
            closeStream();
          },
        };
      },
    };

    const deviceConn = new DeviceConnection(transport, { deviceId: "dev", port: 8901 });
    await deviceConn.connect();
    t.after(() => deviceConn.dispose());

    const received: unknown[] = [];
    deviceConn.addSubscriber({
      id: 1,
      send(msg) {
        received.push(msg);
      },
      close() {},
    });

    await deviceConn.ensureDefaultSwitches(25);
    await new Promise<void>(resolve => setTimeout(resolve, 50));

    const legacyAck = {
      event: "Customized",
      data: {
        type: "SetGlobalSwitch",
        data: { client_id: 8901, session_id: -1, message: "true" },
      },
    };
    enqueue(legacyAck);
    await new Promise<void>(resolve => setTimeout(resolve, 10));

    t.assert.equal(received.length, 1, "legacy SetGlobalSwitch ack without id must be broadcast after expiry");
  });
});
