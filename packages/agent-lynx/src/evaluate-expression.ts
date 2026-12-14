// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { Connector } from '@lynx-js/devtool-connector';

const DEFAULT_EVALUATE_TIMEOUT_MS = 10_000;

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
    + 'var lynx=__a&&__a.lynx,nativeLynx=lynx&&lynx.getNativeLynx(),fetch=lynx&&lynx.fetch,NativeModules=lynx&&lynx.getApp().NativeModules;'
    + 'return('
    + expression
    + '\n);})()'
  );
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
      `Invalid --thread value: ${thread}. Supported: background, main.`,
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

  const timeoutMs = options.timeoutMs ?? DEFAULT_EVALUATE_TIMEOUT_MS;
  if (thread === 'background') {
    await using session = await connector.openCDPSession(clientId, sessionId, {
      signal: options.signal,
      connectTimeoutMs: timeoutMs,
    });
    // Lynx selects currentDebugAppId when Debugger.enable completes for this view.
    await session.call(
      'Debugger.enable',
      {},
      { signal: options.signal, timeoutMs },
    );
    return await session.call<Result, Record<string, unknown>>(
      'Runtime.evaluate',
      params,
      { signal: options.signal, timeoutMs },
    );
  }

  const mainSignal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);
  return await connector.sendCDPMessage<Result, Record<string, unknown>>(
    clientId,
    sessionId,
    'Runtime.evaluate',
    params,
    true,
    mainSignal,
  );
}
