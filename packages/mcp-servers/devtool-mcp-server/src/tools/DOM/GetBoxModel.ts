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

export const GetBoxModel = /*#__PURE__*/ defineEffectTool({
  name: 'DOM_getBoxModel',
  description: 'Get the box model of an element.',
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
      // https://chromedevtools.github.io/devtools-protocol/tot/DOM/#method-getBoxModel
      const box = yield* connector.cdpRequest(
        clientId,
        sessionId,
        'DOM.getBoxModel',
        { nodeId },
      );
      yield* response.appendLines(formatJson(box));
    }),
});
