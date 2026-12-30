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
  depth,
  nodeId,
  pierce,
  sessionId,
} from '../../schema/index.ts';

export const RequestChildNodes = /*#__PURE__*/ defineEffectTool({
  name: 'DOM_requestChildNodes',
  description: 'Request child nodes for a given parent node.',
  schema: {
    clientId,
    sessionId,
    nodeId,
    depth,
    pierce,
  },
  annotations: {
    readOnlyHint: true,
  },
  execute: ({ clientId, sessionId, nodeId, depth, pierce }) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const result = yield* connector.cdpRequest(
        clientId,
        sessionId,
        'DOM.requestChildNodes',
        { nodeId, depth, pierce },
      );
      yield* response.appendLines(formatJson(result));
    }),
});
