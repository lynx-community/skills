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

export const GetComputedStyleForNode = /*#__PURE__*/ defineEffectTool({
  name: 'CSS_getComputedStyleForNode',
  description:
    'Returns the computed style for a DOM node identified by nodeId.',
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
      // https://chromedevtools.github.io/devtools-protocol/tot/CSS/#method-getComputedStyleForNode
      const result = yield* connector.cdpRequest(
        clientId,
        sessionId,
        'CSS.getComputedStyleForNode',
        { nodeId },
      );
      yield* response.appendLines(formatJson(result));
    }),
});
