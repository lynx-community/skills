// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Effect } from 'effect';
import {
  defineEffectTool,
  McpConnectorService,
  McpResponseService,
} from '../../effect/index.ts';

function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export const ListClients = /*#__PURE__*/ defineEffectTool({
  name: 'Device_listClients',
  description:
    'List all connected clients. This tool may timeout if no clients are connected or just started.',
  schema: {},
  annotations: {
    readOnlyHint: true,
  },
  execute: () =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const clients = yield* connector.listClients;
      yield* response.appendLines(formatJson(clients));
    }),
});
