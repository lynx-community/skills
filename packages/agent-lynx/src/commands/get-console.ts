// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  collectConsoleMessages,
  type ConsoleMessage,
  DEFAULT_CONSOLE_LEVELS,
  filterConsoleMessage,
  formatConsoleMessage,
  startConsoleCaptureSetup,
} from '@lynx-js/devtool-connector/_internal/command';
import { Command } from 'commander';
import { logMonitor, MonitorCode } from '../telemetry.ts';
import {
  CLIENT_OPTION,
  type Context,
  resolveClientAndSession,
  SESSION_OPTION,
} from './utils.ts';

export function registerGetConsoleCommand(program: Command, context: Context) {
  program
    .command('get-console')
    .description('Capture console logs with UTC time, level, and VM thread')
    .option(...CLIENT_OPTION)
    .option(...SESSION_OPTION)
    .option(
      '-j, --json',
      'Output complete console event params as JSON; --watch emits one object per line',
      false,
    )
    .option(
      '--offset <number>',
      'The number of console messages to skip before returning results.',
      Number.parseInt,
    )
    .option(
      '--limit <number>',
      'The maximum number of console messages to return.',
      Number.parseInt,
    )
    .option(
      '--include-stack-traces',
      'Include stack traces for non-error messages in formatted output. JSON always preserves available stack traces.',
    )
    .option(
      '--level <levels>',
      "The log level to filter messages. Defaults to ['info', 'log', 'warning', 'error']",
      (value: string) => value.split(',').map((s) => s.trim()),
    )
    .option('--thread <thread...>', 'VM thread to target: background or main', [
      'background',
      'main',
    ])
    .option(
      '-w, --watch',
      'Stream console logs as they arrive, printing each message immediately, until interrupted (Ctrl+C) or --limit is reached',
      false,
    )
    .action(async (options) => {
      const {
        offset = 0,
        includeStackTraces,
        level,
        watch,
        json,
      } = options;
      let { limit, thread } = options;

      if (!Array.isArray(thread)) {
        thread = [thread];
      }

      if (!thread.every((t: string) => t === 'background' || t === 'main')) {
        throw new Error(
          `Invalid thread: ${
            thread.join(',')
          }. Expected 'background' or 'main'.`,
        );
      }
      const targetThreads = thread as Array<'background' | 'main'>;

      if (limit) {
        limit = Math.max(1, Math.min(100, limit));
      }

      const { connector, clientId, sessionId } = await resolveClientAndSession(
        context,
        options,
      );

      logMonitor(MonitorCode.COMMAND_GET_CONSOLE, {
        d1: String(level || 'default'),
        d2: includeStackTraces,
        d3: JSON.stringify(targetThreads),
        d4: watch ? 'watch' : 'oneshot',
        m1: limit,
        m2: offset,
      });

      const allowedLevels: ReadonlyArray<string> = level
        || DEFAULT_CONSOLE_LEVELS;
      const preserveStackTraces = Boolean(json || includeStackTraces);

      if (watch) {
        await using session = await connector.openCDPSession(
          clientId,
          Number(sessionId),
        );
        const events = session.events<ConsoleMessage>(
          'Runtime.consoleAPICalled',
        );
        const onSigint = () => {
          events.close();
        };
        process.once('SIGINT', onSigint);
        startConsoleCaptureSetup(session, {
          threads: targetThreads,
          sendResourceTree: true,
        });

        let skipped = 0;
        let produced = 0;
        try {
          for await (const { params } of events) {
            if (!params || !allowedLevels.includes(params.type)) continue;

            if (skipped < offset) {
              skipped++;
              continue;
            }

            if (
              !filterConsoleMessage(params, allowedLevels, preserveStackTraces)
            ) {
              continue;
            }

            console.log(
              json ? JSON.stringify(params) : formatConsoleMessage(params),
            );
            produced++;

            if (limit && produced >= limit) {
              break;
            }
          }
        } finally {
          process.off('SIGINT', onSigint);
        }

        logMonitor(MonitorCode.COMMAND_GET_CONSOLE_SUCCESS, { m1: produced });
        return;
      }

      const messages = await collectConsoleMessages(
        connector,
        clientId,
        Number(sessionId),
        {
          offset,
          limit,
          preserveStackTraces,
          levels: allowedLevels,
          threads: targetThreads,
          sendResourceTree: true,
        },
      );

      logMonitor(MonitorCode.COMMAND_GET_CONSOLE_SUCCESS, {
        m1: messages.length,
      });

      console.log(
        json
          ? JSON.stringify(messages)
          : messages.map(formatConsoleMessage).join('\n'),
      );
    });
}
