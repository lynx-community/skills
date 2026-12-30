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
  clientId,
  fromIndex,
  searchId,
  sessionId,
  toIndex,
} from '../../schema/index.ts';

export const GetSearchResults = /*#__PURE__*/ defineEffectTool({
  name: 'DOM_getSearchResults',
  description: 'Get search results for the specified range.',
  schema: {
    clientId,
    sessionId,
    searchId,
    fromIndex,
    toIndex,
  },
  annotations: {
    readOnlyHint: true,
  },
  execute: ({ clientId, sessionId, searchId, fromIndex, toIndex }) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const result = yield* connector.cdpRequest(
        clientId,
        sessionId,
        'DOM.getSearchResults',
        { searchId, fromIndex, toIndex },
      );
      yield* response.appendLines(formatJson(result));
    }),
});
