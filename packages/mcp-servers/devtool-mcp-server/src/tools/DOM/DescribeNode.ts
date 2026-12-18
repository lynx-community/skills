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
  backendNodeId,
  clientId,
  depth,
  nodeId,
  pierce,
  sessionId,
} from '../../schema/index.ts';

export const DescribeNode = /*#__PURE__*/ defineEffectTool({
  name: 'DOM_describeNode',
  description: 'Describe a DOM node, optionally including descendants.',
  schema: {
    clientId,
    sessionId,
    nodeId: nodeId.optional(),
    backendNodeId: backendNodeId.optional(),
    depth,
    pierce,
  },
  annotations: {
    readOnlyHint: true,
  },
  execute: ({ clientId, sessionId, nodeId, backendNodeId, depth, pierce }) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const result = yield* connector.withCdpSession(
        clientId,
        sessionId,
        (session) =>
          Effect.gen(function*() {
            yield* session.call('DOM.enable', { useCompression: true });
            return yield* session.call('DOM.describeNode', {
              nodeId,
              backendNodeId,
              depth,
              pierce,
            });
          }),
      );
      yield* response.appendLines(formatJson(result));
    }),
});
