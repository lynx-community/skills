// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import * as z from 'zod';
import { clientId, sessionId, thread } from '../../schema/index.ts';
import { defineTool } from '../defineTool.ts';
import {
  createCdpCallSignal,
  openCallCdpSession,
} from '../openCallCdpSession.ts';

function wrapExpression(expression: string): string {
  return `(function(){var __a=globalThis.multiApps&&globalThis.multiApps[globalThis.currentDebugAppId||globalThis.currentAppId];var lynx=__a&&__a.lynx,nativeLynx=lynx&&lynx.getNativeLynx();return(${expression});})()`;
}

export const Evaluate = /*#__PURE__*/ defineTool({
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
  async handler({ params, extra }, response, context) {
    const connector = context.connector();
    const isMainThread = params.thread === 'main';

    const evaluateParams = Object.fromEntries(
      [
        [
          'expression',
          isMainThread ? params.expression : wrapExpression(params.expression),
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

    let result: unknown;
    if (!isMainThread) {
      await using session = await openCallCdpSession(
        connector,
        params.clientId,
        params.sessionId,
        extra.signal,
      );
      // Lynx selects currentDebugAppId when Debugger.enable completes for this view.
      await session.call(
        'Debugger.enable',
        {},
        { signal: createCdpCallSignal(extra.signal) },
      );
      result = await session.call('Runtime.evaluate', evaluateParams, {
        signal: createCdpCallSignal(extra.signal),
      });
    } else {
      result = await connector.sendCDPMessage(
        params.clientId,
        params.sessionId,
        'Runtime.evaluate',
        evaluateParams,
        true,
        createCdpCallSignal(extra.signal),
      );
    }

    response.appendLines(JSON.stringify(result, null, 2));
  },
});
