// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  type ClientSession,
  createCorrelatedFilter,
  isGetGlobalSwitchResponse,
  nextRequestId,
} from '@lynx-js/devtool-connector';
import { Command } from 'commander';
import { logMonitor, MonitorCode } from '../telemetry.ts';
import {
  CLIENT_OPTION,
  type Context,
  parseOnOff,
  resolveClient,
} from './utils.ts';

const GLOBAL_SWITCH_KEYS = [
  'enable_devtool',
  'enable_logbox',
  'enable_debug_mode',
  'enable_dom_tree',
  'enable_quickjs_debug',
  'enable_quickjs_cache',
  'enable_v8',
  'enable_cdp_domain_dom',
  'enable_cdp_domain_css',
  'enable_cdp_domain_page',
  'enable_long_press_menu',
  'enable_highlight_touch',
  'enable_preview_screen_shot',
  'enable_pixel_copy',
  'enable_fsp_screenshot',
] as const;

type GlobalSwitchKey = (typeof GLOBAL_SWITCH_KEYS)[number];
const GLOBAL_SWITCH_KEYS_HELP = GLOBAL_SWITCH_KEYS.join(' | ');

function parseKey(input: string): GlobalSwitchKey {
  if ((GLOBAL_SWITCH_KEYS as readonly string[]).includes(input)) {
    return input as GlobalSwitchKey;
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

      const parseSwitchValue = (message: unknown): boolean => {
        if (typeof message === 'object' && message !== null) {
          const globalValue = (message as { global_value?: unknown; })
            .global_value;
          return globalValue === 'true' || globalValue === true;
        }
        return message === 'true' || message === true;
      };

      const readOnSession = async (
        session: ClientSession,
        key: GlobalSwitchKey,
      ): Promise<boolean> => {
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
      };

      const switches: Array<
        { key: GlobalSwitchKey; value?: boolean; error?: string; }
      > = [];
      let session: ClientSession | undefined;
      const sessionUnavailable =
        typeof connector.openClientSession !== 'function';

      try {
        for (const key of GLOBAL_SWITCH_KEYS) {
          try {
            let value: boolean;
            if (!sessionUnavailable) {
              session ??= await connector.openClientSession(clientId);
              value = await readOnSession(session, key);
            } else {
              value = await connector.getGlobalSwitch(clientId, key);
            }
            switches.push({ key, value });
          } catch (error) {
            if (session) {
              await session.close().catch(() => {});
              session = undefined;
            }
            if (options.failFast) {
              throw error;
            }

            switches.push({
              key,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      } finally {
        await session?.close().catch(() => {});
      }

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
