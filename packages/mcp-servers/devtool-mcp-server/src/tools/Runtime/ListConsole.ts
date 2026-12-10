// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import * as z from 'zod';
import { clientId, sessionId, thread } from '../../schema/index.ts';
import { defineTool } from '../defineTool.ts';

interface ConsoleCallFrame {
  url: string;
  lineNumber: number;
  columnNumber: number;
}

interface ConsoleStackTrace {
  callFrames: ConsoleCallFrame[];
}

interface ConsoleArg {
  value?: unknown;
  className?: string;
  description?: string;
  objectId?: string;
}

interface ConsoleMessage {
  type: string;
  args: ConsoleArg[];
  timestamp?: number;
  stackTrace?: ConsoleStackTrace;
  consoleTag?: string;
}

function formatConsoleTimestamp(timestamp?: number): string {
  if (typeof timestamp !== 'number') return '';
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime())
    ? ''
    : `[${date.toISOString().slice(-13)}] `;
}

export const ListConsole = /*#__PURE__*/ defineTool({
  name: 'Runtime_listConsole',
  description: 'List console messages with UTC time, level, and VM thread.',
  schema: {
    clientId,
    sessionId,

    offset: z.number().optional().describe(
      'The number of console messages to skip before returning results.',
    ),
    limit: z.number().min(1).max(100).optional().describe(
      'The maximum number of console messages to return.',
    ),
    includeStackTraces: z.boolean().optional().describe(
      'By default, only error messages would contain stack traces. Set this to true to include stack traces for all messages in the output.',
    ),
    level: z.array(z.enum(['log', 'info', 'warning', 'error'])).optional()
      .describe(
        "The log level to filter messages. Defaults to ['info', 'log', 'warning', 'error']",
      ),
    thread: z.array(thread).optional().describe(
      'VM thread to target: background or main. Defaults to both.',
    ),
  },
  annotations: {
    readOnlyHint: true,
  },
  async handler({ params, extra }, response, context) {
    const connector = context.connector();

    const {
      offset = 0,
      limit,
      includeStackTraces = false,
      level = ['info', 'log', 'warning', 'error'],
      thread: threads = ['background', 'main'],
    } = params;

    await using session = await connector.openCDPSession(
      params.clientId,
      params.sessionId,
      { signal: extra.signal },
    );

    let pendingSetupCount = 0;
    const events = session.events({
      idleMs: 500,
      maxMs: 5_000,
      onIdle: () => pendingSetupCount > 0,
      signal: extra.signal,
    });

    const trackSetup = (promise: Promise<unknown>) => {
      pendingSetupCount++;
      void promise
        .finally(() => {
          pendingSetupCount--;
        })
        .catch(() => {});
    };

    trackSetup(session.call('Page.enable'));
    for (const t of threads) {
      const isMainThread = t === 'main';
      session.send('Runtime.disable', undefined, { isMainThread });
      trackSetup(session.call('Runtime.enable', undefined, { isMainThread }));
    }

    const messages: ConsoleMessage[] = [];
    let skipped = 0;

    for await (const value of events) {
      if (value.method !== 'Runtime.consoleAPICalled') continue;
      const message = value.params as ConsoleMessage;
      if (
        !level.includes(
          message.type as 'log' | 'info' | 'warning' | 'error',
        )
      ) {
        continue;
      }

      if (skipped < offset) {
        skipped++;
        continue;
      }

      if (!includeStackTraces && message.type !== 'error') {
        delete message.stackTrace;
      }

      messages.push(message);

      if (limit && messages.length >= limit) {
        break;
      }
    }

    response.appendLines(
      ...messages
        .map(({ type, args, timestamp, stackTrace, consoleTag }) =>
          `${formatConsoleTimestamp(timestamp)}[${type}/${
            consoleTag === 'Lepus' ? 'main-thread' : 'background'
          }] ${
            args
              .map(arg => {
                if (arg.objectId) {
                  return `<${
                    arg.description || arg.className || 'Object'
                  } (objectId:${arg.objectId})>`;
                }
                return String(arg.value);
              })
              .join(' ')
          }${
            stackTrace
              ? `\n${
                stackTrace.callFrames
                  .map(({ url, lineNumber, columnNumber }) =>
                    `    at ${url}:${lineNumber}:${columnNumber}`
                  )
                  .join('\n')
              }`
              : ''
          }`
        ),
    );
  },
});
