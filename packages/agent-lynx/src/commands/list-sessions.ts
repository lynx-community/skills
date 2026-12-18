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
  listSessionsCommandEffect,
  runCliEffect,
} from '../effect/index.ts';
import { logMonitor } from '../telemetry.ts';
import { CLIENT_OPTION, type Context, getCommandClient } from './utils.ts';

type ListSessionsCommandOptions = {
  logMonitor?: typeof logMonitor;
  print?: (line: string) => void;
};

export async function runListSessionsCommand(
  commandClient: CommandClient,
  clientId?: string,
  {
    logMonitor: writeMonitor = logMonitor,
    print = console.log,
  }: ListSessionsCommandOptions = {},
): Promise<void> {
  await runCliEffect(listSessionsCommandEffect(clientId), {
    layer: Layer.mergeAll(
      CliCommandClient.layerFromCommandClient(commandClient),
      CliOutput.fromFn(print),
      CliTelemetry.fromFn(writeMonitor),
    ),
  });
}

export function registerListSessionsCommand(
  program: Command,
  context: Context,
) {
  program
    .command('list-sessions')
    .description('List all available sessions')
    .option(...CLIENT_OPTION)
    .action(async (options) => {
      await runListSessionsCommand(getCommandClient(context), options.client);
    });
}
