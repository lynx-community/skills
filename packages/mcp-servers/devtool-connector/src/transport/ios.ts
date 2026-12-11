// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { NetConnectOpts } from "node:net";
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
import { Usbmux } from "./usbmux.ts";

const debug = createDebug("devtool-mcp-server:connector:ios");

export class iOSTransport implements TargetTransport {
  readonly id: Platform = Platform.iOS;
  #client: Usbmux;

  constructor(options?: NetConnectOpts) {
    this.#client = new Usbmux(options);
  }

  async connect<TInput = unknown, TOutput = unknown>(
    options: TransportConnectOptions,
  ): Promise<Connection<TOutput, TInput>> {
    return connectWithPeertalk<TInput, TOutput>(opts => this.#connectRaw(opts), options);
  }

  async close(): Promise<void> {
    debug("iOS transport closed");
  }

  async #connectRaw(
    { deviceId, port, signal }: TransportConnectOptions,
  ): Promise<Connection> {
    const numericPort = requireNumericPort(port);
    debug(`connect: create connection to deviceId: ${deviceId}, port: ${numericPort}`);

    const id = await this.#resolveUsbmuxDeviceId(deviceId, signal);
    const conn = await this.#client.connect(id, numericPort, signal);

    return {
      readable: conn.readable,
      writable: conn.writable,
      async [Symbol.asyncDispose]() {
        debug(`connect: close connection to deviceId: ${deviceId}, port: ${numericPort}`);
        conn.dispose();
      },
    };
  }

  async #resolveUsbmuxDeviceId(deviceId: string, signal?: AbortSignal): Promise<number> {
    const numericDeviceId = Number(deviceId);
    if (Number.isInteger(numericDeviceId)) {
      return numericDeviceId;
    }

    const devices = await this.#client.listDevices(signal);
    const device = devices.find(({ Properties }) => Properties.SerialNumber === deviceId);
    if (!device) {
      throw new Error(`iOS device with id: ${deviceId} not found`);
    }

    return device.DeviceID;
  }

  async listAvailableTargets(options?: ListAvailableTargetsOptions): Promise<readonly TransportTarget[]> {
    options?.signal?.throwIfAborted();
    const timeoutSignal = AbortSignal.timeout(1_000);
    const listSignal = options?.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
    const devices = await this.#client.listDevices(listSignal);
    return devices.flatMap(({ Properties }) =>
      DEFAULT_AVAILABLE_PORTS.map(port => ({ deviceId: Properties.SerialNumber, port }))
    );
  }
}
