// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Effect } from 'effect';
import * as z from 'zod';
import {
  defineEffectTool,
  McpConnectorService,
  McpResponseService,
} from '../../effect/index.ts';
import { clientId, sessionId } from '../../schema/index.ts';

function formatJson(value: unknown): string {
  return JSON.stringify(value);
}

export const Reload = /*#__PURE__*/ defineEffectTool({
  name: 'Page_reload',
  description: 'Reload the current page.',
  schema: {
    clientId,
    sessionId,
    url: z.string()
      .describe(
        'The URL to reload, if different from the current page. Optional.',
      )
      .optional(),
    ignoreCache: z.boolean()
      .describe(
        'Whether to ignore the cache when reloading the page. Defaults to `true`',
      )
      .default(true),
  },
  annotations: {
    readOnlyHint: false,
  },
  execute: (params) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const result = yield* connector.cdpRequest(
        params.clientId,
        params.sessionId,
        'Page.reload',
        {
          ignoreCache: params.ignoreCache,
          url: params.url,
        },
      );
      yield* response.appendLines(formatJson(result));
    }),
});
