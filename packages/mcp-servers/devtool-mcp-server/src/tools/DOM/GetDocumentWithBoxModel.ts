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

export const GetDocumentWithBoxModel = /*#__PURE__*/ defineEffectTool({
  name: 'DOM_getDocumentWithBoxModel',
  description:
    'Get the document tree of the Lynx page with box model information.',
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
            yield* session.call('DOM.enable', { useCompression: true });
            return yield* session.call(
              'DOM.getDocumentWithBoxModel',
              undefined,
            );
          }),
      );
      yield* response.appendLines(formatJson(result));
    }),
});
