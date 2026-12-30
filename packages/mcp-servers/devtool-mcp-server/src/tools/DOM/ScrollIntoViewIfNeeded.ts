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
import { clientId, nodeId, rect, sessionId } from '../../schema/index.ts';

export const ScrollIntoViewIfNeeded = /*#__PURE__*/ defineEffectTool({
  name: 'DOM_scrollIntoViewIfNeeded',
  description:
    'Scrolls the specified rect of the given node into view if not already visible.',
  schema: {
    clientId,
    sessionId,
    nodeId,
    rect: rect.describe(
      "The rect to be scrolled into view, relative to the node's border box, in CSS pixels. When omitted, center of the node will be used.",
    ).optional(),
  },
  annotations: {
    readOnlyHint: false,
  },
  execute: ({ clientId, sessionId, nodeId, rect }) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const result = yield* connector.cdpRequest(
        clientId,
        sessionId,
        'DOM.scrollIntoViewIfNeeded',
        { nodeId, rect },
      );
      yield* response.appendLines(formatJson(result));
    }),
});
