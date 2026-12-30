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
import { clientId, nodeId, selector, sessionId } from '../../schema/index.ts';

export const QuerySelectorAll = /*#__PURE__*/ defineEffectTool({
  name: 'DOM_querySelectorAll',
  description: 'Find all elements matching the CSS selector.',
  schema: {
    clientId,
    sessionId,
    nodeId: nodeId.optional().describe(
      'Identifier of the node. Unique DOM node identifier. Defaults to root node if not specified.',
    ),
    selector,
  },
  annotations: {
    readOnlyHint: true,
  },
  execute: ({ clientId, sessionId, nodeId, selector }) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const result = yield* connector.cdpRequest(
        clientId,
        sessionId,
        'DOM.querySelectorAll',
        { nodeId, selector },
      );
      yield* response.appendLines(formatJson(result));
    }),
});
