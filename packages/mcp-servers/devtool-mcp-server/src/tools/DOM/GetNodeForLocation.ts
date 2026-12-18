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
import { clientId, sessionId, x, y } from '../../schema/index.ts';

export const GetNodeForLocation = /*#__PURE__*/ defineEffectTool({
  name: 'DOM_getNodeForLocation',
  description: 'Get the node at the specified coordinates.',
  schema: {
    clientId,
    sessionId,
    x,
    y,
  },
  annotations: {
    readOnlyHint: true,
  },
  execute: ({ clientId, sessionId, x, y }) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const result = yield* connector.cdpRequest(
        clientId,
        sessionId,
        'DOM.getNodeForLocation',
        { x, y },
      );
      yield* response.appendLines(formatJson(result));
    }),
});
