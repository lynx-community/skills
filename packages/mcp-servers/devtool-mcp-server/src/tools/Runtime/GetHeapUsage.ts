// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { clientId, sessionId, thread } from '../../schema/index.ts';
import { defineTool } from '../defineTool.ts';
import {
  createCdpCallSignal,
  openCallCdpSession,
} from '../openCallCdpSession.ts';

export const GetHeapUsage = /*#__PURE__*/ defineTool({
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
  async handler({ params, extra }, response, context) {
    const connector = context.connector();
    const isMainThread = params.thread === 'main';
    await using session = await openCallCdpSession(
      connector,
      params.clientId,
      params.sessionId,
      extra.signal,
    );

    await session.call(
      'Runtime.enable',
      {},
      { isMainThread, signal: createCdpCallSignal(extra.signal) },
    );
    const result = await session.call(
      'Runtime.getHeapUsage',
      {},
      { isMainThread, signal: createCdpCallSignal(extra.signal) },
    );

    response.appendLines(JSON.stringify(result, null, 2));
  },
});
