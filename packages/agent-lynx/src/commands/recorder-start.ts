// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  type ClientSession,
  createCorrelatedFilter,
  isGetGlobalSwitchResponse,
  isSetGlobalSwitchResponse,
  nextRequestId,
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

function parseSwitchValue(message: unknown): boolean {
  if (typeof message === 'object' && message !== null) {
    const globalValue = (message as { global_value?: unknown; }).global_value;
    return globalValue === 'true' || globalValue === true;
  }
  return message === 'true' || message === true;
}

async function getSwitchOnSession(
  session: ClientSession,
  key: typeof DEBUG_MODE_KEY,
): Promise<boolean> {
  const id = nextRequestId();
  const signal = AbortSignal.timeout(10_000);
  const responsePromise = session.waitForMessage(
    createCorrelatedFilter(isGetGlobalSwitchResponse, id),
    {
      description: 'Customized GetGlobalSwitch',
      signal,
    },
  );
  session.sendCustomized('GetGlobalSwitch', { global_key: key }, -1, id);
  const [{ data: { data: { message } } }] = await Promise.all([
    responsePromise,
    session.writesSettled,
  ]);
  return parseSwitchValue(message);
}

async function setSwitchOnSession(
  session: ClientSession,
  key: typeof DEBUG_MODE_KEY,
  value: boolean,
): Promise<void> {
  const id = nextRequestId();
  const signal = AbortSignal.timeout(10_000);
  const responsePromise = session.waitForMessage(
    createCorrelatedFilter(isSetGlobalSwitchResponse, id),
    {
      description: 'Customized SetGlobalSwitch',
      signal,
    },
  );
  session.sendCustomized(
    'SetGlobalSwitch',
    { global_key: key, global_value: value },
    -1,
    id,
  );
  await Promise.all([responsePromise, session.writesSettled]);
}

async function callSessionlessCdp(
  session: ClientSession,
  method: string,
  params: Record<string, unknown>,
): Promise<void> {
  const id = nextRequestId();
  const signal = AbortSignal.timeout(10_000);
  const responsePromise = session.waitForCustomized<{
    error?: { message?: string; };
  }>('CDP', {
    id,
    sessionId: -1,
    signal,
  });
  session.sendCustomized('CDP', { id, method, params }, -1);
  const [parsed] = await Promise.all([responsePromise, session.writesSettled]);
  if (parsed.error) {
    throw new Error(
      `CDP request error: ${
        parsed.error.message ?? JSON.stringify(parsed.error)
      }`,
      { cause: parsed },
    );
  }
}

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
    getGlobalSwitch: ConnectorGlobalSwitch;
    setGlobalSwitch: ConnectorSetGlobalSwitch;
    sendCDPMessage: ConnectorCDPMessage;
    openClientSession?: ConnectorOpenClientSession;
  },
  clientId: string,
): Promise<RecordingStartResult> {
  const session = typeof connector.openClientSession === 'function'
    ? await connector.openClientSession(clientId)
    : undefined;

  try {
    const readDebugMode = () =>
      session
        ? getSwitchOnSession(session, DEBUG_MODE_KEY)
        : connector.getGlobalSwitch(clientId, DEBUG_MODE_KEY);
    const writeDebugMode = (value: boolean) =>
      session
        ? setSwitchOnSession(session, DEBUG_MODE_KEY, value)
        : connector.setGlobalSwitch(clientId, DEBUG_MODE_KEY, value);

    const debugModeEnabled = await readDebugMode();
    if (!debugModeEnabled) {
      logMonitor(MonitorCode.COMMAND_RECORDING_ENABLE_DEBUG_MODE, {
        d1: clientId,
      });
      await writeDebugMode(true);
      logMonitor(MonitorCode.COMMAND_RECORDING_ENABLE_DEBUG_MODE_SUCCESS, {
        d1: clientId,
      });

      const persisted = await readDebugMode();
      if (persisted) {
        return {
          started: false,
          restartRequired: true,
          message: DEBUG_MODE_RESTART_MESSAGE,
        };
      }
      // Platform did not persist the switch — proceed to Recording.start directly.
      logMonitor(
        MonitorCode.COMMAND_RECORDING_ENABLE_DEBUG_MODE_NOT_PERSISTED,
        {
          d1: clientId,
        },
      );
    }

    try {
      if (session) {
        await callSessionlessCdp(session, 'Recording.start', {});
      } else {
        await connector.sendCDPMessage(clientId, -1, 'Recording.start', {});
      }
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
  } finally {
    await session?.close();
  }
}

type ConnectorGlobalSwitch = (
  clientId: string,
  key: typeof DEBUG_MODE_KEY,
) => Promise<boolean>;
type ConnectorSetGlobalSwitch = (
  clientId: string,
  key: typeof DEBUG_MODE_KEY,
  value: boolean,
) => Promise<void>;
type ConnectorCDPMessage = (
  clientId: string,
  sessionId: number,
  method: string,
  params: object,
) => Promise<unknown>;
type ConnectorOpenClientSession = (clientId: string) => Promise<ClientSession>;

function isRecordingStartNotImplementedError(err: unknown): boolean {
  return err instanceof Error
    && err.message.includes('Not implemented')
    && err.message.includes('Recording.start');
}
