// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Schema } from "effect";
import { createDebug } from "obug";
import { EffectTransportError, makeDesktopEffectTransport, toLegacyTargetTransport } from "../effect/transport.ts";
import {
  type Connection,
  DEFAULT_AVAILABLE_PORTS,
  type ListAvailableTargetsOptions,
  Platform,
  type TargetTransport,
  type TransportConnectOptions,
  type TransportTarget,
} from "./transport.ts";

const debug = createDebug("devtool-mcp-server:connector:desktop");

function resolveDesktopPorts(): readonly number[] {
  const raw = process.env["LYNX_DEBUG_ROUTER_PORT"];
  if (raw && /^\d+$/u.test(raw)) {
    const port = Number(raw);
    if (Number.isInteger(port) && port >= 1 && port <= 65535) {
      return [port];
    }
  }
  return DEFAULT_AVAILABLE_PORTS;
}

async function connectViaDesktopDelegate<TInput = unknown, TOutput = unknown>(
  delegate: TargetTransport,
  options: TransportConnectOptions,
): Promise<Connection<TOutput, TInput>> {
  try {
    return await delegate.connect<TInput, TOutput>(options);
  } catch (err) {
    if (Schema.is(EffectTransportError)(err) && err.reason === "ConnectFailed" && err.cause instanceof Error) {
      throw err.cause;
    }
    throw err;
  }
}

export function connectLocalhostPeertalk<TInput = unknown, TOutput = unknown>(
  options: TransportConnectOptions,
  takeoverHDT: boolean,
): Promise<Connection<TOutput, TInput>> {
  const delegate = toLegacyTargetTransport(makeDesktopEffectTransport({ takeoverHDT }));
  return connectViaDesktopDelegate<TInput, TOutput>(delegate, options);
}

export class DesktopTransport implements TargetTransport {
  readonly id: string = Platform.Desktop;
  #delegate: TargetTransport;
  constructor(takeoverHDT = true) {
    this.#delegate = toLegacyTargetTransport(
      makeDesktopEffectTransport({ takeoverHDT, resolvePorts: resolveDesktopPorts }),
    );
  }

  async connect<TInput = unknown, TOutput = unknown>(
    options: TransportConnectOptions,
  ): Promise<Connection<TOutput, TInput>> {
    return connectViaDesktopDelegate<TInput, TOutput>(this.#delegate, options);
  }

  async close(): Promise<void> {
    await this.#delegate.close();
    debug("Desktop transport closed");
  }

  async listAvailableTargets(options?: ListAvailableTargetsOptions): Promise<readonly TransportTarget[]> {
    return this.#delegate.listAvailableTargets(options);
  }
}
