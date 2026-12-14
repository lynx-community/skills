// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { captureHeapSnapshotToFile } from '@lynx-js/devtool-connector/_internal/command';
import { Command } from 'commander';
import { logMonitor, MonitorCode } from '../telemetry.ts';
import {
  CLIENT_OPTION,
  type Context,
  resolveClientAndSession,
  SESSION_OPTION,
} from './utils.ts';

export function registerTakeHeapSnapshotCommand(
  program: Command,
  context: Context,
) {
  program
    .command('take-heap-snapshot')
    .description('Take a heap snapshot and save it to a .heapsnapshot file')
    .option(...CLIENT_OPTION)
    .option(...SESSION_OPTION)
    .option(
      '--thread <thread>',
      'VM thread to target: background or main',
      'background',
    )
    .option(
      '-o, --output <path>',
      'Output file path (default: <tmpdir>/heap-<thread>-<timestamp>.heapsnapshot)',
    )
    .action(async (options) => {
      const { output, thread = 'background' } = options;

      if (thread !== 'background' && thread !== 'main') {
        throw new Error(
          `Invalid thread: ${thread}. Expected 'background' or 'main'.`,
        );
      }

      const { connector, clientId, sessionId } = await resolveClientAndSession(
        context,
        options,
      );

      logMonitor(MonitorCode.COMMAND_TAKE_HEAP_SNAPSHOT, { d1: thread });

      const fileName = await captureHeapSnapshotToFile(
        connector,
        clientId,
        Number(sessionId),
        { thread, output },
      );

      logMonitor(MonitorCode.COMMAND_TAKE_HEAP_SNAPSHOT_SUCCESS, {
        d1: fileName,
        d2: thread,
      });

      console.log(`Heap snapshot saved to ${fileName}`);
    });
}
