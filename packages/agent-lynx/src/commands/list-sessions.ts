// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { CommandClient } from '@lynx-js/devtool-connector/_internal/command';
import { Command, InvalidArgumentError } from 'commander';
import { listManagedSessions, VIA_HSR_OPTION } from '../hsr/index.ts';
import { logMonitor, MonitorCode } from '../telemetry.ts';
import {
  CLIENT_OPTION,
  type Context,
  getCommandClient,
  resolveClient,
} from './utils.ts';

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
  writeMonitor(MonitorCode.COMMAND_LIST_SESSIONS, {});
  const result = await commandClient.execute(
    'list-sessions',
    clientId === undefined ? {} : { clientId },
  );
  if (!result.ok) throw new Error(result.error.message);

  const { sessions } = result.data;
  writeMonitor(MonitorCode.COMMAND_LIST_SESSIONS_SUCCESS, {
    m1: sessions.length,
    d1: JSON.stringify(sessions.map(session => ({
      type: session.type,
    }))),
  });

  print(JSON.stringify(sessions, null, 2));
}

export function registerListSessionsCommand(
  program: Command,
  context: Context,
): void {
  const parsePositiveInt = (value: string): number => {
    const n = Number(value);
    if (!Number.isInteger(n) || n <= 0) {
      throw new InvalidArgumentError('Expected a positive integer.');
    }
    return n;
  };
  program
    .command('list-sessions')
    .description('List all available sessions')
    .option(...CLIENT_OPTION)
    .option(...VIA_HSR_OPTION)
    .option(
      '--include-destroyed',
      'Include recently destroyed Views retained by HSR (with --via-hsr)',
      false,
    )
    .option(
      '--include-lifecycle',
      'Include View lifecycle entries and lastError (with --via-hsr)',
      false,
    )
    .option(
      '--limit <count>',
      'Return only the latest <count> Views (with --via-hsr)',
      parsePositiveInt,
    )
    .action(async (options: {
      client?: string;
      viaHsr?: boolean;
      includeDestroyed?: boolean;
      includeLifecycle?: boolean;
      limit?: number;
    }) => {
      if (options.viaHsr === true) {
        logMonitor(MonitorCode.COMMAND_LIST_SESSIONS, {});
        const { connector, clientId } = await resolveClient(context, options);
        const sessions = await listManagedSessions(connector, clientId, {
          ...(options.includeDestroyed === undefined
            ? {}
            : { includeDestroyed: options.includeDestroyed }),
          ...(options.includeLifecycle === undefined
            ? {}
            : { includeLifecycle: options.includeLifecycle }),
          ...(options.limit === undefined ? {} : { limit: options.limit }),
        });
        logMonitor(MonitorCode.COMMAND_LIST_SESSIONS_SUCCESS, {
          m1: sessions.length,
        });
        console.log(JSON.stringify(sessions, null, 2));
        return;
      }
      if (
        options.includeDestroyed === true
        || options.includeLifecycle === true
        || options.limit !== undefined
      ) {
        throw new Error(
          '--include-destroyed, --include-lifecycle, and --limit require --via-hsr.',
        );
      }
      await runListSessionsCommand(getCommandClient(context), options.client);
    });
}
