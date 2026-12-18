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
import { clientId, nodeId, sessionId } from '../../schema/index.ts';

export const GetOriginalNodeIndex = /*#__PURE__*/ defineEffectTool({
  name: 'DOM_getOriginalNodeIndex',
  description: 'Get the original index of the node in its parent.',
  schema: {
    clientId,
    sessionId,
    nodeId,
  },
  annotations: {
    readOnlyHint: true,
  },
  execute: ({ clientId, sessionId, nodeId }) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const result = yield* connector.cdpRequest(
        clientId,
        sessionId,
        'DOM.getOriginalNodeIndex',
        { nodeId },
      );
      yield* response.appendLines(formatJson(result));
    }),
});
