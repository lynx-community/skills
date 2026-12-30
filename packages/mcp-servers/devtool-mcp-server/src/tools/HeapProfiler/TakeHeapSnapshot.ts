// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Effect } from 'effect';
import {
  defineEffectTool,
  McpConnectorService,
  McpResponseService,
} from '../../effect/index.ts';
import { clientId, sessionId, thread } from '../../schema/index.ts';

export const TakeHeapSnapshot = /*#__PURE__*/ defineEffectTool({
  name: 'HeapProfiler_takeHeapSnapshot',
  description: 'Take a heap snapshot and save it to a .heapsnapshot file.',
  schema: {
    clientId,
    sessionId,
    thread,
  },
  annotations: {
    readOnlyHint: true,
  },
  execute: ({ clientId, sessionId, thread }) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const fileName = yield* connector.captureHeapSnapshotToFile(
        clientId,
        sessionId,
        {
          thread: thread === 'main' ? 'main' : 'background',
        },
      );

      yield* response.appendLines(`Heap snapshot saved to ${fileName}`);
    }),
});
