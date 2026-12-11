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

export const DEFAULT_AVAILABLE_PORTS: readonly number[] = Array.from(
  { length: 10 },
  (_, i) => 8901 + i,
);

export interface TransportTarget {
  readonly deviceId: string;
  readonly port: ClientTarget;
}

export interface ListAvailableTargetsOptions {
  signal?: AbortSignal | undefined;
}

export interface BaseTransport {
  readonly id: string;
  readonly persistent?: boolean;
  readonly active?: boolean;

  close(): Promise<void>;

  connect<TInput = unknown, TOutput = unknown>(options: TransportConnectOptions): Promise<Connection<TOutput, TInput>>;
}

/**
 * A raw device or socket transport that enumerates candidate `{ deviceId, port }`
 * targets to be probed via the DebugRouter `Initialize -> Register` handshake.
 */
export interface TargetTransport extends BaseTransport {
  listAvailableTargets(options?: ListAvailableTargetsOptions): Promise<readonly TransportTarget[]>;
  listClients?: undefined;
}

/**
 * A multiplexed or brokered transport whose upstream service already maintains
 * the live `Client[]` registry (including `AppInfo`).
 */
export interface ClientTransport extends BaseTransport {
  listClients(): Promise<Client[]>;
  listAvailableTargets?: undefined;
}

export type Transport = TargetTransport | ClientTransport;

export function isClientTransport(transport: Transport): transport is ClientTransport {
  return typeof transport.listClients === "function";
}

export function isTargetTransport(transport: Transport): transport is TargetTransport {
  return typeof transport.listAvailableTargets === "function";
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

export interface Connection<TReadable = Uint8Array, TWritable = Uint8Array> extends AsyncDisposable {
  readable: ReadableStream<TReadable>;
  writable: WritableStream<TWritable>;
}
