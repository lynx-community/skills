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
import { clientId } from '../../schema/index.ts';

export const ListGlobalSwitch = /*#__PURE__*/ defineEffectTool({
  name: 'App_listGlobalSwitch',
  description: 'List all global switch states by querying each supported key.',
  schema: {
    clientId,
  },
  annotations: {
    readOnlyHint: true,
  },
  execute: ({ clientId }) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const switches = yield* connector.listGlobalSwitches(clientId);
      yield* response.appendLines(formatJson({ switches }, 2));
    }),
});
