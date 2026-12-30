// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Effect } from 'effect';
import * as z from 'zod';
import {
  defineEffectTool,
  formatJson,
  McpConnectorService,
  McpResponseService,
} from '../../effect/index.ts';
import { clientId, nodeId, sessionId } from '../../schema/index.ts';

export const SetAttributesAsText = /*#__PURE__*/ defineEffectTool({
  name: 'DOM_setAttributesAsText',
  description: 'Set node attributes from a text representation.',
  schema: {
    clientId,
    sessionId,
    nodeId,
    text: z.string().describe(
      "Attribute text, for example `style='color: pink;'`.",
    ),
    name: z.string().optional().describe('Optional attribute name to replace.'),
  },
  annotations: {
    readOnlyHint: false,
  },
  execute: (params) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const cdpParams = Object.fromEntries(
        [
          ['nodeId', params.nodeId],
          ['text', params.text],
          ['name', params.name],
        ].filter(([, value]) => value !== undefined),
      );

      const result = yield* connector.cdpRequest(
        params.clientId,
        params.sessionId,
        'DOM.setAttributesAsText',
        cdpParams,
      );

      yield* response.appendLines(formatJson(result, 2));
    }),
});
