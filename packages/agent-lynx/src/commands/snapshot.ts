// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { CommandData } from '@lynx-js/devtool-connector/_internal/command';
import { Command } from 'commander';
import { renderSnapshotTree, runSnapshotCommand } from './result.ts';
import {
  CLIENT_OPTION,
  COMPACT_JSON_OPTION,
  type Context,
  getCommandClient,
  JSON_OPTION,
  SESSION_OPTION,
} from './utils.ts';

export { renderSnapshotTree };

type SnapshotResult = CommandData<'snapshot'>;

export function registerSnapshotCommand(
  program: Command,
  context: Context,
): void {
  const command = program
    .command('snapshot')
    .description(
      'Capture a compact tree of interactive elements with stable refs (@e1, @e2, ...).',
    )
    .option(
      '--visible-only',
      'Only include elements that are visible in the viewport.',
    )
    .option(...CLIENT_OPTION)
    .option(...SESSION_OPTION)
    .option(...JSON_OPTION)
    .option(...COMPACT_JSON_OPTION);

  command.action(
    async (
      options: {
        visibleOnly?: boolean;
        client?: string;
        session?: string;
        json?: boolean;
        compact?: boolean;
      },
    ) => {
      await runSnapshotCommand<SnapshotResult>(
        'snapshot',
        command,
        options,
        () =>
          getCommandClient(context).execute('snapshot', {
            ...(options.client ? { clientId: options.client } : {}),
            ...(options.session ? { sessionId: Number(options.session) } : {}),
            visibleOnly: options.visibleOnly ?? false,
          }),
        (data) => renderSnapshotTree(data.refs),
      );
    },
  );
}
