// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { once } from "node:events";
import net from "node:net";
import { Duplex } from "node:stream";
import { createDebug } from "obug";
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

export function connectLocalhostPeertalk<TInput = unknown, TOutput = unknown>(
  options: TransportConnectOptions,
  takeoverHDT: boolean,
): Promise<Connection<TOutput, TInput>> {
  return connectWithPeertalk<TInput, TOutput>(connectLocalhostRaw, options, takeoverHDT);
}

async function connectLocalhostRaw({
  deviceId,
  port,
  signal,
}: TransportConnectOptions): Promise<Connection> {
  const numericPort = requireNumericPort(port);
  if (deviceId !== "localhost") {
    throw new Error(
      `DesktopTransport only supports 'localhost' deviceId, got: ${deviceId}`,
    );
  }

  debug(`connect: connecting to 127.0.0.1:${numericPort}`);
  signal?.throwIfAborted();

  const socket = net.createConnection({ host: "127.0.0.1", port: numericPort });
  socket.setNoDelay?.(true);
  const socketClosed = socket.closed
    ? Promise.resolve()
    : new Promise<void>(resolve => socket.once("close", resolve));
  let disposePromise: Promise<void> | undefined;
  const dispose = (): Promise<void> => {
    disposePromise ??= (async () => {
      socket.destroy();
      await socketClosed;
    })();
    return disposePromise;
  };

  try {
    if (socket.connecting) {
      await once(socket, "connect", signal ? { signal } : undefined);
    }

    debug(`connect: connected to 127.0.0.1:${numericPort}`);

    const { readable, writable } = Duplex.toWeb(socket);
    return {
      readable,
      writable,
      async [Symbol.asyncDispose]() {
        debug(`connect: closing connection to 127.0.0.1:${numericPort}`);
        await dispose();
      },
    };
  } catch (err) {
    debug(`connect: error connecting to 127.0.0.1:${numericPort} %O`, err);
    await dispose();
    signal?.throwIfAborted();
    throw err;
  }
}

export class DesktopTransport implements TargetTransport {
  readonly id: string = Platform.Desktop;
  #takeoverHDT: boolean;
  constructor(takeoverHDT = true) {
    this.#takeoverHDT = takeoverHDT;
  }

  async connect<TInput = unknown, TOutput = unknown>(
    options: TransportConnectOptions,
  ): Promise<Connection<TOutput, TInput>> {
    return connectLocalhostPeertalk<TInput, TOutput>(options, this.#takeoverHDT);
  }

  async close(): Promise<void> {
    debug("Desktop transport closed");
  }

  async listAvailableTargets(options?: ListAvailableTargetsOptions): Promise<readonly TransportTarget[]> {
    options?.signal?.throwIfAborted();
    return resolveDesktopPorts().map(port => ({ deviceId: "localhost", port }));
  }
}
