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
import { clientId, depth, sessionId } from '../../schema/index.ts';

export const GetDocument = /*#__PURE__*/ defineEffectTool({
  name: 'DOM_getDocument',
  description: 'Get the document tree of the page.',
  schema: {
    clientId,
    sessionId,
    depth,
  },
  annotations: {
    readOnlyHint: true,
  },
  execute: ({ clientId, sessionId, depth }) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const tree = yield* connector.withCdpSession(
        clientId,
        sessionId,
        (session) =>
          Effect.gen(function*() {
            yield* session.call('DOM.enable', { useCompression: true });
            return yield* session.call(
              'DOM.getDocument',
              depth === undefined ? undefined : { depth },
            );
          }),
      );
      yield* response.appendLines(formatJson(tree));
    }),
});
