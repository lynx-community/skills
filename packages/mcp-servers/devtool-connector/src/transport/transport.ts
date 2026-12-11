// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { ReadableStream, WritableStream } from "node:stream/web";
import type { ClientTarget } from "../client-id.ts";
import type { AppInfo } from "../types.ts";

export interface TransportConnectOptions {
  deviceId: string;
  port: ClientTarget;
  signal?: AbortSignal | undefined;
}

export function requireNumericPort(port: ClientTarget): number {
  if (typeof port === "number") {
    return port;
  }

  if (/^\d+$/.test(port)) {
    return Number(port);
  }

  throw new TypeError(`Transport requires a numeric port, received target: ${port}`);
}

export const Platform = {
  Android: "android",
  iOS: "ios",
  Desktop: "desktop",
  Simulator: "simulator",
} as const;

export type Platform = (typeof Platform)[keyof typeof Platform];

export interface ListAvailableAppsOptions<TPlatform extends string = Platform> {
  /** Target platform, so the daemon can skip device discovery. */
  platform?: TPlatform | undefined;
}

export interface OpenAppOptions<TPlatform extends string = Platform> extends ListAvailableAppsOptions<TPlatform> {
  signal?: AbortSignal;
  withDataCleared?: boolean | undefined;
  /** Stop the app before launching; Android preserves its existing default of true. */
  restart?: boolean | undefined;
  /** Open a deep link instead of the launcher on supported transports; ignored otherwise. */
  schema?: string | undefined;
}

export interface Transport {
  readonly id: string;

  close(): Promise<void>;

  listDevices(): Promise<Device[]>;

  listClients?(): Promise<Client[]>;

  /**
   * Optional fast path that narrows candidate DebugRouter ports before opening
   * per-port connections (for example, reading listening sockets on Android so
   * remote ADB tunnels are not saturated by probes to closed ports). Return
   * `undefined` to fall back to probing every candidate port.
   */
  listDiscoveryPorts?(deviceId: string, candidatePorts: readonly number[]): Promise<readonly number[] | undefined>;

  listAvailableApps(deviceId: string, options?: ListAvailableAppsOptions<string>): Promise<App[]>;

  openApp(deviceId: string, packageName: string, options?: OpenAppOptions<string>): Promise<void>;

  connect<TInput = unknown, TOutput = unknown>(options: TransportConnectOptions): Promise<Connection<TOutput, TInput>>;

  readonly persistent?: boolean;
  readonly active?: boolean;
}

export interface Device {
  id: string;
  os: "iOS" | "Android" | "Desktop" | "OpenHarmony" | "HDT";
}

export interface Client {
  id: string;
  info: AppInfo;
}

export interface ClientList extends Array<Client> {
  transports?: string[];
}

export function withTransports<T extends Client[]>(clients: T, transports?: string[]): T & ClientList {
  if (transports !== undefined) {
    Object.defineProperty(clients, "transports", {
      value: transports,
      configurable: true,
    });
  }
  return clients;
}

export interface App {
  packageName: string;
  name: string;
}

export interface Connection<TReadable = Uint8Array, TWritable = Uint8Array> extends AsyncDisposable {
  readable: ReadableStream<TReadable>;
  writable: WritableStream<TWritable>;
}
