// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type {
  ClientSession,
  ClientSessionOptions,
} from '@lynx-js/devtool-connector';
import { Command } from 'commander';
import { logMonitor, MonitorCode } from '../telemetry.ts';
import { CLIENT_OPTION, type Context, resolveClient } from './utils.ts';

const DEBUG_MODE_KEY = 'enable_debug_mode';
const DEBUG_MODE_RESTART_MESSAGE =
  '`enable_debug_mode` has been enabled. Restart the app and run `recorder start` again.';

type RecordingStartResult =
  | { started: true; restartRequired: false; message: string; }
  | { started: false; restartRequired: true; message: string; };

export function registerStartCommand(parent: Command, context: Context) {
  parent
    .command('start')
    .description('Start TestBench recording')
    .option(...CLIENT_OPTION)
    .action(async (options) => {
      const { connector, clientId } = await resolveClient(context, options);

      logMonitor(MonitorCode.COMMAND_RECORDING_START);

      const result = await runRecordingStart(connector, clientId);
      if (result.started) {
        logMonitor(MonitorCode.COMMAND_RECORDING_START_SUCCESS);
      }
      console.log(JSON.stringify({ success: result.started, ...result }));
    });
}

export async function runRecordingStart(
  connector: {
    openClientSession(
      clientId: string,
      options?: ClientSessionOptions,
    ): Promise<ClientSession>;
  },
  clientId: string,
): Promise<RecordingStartResult> {
  await using session = await connector.openClientSession(clientId, {
    connectTimeoutMs: 10_000,
  });

  if (!(await session.getGlobalSwitch(DEBUG_MODE_KEY))) {
    logMonitor(MonitorCode.COMMAND_RECORDING_ENABLE_DEBUG_MODE, {
      d1: clientId,
    });
    await session.setGlobalSwitch(DEBUG_MODE_KEY, true);
    logMonitor(MonitorCode.COMMAND_RECORDING_ENABLE_DEBUG_MODE_SUCCESS, {
      d1: clientId,
    });

    if (await session.getGlobalSwitch(DEBUG_MODE_KEY)) {
      return {
        started: false,
        restartRequired: true,
        message: DEBUG_MODE_RESTART_MESSAGE,
      };
    }
    logMonitor(
      MonitorCode.COMMAND_RECORDING_ENABLE_DEBUG_MODE_NOT_PERSISTED,
      { d1: clientId },
    );
  }

  try {
    await using cdp = session.openCDPSession(-1);
    await cdp.call('Recording.start', {}, { timeoutMs: 10_000 });
  } catch (err) {
    if (!isRecordingStartNotImplementedError(err)) throw err;
    throw new Error(
      'Recording.start is not implemented even after `enable_debug_mode` is enabled. '
        + 'The app or engine may not include `ENABLE_TESTBENCH_RECORDER`, '
        + 'or it may not be a dev/recorder build.',
      { cause: err },
    );
  }

  return {
    started: true,
    restartRequired: false,
    message:
      'Recording started successfully. Open or reload a Lynx page before `recorder end`.',
  };
}

function isRecordingStartNotImplementedError(err: unknown): boolean {
  return err instanceof Error
    && err.message.includes('Not implemented')
    && err.message.includes('Recording.start');
}
