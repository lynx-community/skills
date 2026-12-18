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

export const GetInlineStylesForNode = /*#__PURE__*/ defineEffectTool({
  name: 'CSS_getInlineStylesForNode',
  description: 'Returns inline style and style attribute for the node.',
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
      // https://chromedevtools.github.io/devtools-protocol/tot/CSS/#method-getInlineStylesForNode
      const result = yield* connector.cdpRequest(
        clientId,
        sessionId,
        'CSS.getInlineStylesForNode',
        { nodeId },
      );
      yield* response.appendLines(formatJson(result));
    }),
});
