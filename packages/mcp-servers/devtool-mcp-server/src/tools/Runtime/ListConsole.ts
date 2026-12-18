// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { formatConsoleMessage } from '@lynx-js/devtool-connector/_internal/command';
import { Effect } from 'effect';
import * as z from 'zod';
import {
  defineEffectTool,
  McpConnectorService,
  McpResponseService,
} from '../../effect/index.ts';
import { clientId, sessionId, thread } from '../../schema/index.ts';

export const ListConsole = /*#__PURE__*/ defineEffectTool({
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
  execute: (params) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const messages = yield* connector.collectConsoleMessages(
        params.clientId,
        params.sessionId,
        {
          offset: params.offset,
          limit: params.limit,
          includeStackTraces: params.includeStackTraces,
          levels: params.level,
          threads: params.thread,
          trackPageEnable: true,
        },
      );

      yield* response.appendLines(...messages.map(formatConsoleMessage));
    }),
});
