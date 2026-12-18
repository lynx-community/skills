// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Effect } from 'effect';
import * as z from 'zod';
import {
  defineEffectTool,
  formatJson,
  makeMcpToolError,
  McpConnectorService,
  McpResponseService,
} from '../../effect/index.ts';
import { clientId, nodeId, sessionId } from '../../schema/index.ts';

export const GetResourceContent = /*#__PURE__*/ defineEffectTool({
  name: 'Page_getResourceContent',
  description: 'Return the content of a page resource by URL or Lynx node id.',
  schema: {
    clientId,
    sessionId,
    url: z.string().optional().describe(
      'Resource URL returned by Page_getResourceTree.',
    ),
    frameId: z.string().optional().describe(
      'Frame id returned by Page_getResourceTree, when present.',
    ),
    nodeId: nodeId.optional().describe(
      'Lynx node id for engines that resolve resource content by node.',
    ),
  },
  annotations: {
    readOnlyHint: true,
  },
  execute: (params) =>
    Effect.gen(function*() {
      if (!params.url && params.nodeId === undefined) {
        return yield* makeMcpToolError({
          toolName: 'Page_getResourceContent',
          reason: 'InvalidParams',
          message: 'Either url or nodeId is required.',
        });
      }

      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const cdpParams = Object.fromEntries(
        [
          ['url', params.url],
          ['frameId', params.frameId],
          ['nodeId', params.nodeId],
        ].filter(([, value]) => value !== undefined),
      );

      const result = yield* connector.cdpRequest(
        params.clientId,
        params.sessionId,
        'Page.getResourceContent',
        cdpParams,
      );

      yield* response.appendLines(formatJson(result, 2));
    }),
});
