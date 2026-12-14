// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  GLOBAL_SWITCH_KEYS,
  type GlobalKeys,
} from '@lynx-js/devtool-connector';
import { listGlobalSwitches } from '@lynx-js/devtool-connector/_internal/command';
import { Command } from 'commander';
import { logMonitor, MonitorCode } from '../telemetry.ts';
import {
  CLIENT_OPTION,
  type Context,
  parseOnOff,
  resolveClient,
} from './utils.ts';

const GLOBAL_SWITCH_KEYS_HELP = GLOBAL_SWITCH_KEYS.join(' | ');

function parseKey(input: string): GlobalKeys {
  if ((GLOBAL_SWITCH_KEYS as readonly string[]).includes(input)) {
    return input as GlobalKeys;
  }

  throw new Error(
    `Invalid --key value: ${input}. Use global-switch list to inspect supported keys.`,
  );
}

export function registerGlobalSwitchCommand(
  program: Command,
  context: Context,
) {
  const globalSwitch = program
    .command('global-switch')
    .description('Manage DevTool global switches');

  globalSwitch
    .command('list')
    .description('List all global switch states')
    .option(...CLIENT_OPTION)
    .option('--fail-fast', 'Abort on first key-read failure')
    .action(async (options) => {
      const { connector, clientId } = await resolveClient(context, options);

      logMonitor(MonitorCode.COMMAND_GLOBAL_SWITCH_LIST, {});
      const switches = await listGlobalSwitches(connector, clientId, {
        failFast: Boolean(options.failFast),
      });
      logMonitor(MonitorCode.COMMAND_GLOBAL_SWITCH_LIST_SUCCESS, {
        m1: switches.length,
      });
      console.log(JSON.stringify({ switches }, null, 2));
    });

  globalSwitch
    .command('get')
    .description('Get one global switch state')
    .requiredOption(
      '--key <key>',
      `Global switch key. Supported: ${GLOBAL_SWITCH_KEYS_HELP}`,
    )
    .option(...CLIENT_OPTION)
    .action(async (options) => {
      const { connector, clientId } = await resolveClient(context, options);

      const key = parseKey(options.key);
      logMonitor(MonitorCode.COMMAND_GLOBAL_SWITCH_GET, { d1: key });

      const value = await connector.getGlobalSwitch(clientId, key);

      logMonitor(MonitorCode.COMMAND_GLOBAL_SWITCH_GET_SUCCESS, {
        d1: key,
        d2: value,
      });
      console.log(JSON.stringify({ key, value }, null, 2));
    });

  globalSwitch
    .command('set')
    .description('Set one global switch state')
    .requiredOption(
      '--key <key>',
      `Global switch key. Supported: ${GLOBAL_SWITCH_KEYS_HELP}`,
    )
    .requiredOption('--status <status>', 'Switch status: on/off')
    .option(...CLIENT_OPTION)
    .action(async (options) => {
      const { connector, clientId } = await resolveClient(context, options);

      const key = parseKey(options.key);
      const value = parseOnOff(options.status);

      logMonitor(MonitorCode.COMMAND_GLOBAL_SWITCH_SET, { d1: key, d2: value });
      await connector.setGlobalSwitch(clientId, key, value);
      logMonitor(MonitorCode.COMMAND_GLOBAL_SWITCH_SET_SUCCESS, {
        d1: key,
        d2: value,
      });

      console.log(JSON.stringify({ key, value }, null, 2));
    });
}
