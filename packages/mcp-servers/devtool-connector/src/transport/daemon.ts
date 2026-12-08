// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { randomInt } from "node:crypto";
import { TransformStream, WritableStream } from "node:stream/web";
import type { ReadableStream } from "node:stream/web";
import { setTimeout as sleep } from "node:timers/promises";
import { createDebug } from "obug";
import { DAEMON_CONVERGENCE_TIMEOUT_MS, DaemonManager, DEFAULT_DAEMON_PORT } from "../daemon/manager.ts";
import type { ClientListEntry, ControlResponse } from "../daemon/protocol.ts";
import { withAbortSignal } from "../with-abort-signal.ts";
import { AndroidTransport } from "./android.ts";
import { readOnce, writeOnce } from "./stream-lifecycle.ts";
import {
  type App,
  type ClientList,
  type Connection,
  type Device,
  type ListAvailableAppsOptions,
  type OpenAppOptions,
  Platform,
  type Transport,
  type TransportConnectOptions,
  withTransports,
} from "./transport.ts";

const debug = createDebug("devtool-mcp-server:daemon:transport");

export function resolvePublicEnvTransportIds(): string[] {
  if (
    process.env["ADB_SERVER_SOCKET"] === undefined
    && process.env["ANDROID_ADB_SERVER_ADDRESS"] === undefined
    && process.env["ANDROID_ADB_SERVER_PORT"] === undefined
  ) {
    return [];
  }
  const id = new AndroidTransport().id;
  return id === Platform.Android ? [] : [id];
}

export interface DaemonConnectOptions extends TransportConnectOptions {
  transportId: string;
}

/**
 * A Transport implementation that communicates with devices through the
 * daemon process over WebSocket.
 *
 * The daemon holds the real transports (Android, iOS, etc.) and maintains
 * persistent connections to device ports. DaemonTransport simply relays
 * messages through the daemon's WebSocket API using the same
 * Initialize/Register/Customized protocol as HDT.
 */
export class DaemonTransport implements Transport {
  readonly id = "daemon";
  #endpoint: number | string;
  #transportIds: readonly string[] | undefined;

  constructor(endpoint: number | string = DEFAULT_DAEMON_PORT, transportIds?: readonly string[]) {
    this.#transportIds = transportIds;
    if (typeof endpoint === "string") {
      const url = new URL(endpoint);
      if (url.protocol !== "ws:" && url.protocol !== "wss:") {
        throw new TypeError(`Daemon WebSocket URL must use ws: or wss:, got ${url.protocol}`);
      }
      this.#endpoint = url.href;
      return;
    }

    this.#endpoint = endpoint;
  }

  async close(): Promise<void> {
    // DaemonTransport is stateless — nothing to close.
    // The daemon itself manages its own lifecycle.
  }

  async listDevices(): Promise<Device[]> {
    const result = await this.#controlRequest<Device[]>("listDevices");
    return result;
  }

  async listAvailableApps(deviceId: string, options?: ListAvailableAppsOptions<string>): Promise<App[]> {
    const result = await this.#controlRequest<App[]>("listAvailableApps", {
      deviceId,
      platform: options?.platform,
    });
    return result;
  }

  async openApp(deviceId: string, packageName: string, options?: OpenAppOptions<string>): Promise<void> {
    await this.#controlRequest(
      "openApp",
      {
        deviceId,
        packageName,
        platform: options?.platform,
        withDataCleared: options?.withDataCleared,
        restart: options?.restart,
        schema: options?.schema,
      },
      options?.signal,
    );
  }

  async listClients(): Promise<ClientList> {
    await using conn = await this.#createWebSocketConnection();
    const response = await this.#controlRequestOnConn(conn, "listClients");
    const entries = (response.result ?? []) as ClientListEntry[];
    debug("received ClientList with %d entries", entries.length);
    return withTransports(
      entries.map(({ id, info }) => ({ id, info })),
      [this.id, ...(response.transports ?? [])],
    );
  }

  async connect<TInput = unknown, TOutput = unknown>(
    options: DaemonConnectOptions,
  ): Promise<Connection<TOutput, TInput>> {
    const { transportId, deviceId, signal } = options;
    const { port } = options;
    debug("connect to %s:%o via daemon", deviceId, port);

    const conn = await this.#createWebSocketConnection(signal);

    try {
      // Subscribe this WS session to the target device:port on the daemon
      const subscribeSignal = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(10_000)])
        : undefined;
      await this.#controlRequestOnConn(
        conn,
        "subscribe",
        {
          transportId,
          deviceId,
          port,
        },
        subscribeSignal,
      );
    } catch (error) {
      await conn[Symbol.asyncDispose]();
      throw new Error(
        `Failed to subscribe to ${deviceId}:${port}`,
        { cause: error },
      );
    }

    const writable = new WritableStream<TInput>({
      async write(chunk) {
        const message = routeDaemonMessage(chunk, conn.assignedId, port);
        await writeOnce(conn.writable, stringifyMessage(message), signal);
      },
      async abort() {
        await conn[Symbol.asyncDispose]();
      },
    });

    // Set up output pipeline: WS → JSON parse → TOutput
    const outputReadable = conn.readable
      .pipeThrough(new JSONStringToObjectStream()) as ReadableStream<TOutput>;

    return {
      readable: outputReadable,
      writable,
      async [Symbol.asyncDispose]() {
        await conn[Symbol.asyncDispose]();
      },
    };
  }

  // ---- Private helpers ----

  async #controlRequest<T>(
    method: string,
    params?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<T> {
    await using conn = await this.#createWebSocketConnection(signal);
    return (await this.#controlRequestOnConn(conn, method, params, signal)).result as T;
  }

  /**
   * Send a Control request on an already-open WS connection and wait for
   * the matching ControlResponse.
   */
  async #controlRequestOnConn(
    conn: { readable: ReadableStream<string>; writable: WritableStream<string> },
    method: string,
    params?: Record<string, unknown>,
    callerSignal?: AbortSignal,
  ): Promise<ControlResponse["data"]> {
    const id = randomInt(10_000, 50_000);

    const signal = callerSignal ?? AbortSignal.timeout(10_000);

    try {
      await this.#writeMessage(
        conn.writable,
        JSON.stringify({
          event: "Control",
          data: { id, method, params },
        }),
        signal,
      );

      while (!signal.aborted) {
        const { value, done } = await readOnce(conn.readable, signal);
        if (done) break;

        let msg: { event: string; data: unknown };
        try {
          msg = JSON.parse(value) as { event: string; data: unknown };
        } catch {
          continue;
        }

        if (msg.event === "ControlResponse") {
          const resp = msg.data as ControlResponse["data"];
          if (resp.id === id) {
            if (resp.error) {
              throw new Error(resp.error);
            }
            return resp;
          }
        }
      }

      signal.throwIfAborted();
      throw new Error(`No response for control request: ${method}`);
    } catch (error) {
      // A stream can reject while it is being cancelled. Preserve the
      // request signal's reason so callers can distinguish their own abort
      // from the control request's internal deadline.
      signal.throwIfAborted();
      throw error;
    }
  }

  async #createWebSocketConnection(signal?: AbortSignal): Promise<{
    assignedId: number;
    readable: ReadableStream<string>;
    writable: WritableStream<string>;
    [Symbol.asyncDispose](): Promise<void>;
  }> {
    const deadline = Date.now() + DAEMON_CONVERGENCE_TIMEOUT_MS;
    let retry = 0;

    while (true) {
      try {
        return await this.#createWebSocketConnectionOnce(signal);
      } catch (error) {
        signal?.throwIfAborted();
        if (!isRetryableDaemonHandshakeError(error) || Date.now() >= deadline) throw error;

        const delayMs = Math.min(50 * 2 ** retry, 250);
        retry += 1;
        debug("daemon WebSocket handshake raced with a lifecycle transition; retrying in %dms: %O", delayMs, error);
        if (signal) await sleep(delayMs, undefined, { signal });
        else await sleep(delayMs);
      }
    }
  }

  protected ensureDaemonRunning(port: number): Promise<string> {
    return DaemonManager.ensureRunning(port);
  }

  protected resolveEnvTransportIds(): string[] {
    return resolvePublicEnvTransportIds();
  }

  async #createWebSocketConnectionOnce(signal?: AbortSignal): Promise<{
    assignedId: number;
    readable: ReadableStream<string>;
    writable: WritableStream<string>;
    [Symbol.asyncDispose](): Promise<void>;
  }> {
    let url = typeof this.#endpoint === "string"
      ? this.#endpoint
      : await this.ensureDaemonRunning(this.#endpoint);
    const ids = new Set<string>();
    for (const list of [this.resolveEnvTransportIds(), this.#transportIds ?? []]) {
      for (const id of list) {
        if (id) ids.add(id);
      }
    }
    if (ids.size > 0) {
      const parsed = new URL(url);
      for (const id of ids) parsed.searchParams.append("transport", id);
      url = parsed.href;
    }

    signal?.throwIfAborted();

    const { wsStreams } = await import("./ws-stream.ts");
    const wss = wsStreams.create(url);

    const abortHandler = () => {
      wss.close();
    };
    signal?.addEventListener("abort", abortHandler, { once: true });

    wss.closed.catch(() => {
      debug("WebSocket to daemon closed");
    });

    try {
      const { readable, writable } = await withAbortSignal(wss.opened, signal);

      // Read Initialize message
      const reader = readable.getReader();
      const { value, done } = await (async () => {
        try {
          return await reader.read();
        } finally {
          reader.releaseLock();
        }
      })();

      if (done) {
        throw new Error("WebSocket closed before initialization.");
      }

      const initMsg = JSON.parse(value as string) as { event: "Initialize"; data: number };
      if (initMsg.event !== "Initialize") {
        throw new Error(`Expected Initialize, got ${initMsg.event}`);
      }

      const assignedId = initMsg.data;

      // Send Register
      await this.#writeMessage(
        writable,
        JSON.stringify({
          event: "Register",
          data: { id: assignedId, type: "Driver" },
        }),
        signal,
      );

      return {
        assignedId,
        readable,
        writable,
        async [Symbol.asyncDispose]() {
          signal?.removeEventListener("abort", abortHandler);
          wss.close();
          await wss.closed.catch(() => {});
        },
      };
    } catch (err) {
      signal?.removeEventListener("abort", abortHandler);
      try {
        wss.close();
      } catch { /* ignore */ }
      try {
        await wss.closed;
      } catch { /* ignore */ }
      throw err;
    }
  }

  async #writeMessage(writable: WritableStream, chunk: string, signal?: AbortSignal) {
    await writeOnce(writable, chunk, signal);
  }
}

function isRetryableDaemonHandshakeError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;

  const code = (error as Error & { code?: unknown }).code;
  if (
    code === "ECONNREFUSED"
    || code === "ECONNRESET"
    || code === "EPIPE"
    || code === "ETIMEDOUT"
    || code === 1006
  ) {
    return true;
  }

  return error.message === "WebSocket closed before initialization."
    || error.message === "WebSocket closed before opening."
    || error.message === "socket hang up"
    || error.message.startsWith("Unexpected server response: 503");
}

function routeDaemonMessage<T>(chunk: T, sender: number, port: TransportConnectOptions["port"]): unknown {
  if (isRecord(chunk) && chunk["event"] === "Customized") {
    const data = isRecord(chunk["data"]) ? chunk["data"] : {};
    return {
      ...chunk,
      data: {
        ...data,
        sender,
      },
      to: port,
    };
  }

  return chunk;
}

function stringifyMessage(message: unknown): string {
  try {
    return JSON.stringify(message);
  } catch (err) {
    throw new Error(`Failed to stringify object: ${err instanceof Error ? err.message : String(err)}`, {
      cause: err,
    });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

class JSONStringToObjectStream extends TransformStream<string, unknown> {
  constructor() {
    super({
      transform(chunk, controller) {
        try {
          controller.enqueue(JSON.parse(chunk));
        } catch (err) {
          controller.error(new Error(`Failed to parse JSON: ${err instanceof Error ? err.message : String(err)}`));
        }
      },
    });
  }
}
