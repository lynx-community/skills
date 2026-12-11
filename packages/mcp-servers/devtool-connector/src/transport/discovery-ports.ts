// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { createDebug } from "obug";
import type { Transport } from "./transport.ts";

const debug = createDebug("devtool-mcp-server:connector:discovery");

export const DEFAULT_DISCOVERY_PORTS: readonly number[] = Array.from({ length: 10 }, (_, i) => 8901 + i);

export const PROC_NET_LISTENING_PORTS_SENTINEL = "__LYNX_PROC_NET_OK__";

/**
 * Reads `/proc/net/tcp` and (when present) `/proc/net/tcp6` in a single shell
 * round-trip, emitting the sentinel only when every existing table was read
 * cleanly so permission denials or truncated output safely fall back.
 */
export const PROC_NET_LISTENING_PORTS_COMMAND: string =
  `cat /proc/net/tcp && { [ ! -e /proc/net/tcp6 ] || cat /proc/net/tcp6; } && echo ${PROC_NET_LISTENING_PORTS_SENTINEL}`;

const PROC_NET_HEADER_RE = /^\s*sl\s+local_address\b/m;
const PROC_NET_SLOT_RE = /^\d+:$/;
const HEX_PORT_RE = /^[0-9a-fA-F]{1,4}$/;

/**
 * Parses listening TCP ports (`st === "0A"`) from `/proc/net/tcp` and
 * `/proc/net/tcp6` output. Returns `undefined` when the output is incomplete or
 * unreadable so callers can fall back to probing all candidate ports.
 */
export function parseListeningPortsFromProcNet(
  output: string,
  candidatePorts: readonly number[],
): number[] | undefined {
  const lines = output.split(/\r?\n/);
  if (!lines.some(line => line.trim() === PROC_NET_LISTENING_PORTS_SENTINEL)) {
    return undefined;
  }
  if (!PROC_NET_HEADER_RE.test(output)) {
    return undefined;
  }

  const candidateSet = new Set(candidatePorts);
  const listening = new Set<number>();

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    const slot = parts[0];
    const localAddress = parts[1];
    const state = parts[3];
    if (!slot || !localAddress || !state) continue;
    if (!PROC_NET_SLOT_RE.test(slot)) continue;
    if (state.toUpperCase() !== "0A") continue;

    const colonIndex = localAddress.lastIndexOf(":");
    if (colonIndex === -1) continue;
    const portHex = localAddress.slice(colonIndex + 1);
    if (!HEX_PORT_RE.test(portHex)) continue;
    const port = Number.parseInt(portHex, 16);
    if (candidateSet.has(port)) {
      listening.add(port);
    }
  }

  const ordered: number[] = [];
  const seen = new Set<number>();
  for (const port of candidatePorts) {
    if (listening.has(port) && !seen.has(port)) {
      seen.add(port);
      ordered.push(port);
    }
  }
  return ordered;
}

/**
 * Resolves the candidate ports to probe for a device, narrowing via the
 * transport's optional `listDiscoveryPorts` fast path and falling back to the
 * full candidate list whenever the fast path is unavailable or fails.
 */
export async function resolveDiscoveryPorts(
  transport: Transport,
  deviceId: string,
  candidatePorts: readonly number[] = DEFAULT_DISCOVERY_PORTS,
): Promise<readonly number[]> {
  if (typeof transport.listDiscoveryPorts !== "function") {
    return candidatePorts;
  }

  try {
    const narrowed = await transport.listDiscoveryPorts(deviceId, candidatePorts);
    if (narrowed === undefined) {
      return candidatePorts;
    }
    const allowed = new Set(candidatePorts);
    const ordered: number[] = [];
    const seen = new Set<number>();
    for (const port of narrowed) {
      if (allowed.has(port) && !seen.has(port)) {
        seen.add(port);
        ordered.push(port);
      }
    }
    return ordered;
  } catch (error) {
    debug(
      "resolveDiscoveryPorts: transport %s failed for %s, falling back to full port probe: %O",
      transport.id,
      deviceId,
      error,
    );
    return candidatePorts;
  }
}
