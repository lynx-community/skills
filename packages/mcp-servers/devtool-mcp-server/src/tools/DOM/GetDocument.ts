// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { clientId, depth, sessionId } from '../../schema/index.ts';
import { defineTool } from '../defineTool.ts';
import {
  createCdpCallSignal,
  openCallCdpSession,
} from '../openCallCdpSession.ts';

export const GetDocument = /*#__PURE__*/ defineTool({
  name: 'DOM_getDocument',
  description: 'Get the document tree of the page.',
  schema: {
    clientId,
    sessionId,
    depth,
  },
  annotations: {
    readOnlyHint: true,
  },
  async handler(
    { params: { clientId, sessionId, depth }, extra },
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
    const tree = await session.call(
      'DOM.getDocument',
      depth === undefined ? undefined : { depth },
      { signal: createCdpCallSignal(extra.signal) },
    );

    response.appendLines(JSON.stringify(tree));
  },
});
