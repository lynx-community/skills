// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/* eslint-disable */
import { Command } from 'commander';
import { logMonitor, MonitorCode } from '../telemetry.ts';
import {
  CLIENT_OPTION,
  type Context,
  resolveClientAndSession,
  SESSION_OPTION,
} from './utils.ts';

interface ScriptParsedEvent {
  scriptId: string;
  url: string;
  [key: string]: unknown;
}

const IDLE_TIMEOUT_MS = 2_000;
const MAX_TOTAL_TIME_MS = 15_000;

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

      const numericSessionId = Number(sessionId);

      await using session = await connector.openCDPSession(
        clientId,
        numericSessionId,
      );

      const scripts: ScriptParsedEvent[] = [];
      let receivedScripts = 0;
      let scriptsAtLastResponse = 0;
      const barrier: { state: 'pending' | 'ok' | 'failed'; } = {
        state: 'pending',
      };

      session.onAny((message) => {
        if (message.method === 'Debugger.scriptParsed') {
          receivedScripts++;
        } else if (typeof message.id === 'number') {
          scriptsAtLastResponse = receivedScripts;
        }
      });

      const stream = session.events({
        idleMs: IDLE_TIMEOUT_MS,
        maxMs: MAX_TOTAL_TIME_MS,
        onIdle: () => barrier.state === 'pending',
      });

      session.send('Debugger.disable');
      session.send('Debugger.enable');
      // Lynx emits the initial script events before this enable response.
      void session.call('Debugger.enable').then(
        () => {
          barrier.state = 'ok';
          if (scriptsAtLastResponse > 0) void stream.return?.();
        },
        () => {
          barrier.state = 'failed';
        },
      );

      for await (const message of stream) {
        if (message.method === 'Debugger.scriptParsed') {
          scripts.push(message.params as ScriptParsedEvent);
        }
      }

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
