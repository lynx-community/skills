// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { CommandClient } from '@lynx-js/devtool-connector/_internal/command';
import { Command } from 'commander';
import { Layer } from 'effect';
import {
  CliCommandClient,
  CliOutput,
  CliTelemetry,
  listClientsCommandEffect,
  runCliEffect,
} from '../effect/index.ts';
import { logMonitor } from '../telemetry.ts';
import { type Context, getCommandClient } from './utils.ts';

type ListClientsCommandOptions = {
  logMonitor?: typeof logMonitor;
  print?: (line: string) => void;
};

export async function runListClientsCommand(
  commandClient: CommandClient,
  {
    logMonitor: writeMonitor = logMonitor,
    print = console.log,
  }: ListClientsCommandOptions = {},
): Promise<void> {
  await runCliEffect(listClientsCommandEffect(), {
    layer: Layer.mergeAll(
      CliCommandClient.layerFromCommandClient(commandClient),
      CliOutput.fromFn(print),
      CliTelemetry.fromFn(writeMonitor),
    ),
  });
}

export function registerListClientsCommand(
  program: Command,
  context: Context,
): void {
  program
    .command('list-clients')
    .description('List all available clients')
    .action(async () => {
      await runListClientsCommand(getCommandClient(context));
    });
}
