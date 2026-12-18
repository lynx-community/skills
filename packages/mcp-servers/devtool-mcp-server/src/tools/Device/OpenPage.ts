// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Effect } from 'effect';
import * as z from 'zod';
import { defineEffectTool, McpConnectorService } from '../../effect/index.ts';
import { clientId } from '../../schema/index.ts';

export const OpenPage = /*#__PURE__*/ defineEffectTool({
  name: 'Device_openPage',
  description: 'Open a page',
  schema: {
    url: z.string().describe('The URL of the page'),
    clientId,
  },
  annotations: {
    readOnlyHint: false,
  },
  execute: (params) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      yield* connector.openPage(params.clientId, params.url);
    }),
});
