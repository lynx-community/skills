// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Effect } from 'effect';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  defineEffectTool,
  McpConnectorService,
  McpResponseService,
  toConnectorError,
} from '../../effect/index.ts';
import { clientId, screenshotMode, sessionId } from '../../schema/index.ts';

export const TakeScreenshot = /*#__PURE__*/ defineEffectTool({
  name: 'Page_takeScreenshot',
  description: 'Take a screenshot of the current page.',
  schema: {
    clientId,
    sessionId,
    screenshotMode: screenshotMode.optional(),
  },
  annotations: {
    readOnlyHint: true,
  },
  execute: ({ clientId, sessionId, screenshotMode }) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const { data } = yield* connector.captureScreenshot(
        clientId,
        sessionId,
        {
          fullscreen: screenshotMode === 'fullscreen',
        },
      );

      yield* response.attachImage({
        data,
        mimeType: 'image/jpeg',
      });

      const filePath = yield* Effect.tryPromise({
        try: async () => {
          const tmp = await fs.mkdtemp(
            path.join(tmpdir(), 'lynx-devtool-mcp-'),
          );
          const fileName = 'screenshot-Lynx_getScreenshot.jpeg';
          await fs.writeFile(
            path.join(tmp, fileName),
            Buffer.from(data, 'base64'),
          );
          return `${tmp}/${fileName}`;
        },
        catch: toConnectorError('Page_takeScreenshot'),
      });
      yield* response.appendLines(`Screenshot saved to ${filePath}`);
    }),
});
