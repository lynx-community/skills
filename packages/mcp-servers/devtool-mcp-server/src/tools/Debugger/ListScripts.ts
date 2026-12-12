// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { collectParsedScripts } from '@lynx-js/devtool-connector/_internal/command';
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
    const scripts = await collectParsedScripts(
      context.connector(),
      params.clientId,
      params.sessionId,
      {
        idleMs: 500,
        maxMs: 5_000,
        signal: extra.signal,
      },
    );

    response.appendLines(
      ...scripts.map(({ scriptId, url }) =>
        `- scriptId: ${scriptId}, url: ${url}`
      ),
    );
  },
});
