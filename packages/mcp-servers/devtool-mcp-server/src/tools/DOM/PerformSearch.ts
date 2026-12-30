// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Effect } from 'effect';
import {
  defineEffectTool,
  formatJson,
  McpConnectorService,
  McpResponseService,
} from '../../effect/index.ts';
import {
  clientId,
  includeUserAgentShadowDOM,
  query,
  sessionId,
} from '../../schema/index.ts';

export const PerformSearch = /*#__PURE__*/ defineEffectTool({
  name: 'DOM_performSearch',
  description: 'Search for nodes in the DOM tree.',
  schema: {
    clientId,
    sessionId,
    query,
    includeUserAgentShadowDOM,
  },
  annotations: {
    readOnlyHint: true,
  },
  execute: ({ clientId, sessionId, query, includeUserAgentShadowDOM }) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const result = yield* connector.cdpRequest(
        clientId,
        sessionId,
        'DOM.performSearch',
        { query, includeUserAgentShadowDOM },
      );
      yield* response.appendLines(formatJson(result));
    }),
});
