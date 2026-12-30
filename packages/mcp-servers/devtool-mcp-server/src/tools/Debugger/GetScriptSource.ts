// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Effect } from 'effect';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as z from 'zod';
import {
  defineEffectTool,
  McpConnectorService,
  McpResponseService,
  toConnectorError,
} from '../../effect/index.ts';
import { clientId, scriptId, sessionId } from '../../schema/index.ts';

export const GetScriptSource = /*#__PURE__*/ defineEffectTool({
  name: 'Debugger_getScriptSource',
  description:
    'Get the source code of a script identified by the given script identifier. Use `saveToTmp` if the response is too large.',
  schema: {
    clientId,
    sessionId,

    scriptId,
    saveToTmp: z.boolean()
      .optional()
      .describe(
        'Whether to save the script source to a temporary file if it is large.',
      )
      .default(false),
  },
  annotations: {
    readOnlyHint: true,
  },
  execute: (params) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const { scriptSource } = (yield* connector.cdpRequest(
        params.clientId,
        params.sessionId,
        'Debugger.getScriptSource',
        { scriptId: params.scriptId },
      )) as { scriptSource: string; };

      if (params.saveToTmp) {
        const tmp = yield* Effect.tryPromise({
          try: () => fs.mkdtemp(path.join(tmpdir(), 'lynx-devtool-mcp-')),
          catch: toConnectorError('Debugger_getScriptSource'),
        });
        yield* Effect.tryPromise({
          try: () =>
            fs.writeFile(
              path.join(tmp, `${params.scriptId}.js`),
              scriptSource,
            ),
          catch: toConnectorError('Debugger_getScriptSource'),
        });
        yield* response.appendLines(
          `Script saved to ${tmp}/${params.scriptId}.js`,
        );
      } else {
        yield* response.appendLines('```javascript');
        yield* response.appendLines(scriptSource);
        yield* response.appendLines('```');
      }
    }),
});
