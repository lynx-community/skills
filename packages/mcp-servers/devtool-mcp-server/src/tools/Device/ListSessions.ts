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

function formatJson(value: unknown): string {
  return JSON.stringify(value);
}

export const ListSessions = /*#__PURE__*/ defineEffectTool({
  name: 'Device_listSessions',
  description: 'List all opened sessions',
  schema: {
    clientId,
  },
  annotations: {
    readOnlyHint: true,
  },
  execute: (params) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const sessions = yield* connector.listSessions(params.clientId);
      yield* response.appendLines(formatJson(sessions));
    }),
});
