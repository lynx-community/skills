// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  type OriginalNodeSourceInfo,
  remapOriginalNodeSourceInfo,
} from '@lynx-js/devtool-connector/_internal/command';
import { Effect } from 'effect';
import {
  defineEffectTool,
  formatJson,
  McpConnectorService,
  McpResponseService,
  toConnectorError,
} from '../../effect/index.ts';
import { clientId, nodeId, sessionId } from '../../schema/index.ts';

export const GetOriginalNodeSourceInfo = /*#__PURE__*/ defineEffectTool({
  name: 'DOM_getOriginalNodeSourceInfo',
  description:
    'Get source info for an element node. When debug metadata is available, remap it and append repo, source, line, and column.',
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
        'DOM.getOriginalNodeSourceInfo',
        { nodeId },
      );

      const remapped = yield* Effect.tryPromise({
        try: () =>
          remapOriginalNodeSourceInfo(result as OriginalNodeSourceInfo),
        catch: toConnectorError('DOM_getOriginalNodeSourceInfo'),
      });

      yield* response.appendLines(formatJson(remapped));
    }),
});
