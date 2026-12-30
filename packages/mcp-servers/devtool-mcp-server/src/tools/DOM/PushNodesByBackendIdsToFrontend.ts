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
import { backendNodeIds, clientId, sessionId } from '../../schema/index.ts';

export const PushNodesByBackendIdsToFrontend = /*#__PURE__*/ defineEffectTool({
  name: 'DOM_pushNodesByBackendIdsToFrontend',
  description: 'Push backend node IDs to the frontend for inspection.',
  schema: {
    clientId,
    sessionId,
    backendNodeIds,
  },
  annotations: {
    readOnlyHint: true,
  },
  execute: ({ clientId, sessionId, backendNodeIds }) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const result = yield* connector.cdpRequest(
        clientId,
        sessionId,
        'DOM.pushNodesByBackendIdsToFrontend',
        { backendNodeIds },
      );
      yield* response.appendLines(formatJson(result));
    }),
});
