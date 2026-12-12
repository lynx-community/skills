// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { captureHeapSnapshotToFile } from '@lynx-js/devtool-connector/_internal/command';
import { clientId, sessionId, thread } from '../../schema/index.ts';
import { defineTool } from '../defineTool.ts';

export const TakeHeapSnapshot = /*#__PURE__*/ defineTool({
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
  async handler({ params, extra }, response, context) {
    const fileName = await captureHeapSnapshotToFile(
      context.connector(),
      params.clientId,
      params.sessionId,
      {
        thread: params.thread === 'main' ? 'main' : 'background',
        signal: extra.signal,
      },
    );

    response.appendLines(`Heap snapshot saved to ${fileName}`);
  },
});
