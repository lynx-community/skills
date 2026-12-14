// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { Connector } from '@lynx-js/devtool-connector';

const DEFAULT_EVALUATE_TIMEOUT_MS = 30_000;

export interface EvaluateOptions {
  thread?: string | undefined;
  silent?: boolean | undefined;
  contextId?: number | undefined;
  throwOnSideEffect?: boolean | undefined;
  generatePreview?: boolean | undefined;
  objectGroup?: string | undefined;
  returnByValue?: boolean | undefined;
  awaitPromise?: boolean | undefined;
  includeCommandLineAPI?: boolean | undefined;
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
}

export function wrapExpression(expression: string): string {
  return (
    '(function(){'
    + 'var __a=globalThis.multiApps&&globalThis.multiApps[globalThis.currentDebugAppId||globalThis.currentAppId];'
    + 'var lynx=__a&&__a.lynx,'
    + 'nativeLynx=lynx&&lynx.getNativeLynx(),'
    + 'NativeModules=lynx&&lynx.getApp().NativeModules,'
    + 'fetch=lynx&&lynx.fetch||globalThis.fetch,'
    + 'setTimeout=lynx&&lynx.setTimeout||globalThis.setTimeout,'
    + 'setInterval=lynx&&lynx.setInterval||globalThis.setInterval,'
    + 'clearTimeout=lynx&&lynx.clearTimeout||globalThis.clearTimeout,'
    + 'clearInterval=lynx&&lynx.clearInterval||globalThis.clearInterval,'
    + 'requestAnimationFrame=lynx&&lynx.requestAnimationFrame||globalThis.requestAnimationFrame,'
    + 'cancelAnimationFrame=lynx&&lynx.cancelAnimationFrame||globalThis.cancelAnimationFrame,'
    + 'queueMicrotask=lynx&&lynx.queueMicrotask||globalThis.queueMicrotask;'
    + 'return('
    + expression
    + '\n);})()'
  );
}

function resolveEvaluateSignal(options: EvaluateOptions): AbortSignal {
  const timeoutSignal = options.timeoutMs !== undefined
    ? AbortSignal.timeout(options.timeoutMs)
    : undefined;
  if (options.signal && timeoutSignal) {
    return AbortSignal.any([options.signal, timeoutSignal]);
  }
  return options.signal
    ?? timeoutSignal
    ?? AbortSignal.timeout(DEFAULT_EVALUATE_TIMEOUT_MS);
}

export async function evaluateExpression<Result = unknown>(
  connector: Connector,
  clientId: string,
  sessionId: number,
  expression: string,
  options: EvaluateOptions = {},
): Promise<Result> {
  const thread = options.thread ?? 'background';
  if (thread !== 'background' && thread !== 'main') {
    throw new Error(
      `Invalid thread: ${thread}. Expected 'background' or 'main'.`,
    );
  }
  if (options.contextId !== undefined && !Number.isInteger(options.contextId)) {
    throw new Error(
      `Invalid context ID: ${options.contextId}. Expected an integer.`,
    );
  }

  const params: Record<string, unknown> = Object.fromEntries(
    [
      [
        'expression',
        thread === 'background' ? wrapExpression(expression) : expression,
      ],
      ['silent', options.silent],
      ['contextId', options.contextId],
      ['throwOnSideEffect', options.throwOnSideEffect],
      ['generatePreview', options.generatePreview],
      ['objectGroup', options.objectGroup],
      ['returnByValue', options.returnByValue ?? true],
      ['awaitPromise', options.awaitPromise],
      ['includeCommandLineAPI', options.includeCommandLineAPI],
    ].filter(([, value]) => value !== undefined),
  );

  const signal = resolveEvaluateSignal(options);
  if (thread === 'background') {
    await using session = await connector.openCDPSession(clientId, sessionId, {
      signal,
    });
    // Lynx selects currentDebugAppId when Debugger.enable completes for this view.
    await session.call('Debugger.enable', {}, { signal });
    return await session.call<Result, Record<string, unknown>>(
      'Runtime.evaluate',
      params,
      { signal },
    );
  }

  return await connector.sendCDPMessage<Result, Record<string, unknown>>(
    clientId,
    sessionId,
    'Runtime.evaluate',
    params,
    true,
    signal,
  );
}
