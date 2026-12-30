// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Effect } from 'effect';
import {
  defineEffectTool,
  McpConnectorService,
  McpResponseService,
} from '../../effect/index.ts';
import { clientId } from '../../schema/index.ts';
import { globalSwitchKeySchema } from './globalSwitch.ts';

function formatJson(value: unknown): string {
  return JSON.stringify(value);
}

export const GetGlobalSwitch = /*#__PURE__*/ defineEffectTool({
  name: 'App_getGlobalSwitch',
  description: 'Get global switch state for one key.',
  schema: {
    clientId,
    key: globalSwitchKeySchema,
  },
  annotations: {
    readOnlyHint: true,
  },
  execute: (params) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const value = yield* connector.getGlobalSwitch(
        params.clientId,
        params.key,
      );
      yield* response.appendLines(formatJson({ key: params.key, value }));
    }),
});
