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

interface ConsoleCallFrame {
  url: string;
  lineNumber: number;
  columnNumber: number;
}

interface ConsoleStackTrace {
  callFrames: ConsoleCallFrame[];
}

interface ConsoleArg {
  type: string;
  value?: unknown;
  className?: string;
  description?: string;
  objectId?: string;
  subtype?: string;
}

interface ConsoleMessage {
  type: string;
  args: ConsoleArg[];
  timestamp?: number;
  stackTrace?: ConsoleStackTrace;
  url?: string;
  consoleTag?: string;
}

function formatConsoleTimestamp(timestamp?: number): string {
  if (typeof timestamp !== 'number') return '';
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime())
    ? ''
    : `[${date.toISOString().slice(-13)}] `;
}

function formatConsoleMessage(
  { type, args, timestamp, stackTrace, consoleTag }: ConsoleMessage,
): string {
  return `${formatConsoleTimestamp(timestamp)}[${type}/${
    consoleTag === 'Lepus' ? 'main-thread' : 'background'
  }] ${
    args.map((arg) => {
      if (arg.objectId) {
        return `<${
          arg.description || arg.className || 'Object'
        } (objectId:${arg.objectId})>`;
      }
      return arg.value;
    }).join(' ')
  }${
    stackTrace
      ? '\n'
        + stackTrace.callFrames.map(({ url, lineNumber, columnNumber }) =>
          `    at ${url}:${lineNumber}:${columnNumber}`
        ).join('\n')
      : ''
  }`;
}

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
      parseInt,
    )
    .option(
      '--limit <number>',
      'The maximum number of console messages to return.',
      parseInt,
    )
    .option(
      '--include-stack-traces',
      'Include stack traces for non-error messages in formatted output. JSON always preserves available stack traces.',
    )
    .option(
      '--level <levels>',
      "The log level to filter messages. Defaults to ['info', 'log', 'warning', 'error']",
      (value) => value.split(',').map((s) => s.trim()),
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
          `Invalid thread: ${thread}. Expected 'background' or 'main'.`,
        );
      }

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
        d3: JSON.stringify(thread),
        d4: watch ? 'watch' : 'oneshot',
        m1: limit,
        m2: offset,
      });

      await using session = await connector.openCDPSession(
        clientId,
        Number(sessionId),
      );

      const defaultLevels = ['info', 'log', 'warning', 'error'];
      const allowedLevels = level || defaultLevels;
      let skipped = 0;
      let produced = 0;
      let pendingEnableCount = 0;

      const dispatchSetup = () => {
        session.send('Page.enable');
        session.send('Page.getResourceTree');
        for (const t of thread as string[]) {
          const isMainThread = t === 'main';
          session.send('Runtime.disable', undefined, { isMainThread });
          pendingEnableCount++;
          void session
            .call('Runtime.enable', undefined, { isMainThread })
            .finally(() => {
              pendingEnableCount--;
            })
            .catch(() => {});
        }
      };

      if (watch) {
        const events = session.events<ConsoleMessage>(
          'Runtime.consoleAPICalled',
        );
        const onSigint = () => {
          void events.return?.();
        };
        process.once('SIGINT', onSigint);
        dispatchSetup();

        try {
          for await (const { params } of events) {
            if (!params || !allowedLevels.includes(params.type)) continue;

            if (skipped < offset) {
              skipped++;
              continue;
            }

            if (!json && !includeStackTraces && params.type !== 'error') {
              delete params.stackTrace;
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

      const messages: ConsoleMessage[] = [];
      const events = session.events({
        idleMs: 500,
        maxMs: 5_000,
        onIdle: () => pendingEnableCount > 0,
      });
      dispatchSetup();

      for await (const value of events) {
        if (value.method !== 'Runtime.consoleAPICalled') continue;
        const params = value.params as ConsoleMessage;
        if (!allowedLevels.includes(params.type)) continue;

        if (skipped < offset) {
          skipped++;
          continue;
        }

        if (!json && !includeStackTraces && params.type !== 'error') {
          delete params.stackTrace;
        }

        messages.push(params);

        if (limit && messages.length >= limit) {
          break;
        }
      }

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
