// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { ReadableStream, WritableStream } from "node:stream/web";
import { describe, test } from "node:test";
import { ClientId } from "../src/client-id.ts";
import { Connector } from "../src/index.ts";
import { DaemonTransport } from "../src/transport/daemon.ts";
import { HDTTransport } from "../src/transport/hdt.ts";
import {
  type Client,
  type ClientTransport,
  type Connection,
  DEFAULT_AVAILABLE_PORTS,
  type TargetTransport,
  type TransportConnectOptions,
  type TransportTarget,
} from "../src/transport/transport.ts";

class EmptyDaemonTransport extends DaemonTransport {
  listClientsCalls = 0;

  override async listClients(): Promise<Client[]> {
    this.listClientsCalls += 1;
    return [];
  }
}

class EmptyHDTTransport extends HDTTransport {
  listClientsCalls = 0;

  constructor() {
    super(HDTTransport.DEFAULT_PORT);
  }

  override async listClients(): Promise<Client[]> {
    this.listClientsCalls += 1;
    return [];
  }
}

class RejectingDaemonTransport extends DaemonTransport {
  #failure: Error;

  constructor(failure: Error) {
    super();
    this.#failure = failure;
  }

  override async listClients(): Promise<Client[]> {
    throw this.#failure;
  }
}

class RejectingHDTTransport extends HDTTransport {
  #failure: Error;

  constructor(failure: Error) {
    super(HDTTransport.DEFAULT_PORT);
    this.#failure = failure;
  }

  override async listClients(): Promise<Client[]> {
    throw this.#failure;
  }
}

class DirectFallbackProbeTransport implements TargetTransport {
  readonly id = "direct-fallback";
  #targets: readonly TransportTarget[];
  listAvailableTargetsCalls = 0;

  constructor(deviceIds: string[] = []) {
    this.#targets = deviceIds.flatMap(deviceId => DEFAULT_AVAILABLE_PORTS.map(port => ({ deviceId, port })));
  }

  async close(): Promise<void> {}

  async listAvailableTargets(): Promise<readonly TransportTarget[]> {
    this.listAvailableTargetsCalls += 1;
    return this.#targets;
  }

  async connect(): Promise<Connection<unknown, unknown>> {
    throw new Error("Direct fallback probe should not connect");
  }
}

class TestDaemonLifecycleError extends Error {
  readonly code = "ERR_DAEMON_LIFECYCLE";

  constructor(message: string) {
    super(message);
    this.name = "DaemonLifecycleError";
  }
}

class RejectingDirectTransport extends DirectFallbackProbeTransport {
  #failure: Error;

  constructor(failure: Error) {
    super();
    this.#failure = failure;
  }

  override async listAvailableTargets(): Promise<never> {
    this.listAvailableTargetsCalls += 1;
    throw this.#failure;
  }
}

class DeadlineDirectTransport extends DirectFallbackProbeTransport {
  connectCalls = 0;

  constructor() {
    super(["ios-device"]);
  }

  override async connect(options: TransportConnectOptions): Promise<Connection<unknown, unknown>> {
    this.connectCalls += 1;
    const { signal } = options;
    if (!signal) throw new Error("Expected client discovery to own a deadline");

    return await new Promise((_, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
  }
}

describe("Connector listClients fallback", () => {
  test("preserves the sole discovery rejection", async (t) => {
    const failure = new Error("HDT ClientList unavailable");

    await t.assert.rejects(
      new Connector([new RejectingHDTTransport(failure)]).listClients(),
      error => error === failure,
    );
  });

  test("uses a successful direct fallback after an HDT rejection", async (t) => {
    const directTransport = new DirectFallbackProbeTransport();
    const clients = await new Connector([
      new RejectingHDTTransport(new Error("HDT ClientList unavailable")),
      directTransport,
    ]).listClients();

    t.assert.deepStrictEqual(clients, []);
    t.assert.deepStrictEqual(clients.transports, ["direct-fallback"]);
    t.assert.equal(directTransport.listAvailableTargetsCalls, 1);
  });

  test("an empty HDT response does not hide a local discovery failure", async t => {
    const failure = new Error("ADB discovery unavailable");
    await t.assert.rejects(
      new Connector([new EmptyHDTTransport(), new RejectingDirectTransport(failure)]).listClients(),
      error => error === failure,
    );
  });

  test("preserves a direct discovery rejection when it is the only authority", async (t) => {
    const failure = new Error("ADB discovery unavailable");

    await t.assert.rejects(
      new Connector([new RejectingDirectTransport(failure)]).listClients(),
      error => error === failure,
    );
  });

  test("treats failed port probes on a discovered device as an empty client list", async (t) => {
    const directTransport = new DirectFallbackProbeTransport(["emulator-5554"]);

    t.assert.deepStrictEqual(await new Connector([directTransport]).listClients(), []);
    t.assert.equal(directTransport.listAvailableTargetsCalls, 1);
  });

  test("preserves a port-scan deadline instead of reporting an empty client list", async (t) => {
    const deadline = new DOMException("client discovery deadline", "TimeoutError");
    const deadlineController = new AbortController();
    const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
    t.mock.method(
      AbortSignal,
      "timeout",
      (delay: number) => delay === 5_000 ? deadlineController.signal : originalTimeout(delay),
    );
    const directTransport = new DeadlineDirectTransport();
    const listing = new Connector([directTransport]).listClients();

    await new Promise<void>(resolve => setImmediate(resolve));
    t.assert.equal(directTransport.connectCalls, 10);
    deadlineController.abort(deadline);

    await t.assert.rejects(listing, error => error === deadline);
  });

  test("probes locally when one HDT transport is empty and another rejects", async (t) => {
    const emptyHDTTransport = new EmptyHDTTransport();
    const directTransport = new DirectFallbackProbeTransport();
    const clients = await new Connector([
      new RejectingHDTTransport(new Error("HDT ClientList unavailable")),
      emptyHDTTransport,
      directTransport,
    ]).listClients();

    t.assert.deepStrictEqual(clients, []);
    t.assert.equal(emptyHDTTransport.listClientsCalls, 1);
    t.assert.equal(directTransport.listAvailableTargetsCalls, 1);
  });

  test("propagates daemon discovery failure directly when DaemonTransport is configured", async (t) => {
    const failure = new TestDaemonLifecycleError(
      "Incompatible daemon still owns the device connection",
    );

    await t.assert.rejects(
      new Connector([new RejectingDaemonTransport(failure)]).listClients(),
      error => error === failure,
    );
  });

  test("aggregates failures when every configured direct authority rejects", async (t) => {
    const hdtFailure = new Error("HDT ClientList unavailable");
    const directFailure = new Error("ADB discovery unavailable");

    await t.assert.rejects(
      new Connector([
        new RejectingHDTTransport(hdtFailure),
        new RejectingDirectTransport(directFailure),
      ]).listClients(),
      (error) => {
        t.assert.ok(error instanceof AggregateError);
        t.assert.deepStrictEqual(error.errors, [hdtFailure, directFailure]);
        return true;
      },
    );
  });

  test("returns an empty list when no discovery transport is configured", async (t) => {
    t.assert.deepStrictEqual(await new Connector([]).listClients(), []);
  });

  test("uses a fulfilled daemon result even when it is empty", async (t) => {
    const daemonTransport = new EmptyDaemonTransport();
    const connector = new Connector([daemonTransport]);

    const clients = await connector.listClients();

    t.assert.deepStrictEqual(clients, []);
    t.assert.deepStrictEqual(clients.transports, ["daemon"]);
    t.assert.equal(daemonTransport.listClientsCalls, 1);
  });

  test("probes locally when HDT returns no clients", async (t) => {
    const hdtTransport = new EmptyHDTTransport();
    const directTransport = new DirectFallbackProbeTransport();
    const connector = new Connector([hdtTransport, directTransport]);

    const clients = await connector.listClients();

    t.assert.deepStrictEqual(clients, []);
    t.assert.deepStrictEqual(clients.transports, ["direct-fallback"]);
    t.assert.equal(hdtTransport.listClientsCalls, 1);
    t.assert.equal(directTransport.listAvailableTargetsCalls, 1);
  });

  test("keeps ClientTransport and spec-scoped TargetTransport active alongside HDT while skipping unscoped TargetTransport", async (t) => {
    const makeResponder = <TInput = unknown, TOutput = unknown>(
      port: number | string,
      appName: string,
    ): Connection<TOutput, TInput> => {
      let enqueue: ((value: TOutput) => void) | undefined;
      const readable = new ReadableStream<TOutput>({
        start(controller) {
          enqueue = value => controller.enqueue(value);
        },
      });
      const writable = new WritableStream<TInput>({
        write(chunk) {
          const msg = chunk as { event?: string; data?: { type?: string; id?: number } };
          if (msg.event === "Initialize") {
            enqueue?.({
              event: "Register",
              data: {
                id: typeof port === "number" ? port : 1,
                info: {
                  App: appName,
                  AppVersion: "1.0.0",
                  debugRouterId: String(port),
                  debugRouterVersion: "1.0.0",
                  deviceModel: "TestDevice",
                  network: "WiFi",
                  osVersion: "1.0",
                  sdkVersion: "3.0.0",
                },
              },
            } as TOutput);
          } else if (msg.event === "Customized" && msg.data?.type === "SetGlobalSwitch") {
            enqueue?.({
              event: "Customized",
              data: {
                type: "SetGlobalSwitch",
                ...(msg.data.id !== undefined ? { id: msg.data.id } : {}),
                data: { client_id: port, session_id: -1, message: "ok" },
              },
            } as TOutput);
          }
        },
      });
      return {
        readable,
        writable,
        async [Symbol.asyncDispose]() {},
      };
    };

    const hdtTransport = new class extends EmptyHDTTransport {
      override async listClients(): Promise<Client[]> {
        await super.listClients();
        return [{
          id: ClientId.serialize(this.id, "19783", "usb-router"),
          info: {
            App: "LocalUsbApp",
            AppVersion: "1.0.0",
            debugRouterId: "usb-router",
            debugRouterVersion: "1.0.0",
            deviceModel: "LocalPhone",
            network: "USB",
            osVersion: "14",
            sdkVersion: "3.0.0",
          },
        }];
      }
      override async connect<TInput = unknown, TOutput = unknown>(
        options: TransportConnectOptions,
      ): Promise<Connection<TOutput, TInput>> {
        return makeResponder<TInput, TOutput>(options.port, "LocalUsbApp");
      }
    }();

    const simulatorTransport: ClientTransport = {
      id: "simulator",
      async close() {},
      async listClients() {
        return [{
          id: ClientId.serialize("simulator", "localhost", 51234),
          info: {
            App: "Lynx Simulator",
            AppVersion: "0.0.34",
            debugRouterId: "sim-1",
            debugRouterVersion: "1.0.0",
            deviceModel: "linux-x64",
            network: "localhost",
            osVersion: "6.0",
            sdkVersion: "0.0.34",
          },
        }];
      },
      async connect<TInput = unknown, TOutput = unknown>(
        options: TransportConnectOptions,
      ): Promise<Connection<TOutput, TInput>> {
        return makeResponder<TInput, TOutput>(options.port, "Lynx Simulator");
      },
    };

    const scopedTargetTransport: TargetTransport = {
      id: "android:10.0.0.3:5038",
      async close() {},
      async listAvailableTargets() {
        return [{ deviceId: "remote-android-1", port: 8901 }];
      },
      async connect<TInput = unknown, TOutput = unknown>(
        options: TransportConnectOptions,
      ): Promise<Connection<TOutput, TInput>> {
        return makeResponder<TInput, TOutput>(options.port, "RemoteAndroidApp");
      },
    };

    const unscopedLocalTransport = new DirectFallbackProbeTransport(["local-usb"]);
    const connector = new Connector([
      new EmptyHDTTransport(),
      hdtTransport,
      simulatorTransport,
      scopedTargetTransport,
      unscopedLocalTransport,
    ]);

    const clients = await connector.listClients();

    t.assert.equal(unscopedLocalTransport.listAvailableTargetsCalls, 0);
    t.assert.deepStrictEqual(clients.map(c => c.id), [
      "hdt:19783:usb-router",
      "simulator:localhost:51234",
      "android%3A10.0.0.3%3A5038:remote-android-1:8901",
    ]);
    t.assert.deepStrictEqual(clients.transports, ["hdt", "simulator", "android:10.0.0.3:5038"]);
  });
});
