// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Effect } from 'effect';
import * as z from 'zod';
import {
  defineEffectTool,
  formatJson,
  McpConnectorService,
  McpResponseService,
} from '../../effect/index.ts';
import { clientId, sessionId, thread } from '../../schema/index.ts';

function wrapExpression(expression: string): string {
  return `(function(){var __a=globalThis.multiApps&&globalThis.multiApps[globalThis.currentDebugAppId||globalThis.currentAppId];var lynx=__a&&__a.lynx,nativeLynx=lynx&&lynx.getNativeLynx();return(${expression});})()`;
}

export const Evaluate = /*#__PURE__*/ defineEffectTool({
  name: 'Runtime_evaluate',
  description:
    'Evaluate JavaScript in the selected Lynx VM. Background expressions can directly access lynx and nativeLynx; main-thread expressions are sent unchanged.',
  schema: {
    clientId,
    sessionId,
    thread,
    expression: z.string().describe('JavaScript expression to evaluate.'),
    silent: z.boolean().optional().describe(
      'Do not report or pause on exceptions during evaluation.',
    ),
    contextId: z.number().int().optional().describe(
      'Execution context id to evaluate in.',
    ),
    throwOnSideEffect: z.boolean().optional().describe(
      'Throw if side effects cannot be ruled out.',
    ),
    generatePreview: z.boolean().optional().describe(
      'Whether to generate a preview for the result.',
    ),
    objectGroup: z.string().optional().describe(
      'Symbolic group name for released remote objects.',
    ),
    returnByValue: z.boolean().optional().describe(
      'Return the result by value when supported by the engine.',
    ),
    awaitPromise: z.boolean().optional().describe(
      'Await the resulting promise when supported by the engine.',
    ),
    includeCommandLineAPI: z.boolean().optional().describe(
      'Expose command line API during evaluation when supported.',
    ),
  },
  annotations: {
    readOnlyHint: false,
  },
  execute: (params) =>
    Effect.gen(function*() {
      const connector = yield* McpConnectorService;
      const response = yield* McpResponseService;
      const isMainThread = params.thread === 'main';

      const evaluateParams = Object.fromEntries(
        [
          [
            'expression',
            isMainThread
              ? params.expression
              : wrapExpression(params.expression),
          ],
          ['silent', params.silent],
          ['contextId', params.contextId],
          ['throwOnSideEffect', params.throwOnSideEffect],
          ['generatePreview', params.generatePreview],
          ['objectGroup', params.objectGroup],
          ['returnByValue', params.returnByValue],
          ['awaitPromise', params.awaitPromise],
          ['includeCommandLineAPI', params.includeCommandLineAPI],
        ].filter(([, value]) => value !== undefined),
      );

      const result = !isMainThread
        ? yield* connector.withCdpSession(
          params.clientId,
          params.sessionId,
          (session) =>
            Effect.gen(function*() {
              // Lynx selects currentDebugAppId when Debugger.enable completes for this view.
              yield* session.call('Debugger.enable', {});
              return yield* session.call('Runtime.evaluate', evaluateParams);
            }),
        )
        : yield* connector.cdpRequest(
          params.clientId,
          params.sessionId,
          'Runtime.evaluate',
          evaluateParams,
          true,
        );

      yield* response.appendLines(formatJson(result, 2));
    }),
});
