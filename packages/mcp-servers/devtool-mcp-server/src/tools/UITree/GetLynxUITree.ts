// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { clientId, sessionId } from '../../schema/index.ts';
import { defineTool } from '../defineTool.ts';
import {
  createCdpCallSignal,
  openCallCdpSession,
} from '../openCallCdpSession.ts';

export const GetLynxUITree = /*#__PURE__*/ defineTool({
  name: 'UITree_getLynxUITree',
  description:
    'Get the rendered Lynx UI tree with native UI metadata. The metadata fields tagName, nodeIndex, props, and label require Lynx 4.0 or newer.',
  schema: {
    clientId,
    sessionId,
  },
  annotations: {
    readOnlyHint: true,
  },
  async handler({ params: { clientId, sessionId }, extra }, response, context) {
    const connector = context.connector();
    await using session = await openCallCdpSession(
      connector,
      clientId,
      sessionId,
      extra.signal,
    );

    await session.call(
      'UITree.enable',
      { useCompression: true },
      { signal: createCdpCallSignal(extra.signal) },
    );
    const result = await session.call('UITree.getLynxUITree', undefined, {
      signal: createCdpCallSignal(extra.signal),
    });

    response.appendLines(JSON.stringify(result));
  },
});
