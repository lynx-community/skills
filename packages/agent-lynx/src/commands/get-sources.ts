// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { collectParsedScripts } from '@lynx-js/devtool-connector/_internal/command';
import { Command } from 'commander';
import { logMonitor, MonitorCode } from '../telemetry.ts';
import {
  CLIENT_OPTION,
  type Context,
  resolveClientAndSession,
  SESSION_OPTION,
} from './utils.ts';

export function registerGetSourcesCommand(program: Command, context: Context) {
  program
    .command('get-sources')
    .description('Get JavaScript source scripts in a Lynx session')
    .option(...CLIENT_OPTION)
    .option(...SESSION_OPTION)
    .action(async (options) => {
      logMonitor(MonitorCode.COMMAND_GET_SOURCES);

      const { connector, clientId, sessionId } = await resolveClientAndSession(
        context,
        options,
      );

      const scripts = await collectParsedScripts(
        connector,
        clientId,
        Number(sessionId),
      );

      logMonitor(MonitorCode.COMMAND_GET_SOURCES_SUCCESS, {
        m1: scripts.length,
      });

      console.log(
        JSON.stringify(
          scripts.map(({ scriptId, url }) => ({ scriptId, url })),
          null,
          2,
        ),
      );
    });
}
