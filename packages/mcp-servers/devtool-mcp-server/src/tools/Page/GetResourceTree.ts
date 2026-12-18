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

export const GetResourceTree = /*#__PURE__*/ defineEffectTool({
  name: 'Page_getResourceTree',
  description: 'Return the page resource tree for the selected session.',
  schema: {
    clientId,
    sessionId,
  },
  annotations: {
    readOnlyHint: true,
  },
  execute: (params) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const result = yield* connector.cdpRequest(
        params.clientId,
        params.sessionId,
        'Page.getResourceTree',
        {},
      );
      yield* response.appendLines(formatJson(result, 2));
    }),
});
