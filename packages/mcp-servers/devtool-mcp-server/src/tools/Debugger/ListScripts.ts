// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Effect } from 'effect';
import {
  defineEffectTool,
  McpConnectorService,
  McpResponseService,
} from '../../effect/index.ts';
import { clientId, sessionId } from '../../schema/index.ts';

export const ListScripts = /*#__PURE__*/ defineEffectTool({
  name: 'Debugger_listScripts',
  description:
    'List all scripts parsed in the given Lynx session. Returns script IDs and URLs. If no scripts found, it means that the page is opened before the DevTool connected. Use `Page_reload` to reload the page and get the scripts again.',
  annotations: {
    readOnlyHint: true,
  },
  schema: {
    clientId,
    sessionId,
  },
  execute: (params) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const scripts = yield* connector.listParsedScripts(
        params.clientId,
        params.sessionId,
        {
          idleMs: 500,
          maxMs: 5_000,
        },
      );

      yield* response.appendLines(
        ...scripts.map(({ scriptId, url }) =>
          `- scriptId: ${scriptId}, url: ${url}`
        ),
      );
    }),
});
