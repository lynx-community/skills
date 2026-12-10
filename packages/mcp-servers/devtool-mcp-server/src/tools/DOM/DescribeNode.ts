// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  backendNodeId,
  clientId,
  depth,
  nodeId,
  pierce,
  sessionId,
} from '../../schema/index.ts';
import { defineTool } from '../defineTool.ts';
import {
  createCdpCallSignal,
  openCallCdpSession,
} from '../openCallCdpSession.ts';

export const DescribeNode = /*#__PURE__*/ defineTool({
  name: 'DOM_describeNode',
  description: 'Describe a DOM node, optionally including descendants.',
  schema: {
    clientId,
    sessionId,
    nodeId: nodeId.optional(),
    backendNodeId: backendNodeId.optional(),
    depth,
    pierce,
  },
  annotations: {
    readOnlyHint: true,
  },
  async handler(
    {
      params: { clientId, sessionId, nodeId, backendNodeId, depth, pierce },
      extra,
    },
    response,
    context,
  ) {
    const connector = context.connector();
    await using session = await openCallCdpSession(
      connector,
      clientId,
      sessionId,
      extra.signal,
    );

    await session.call(
      'DOM.enable',
      { useCompression: true },
      { signal: createCdpCallSignal(extra.signal) },
    );
    const result = await session.call(
      'DOM.describeNode',
      {
        nodeId,
        backendNodeId,
        depth,
        pierce,
      },
      { signal: createCdpCallSignal(extra.signal) },
    );

    response.appendLines(JSON.stringify(result));
  },
});
