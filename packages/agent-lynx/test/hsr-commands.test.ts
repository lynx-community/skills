// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type {
  Connection,
  TargetTransport,
  Transport,
} from '@lynx-js/devtool-connector/transport';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ReadableStream, WritableStream } from 'node:stream/web';
import { describe, it } from 'node:test';
import vm from 'node:vm';
import {
  assertHsrBinaryPayload,
  assertHsrSourceSize,
  encodeAndroidMeasureSpec,
  enrichHsrCdpError,
  extractTemplateTargetUrl,
  MANAGED_HSR_NAMESPACE,
  MAX_HSR_SOURCE_BYTES,
  normalizeManagedTemplateUrl,
  resolveHsrNamespace,
  resolveHsrThread,
} from '../src/hsr/index.ts';
import * as snippets from '../src/hsr/snippets.ts';

interface CapturedCdpCall {
  clientId: string;
  sessionId: number;
  method: string;
  params: Record<string, unknown>;
}

const TEST_CLIENT_ID = 'mock-hsr:device:1234';

class MockHsrTransport implements TargetTransport {
  readonly id = 'mock-hsr';
  readonly calls: CapturedCdpCall[] = [];
  readonly handler: (
    call: CapturedCdpCall,
  ) => unknown | Promise<unknown>;

  constructor(
    handler: (call: CapturedCdpCall) => unknown | Promise<unknown>,
  ) {
    this.handler = handler;
  }

  async close(): Promise<void> {}

  async listAvailableTargets() {
    return [{ deviceId: 'device', port: 1234 }];
  }

  async connect<TInput = unknown, TOutput = unknown>(): Promise<
    Connection<TOutput, TInput>
  > {
    let outputController:
      | { enqueue(chunk: unknown): void; close(): void; }
      | undefined;
    const readable = new ReadableStream<unknown>({
      start(controller) {
        outputController = controller;
      },
    });

    const writable = new WritableStream<unknown>({
      write: async (chunk) => {
        const env = chunk as {
          event?: string;
          data?: {
            type?: string;
            data?: {
              session_id?: number;
              message?: {
                id: number;
                method: string;
                params?: Record<string, unknown>;
              };
            };
          };
        };
        if (
          env.event !== 'Customized' || env.data?.type !== 'CDP'
          || !env.data.data?.message
        ) {
          return;
        }
        const msg = env.data.data.message;
        const sessionId = env.data.data.session_id ?? -1;
        const record: CapturedCdpCall = {
          clientId: TEST_CLIENT_ID,
          sessionId,
          method: msg.method,
          params: msg.params ?? {},
        };
        this.calls.push(record);
        try {
          const result = await this.handler(record);
          outputController?.enqueue({
            event: 'Customized',
            data: {
              type: 'CDP',
              data: {
                session_id: sessionId,
                message: JSON.stringify({ id: msg.id, result: result ?? {} }),
              },
            },
          });
        } catch (err) {
          const code = (err as { code?: number; } | null)?.code ?? -32000;
          outputController?.enqueue({
            event: 'Customized',
            data: {
              type: 'CDP',
              data: {
                session_id: sessionId,
                message: JSON.stringify({
                  id: msg.id,
                  error: {
                    code,
                    message: err instanceof Error ? err.message : String(err),
                  },
                }),
              },
            },
          });
        }
      },
    });

    return {
      readable: readable as ReadableStream<TOutput>,
      writable: writable as WritableStream<TInput>,
      async [Symbol.asyncDispose]() {
        try {
          outputController?.close();
        } catch {
          // Already closed.
        }
      },
    };
  }
}

async function runCommandWithMockTransport(
  transport: MockHsrTransport,
  registerFn: (
    program: import('commander').Command,
    context: { transports: Transport[]; },
  ) => void,
  args: string[],
): Promise<{ stdout: string[]; stderr: string[]; }> {
  const { Command } = await import('commander');
  const program = new Command().exitOverride();
  const context = { transports: [transport] };
  registerFn(program, context);

  const stdout: string[] = [];
  const stderr: string[] = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...items: unknown[]) => {
    stdout.push(items.map(String).join(' '));
  };
  console.error = (...items: unknown[]) => {
    stderr.push(items.map(String).join(' '));
  };
  try {
    await program.parseAsync([
      'node',
      'agent-lynx',
      ...args,
      '-c',
      TEST_CLIENT_ID,
    ]);
    return { stdout, stderr };
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
}

function buildExhaustiveSnippetCatalog(): Array<[string, string]> {
  return [
    ['binAppend', snippets.buildBinChunkAppendSnippet('tok1', 'abc')],
    ['binDiscard', snippets.buildBinChunkDiscardSnippet('tok1')],
    ['status', snippets.buildHsrStatusSnippet()],
    [
      'scriptsListEmpty',
      snippets.buildHsrScriptsListSnippet({}),
    ],
    [
      'scriptsListFiltered',
      snippets.buildHsrScriptsListSnippet({
        op: 'evaluate',
        status: 'failed',
        namespace: 'default',
        limit: 10,
      }),
    ],
    ['scriptSource', snippets.buildHsrScriptSourceSnippet(3)],
    ['managedRules', snippets.buildHsrManagedRulesQuerySnippet()],
    ['nsInterceptors', snippets.buildHsrNamespaceInterceptorsSnippet()],
    ['softReset', snippets.buildHsrLegacySoftResetSnippet()],
    [
      'listSessions',
      snippets.buildListSessionsSnippet({
        includeDestroyed: true,
        includeLifecycle: true,
        limit: 5,
      }),
    ],
    [
      'viewLifecycleBySession',
      snippets.buildViewLifecycleSnippet({ sessionId: 7, limit: 20 }),
    ],
    [
      'viewLifecycleByViewId',
      snippets.buildViewLifecycleSnippet({ viewId: '101' }),
    ],
    [
      'viewLifecycleDefault',
      snippets.buildViewLifecycleSnippet({ includeDestroyed: true, limit: 3 }),
    ],
    [
      'viewConfigSet',
      snippets.buildViewConfigSetSnippet({
        fontScale: 1.25,
        lynxViewConfig: { a: '1' },
      }),
    ],
    ['viewConfigList', snippets.buildViewConfigListSnippet()],
    ['viewConfigClear', snippets.buildViewConfigClearSnippet()],
    [
      'viewportUpdateLock',
      snippets.buildViewportUpdateSnippet({
        sessionId: 7,
        width: 1080,
        height: 1920,
        widthSpec: encodeAndroidMeasureSpec(1080, 'exact'),
        heightSpec: encodeAndroidMeasureSpec(1920, 'at-most'),
        widthMode: 'exact',
        heightMode: 'at-most',
        needLayout: true,
        lock: true,
      }),
    ],
    [
      'viewportUpdateLatestUnlocked',
      snippets.buildViewportUpdateSnippet({
        width: 720,
        height: 1280,
        widthSpec: encodeAndroidMeasureSpec(720, 'unspecified'),
        heightMode: 'exact',
        heightSpec: encodeAndroidMeasureSpec(1280, 'exact'),
        widthMode: 'unspecified',
        needLayout: false,
        lock: false,
      }),
    ],
    ['viewportList', snippets.buildViewportListSnippet()],
    ['viewportClearSession', snippets.buildViewportClearSnippet(7)],
    ['viewportClearAll', snippets.buildViewportClearSnippet()],
    [
      'viewReloadPlain',
      snippets.buildViewReloadSnippet({}),
    ],
    [
      'viewReloadPatched',
      snippets.buildViewReloadSnippet({
        sessionId: 7,
        data: { x: 1 },
        globalProps: { g: 'ok' },
      }),
    ],
    [
      'openUrl',
      snippets.buildOpenUrlSnippet({
        url: 'https://a/b.js?tab=1',
        sessionId: 7,
        initialData: { k: 1 },
        globalProps: { theme: 'dark' },
      }),
    ],
    [
      'openBundle',
      snippets.buildOpenBundleSnippet({
        token: 'tok1',
        url: 'https://a/b.js',
        sessionId: 7,
        initialData: { k: 1 },
        globalProps: { theme: 'dark' },
      }),
    ],
    [
      'resolveSessionView',
      snippets.buildResolveSessionViewSnippet(7),
    ],
    [
      'metaDataTraces',
      snippets.buildMetaDataTracesQuerySnippet(7),
    ],
    [
      'initDataMockMerge',
      snippets.buildPreviewDataMockSetSnippet({
        kind: 'init-data',
        key: 'https://a/b.js',
        mode: 'merge',
        data: { a: 1 },
      }),
    ],
    [
      'initDataMockReplace',
      snippets.buildPreviewDataMockSetSnippet({
        kind: 'init-data',
        key: 'https://a/b.js',
        mode: 'replace',
        data: { a: 1 },
      }),
    ],
    [
      'initDataMockNull',
      snippets.buildPreviewDataMockSetSnippet({
        kind: 'init-data',
        key: 'https://a/b.js',
        mode: 'null',
        data: null,
      }),
    ],
    [
      'globalPropsMockMerge',
      snippets.buildPreviewDataMockSetSnippet({
        kind: 'global-props',
        key: 'https://a/b.js',
        mode: 'merge',
        data: { b: 2 },
      }),
    ],
    [
      'globalPropsMockNull',
      snippets.buildPreviewDataMockSetSnippet({
        kind: 'global-props',
        key: 'https://a/b.js',
        mode: 'null',
        data: null,
      }),
    ],
    [
      'previewMockListInit',
      snippets.buildPreviewDataMockListSnippet('init-data'),
    ],
    [
      'previewMockListGp',
      snippets.buildPreviewDataMockListSnippet('global-props'),
    ],
    [
      'previewMockClearKindUrl',
      snippets.buildPreviewDataMockClearSnippet('https://a/b.js', 'init-data'),
    ],
    [
      'previewMockClearAll',
      snippets.buildPreviewDataMockClearSnippet(),
    ],
    [
      'metaDataUpdateInit',
      snippets.buildMetaDataUpdateSnippet(7, 'init-data', { k: 1 }),
    ],
    [
      'metaDataUpdateGp',
      snippets.buildMetaDataUpdateSnippet(7, 'global-props', { g: 2 }),
    ],
    [
      'resMockTemplateBytes',
      snippets.buildResourceMockSnippet({
        url: 'https://a/b.js',
        resourceType: 'template',
        once: false,
        token: 'tok1',
      }),
    ],
    [
      'resMockSubRedirect',
      snippets.buildResourceMockSnippet({
        url: 'https://a/sub.js',
        resourceType: 'lazyBundle',
        once: true,
        redirectUrl: 'https://b/sub.js',
      }),
    ],
    [
      'resMockAnyBytes',
      snippets.buildResourceMockSnippet({
        url: 'https://a/any.js',
        resourceType: 'any',
        once: true,
        token: 'tok2',
      }),
    ],
    ['resMockList', snippets.buildResourceMockListSnippet()],
    [
      'resMockClearUrl',
      snippets.buildResourceMockClearSnippet('https://a/b.js'),
    ],
    ['resMockClearAll', snippets.buildResourceMockClearSnippet()],
    ['resListInitSession', snippets.buildResourceListInitSnippet(7)],
    ['resListInitGlobal', snippets.buildResourceListInitSnippet()],
    ['resListPoll', snippets.buildResourceListPollSnippet('101', 42)],
    ['resListClear', snippets.buildResourceListClearSnippet()],
    ['jsbListInit', snippets.buildJsbListInitSnippet('101')],
    ['jsbListPoll', snippets.buildJsbListPollSnippet('101', 10)],
    ['jsbListClear', snippets.buildJsbListClearSnippet()],
    [
      'jsbMockBridgeDelayedOnce',
      snippets.buildJsbMockSnippet({
        target: 'x.request',
        viewId: '101',
        hasReturnValue: true,
        returnValue: { ok: 1 },
        hasCallback: true,
        callbackArgs: [{ code: 1 }],
        callbackIndex: 2,
        delayMs: 50,
        match: { url: '/v1' },
        stubMissingModule: false,
        once: true,
      }),
    ],
    [
      'jsbMockDirectStub',
      snippets.buildJsbMockSnippet({
        target: 'CustomMod.fetch',
        hasReturnValue: true,
        returnValue: 'ok',
        hasCallback: false,
        delayMs: 0,
        stubMissingModule: true,
        once: false,
      }),
    ],
    ['jsbMockList', snippets.buildJsbMockListSnippet()],
    ['jsbMockClearMethod', snippets.buildJsbMockClearSnippet('x.request')],
    ['jsbMockClearAll', snippets.buildJsbMockClearSnippet()],
    [
      'jsbRewriteCallOnly',
      snippets.buildJsbRewriteSnippet({
        target: 'x.request',
        redirectMethod: 'x.requestV2',
        patchArgs: { env: 'ppe' },
        hasPatchResult: false,
        once: true,
      }),
    ],
    [
      'jsbRewriteAllStages',
      snippets.buildJsbRewriteSnippet({
        target: 'CustomMod.run',
        module: 'CustomMod',
        viewId: '101',
        patchArgs: { env: 'ppe' },
        hasPatchResult: true,
        patchResult: { patched: true },
        patchCallback: { cbPatched: true },
        delayCallbackMs: 30,
        match: { id: 1 },
        once: true,
      }),
    ],
    ['jsbRewriteList', snippets.buildJsbRewriteListSnippet()],
    [
      'jsbRewriteClearMethod',
      snippets.buildJsbRewriteClearSnippet('x.request'),
    ],
    ['jsbRewriteClearAll', snippets.buildJsbRewriteClearSnippet()],
    [
      'jsbTriggerEvent',
      snippets.buildJsbTriggerEventSnippet(7, 'onShow', { from: 'tab' }),
    ],
  ];
}

describe('HSR snippet QuickJS ES2020 & cleanliness invariants', () => {
  it('compiles every generated snippet in bare node:vm without bundler helper leaks', () => {
    for (const [label, source] of buildExhaustiveSnippetCatalog()) {
      assert.doesNotThrow(
        () => new vm.Script(source),
        `Snippet ${label} failed to parse as valid standalone JS`,
      );
      assert.equal(
        /__webpack|__esModule|require\s*\(|import\s*\(/u.test(source),
        false,
        `Snippet ${label} must not leak module/bundler runtime helpers`,
      );
    }
  });

  it('forbids ES2021 logical assignment operators and .at() for embedded QuickJS compatibility', () => {
    for (const [label, source] of buildExhaustiveSnippetCatalog()) {
      assert.equal(
        /\?\?=|\|\|=|&&=/u.test(source),
        false,
        `Snippet ${label} must not use ES2021 logical assignment operators`,
      );
      assert.equal(
        /\.at\s*\(/u.test(source),
        false,
        `Snippet ${label} must not use Array/String.prototype.at()`,
      );
    }
  });

  it('forbids sendMessage, messageReceived, Object.defineProperty, and deprecated { label } options', () => {
    for (const [label, source] of buildExhaustiveSnippetCatalog()) {
      assert.equal(
        /sendMessage|messageReceived|Object\.defineProperty/u.test(source),
        false,
        `Snippet ${label} must not reference sendMessage, messageReceived, or Object.defineProperty`,
      );
      assert.equal(
        /interceptor\.on\([^)]*\{\s*label\s*:/u.test(source),
        false,
        `Snippet ${label} must not pass unsupported { label } option to interceptor.on`,
      );
    }
  });

  it('assigns non-empty handler fn.name on every interceptor.on registration', () => {
    const ruleSnippets = [
      snippets.buildViewConfigSetSnippet({ fontScale: 1.1 }),
      snippets.buildViewportUpdateSnippet({
        sessionId: 1,
        width: 100,
        height: 200,
        widthSpec: 100,
        heightSpec: 200,
        widthMode: 'exact',
        heightMode: 'exact',
        needLayout: true,
        lock: true,
      }),
      snippets.buildPreviewDataMockSetSnippet({
        kind: 'init-data',
        key: 'https://a/b.js',
        mode: 'merge',
        data: { x: 1 },
      }),
      snippets.buildPreviewDataMockSetSnippet({
        kind: 'global-props',
        key: 'https://a/b.js',
        mode: 'merge',
        data: { y: 2 },
      }),
      snippets.buildResourceMockSnippet({
        url: 'https://a/b.js',
        resourceType: 'any',
        once: false,
        redirectUrl: 'https://b/c.js',
      }),
      snippets.buildJsbMockSnippet({
        target: 'Mod.fn',
        hasReturnValue: true,
        returnValue: 1,
        hasCallback: false,
        delayMs: 0,
        stubMissingModule: true,
        once: false,
      }),
      snippets.buildJsbRewriteSnippet({
        target: 'x.req',
        patchArgs: { a: 1 },
        hasPatchResult: true,
        patchResult: { b: 2 },
        patchCallback: { c: 3 },
        once: false,
      }),
    ];

    for (const source of ruleSnippets) {
      const names: string[] = [];
      const ctx = vm.createContext({
        interceptor: {
          on(
            _event: string,
            fn: (...args: unknown[]) => unknown,
            opts?: Record<string, unknown>,
          ) {
            names.push(fn.name);
            if (opts !== undefined) {
              assert.deepEqual(
                Object.keys(opts),
                ['priority'],
                `interceptor.on options must only include priority, got ${
                  JSON.stringify(opts)
                }`,
              );
            }
            return { dispose() {} };
          },
        },
        lynxViews: {
          getByDebugRouterSessionId: () => ({
            viewId: '101',
            debugRouterSessionId: 1,
            updateViewport: () => true,
          }),
        },
        Uint8Array,
        ArrayBuffer,
      });
      vm.runInContext(source, ctx);
      assert.ok(names.length >= 1);
      for (const fnName of names) {
        assert.ok(
          fnName.length > 0 && fnName !== '<anonymous>',
          `Expected named interceptor function, got ${JSON.stringify(fnName)}`,
        );
      }
    }
  });
});

describe('HSR protocol helpers, limits, MeasureSpecs, and error contracts', () => {
  it('unwraps container schemes while preserving explicit query strings and stripping fragments', () => {
    assert.equal(
      extractTemplateTargetUrl(
        'hostapp://lynxview/?channel=test&url=https%3A%2F%2Fcdn.example.com%2Fcard%2Ftemplate.js%3Fv%3D2%23frag',
      ),
      'https://cdn.example.com/card/template.js?v=2#frag',
    );
    assert.equal(
      normalizeManagedTemplateUrl(
        'myapp://lynxview/?surl=https%3A%2F%2Fcdn.example.com%2Fcard%2Ftemplate.js%3Fv%3D2%23frag',
      ),
      'https://cdn.example.com/card/template.js?v=2',
    );
    assert.equal(
      normalizeManagedTemplateUrl('https://cdn.example.com/plain.js?foo=1#bar'),
      'https://cdn.example.com/plain.js?foo=1',
    );
    assert.equal(normalizeManagedTemplateUrl('  '), '');
  });

  it('encodes Android MeasureSpecs accurately and rejects out-of-range dimensions', () => {
    assert.equal(encodeAndroidMeasureSpec(1080, 'exact'), 1073742904);
    assert.equal(encodeAndroidMeasureSpec(1920, 'at-most'), -2147481728);
    assert.equal(encodeAndroidMeasureSpec(500, 'unspecified'), 500);
    assert.equal(encodeAndroidMeasureSpec(0, 'exact'), 1073741824);
    assert.throws(
      () => encodeAndroidMeasureSpec(-1, 'exact'),
      /Invalid viewport dimension/u,
    );
    assert.throws(
      () => encodeAndroidMeasureSpec(1.5, 'exact'),
      /Invalid viewport dimension/u,
    );
    assert.throws(
      () => encodeAndroidMeasureSpec(0x40000000, 'exact'),
      /Invalid viewport dimension/u,
    );
  });

  it('validates HSR thread aliases and Tool Realm namespace identifiers', () => {
    assert.equal(resolveHsrThread(undefined), 'bts');
    assert.equal(resolveHsrThread('bts'), 'bts');
    assert.equal(resolveHsrThread('background'), 'bts');
    assert.equal(resolveHsrThread('mts'), 'mts');
    assert.equal(resolveHsrThread('main'), 'mts');
    assert.equal(resolveHsrThread('UI'), 'ui');
    assert.throws(() => resolveHsrThread('worker'), /Invalid HSR thread/u);

    assert.equal(resolveHsrNamespace(undefined), undefined);
    assert.equal(resolveHsrNamespace('default'), 'default');
    assert.equal(resolveHsrNamespace('  agent-lynx  '), 'agent-lynx');
    assert.throws(
      () => resolveHsrNamespace('user_ns.v1'),
      /Expected 'default' or 'agent-lynx'/u,
    );
    assert.throws(
      () => resolveHsrNamespace('DEFAULT'),
      /Expected 'default' or 'agent-lynx'/u,
    );
    assert.throws(() => resolveHsrNamespace(''), /Invalid HSR namespace/u);
    assert.throws(
      () => resolveHsrNamespace('bad space'),
      /Invalid HSR namespace/u,
    );
  });

  it('enriches HSR CDP diagnostic error codes and enforces 16 MiB source & non-empty binary limits', () => {
    assert.match(
      enrichHsrCdpError(new Error('HSR_DEBUG_DISABLED')).message,
      /enable_devtool/u,
    );
    assert.match(
      enrichHsrCdpError(new Error('HSR_DEBUG_LIBRARY_REQUIRED')).message,
      /liblynx_hsr\.so/u,
    );
    assert.match(
      enrichHsrCdpError(new Error('ASYNC_RESULT_UNSUPPORTED')).message,
      /Promises are not awaited/u,
    );
    assert.match(
      enrichHsrCdpError(new Error('HSR runtime is not connected')).message,
      /Host Script Runtime support/u,
    );
    assert.equal(MAX_HSR_SOURCE_BYTES, 16 * 1024 * 1024);

    assert.doesNotThrow(() => assertHsrSourceSize('1 + 1'));
    assert.throws(
      () => assertHsrSourceSize('x'.repeat(MAX_HSR_SOURCE_BYTES + 1)),
      /exceeds the 16 MiB HSR source limit/u,
    );

    assert.doesNotThrow(() => assertHsrBinaryPayload(Buffer.from([1])));
    assert.throws(
      () => assertHsrBinaryPayload(Buffer.alloc(0), '--bundle'),
      /Expected a non-empty binary file/u,
    );
    assert.throws(
      () =>
        assertHsrBinaryPayload(
          new Uint8Array(MAX_HSR_SOURCE_BYTES + 1),
          '--file',
        ),
      /exceeds the 16 MiB HSR binary limit/u,
    );
  });
});

describe('OSS HSR CLI commands: hsr *', () => {
  it('executes hsr eval inline and --file with thread aliases, custom namespace, and mutual-exclusion checks', async () => {
    const { registerHsrCommand } = await import('../src/commands/hsr.ts');
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hsr-eval-test-'));
    const exprFile = path.join(tmpDir, 'expr.js');
    await fs.writeFile(exprFile, '({ ok: true })');

    try {
      const transport = new MockHsrTransport(() => ({
        valueType: 'json',
        value: { ok: true },
      }));

      const inlineOut = await runCommandWithMockTransport(
        transport,
        registerHsrCommand,
        ['hsr', 'eval', '21 * 2'],
      );
      assert.deepEqual(JSON.parse(inlineOut.stdout[0]!), {
        valueType: 'json',
        value: { ok: true },
      });
      assert.deepEqual(transport.calls[0]?.params, {
        thread: 'bts',
        expression: '21 * 2',
      });

      await runCommandWithMockTransport(transport, registerHsrCommand, [
        'hsr',
        'eval',
        '-f',
        exprFile,
        '--thread',
        'main',
        '--namespace',
        'agent-lynx',
      ]);
      assert.deepEqual(transport.calls[1]?.params, {
        thread: 'mts',
        namespace: 'agent-lynx',
        expression: '({ ok: true })',
      });

      await assert.rejects(
        runCommandWithMockTransport(transport, registerHsrCommand, [
          'hsr',
          'eval',
          '1 + 1',
          '--namespace',
          'qa-ns',
        ]),
        /Expected 'default' or 'agent-lynx'/u,
      );

      await assert.rejects(
        runCommandWithMockTransport(transport, registerHsrCommand, [
          'hsr',
          'eval',
        ]),
        /Provide an \[expression\] argument or --file/u,
      );
      await assert.rejects(
        runCommandWithMockTransport(transport, registerHsrCommand, [
          'hsr',
          'eval',
          '1+1',
          '-f',
          exprFile,
        ]),
        /not both/u,
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('executes hsr load via --script, --file, --url, and empty unload while enforcing source exclusivity', async () => {
    const { registerHsrCommand } = await import('../src/commands/hsr.ts');
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hsr-load-test-'));
    const scriptFile = path.join(tmpDir, 'control.js');
    await fs.writeFile(scriptFile, 'globalThis.__loaded = 1;');

    try {
      const transport = new MockHsrTransport(() => ({}));

      const unloadOut = await runCommandWithMockTransport(
        transport,
        registerHsrCommand,
        [
          'hsr',
          'load',
          '--script',
          '',
          '--thread',
          'ui',
          '--namespace',
          'default',
        ],
      );
      assert.deepEqual(JSON.parse(unloadOut.stdout[0]!), {
        status: 'unloaded',
        thread: 'ui',
        namespace: 'default',
        sourceType: 'inline',
        byteLength: 0,
      });

      await assert.rejects(
        runCommandWithMockTransport(transport, registerHsrCommand, [
          'hsr',
          'load',
          '--script',
          '',
          '--namespace',
          'custom-ns',
        ]),
        /Expected 'default' or 'agent-lynx'/u,
      );

      const fileOut = await runCommandWithMockTransport(
        transport,
        registerHsrCommand,
        ['hsr', 'load', '-f', scriptFile, '--thread', 'background'],
      );
      assert.deepEqual(JSON.parse(fileOut.stdout[0]!), {
        status: 'loaded',
        thread: 'bts',
        sourceType: 'inline',
        byteLength: Buffer.byteLength('globalThis.__loaded = 1;', 'utf8'),
      });

      const urlOut = await runCommandWithMockTransport(
        transport,
        registerHsrCommand,
        [
          'hsr',
          'load',
          '--url',
          'https://cdn.example.com/hsr.js',
          '--thread',
          'mts',
        ],
      );
      assert.deepEqual(JSON.parse(urlOut.stdout[0]!), {
        status: 'loaded',
        thread: 'mts',
        sourceType: 'url',
        url: 'https://cdn.example.com/hsr.js',
      });

      await assert.rejects(
        runCommandWithMockTransport(transport, registerHsrCommand, [
          'hsr',
          'load',
        ]),
        /Specify exactly one script source/u,
      );
      await assert.rejects(
        runCommandWithMockTransport(transport, registerHsrCommand, [
          'hsr',
          'load',
          '--script',
          '1',
          '--url',
          'https://a/b.js',
        ]),
        /Specify exactly one script source/u,
      );
      await assert.rejects(
        runCommandWithMockTransport(transport, registerHsrCommand, [
          'hsr',
          'load',
          '--url',
          '   ',
        ]),
        /Expected a non-empty URL/u,
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('executes hsr status across bts/ui/mts with debug:true and surfaces per-thread errors without throwing', async () => {
    const { registerHsrCommand } = await import('../src/commands/hsr.ts');
    const transport = new MockHsrTransport((call) => {
      if (call.params['thread'] === 'mts') {
        throw new Error('HSR_DEBUG_DISABLED');
      }
      return {
        valueType: 'json',
        value: {
          domain: call.params['thread'],
          activeToolId: 2,
          activeInterceptorCount: 1,
          scriptCount: 3,
          scriptsDropped: 0,
          latestScript: { entryId: 3, op: 'evaluate', status: 'ok' },
          tracing: call.params['thread'] === 'bts',
          traceCount: 42,
          tracesDropped: 0,
          errorTraceCount: 0,
          lastErrorTrace: null,
          views: call.params['thread'] === 'ui'
            ? { live: 2, destroyed: 1 }
            : null,
        },
      };
    });

    const statusOut = await runCommandWithMockTransport(
      transport,
      registerHsrCommand,
      ['hsr', 'status'],
    );
    const parsed = JSON.parse(statusOut.stdout[0]!);
    assert.equal(parsed.threads.bts.ready, true);
    assert.equal(parsed.threads.bts.tracing, true);
    assert.equal(parsed.threads.ui.ready, true);
    assert.equal(parsed.threads.ui.tracing, false);
    assert.equal(parsed.threads.mts.ready, false);
    assert.match(parsed.threads.mts.error, /enable_devtool/u);
    assert.deepEqual(parsed.views, { live: 2, destroyed: 1 });
    for (const call of transport.calls) {
      assert.equal(call.params['namespace'], MANAGED_HSR_NAMESPACE);
      assert.equal(call.params['debug'], true);
    }
  });

  it('executes hsr scripts with filters and --source lookup (including missing entryId)', async () => {
    const { registerHsrCommand } = await import('../src/commands/hsr.ts');
    const transport = new MockHsrTransport((call) => {
      const expr = String(call.params['expression'] ?? '');
      if (expr === 'hsrFramework.debug.scriptSource(999)') {
        return { valueType: 'json', value: { found: false, entryId: 999 } };
      }
      return {
        valueType: 'json',
        value: {
          total: 1,
          dropped: 0,
          items: [{ entryId: 4, status: 'failed' }],
        },
      };
    });

    const filtered = await runCommandWithMockTransport(
      transport,
      registerHsrCommand,
      [
        'hsr',
        'scripts',
        '--thread',
        'ui',
        '--op',
        'evaluate',
        '--status',
        'failed',
        '--namespace',
        'default',
        '--limit',
        '5',
      ],
    );
    assert.equal(JSON.parse(filtered.stdout[0]!).total, 1);
    assert.equal(transport.calls[0]?.params['debug'], true);
    assert.match(
      String(transport.calls[0]?.params['expression']),
      /"op":"evaluate","status":"failed","namespace":"default","limit":5/u,
    );

    const missing = await runCommandWithMockTransport(
      transport,
      registerHsrCommand,
      ['hsr', 'scripts', '--source', '999'],
    );
    assert.deepEqual(JSON.parse(missing.stdout[0]!), {
      found: false,
      entryId: 999,
    });
  });

  it('sorts managed hsr rules by priority and supports raw --namespace inspection', async () => {
    const { registerHsrCommand } = await import('../src/commands/hsr.ts');
    const transport = new MockHsrTransport((call) => {
      if (call.params['namespace'] === 'default') {
        return {
          valueType: 'json',
          value: {
            items: [
              {
                handlerId: 7,
                event: 'jsb.call',
                priority: -5,
                orderIndex: 1,
                namespace: 'default',
                toolId: 1,
                sourceEntryId: 2,
                name: 'rawUserHook',
                registeredAt: 1000,
              },
            ],
          },
        };
      }
      if (call.params['thread'] === 'bts') {
        return {
          valueType: 'json',
          value: {
            interceptors: [
              {
                event: 'jsb.call',
                priority: 0,
                namespace: 'agent-lynx',
                name: 'jsbMock_jm_1',
              },
              {
                event: 'jsb.call',
                priority: -0.1,
                namespace: 'agent-lynx',
                name: 'jsbRewrite_jrw_1',
              },
              {
                event: 'jsb.callback',
                priority: 0,
                namespace: 'agent-lynx',
                name: 'jsbRewriteCb_jrw_1',
              },
            ],
            rules: [
              {
                id: 'jm_1',
                fnName: 'jsbMock_jm_1',
                kind: 'jsb-mock',
                target: 'x.a',
                hits: 1,
                detail: {},
              },
              {
                id: 'jrw_1',
                fnName: 'jsbRewrite_jrw_1',
                kind: 'jsb-rewrite',
                target: 'x.a',
                hits: 2,
                detail: {},
              },
            ],
          },
        };
      }
      return { valueType: 'json', value: { interceptors: [], rules: [] } };
    });

    const managedOut = await runCommandWithMockTransport(
      transport,
      registerHsrCommand,
      ['hsr', 'rules'],
    );
    const managed = JSON.parse(managedOut.stdout[0]!);
    assert.equal(managed.length, 2);
    assert.equal(managed[0].id, 'jrw_1');
    assert.equal(managed[0].priority, -0.1);
    assert.deepEqual(managed[0].events, ['jsb.call', 'jsb.callback']);
    assert.equal(managed[1].id, 'jm_1');

    const rawOut = await runCommandWithMockTransport(
      transport,
      registerHsrCommand,
      ['hsr', 'rules', '--thread', 'bts', '--namespace', 'default'],
    );
    const raw = JSON.parse(rawOut.stdout[0]!);
    assert.equal(raw.length, 1);
    assert.equal(raw[0].name, 'rawUserHook');
  });

  it('falls back to soft reset and strips unsupported namespace/debug params on legacy single-namespace hosts', async () => {
    const { registerHsrCommand } = await import('../src/commands/hsr.ts');
    const transport = new MockHsrTransport((call) => {
      if ('namespace' in call.params || 'debug' in call.params) {
        throw Object.assign(new Error('Invalid params'), { code: -32602 });
      }
      return {
        valueType: 'json',
        value: {
          domain: call.params['thread'],
          activeToolId: 1,
          activeInterceptorCount: 0,
          scriptCount: 1,
          scriptsDropped: 0,
          latestScript: null,
          traceCount: 0,
          tracesDropped: 0,
          errorTraceCount: 0,
          lastErrorTrace: null,
          views: null,
        },
      };
    });

    const resetOut = await runCommandWithMockTransport(
      transport,
      registerHsrCommand,
      ['hsr', 'reset', '--thread', 'ui'],
    );
    assert.deepEqual(JSON.parse(resetOut.stdout[0]!), {
      status: 'reset',
      via: 'hsr',
      namespace: 'agent-lynx',
      threads: ['ui'],
      namespaceIsolationSupported: false,
    });
    assert.equal(transport.calls[0]?.method, 'HSR.loadScript');
    assert.equal(transport.calls[1]?.method, 'HSR.evaluate');
    assert.equal('namespace' in (transport.calls[1]?.params ?? {}), false);

    const statusOut = await runCommandWithMockTransport(
      transport,
      registerHsrCommand,
      ['hsr', 'status'],
    );
    const status = JSON.parse(statusOut.stdout[0]!);
    assert.equal(status.threads.ui.ready, true);
    assert.equal(status.threads.ui.namespaceIsolationSupported, false);
  });
});

describe('OSS HSR CLI commands: list-sessions, view, open, and resource', () => {
  it('distinguishes compact vs extended schemas in list-sessions --via-hsr and rejects HSR flags without --via-hsr', async () => {
    const { registerListSessionsCommand } = await import(
      '../src/commands/list-sessions.ts'
    );
    const transport = new MockHsrTransport(() => ({
      valueType: 'json',
      value: [
        {
          viewId: '101',
          available: true,
          url: 'https://example.com/a.js',
          debugRouterSessionId: 9,
          createdAt: 1000,
          destroyedAt: null,
          lifecycleCount: 3,
          lastError: null,
          lifecycle: [{
            name: 'onLoadSuccess',
            code: 0,
            message: '',
            timestamp: 1002,
          }],
        },
      ],
    }));

    const compactOut = await runCommandWithMockTransport(
      transport,
      registerListSessionsCommand,
      ['list-sessions', '--via-hsr'],
    );
    assert.deepEqual(JSON.parse(compactOut.stdout[0]!), [
      {
        session_id: 9,
        type: 'lynx',
        url: 'https://example.com/a.js',
        view_id: '101',
      },
    ]);

    const extendedOut = await runCommandWithMockTransport(
      transport,
      registerListSessionsCommand,
      [
        'list-sessions',
        '--via-hsr',
        '--include-destroyed',
        '--include-lifecycle',
        '--limit',
        '1',
      ],
    );
    assert.equal(JSON.parse(extendedOut.stdout[0]!)[0].available, true);
    assert.equal(JSON.parse(extendedOut.stdout[0]!)[0].lifecycle.length, 1);

    await assert.rejects(
      runCommandWithMockTransport(transport, registerListSessionsCommand, [
        'list-sessions',
        '--include-destroyed',
      ]),
      /require --via-hsr/u,
    );
    await assert.rejects(
      runCommandWithMockTransport(transport, registerListSessionsCommand, [
        'list-sessions',
        '--limit',
        '2',
      ]),
      /require --via-hsr/u,
    );
  });

  it('keeps view lifecycle snapshot-only (no --watch) and throws actionable errors when View is missing', async () => {
    const { registerViewCommand } = await import('../src/commands/view.ts');
    const { Command } = await import('commander');

    const checkProg = new Command();
    registerViewCommand(checkProg, { transports: [] });
    const lifecycleCmd = checkProg
      .commands.find(c => c.name() === 'view')!
      .commands.find(c => c.name() === 'lifecycle')!;
    assert.equal(
      lifecycleCmd.options.some(o => o.long === '--watch' || o.short === '-w'),
      false,
    );

    const transport = new MockHsrTransport(() => ({
      valueType: 'json',
      value: null,
    }));
    await assert.rejects(
      runCommandWithMockTransport(transport, registerViewCommand, [
        'view',
        'lifecycle',
        '-s',
        '99',
        '--via-hsr',
      ]),
      /No LynxView found for session 99/u,
    );
    await assert.rejects(
      runCommandWithMockTransport(transport, registerViewCommand, [
        'view',
        'lifecycle',
      ]),
      /pass --via-hsr/u,
    );
  });

  it('supports all view config flags, incremental merging, --list, --clear, and validation errors', async () => {
    const { registerViewCommand } = await import('../src/commands/view.ts');
    const uiCtx = vm.createContext({
      interceptor: { on: () => ({ dispose() {} }) },
    });
    const transport = new MockHsrTransport((call) => {
      const val = vm.runInContext(
        String(call.params['expression'] ?? ''),
        uiCtx,
      );
      return { valueType: 'json', value: val };
    });

    const step1 = await runCommandWithMockTransport(
      transport,
      registerViewCommand,
      [
        'view',
        'config',
        '--thread-strategy',
        'most-on-tasm',
        '--font-scale',
        '1.2',
        '--density',
        '3',
        '--screen-size',
        '1080x2400',
        '--preset-spec',
        '1080x1920',
        '--force-dark',
        'on',
        '--js-runtime',
        'on',
        '--air-strict',
        'off',
        '--mts-module',
        'on',
        '--lynx-config',
        'k1=v1',
        '--via-hsr',
      ],
    );
    const cfg1 = JSON.parse(step1.stdout[0]!).config;
    assert.equal(cfg1.threadStrategy, 1);
    assert.equal(cfg1.fontScale, 1.2);
    assert.equal(cfg1.density, 3);
    assert.deepEqual(cfg1.screenSize, { width: 1080, height: 2400 });
    assert.equal(cfg1.forceDarkAllowed, true);
    assert.equal(cfg1.enableJSRuntime, true);
    assert.equal(cfg1.enableAirStrictMode, false);
    assert.equal(cfg1.enableMTSModule, true);
    assert.deepEqual(cfg1.lynxViewConfig, { k1: 'v1' });

    await runCommandWithMockTransport(transport, registerViewCommand, [
      'view',
      'config',
      '--lynx-config',
      'k2=v2',
      '--via-hsr',
    ]);
    const listedRes = await runCommandWithMockTransport(
      transport,
      registerViewCommand,
      ['view', 'config', '--list', '--via-hsr'],
    );
    const listed = JSON.parse(listedRes.stdout[0]!);
    assert.equal(listed.active, true);
    assert.equal(listed.config.fontScale, 1.2);
    assert.deepEqual(listed.config.lynxViewConfig, { k1: 'v1', k2: 'v2' });

    const clearedRes = await runCommandWithMockTransport(
      transport,
      registerViewCommand,
      ['view', 'config', '--clear', '--via-hsr'],
    );
    const cleared = JSON.parse(clearedRes.stdout[0]!);
    assert.equal(cleared.removed, 1);

    await assert.rejects(
      runCommandWithMockTransport(transport, registerViewCommand, [
        'view',
        'config',
        '--via-hsr',
      ]),
      /Provide at least one builder option/u,
    );
  });

  it('supports view viewport --lock, --no-layout, --list, --clear, and view reload with @file payloads', async () => {
    const { registerViewCommand } = await import('../src/commands/view.ts');
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hsr-vp-test-'));
    const reloadFile = path.join(tmpDir, 'reload.json');
    await fs.writeFile(reloadFile, JSON.stringify({ refreshed: true }));

    try {
      let lastReloadArg: unknown;
      const uiCtx = vm.createContext({
        interceptor: { on: () => ({ dispose() {} }) },
        hsrFramework: {
          views: { getByDebugRouterSessionId: () => ({ viewId: '101' }) },
        },
        lynxViews: {
          getByDebugRouterSessionId: () => ({
            viewId: '101',
            debugRouterSessionId: 5,
            url: 'https://example.com/v.js',
            updateViewport: () => true,
            reloadTemplate(arg?: unknown) {
              lastReloadArg = arg;
              return true;
            },
          }),
        },
      });
      const transport = new MockHsrTransport((call) => ({
        valueType: 'json',
        value: vm.runInContext(String(call.params['expression'] ?? ''), uiCtx),
      }));

      const vpOut = await runCommandWithMockTransport(
        transport,
        registerViewCommand,
        [
          'view',
          'viewport',
          '750',
          '1334',
          '-s',
          '5',
          '--width-mode',
          'exact',
          '--height-mode',
          'at-most',
          '--no-layout',
          '--lock',
          '--via-hsr',
        ],
      );
      const vp = JSON.parse(vpOut.stdout[0]!);
      assert.equal(vp.needLayout, false);
      assert.equal(vp.locked, true);
      assert.equal(vp.heightMode, 'at-most');

      const locksRes = await runCommandWithMockTransport(
        transport,
        registerViewCommand,
        ['view', 'viewport', '--list', '--via-hsr'],
      );
      const locks = JSON.parse(locksRes.stdout[0]!);
      assert.equal(locks.length, 1);
      assert.equal(locks[0].width, 750);

      const clearedRes = await runCommandWithMockTransport(
        transport,
        registerViewCommand,
        ['view', 'viewport', '-s', '5', '--clear', '--via-hsr'],
      );
      const cleared = JSON.parse(clearedRes.stdout[0]!);
      assert.equal(cleared.removed, 1);

      const relOut = await runCommandWithMockTransport(
        transport,
        registerViewCommand,
        [
          'view',
          'reload',
          '-s',
          '5',
          '--data',
          `@${reloadFile}`,
          '--global-props',
          '{"theme":"dark"}',
          '--via-hsr',
        ],
      );
      assert.equal(JSON.parse(relOut.stdout[0]!).status, 'reloaded');
      assert.deepEqual(JSON.parse(JSON.stringify(lastReloadArg)), {
        data: { refreshed: true },
        globalProps: { theme: 'dark' },
      });
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('chunks >128 KiB bundles in open --bundle --via-hsr, cleans __hsrBins on failure, and rejects 0-byte bundles', async () => {
    const { registerOpenCommand } = await import('../src/commands/open.ts');
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hsr-open-bundle-'));
    const largeBundlePath = path.join(tmpDir, 'large.tasm');
    const emptyBundlePath = path.join(tmpDir, 'empty.tasm');
    const largeBytes = Buffer.alloc(150 * 1024);
    for (let i = 0; i < largeBytes.length; i++) largeBytes[i] = i & 0xff;
    await fs.writeFile(largeBundlePath, largeBytes);
    await fs.writeFile(emptyBundlePath, Buffer.alloc(0));

    try {
      let receivedBytes: Buffer | undefined;
      let receivedUrl = '';
      let liveViewsAvailable = true;
      const uiCtx = vm.createContext({
        Uint8Array,
        ArrayBuffer,
        lynxViews: {
          list: () =>
            liveViewsAvailable
              ? [
                {
                  viewId: '101',
                  debugRouterSessionId: 7,
                  loadTemplate(opts: { url: string; template: ArrayBuffer; }) {
                    receivedUrl = opts.url;
                    receivedBytes = Buffer.from(opts.template);
                    return true;
                  },
                },
              ]
              : [],
        },
      });

      const transport = new MockHsrTransport((call) => {
        const val = vm.runInContext(
          String(call.params['expression'] ?? ''),
          uiCtx,
        );
        return val === undefined
          ? { valueType: 'undefined' }
          : { valueType: 'json', value: val };
      });

      // 0-byte bundle rejected locally without sending CDP calls
      await assert.rejects(
        runCommandWithMockTransport(transport, registerOpenCommand, [
          'open',
          'https://cdn.example.com/empty.tasm',
          '--bundle',
          emptyBundlePath,
          '--via-hsr',
        ]),
        /non-empty binary file/u,
      );
      assert.equal(transport.calls.length, 0);

      // 150 KiB bundle stages in 2 debug:true chunks + 1 loadTemplate eval and leaves 0 __hsrBins keys
      const openOut = await runCommandWithMockTransport(
        transport,
        registerOpenCommand,
        [
          'open',
          'myapp://lynxview/?url=https%3A%2F%2Fcdn.example.com%2Fcard.tasm%3Fts%3D1%23hash',
          '--bundle',
          largeBundlePath,
          '--via-hsr',
        ],
      );
      assert.deepEqual(JSON.parse(openOut.stdout[0]!), {
        status: 'accepted',
        via: 'hsr',
        mode: 'loadTemplate',
        viewId: '101',
        session_id: 7,
        url: 'https://cdn.example.com/card.tasm?ts=1',
        byteLength: largeBytes.byteLength,
      });
      assert.equal(receivedUrl, 'https://cdn.example.com/card.tasm?ts=1');
      assert.equal(Buffer.compare(receivedBytes!, largeBytes), 0);
      assert.equal(transport.calls.length, 3);
      assert.equal(transport.calls[0]?.params['debug'], true);
      assert.equal(transport.calls[1]?.params['debug'], true);
      assert.equal(
        vm.runInContext(
          'Object.keys(globalThis.__hsrBins ?? {}).length',
          uiCtx,
        ),
        0,
      );

      // Even when no live LynxView exists, __hsrBins token is immediately deleted
      liveViewsAvailable = false;
      await assert.rejects(
        runCommandWithMockTransport(transport, registerOpenCommand, [
          'open',
          'https://cdn.example.com/card.tasm',
          '--bundle',
          largeBundlePath,
          '--via-hsr',
        ]),
        /No live LynxView is available/u,
      );
      assert.equal(
        vm.runInContext(
          'Object.keys(globalThis.__hsrBins ?? {}).length',
          uiCtx,
        ),
        0,
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports resource mock (--file, --redirect, --list, --clear) and resource list pagination & missed-trace warning', async () => {
    const { registerResourceCommand } = await import(
      '../src/commands/resource.ts'
    );
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hsr-res-test-'));
    const subJsPath = path.join(tmpDir, 'sub.js');
    await fs.writeFile(subJsPath, 'console.log(1);');

    try {
      let pageCalls = 0;
      const uiCtx = vm.createContext({
        Uint8Array,
        ArrayBuffer,
        interceptor: { on: () => ({ dispose() {} }) },
        hsrFramework: {
          views: { getByDebugRouterSessionId: () => ({ viewId: '101' }) },
          debug: {
            traces: () => {
              pageCalls++;
              if (pageCalls === 1) {
                return {
                  total: 2,
                  dropped: 3,
                  cursor: 10,
                  hasMore: true,
                  missed: true,
                  items: [
                    {
                      traceId: 10,
                      timestamp: 2000,
                      durationMs: 1,
                      event: 'view.loadTemplate',
                      viewId: '101',
                      viewURL: 'https://cdn.example.com/main.js',
                      invocationId: null,
                      module: null,
                      method: null,
                      inputPreview: {
                        request: { url: 'https://cdn.example.com/main.js' },
                      },
                      finalOutcome: 'patched',
                      finalOutputPreview: {
                        url: 'https://cdn.example.com/main-v2.js',
                      },
                      error: null,
                    },
                  ],
                };
              }
              return {
                total: 2,
                dropped: 3,
                cursor: 11,
                hasMore: false,
                missed: true,
                items: [
                  {
                    traceId: 11,
                    timestamp: 2005,
                    durationMs: 1,
                    event: 'resource.fetch',
                    viewId: '101',
                    viewURL: 'https://cdn.example.com/main.js',
                    invocationId: null,
                    module: null,
                    method: null,
                    inputPreview: {
                      resourceType: 'externalJs',
                      request: { url: 'https://cdn.example.com/ext.js' },
                    },
                    finalOutcome: 'mocked',
                    finalOutputPreview: { bytes: { byteLength: 15 } },
                    error: null,
                  },
                ],
              };
            },
          },
        },
      });

      const transport = new MockHsrTransport((call) => ({
        valueType: 'json',
        value: vm.runInContext(String(call.params['expression'] ?? ''), uiCtx),
      }));

      await runCommandWithMockTransport(transport, registerResourceCommand, [
        'resource',
        'mock',
        '--url',
        'https://cdn.example.com/ext.js',
        '--file',
        subJsPath,
        '--type',
        'externalJs',
        '--via-hsr',
      ]);
      await runCommandWithMockTransport(transport, registerResourceCommand, [
        'resource',
        'mock',
        '--url',
        'https://cdn.example.com/main.js',
        '--redirect',
        'https://cdn.example.com/main-v2.js',
        '--type',
        'template',
        '--once',
        '--via-hsr',
      ]);

      const listedRes = await runCommandWithMockTransport(
        transport,
        registerResourceCommand,
        ['resource', 'mock', '--list', '--via-hsr'],
      );
      const listed = JSON.parse(listedRes.stdout[0]!);
      assert.equal(listed.length, 2);

      const clearedOneRes = await runCommandWithMockTransport(
        transport,
        registerResourceCommand,
        [
          'resource',
          'mock',
          '--clear',
          '--url',
          'https://cdn.example.com/ext.js',
          '--via-hsr',
        ],
      );
      const clearedOne = JSON.parse(clearedOneRes.stdout[0]!);
      assert.equal(clearedOne.removed, 1);

      const resListOut = await runCommandWithMockTransport(
        transport,
        registerResourceCommand,
        ['resource', 'list', '-s', '7', '--via-hsr'],
      );
      assert.equal(resListOut.stdout.length, 2);
      assert.equal(JSON.parse(resListOut.stdout[0]!).action, 'redirect');
      assert.equal(JSON.parse(resListOut.stdout[1]!).action, 'mock');
      assert.equal(resListOut.stderr.length, 1);
      assert.match(resListOut.stderr[0]!, /\[agent-lynx\] Warning:/u);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
