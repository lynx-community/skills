// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { clientId, sessionId } from '../../schema/index.ts';
import { defineTool } from '../defineTool.ts';

export const ListScripts = /*#__PURE__*/ defineTool({
  name: 'Debugger_listScripts',
  description:
    'List all scripts parsed in the given Lynx session. Returns script IDs and URLs. If no scripts found, it means that the page is opened before the DevTool connected. Use `Page_reload` to reload the page and get the scripts again.',
  annotations: {
    readOnlyHint: true,
  },
  schema: {
    clientId,
    sessionId,
  },
  async handler({ params, extra }, response, context) {
    const connector = context.connector();

    await using session = await connector.openCDPSession(
      params.clientId,
      params.sessionId,
      { signal: extra.signal },
    );

    const events = session.events({
      idleMs: 200,
      maxMs: 2_000,
      signal: extra.signal,
    });

    session.send('Debugger.enable');

    const scripts: { scriptId: string; url: string; }[] = [];
    for await (const message of events) {
      if (message.method === 'Debugger.scriptParsed') {
        scripts.push(message.params as { scriptId: string; url: string; });
      }
    }

    response.appendLines(
      ...scripts.map(({ scriptId, url }) =>
        `- scriptId: ${scriptId}, url: ${url}`
      ),
    );
  },
});
