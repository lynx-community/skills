// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Effect } from 'effect';
import { defineEffectTool, McpConnectorService } from '../../effect/index.ts';
import { clientId } from '../../schema/index.ts';

export const ClosePage = /*#__PURE__*/ defineEffectTool({
  name: 'Device_closePage',
  description: 'Close the current page',
  schema: {
    clientId,
  },
  annotations: {
    readOnlyHint: false,
  },
  execute: (params) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      yield* connector.closePage(params.clientId);
    }),
});
