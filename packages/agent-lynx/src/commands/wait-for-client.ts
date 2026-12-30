// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { CommandClient } from '@lynx-js/devtool-connector/_internal/command';
import type { Client } from '@lynx-js/devtool-connector/transport';
import { Command } from 'commander';
import { Layer } from 'effect';
import {
  CliCommandClient,
  CliOutput,
  CliTelemetry,
  runCliEffect,
  waitForClientCommandEffect,
} from '../effect/index.ts';
import { logMonitor } from '../telemetry.ts';
import { type Context, getCommandClient } from './utils.ts';

interface WaitForClientCommandOptions {
  clientName?: string;
  timeoutMs?: number;
  intervalMs?: number;
  print?: (line: string) => void;
  logMonitor?: typeof logMonitor;
}

export interface WaitForClientResult {
  clients: Client[];
  attempts: number;
  durationMs: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_INTERVAL_MS = 1_000;
function parseSecondsOption(value: string, optionName: string): number {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new Error(
      `Invalid ${optionName} value: ${value}. Use a non-negative number of seconds.`,
    );
  }
  return seconds * 1_000;
}

export async function runWaitForClientCommand(
  commandClient: CommandClient,
  {
    clientName,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    intervalMs = DEFAULT_INTERVAL_MS,
    print = console.log,
    logMonitor: writeMonitor = logMonitor,
  }: WaitForClientCommandOptions,
): Promise<WaitForClientResult> {
  return await runCliEffect(
    waitForClientCommandEffect({
      ...(clientName === undefined ? {} : { clientName }),
      timeoutMs,
      intervalMs,
    }),
    {
      layer: Layer.mergeAll(
        CliCommandClient.layerFromCommandClient(commandClient),
        CliOutput.fromFn(print),
        CliTelemetry.fromFn(writeMonitor),
      ),
    },
  );
}

export function registerWaitForClientCommand(
  program: Command,
  context: Context,
) {
  program
    .command('wait-for-client')
    .description('Wait until a client is available')
    .option(
      '--client-name <name>',
      'Client package/app name to wait for; omit to wait for the first client (e.g. com.lynx.uiapp)',
    )
    .option('--timeout <seconds>', 'Maximum seconds to wait', '30')
    .option(
      '--interval <seconds>',
      'Seconds between client discovery attempts',
      '1',
    )
    .action(async (options) => {
      const timeoutMs = parseSecondsOption(options.timeout, '--timeout');
      const intervalMs = parseSecondsOption(options.interval, '--interval');
      await runWaitForClientCommand(getCommandClient(context), {
        clientName: options.clientName,
        timeoutMs,
        intervalMs,
      });
    });
}
