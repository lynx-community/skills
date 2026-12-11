// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { type Adb, type AdbServerClient, AdbSync, LinuxFileType } from "@yume-chan/adb";
import { AdbServerNodeJsClient, type AdbServerNodeJsTcpConnector } from "@yume-chan/adb-server-node-tcp";
import { ReadableStream } from "@yume-chan/stream-extra";
import type { SocketConnectOpts } from "node:net";
import { createDebug } from "obug";
export type * from "./adb-shell-types.ts";
import { withAbortSignal } from "../with-abort-signal.ts";
import { ANDROID_APP_ICON_HELPER_JAR } from "./android-app-icon-helper.ts";
import { connectWithPeertalk } from "./base.ts";
import {
  type Connection,
  DEFAULT_AVAILABLE_PORTS,
  type ListAvailableTargetsOptions,
  Platform,
  requireNumericPort,
  type TargetTransport,
  type TransportConnectOptions,
  type TransportTarget,
} from "./transport.ts";

const debug = createDebug("devtool-mcp-server:connector:android");
const APP_ICON_HELPER_REMOTE_PATH = "/data/local/tmp/lynx-connector-app-icon-v1.jar";
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const SOCKET_GRACEFUL_CLOSE_TIMEOUT_MS = 100;
const PROC_NET_DISCOVERY_TIMEOUT_MS = 3_000;
const PROC_NET_HEADER_RE = /^\s*sl\s+local_address\b/m;
const PROC_NET_ROW_RE = /^\s*\d+:\s+[0-9a-f]+:([0-9a-f]{1,4})\s+[0-9a-f]+:[0-9a-f]{1,4}\s+(0a|01)\b/i;

function spawnWaitText(adb: Adb, command: string | readonly string[]): Promise<string> {
  return adb.subprocess.noneProtocol.spawn(command).wait().toString();
}

export interface AppIcon {
  readonly data: Uint8Array;
  readonly mimeType: "image/png";
}

export class AndroidTransport implements TargetTransport {
  static readonly PROC_NET_COMMAND: string = "cat /proc/net/tcp /proc/net/tcp6 2>/dev/null";

  /**
   * Parses candidate TCP ports that are currently listening (`st === "0A"`) and
   * not already occupied by an established connection (`st === "01"`). Returns
   * `undefined` when `/proc/net/tcp*` output is unreadable so callers can fall
   * back to probing all candidate ports.
   */
  static parseAvailablePortsFromProcNet(
    output: string,
    candidatePorts: readonly number[] = DEFAULT_AVAILABLE_PORTS,
  ): number[] | undefined {
    if (!PROC_NET_HEADER_RE.test(output)) {
      return undefined;
    }

    const candidateSet = new Set(candidatePorts);
    const listening = new Set<number>();
    const occupied = new Set<number>();

    for (const line of output.split(/\r?\n/)) {
      const match = PROC_NET_ROW_RE.exec(line);
      if (!match) continue;
      const port = Number.parseInt(match[1]!, 16);
      if (!candidateSet.has(port)) continue;
      if (match[2]?.toUpperCase() === "0A") {
        listening.add(port);
      } else {
        occupied.add(port);
      }
    }

    return Array.from(candidateSet).filter(port => listening.has(port) && !occupied.has(port));
  }

  readonly id: string;
  protected readonly client: AdbServerClient;
  readonly #appIconHelperDeployments = new Map<string, Promise<void>>();

  static parseSocketSpec(spec: string): SocketConnectOpts {
    if (spec.startsWith("/") || spec.startsWith("\0")) return { path: spec };
    const match = /^(?:\[([^\]]+)\]|(.+)):(\d+)$/u.exec(spec);
    const host = match?.[1] ?? match?.[2];
    const port = Number(match?.[3]);
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Invalid transport socket spec: ${spec}`);
    }
    return { host, port };
  }

  static formatId(spec: SocketConnectOpts): string {
    if ("path" in spec) {
      return `${Platform.Android}:${spec.path}`;
    }
    const host = spec.host ?? "127.0.0.1";
    const port = spec.port ?? 5037;
    return host === "127.0.0.1" && port === 5037
      ? Platform.Android
      : `${Platform.Android}:${host.includes(":") ? `[${host}]` : host}:${port}`;
  }

  constructor(spec?: SocketConnectOpts) {
    // ADB's server always listens on IPv4 loopback, while `localhost` can
    // resolve to ::1 first on IPv6-only hosts, so the default host is explicit.
    const defaultHost = process.env["ANDROID_ADB_SERVER_ADDRESS"] ?? "127.0.0.1";
    this.client = !spec
      ? process.env["ADB_SERVER_SOCKET"]
        ? new AdbServerNodeJsClient()
        : new AdbServerNodeJsClient({ host: defaultHost })
      : "path" in spec
      ? new AdbServerNodeJsClient(spec)
      : new AdbServerNodeJsClient({ ...spec, host: spec.host ?? "127.0.0.1" });
    this.id = AndroidTransport.formatId((this.client.connector as AdbServerNodeJsTcpConnector).spec);
  }

  async connect<TInput = unknown, TOutput = unknown>(
    options: TransportConnectOptions,
  ): Promise<Connection<TOutput, TInput>> {
    return connectWithPeertalk<TInput, TOutput>(opts => this.#connectRaw(opts), options);
  }

  async close(): Promise<void> {
    debug("Android transport closed");
  }

  async #withAdb<T>(deviceId: string, fn: (adb: Adb) => Promise<T>): Promise<T> {
    const adb = await this.client.createAdb({ serial: deviceId });
    try {
      return await fn(adb);
    } finally {
      await adb.close();
    }
  }

  async #connectRaw({ deviceId, port, signal }: TransportConnectOptions): Promise<Connection> {
    const numericPort = requireNumericPort(port);
    debug(`connect: create connection to deviceId: ${deviceId}, port: ${numericPort}`);
    signal?.throwIfAborted();

    const service = `tcp:${numericPort}`;
    const closeController = new AbortController();
    const socketSignal = signal ? AbortSignal.any([signal, closeController.signal]) : closeController.signal;

    const socket = await this.client.createDeviceConnection(
      { serial: deviceId },
      service,
      { signal: socketSignal },
    );

    const socketClosed = Promise.resolve(socket.closed).catch(() => {});
    let closePromise: Promise<void> | undefined;
    const closeSocket = (): Promise<void> =>
      closePromise ??= (async () => {
        await socket.close();
        const timer = setTimeout(() => closeController.abort(), SOCKET_GRACEFUL_CLOSE_TIMEOUT_MS);
        timer.unref?.();
        try {
          await socketClosed;
        } finally {
          clearTimeout(timer);
        }
      })();

    if (signal?.aborted) {
      await closeSocket().catch(() => {});
      signal.throwIfAborted();
    }

    const abortHandler = () => void closeSocket().catch(() => {});
    signal?.addEventListener("abort", abortHandler, { once: true });

    return {
      readable: socket.readable as never,
      writable: socket.writable as never,
      async [Symbol.asyncDispose]() {
        signal?.removeEventListener("abort", abortHandler);
        debug(`connect: close connection to deviceId: ${deviceId}, port: ${numericPort}`);
        await closeSocket();
      },
    };
  }

  async listAvailableTargets(options?: ListAvailableTargetsOptions): Promise<readonly TransportTarget[]> {
    options?.signal?.throwIfAborted();
    const devices = await this.client.getDevices();
    const deviceIds = devices.map(({ serial }) => serial);
    options?.signal?.throwIfAborted();
    if (deviceIds.length === 0) {
      return [];
    }

    const targetsByDevice = await Promise.all(
      deviceIds.map(async (deviceId): Promise<readonly TransportTarget[]> => {
        const ports = await this.#listAvailablePortsForDevice(deviceId, options?.signal);
        return ports.map(port => ({ deviceId, port }));
      }),
    );
    return targetsByDevice.flat();
  }

  async #listAvailablePortsForDevice(deviceId: string, signal?: AbortSignal): Promise<readonly number[]> {
    signal?.throwIfAborted();
    const timeoutSignal = AbortSignal.timeout(PROC_NET_DISCOVERY_TIMEOUT_MS);
    const probeSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    const adbPromise = this.client.createAdb({ serial: deviceId });
    let adb: Adb;
    try {
      adb = await withAbortSignal(adbPromise, probeSignal);
    } catch (error) {
      void adbPromise.then(lateAdb => lateAdb.close()).catch(() => {});
      signal?.throwIfAborted();
      debug(
        "listAvailableTargets: failed to open ADB session for %s, falling back to full probe: %O",
        deviceId,
        error,
      );
      return DEFAULT_AVAILABLE_PORTS;
    }

    const onAbort = () => {
      void adb.close().catch(() => {});
    };
    probeSignal.addEventListener("abort", onAbort, { once: true });

    try {
      const output = await withAbortSignal(
        spawnWaitText(adb, AndroidTransport.PROC_NET_COMMAND),
        probeSignal,
      );
      const ports = AndroidTransport.parseAvailablePortsFromProcNet(output, DEFAULT_AVAILABLE_PORTS);
      if (ports === undefined) {
        debug("listAvailableTargets: proc/net output unreadable for %s, falling back to full probe", deviceId);
        return DEFAULT_AVAILABLE_PORTS;
      }
      debug("listAvailableTargets: deviceId=%s available=%o", deviceId, ports);
      return ports;
    } catch (error) {
      signal?.throwIfAborted();
      debug("listAvailableTargets: proc/net probe failed for %s, falling back to full probe: %O", deviceId, error);
      return DEFAULT_AVAILABLE_PORTS;
    } finally {
      probeSignal.removeEventListener("abort", onAbort);
      await adb.close().catch(() => {});
    }
  }

  async getAppIcon(deviceId: string, packageName: string): Promise<AppIcon> {
    if (!/^[A-Za-z][\w.]*$/u.test(packageName)) {
      throw new TypeError(`Invalid Android package name: ${packageName}`);
    }

    return this.#withAdb(deviceId, async (adb) => {
      let deployment = this.#appIconHelperDeployments.get(deviceId);
      if (!deployment) {
        deployment = (async () => {
          const existing = await adb.sync.lstat?.(APP_ICON_HELPER_REMOTE_PATH).catch(() => undefined);
          if (
            existing?.type === LinuxFileType.File
            && existing.size === BigInt(ANDROID_APP_ICON_HELPER_JAR.byteLength)
          ) {
            return;
          }
          // Helper JAR is already compressed; Android 15 sendrecv_v2 otherwise defaults to Brotli quality 11.
          await adb.sync.write({
            path: APP_ICON_HELPER_REMOTE_PATH,
            permission: 0o644,
            compression: AdbSync.Compression.Format.None,
            readable: new ReadableStream({
              start(controller) {
                controller.enqueue(ANDROID_APP_ICON_HELPER_JAR);
                controller.close();
              },
            }),
          });
        })();
        this.#appIconHelperDeployments.set(deviceId, deployment);
      }
      try {
        await deployment;
      } catch (error) {
        this.#appIconHelperDeployments.delete(deviceId);
        throw error;
      }

      const data = await adb.subprocess.noneProtocol.spawn([
        `CLASSPATH=${APP_ICON_HELPER_REMOTE_PATH}`,
        "app_process",
        "/system/bin",
        "org.lynx.connector.AppIconRenderer",
        packageName,
      ]).wait();
      if (PNG_SIGNATURE.some((byte, index) => data[index] !== byte)) {
        throw new Error(`Device returned an invalid App icon for package ${packageName}`);
      }
      return { data, mimeType: "image/png" };
    });
  }
}
