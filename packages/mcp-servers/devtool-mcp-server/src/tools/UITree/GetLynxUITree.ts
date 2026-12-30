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
import { clientId, sessionId } from '../../schema/index.ts';

export const GetLynxUITree = /*#__PURE__*/ defineEffectTool({
  name: 'UITree_getLynxUITree',
  description:
    'Get the rendered Lynx UI tree with native UI metadata. The metadata fields tagName, nodeIndex, props, and label require Lynx 4.0 or newer.',
  schema: {
    clientId,
    sessionId,
  },
  annotations: {
    readOnlyHint: true,
  },
  execute: ({ clientId, sessionId }) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const result = yield* connector.withCdpSession(
        clientId,
        sessionId,
        (session) =>
          Effect.gen(function*() {
            yield* session.call('UITree.enable', { useCompression: true });
            return yield* session.call('UITree.getLynxUITree', undefined);
          }),
      );
      yield* response.appendLines(formatJson(result));
    }),
});
