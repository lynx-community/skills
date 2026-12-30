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
import { clientId, sessionId, thread } from '../../schema/index.ts';

export const GetHeapUsage = /*#__PURE__*/ defineEffectTool({
  name: 'Runtime_getHeapUsage',
  description: 'Returns the JavaScript heap usage for the given session.',
  schema: {
    clientId,
    sessionId,
    thread,
  },
  annotations: {
    readOnlyHint: true,
  },
  execute: (params) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const isMainThread = params.thread === 'main';
      const result = yield* connector.withCdpSession(
        params.clientId,
        params.sessionId,
        (session) =>
          Effect.gen(function*() {
            yield* session.call('Runtime.enable', {}, { isMainThread });
            return yield* session.call(
              'Runtime.getHeapUsage',
              {},
              { isMainThread },
            );
          }),
      );
      yield* response.appendLines(formatJson(result, 2));
    }),
});
