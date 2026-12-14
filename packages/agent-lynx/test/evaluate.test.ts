// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Connector } from '@lynx-js/devtool-connector';
import { Command } from 'commander';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import {
  registerEvaluateCommand,
  wrapExpression,
} from '../src/commands/evaluate.ts';
import type { Context } from '../src/commands/utils.ts';
import { evaluateExpression } from '../src/evaluate-expression.ts';

interface SentCDPMessage {
  clientId: string;
  sessionId: number;
  method: string;
  params: Record<string, unknown>;
  isMainThread: boolean;
}

describe('evaluate', () => {
  test('forwards the original expression on the main VM and returns by value by default', async (t) => {
    const sentMessages: SentCDPMessage[] = [];
    t.mock.method(
      Connector.prototype,
      'sendCDPMessage',
      async (
        clientId: string,
        sessionId: number,
        method: string,
        params: unknown,
        isMainThread = false,
      ) => {
        sentMessages.push({
          clientId,
          sessionId,
          method,
          params: params as Record<string, unknown>,
          isMainThread,
        });
        return { result: { type: 'object', value: { answer: 42 } } };
      },
    );

    const lines: string[] = [];
    t.mock.method(console, 'log', (line: string) => lines.push(line));

    const context: Context = { transports: [] };
    const program = new Command();
    program.exitOverride();
    registerEvaluateCommand(program, context);

    await program.parseAsync([
      'node',
      'test',
      'evaluate',
      '2 + 2',
      '--client',
      'test-client',
      '--session',
      '7',
      '--thread',
      'main',
      '--silent',
      '--context-id',
      '3',
      '--throw-on-side-effect',
      '--generate-preview',
      '--object-group',
      'cli',
      '--await-promise',
      '--include-command-line-api',
    ]);

    assert.deepEqual(sentMessages, [{
      clientId: 'test-client',
      sessionId: 7,
      method: 'Runtime.evaluate',
      params: {
        expression: '2 + 2',
        silent: true,
        contextId: 3,
        throwOnSideEffect: true,
        generatePreview: true,
        objectGroup: 'cli',
        returnByValue: true,
        awaitPromise: true,
        includeCommandLineAPI: true,
      },
      isMainThread: true,
    }]);
    assert.deepEqual(JSON.parse(lines[0]!), {
      result: { type: 'object', value: { answer: 42 } },
    });
  });

  test('supports returning a remote object reference', async (t) => {
    const sentMessages: SentCDPMessage[] = [];
    let openedSessions = 0;
    t.mock.method(
      Connector.prototype,
      'openCDPSession',
      async (clientId: string, sessionId: number) => {
        openedSessions += 1;
        return {
          closed: Promise.resolve(),
          on: () => () => {},
          onAny: () => () => {},
          waitForEvent: async () => undefined as never,
          events: () => undefined as never,
          send: () => {},
          call: async (
            method: string,
            params: unknown = {},
            options?: { isMainThread?: boolean; },
          ) => {
            sentMessages.push({
              clientId,
              sessionId,
              method,
              params: params as Record<string, unknown>,
              isMainThread: options?.isMainThread ?? false,
            });
            return {
              result: { type: 'object', objectId: 'remote-object-id' },
            } as never;
          },
          close: async () => {},
          [Symbol.asyncDispose]: async () => {},
        };
      },
    );
    t.mock.method(console, 'log', () => {});

    const context: Context = { transports: [] };
    const program = new Command();
    program.exitOverride();
    registerEvaluateCommand(program, context);

    await program.parseAsync([
      'node',
      'test',
      'evaluate',
      '({ answer: 42 })',
      '--client',
      'test-client',
      '--session',
      '7',
      '--no-return-by-value',
    ]);

    assert.equal(openedSessions, 1);
    assert.deepEqual(sentMessages, [
      {
        clientId: 'test-client',
        sessionId: 7,
        method: 'Debugger.enable',
        params: {},
        isMainThread: false,
      },
      {
        clientId: 'test-client',
        sessionId: 7,
        method: 'Runtime.evaluate',
        params: {
          expression: wrapExpression('({ answer: 42 })'),
          returnByValue: false,
        },
        isMainThread: false,
      },
    ]);
  });

  test('enables each requested background session before evaluating its selected app', async () => {
    type App = { lynx: Record<string, unknown>; };
    type Session = {
      currentAppId: string;
      currentDebugAppId: string;
      multiApps: Record<string, App>;
    };
    type EvaluateResult = { result: { type: string; value: unknown; }; };

    const createApp = (id: string): App => ({
      lynx: {
        getNativeLynx: () => ({ id: `native-${id}` }),
        fetch: { id: `fetch-${id}` },
        getApp: () => ({ NativeModules: { id: `modules-${id}` } }),
        id,
      },
    });
    const sessions = new Map<number, Session>([
      [7, {
        currentAppId: '7',
        currentDebugAppId: '6',
        multiApps: { '6': createApp('old-6'), '7': createApp('page-7') },
      }],
      [8, {
        currentAppId: '8',
        currentDebugAppId: '7',
        multiApps: { '7': createApp('old-7'), '8': createApp('page-8') },
      }],
    ]);
    const sentMessages: SentCDPMessage[] = [];
    let releaseFirstEnable!: () => void;
    const firstEnable = new Promise<EvaluateResult>((resolve) => {
      releaseFirstEnable = () => {
        const session = sessions.get(7)!;
        session.currentDebugAppId = session.currentAppId;
        resolve({ result: { type: 'object', value: { debuggerId: '-1' } } });
      };
    });
    const connector = {
      async openCDPSession(clientId: string, sessionId: number) {
        return {
          closed: Promise.resolve(),
          async call(
            method: string,
            params: Record<string, unknown> = {},
            options?: { isMainThread?: boolean; },
          ): Promise<EvaluateResult> {
            const session = sessions.get(sessionId);
            assert.ok(session);
            sentMessages.push({
              clientId,
              sessionId,
              method,
              params,
              isMainThread: options?.isMainThread ?? false,
            });

            if (method === 'Debugger.enable') {
              if (sessionId === 7) return firstEnable;
              session.currentDebugAppId = session.currentAppId;
              return {
                result: { type: 'object', value: { debuggerId: '-1' } },
              };
            }

            assert.equal(method, 'Runtime.evaluate');
            const value = runInNewContext(
              params['expression'] as string,
              session,
            );
            return { result: { type: typeof value, value } };
          },
          async close() {},
          async [Symbol.asyncDispose]() {},
        };
      },
    };

    const firstPromise = evaluateExpression<EvaluateResult>(
      connector as unknown as Connector,
      'test-client',
      7,
      'lynx.id',
    );
    await Promise.resolve();
    assert.deepEqual(
      sentMessages.map(({ method, sessionId }) => ({ method, sessionId })),
      [{ method: 'Debugger.enable', sessionId: 7 }],
    );
    releaseFirstEnable();
    const first = await firstPromise;
    const second = await evaluateExpression<EvaluateResult>(
      connector as unknown as Connector,
      'test-client',
      8,
      'lynx.id',
    );

    assert.equal(first.result.value, 'page-7');
    assert.equal(second.result.value, 'page-8');
    assert.deepEqual(
      sentMessages.map(({ method, sessionId, params, isMainThread }) => ({
        method,
        sessionId,
        params,
        isMainThread,
      })),
      [
        {
          method: 'Debugger.enable',
          sessionId: 7,
          params: {},
          isMainThread: false,
        },
        {
          method: 'Runtime.evaluate',
          sessionId: 7,
          params: {
            expression: wrapExpression('lynx.id'),
            returnByValue: true,
          },
          isMainThread: false,
        },
        {
          method: 'Debugger.enable',
          sessionId: 8,
          params: {},
          isMainThread: false,
        },
        {
          method: 'Runtime.evaluate',
          sessionId: 8,
          params: {
            expression: wrapExpression('lynx.id'),
            returnByValue: true,
          },
          isMainThread: false,
        },
      ],
    );
  });

  test('does not evaluate when selecting the background debugger fails', async () => {
    const methods: string[] = [];
    const connector = {
      async openCDPSession() {
        return {
          closed: Promise.resolve(),
          async call(method: string): Promise<never> {
            methods.push(method);
            throw new Error('Debugger.enable failed');
          },
          async close() {},
          async [Symbol.asyncDispose]() {},
        };
      },
    };

    await assert.rejects(
      evaluateExpression(
        connector as unknown as Connector,
        'test-client',
        7,
        '2 + 2',
      ),
      /Debugger\.enable failed/,
    );
    assert.deepEqual(methods, ['Debugger.enable']);
  });

  for (
    const [name, currentDebugAppId, expectedAppId] of [
      ['prefers the current debug app', 'debug', 'debug'],
      ['falls back to the current app', '', 'current'],
    ] as const
  ) {
    test(`${name} and exposes bindings from the selected app`, () => {
      const createLynx = (id: string) => ({
        id,
        fetch: { id: `fetch-${id}` },
        setTimeout: () => `setTimeout-${id}`,
        setInterval: () => `setInterval-${id}`,
        clearTimeout: () => `clearTimeout-${id}`,
        clearInterval: () => `clearInterval-${id}`,
        requestAnimationFrame: () => `requestAnimationFrame-${id}`,
        cancelAnimationFrame: () => `cancelAnimationFrame-${id}`,
        queueMicrotask: () => `queueMicrotask-${id}`,
        NativeModules: { id: `modules-${id}` },
        getNativeLynx() {
          return { id: `native-${this.id}` };
        },
        getApp() {
          return { NativeModules: this.NativeModules };
        },
      });
      const debugLynx = createLynx('debug');
      const currentLynx = createLynx('current');

      const result = runInNewContext(
        wrapExpression(
          '`${lynx.id}:${nativeLynx.id}:${fetch === lynx.fetch}:${NativeModules === lynx.getApp().NativeModules}:'
            + '${setTimeout === lynx.setTimeout}:${setInterval === lynx.setInterval}:'
            + '${clearTimeout === lynx.clearTimeout}:${clearInterval === lynx.clearInterval}:'
            + '${requestAnimationFrame === lynx.requestAnimationFrame}:${cancelAnimationFrame === lynx.cancelAnimationFrame}:'
            + '${queueMicrotask === lynx.queueMicrotask}`',
        ),
        {
          currentDebugAppId,
          currentAppId: 'current',
          setTimeout: () => 'global-setTimeout',
          multiApps: {
            debug: { lynx: debugLynx },
            current: { lynx: currentLynx },
          },
        },
      );

      assert.equal(
        result,
        `${expectedAppId}:native-${expectedAppId}:true:true:true:true:true:true:true:true:true`,
      );
    });
  }

  for (
    const [name, runtimeGlobal] of [
      ['multiApps is unavailable', {}],
      ['the selected app is unavailable', {
        multiApps: {},
        currentAppId: 'missing',
      }],
      ['the current app has no lynx object', {
        multiApps: { app: {} },
        currentAppId: 'app',
      }],
    ] as const
  ) {
    test(`preserves missing app and lynx bindings when ${name}`, () => {
      assert.equal(
        runInNewContext(
          wrapExpression(
            '`${typeof lynx}:${typeof nativeLynx}:${typeof fetch}:${typeof NativeModules}:'
              + '${typeof setTimeout}:${typeof setInterval}:${typeof clearTimeout}:${typeof clearInterval}:'
              + '${typeof requestAnimationFrame}:${typeof cancelAnimationFrame}:${typeof queueMicrotask}:${2 + 2}`',
          ),
          runtimeGlobal,
        ),
        'undefined:undefined:undefined:undefined:undefined:undefined:undefined:undefined:undefined:undefined:undefined:4',
      );
    });
  }

  test('falls back to globalThis bindings when lynx omits a method or is unavailable', () => {
    const globalSetTimeout = () => 'global-setTimeout';
    const globalQueueMicrotask = () => 'global-queueMicrotask';
    const lynxSetTimeout = () => 'lynx-setTimeout';

    assert.equal(
      runInNewContext(
        wrapExpression('`${setTimeout()}:${queueMicrotask()}`'),
        {
          currentAppId: 'app',
          setTimeout: globalSetTimeout,
          queueMicrotask: globalQueueMicrotask,
          multiApps: {
            app: {
              lynx: {
                setTimeout: lynxSetTimeout,
                getNativeLynx() {},
                getApp: () => ({}),
              },
            },
          },
        },
      ),
      'lynx-setTimeout:global-queueMicrotask',
    );

    assert.equal(
      runInNewContext(
        wrapExpression('setTimeout()'),
        { setTimeout: globalSetTimeout },
      ),
      'global-setTimeout',
    );
  });

  test('naturally throws when the selected lynx object has no getApp', () => {
    assert.throws(
      () =>
        runInNewContext(wrapExpression('2 + 2'), {
          currentAppId: 'app',
          multiApps: { app: { lynx: { getNativeLynx() {} } } },
        }),
      /getApp/,
    );
  });

  test('preserves errors thrown by getApp', () => {
    assert.throws(
      () =>
        runInNewContext(wrapExpression('2 + 2'), {
          currentAppId: 'app',
          multiApps: {
            app: {
              lynx: {
                getNativeLynx() {},
                getApp() {
                  throw new Error('getApp boom');
                },
              },
            },
          },
        }),
      /getApp boom/,
    );
  });

  test('leaves NativeModules undefined when getApp returns no NativeModules', () => {
    assert.equal(
      runInNewContext(wrapExpression('typeof NativeModules'), {
        currentAppId: 'app',
        multiApps: {
          app: { lynx: { getNativeLynx() {}, getApp: () => ({}) } },
        },
      }),
      'undefined',
    );
  });

  test('returns expression objects and preserves thrown errors', () => {
    const result = runInNewContext(wrapExpression('({ answer: 42 })'), {});

    assert.equal(result.answer, 42);
    assert.throws(
      () =>
        runInNewContext(
          wrapExpression("(()=>{throw new Error('evaluate boom')})()"),
          {},
        ),
      /evaluate boom/,
    );
  });

  test('applies a 30s default timeout to half-open sessions while honoring explicit signal and timeoutMs', async (t) => {
    const requestedTimeouts: number[] = [];
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    t.mock.method(AbortSignal, 'timeout', (ms: number) => {
      requestedTimeouts.push(ms);
      return realTimeout(ms === 30_000 ? 15 : ms);
    });

    const hangUntilAborted = (signal?: AbortSignal) => {
      if (signal?.aborted) {
        return Promise.reject(signal.reason ?? new Error('aborted'));
      }
      return new Promise<never>((_resolve, reject) => {
        signal?.addEventListener(
          'abort',
          () => reject(signal.reason ?? new Error('aborted')),
          { once: true },
        );
      });
    };

    const halfOpenConnector = {
      async openCDPSession(
        _clientId: string,
        _sessionId: number,
        opts?: { signal?: AbortSignal; },
      ) {
        opts?.signal?.throwIfAborted();
        return {
          closed: Promise.resolve(),
          call(
            _method: string,
            _params?: unknown,
            callOpts?: { signal?: AbortSignal; },
          ) {
            return hangUntilAborted(callOpts?.signal);
          },
          async close() {},
          async [Symbol.asyncDispose]() {},
        };
      },
    } as unknown as Connector;

    await assert.rejects(
      () => evaluateExpression(halfOpenConnector, 'client', 1, '1 + 1'),
      (err: unknown) => err instanceof Error && err.name === 'TimeoutError',
    );
    assert.deepEqual(requestedTimeouts, [30_000]);

    requestedTimeouts.length = 0;
    const callerController = new AbortController();
    const pending = evaluateExpression(
      halfOpenConnector,
      'client',
      1,
      '1 + 1',
      {
        signal: callerController.signal,
      },
    );
    assert.deepEqual(requestedTimeouts, []);
    const reason = new Error('caller cancel');
    callerController.abort(reason);
    await assert.rejects(pending, err => err === reason);
  });
});
