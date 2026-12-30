// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Connector } from '@lynx-js/devtool-connector';
import {
  CdpError,
  connect,
  ConnectionPoolError,
  type DevtoolDiagnostic,
  EffectConnector,
  layerFromTransports,
  makeEffectConnector,
  makeFrameConnection,
  ProtocolTimeoutError,
} from '@lynx-js/devtool-connector/effect';
import type {
  Connection,
  Transport,
} from '@lynx-js/devtool-connector/transport';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Effect, Fiber, Layer, Ref } from 'effect';
import assert from 'node:assert/strict';
import { ReadableStream, WritableStream } from 'node:stream/web';
import { describe, it } from 'node:test';
import {
  defineEffectTool,
  isReadOnlyCdpMethod,
  makeMcpToolError,
  McpConnectorService,
  McpResponseService,
  McpToolError,
  runMcpEffect,
  toConnectorError,
} from '../src/effect/index.ts';
import { McpContext } from '../src/McpContext.ts';
import { McpResponse } from '../src/McpResponse.ts';
import {
  registerTool,
  registerToolWithContext,
  type ToolRegistrar,
} from '../src/registerTool.ts';
import { GetGlobalSwitch } from '../src/tools/App/GetGlobalSwitch.ts';
import { SetGlobalSwitch } from '../src/tools/App/SetGlobalSwitch.ts';
import type { Request } from '../src/tools/defineTool.ts';
import { ClosePage } from '../src/tools/Device/ClosePage.ts';
import { ListClients } from '../src/tools/Device/ListClients.ts';
import { ListSessions } from '../src/tools/Device/ListSessions.ts';
import { Reload } from '../src/tools/Page/Reload.ts';

function makeTestExtra(signal: AbortSignal = new AbortController().signal) {
  return {
    signal,
    requestId: 'effect-test',
    sendNotification: async () => {},
    sendRequest: async () => {
      throw new Error('Unexpected server request in effect tool test');
    },
  };
}

function makeFakeTransport(): Transport {
  return {
    id: 'test-transport',
    listAvailableTargets: async () => [{ deviceId: 'dev-1', port: 9999 }],
    connect: async () => {
      throw new Error(
        'connectTarget should be used instead of transport.connect',
      );
    },
    close: async () => {},
  };
}

interface Responder {
  (message: Record<string, unknown>): Record<string, unknown> | undefined;
}

function makeProtocolConnectorLayer(responder: Responder) {
  const transport = makeFakeTransport();
  const effectConnectorLayer = Layer.effect(
    EffectConnector,
    makeEffectConnector([transport], {
      connectTarget: () =>
        Effect.gen(function*() {
          const frame = yield* makeFrameConnection();
          const conn = yield* connect(Effect.succeed(frame));

          yield* Effect.forkScoped(
            Effect.forever(
              Effect.gen(function*() {
                const raw = yield* frame.takeMessage;
                if (typeof raw === 'object' && raw !== null) {
                  const reply = responder(raw as Record<string, unknown>);
                  if (reply !== undefined) {
                    yield* frame.send(reply);
                  }
                }
              }),
            ),
          );

          return conn;
        }),
    }),
  );

  return McpConnectorService.layerFromEffectConnector.pipe(
    Layer.provide(effectConnectorLayer),
  );
}

const defaultResponder: Responder = (msg) => {
  const event = msg['event'];
  if (event === 'Initialize' || event === 'Register') {
    return {
      event: 'Register',
      data: {
        id: 1,
        info: {
          debugRouterId: 'dr-1',
          App: 'TestApp',
          AppVersion: '1.0.0',
          deviceModel: 'TestDevice',
          osType: 'Android',
          sdkVersion: '3.0.0',
        },
      },
    };
  }
  if (event === 'Customized') {
    const data = msg['data'] as Record<string, unknown> | undefined;
    const type = data?.['type'];
    const inner = data?.['data'] as Record<string, unknown> | undefined;
    const id = data?.['id'];

    if (type === 'ListSession' || type === 'SessionList') {
      return {
        event: 'Customized',
        data: {
          type: 'SessionList',
          ...(typeof id === 'number' ? { id } : {}),
          data: [
            {
              session_id: 42,
              type: 'lynx',
              url: 'https://example.com/page.lynx.bundle',
            },
          ],
        },
      };
    }

    if (type === 'GetGlobalSwitch') {
      return {
        event: 'Customized',
        data: {
          type: 'GetGlobalSwitch',
          ...(typeof id === 'number' ? { id } : {}),
          data: {
            client_id: 1,
            session_id: -1,
            message: { global_value: 'true' },
          },
        },
      };
    }

    if (type === 'SetGlobalSwitch') {
      return {
        event: 'Customized',
        data: {
          type: 'SetGlobalSwitch',
          ...(typeof id === 'number' ? { id } : {}),
          data: {
            client_id: 1,
            session_id: -1,
            message: 'true',
          },
        },
      };
    }

    if (type === 'CDP') {
      const rawMessage = inner?.['message'];
      const parsed = (typeof rawMessage === 'string'
        ? JSON.parse(rawMessage)
        : rawMessage) as { id?: number; method?: string; } | undefined;
      if (parsed?.method === 'Page.reload') {
        return {
          event: 'Customized',
          data: {
            type: 'CDP',
            data: {
              client_id: inner?.['client_id'],
              session_id: inner?.['session_id'],
              message: JSON.stringify({
                id: parsed.id,
                result: { reloaded: true },
              }),
            },
          },
        };
      }
    }

    if (type === 'App') {
      const rawMessage = inner?.['message'];
      const parsed = (typeof rawMessage === 'string'
        ? JSON.parse(rawMessage)
        : rawMessage) as { id?: number; method?: string; } | undefined;
      if (parsed?.method === 'App.closePage') {
        return {
          event: 'Customized',
          data: {
            type: 'App',
            data: {
              message: JSON.stringify({
                id: parsed.id,
                result: { code: 0 },
              }),
            },
          },
        };
      }
    }
  }
  return undefined;
};

describe('Effect MCP tools', () => {
  const clientId = 'test-transport:dev-1:9999';

  it('executes core tools directly via .execute with real FrameConnection + EffectConnector', async () => {
    const connectorLayer = makeProtocolConnectorLayer(defaultResponder);

    // 1. ListClients
    const listClientsResponse = new McpResponse();
    await Effect.runPromise(
      Effect.scoped(
        ListClients.execute({}, { params: {}, extra: makeTestExtra() }).pipe(
          Effect.provide(
            Layer.merge(
              connectorLayer,
              McpResponseService.layerFromResponse(listClientsResponse),
            ),
          ),
        ),
      ),
    );
    const clientsContent = await listClientsResponse.handle(
      ListClients.name,
      McpContext.withEffectConnector(connectorLayer),
    );
    assert.equal(clientsContent[0]?.type, 'text');
    const clients = JSON.parse(
      clientsContent[0].type === 'text' ? clientsContent[0].text : '[]',
    ) as Array<{ id: string; info: Record<string, string>; }>;
    assert.equal(clients.length, 1);
    assert.equal(clients[0]?.id, clientId);
    assert.equal(clients[0]?.info['App'], 'TestApp');

    // 2. ListSessions
    const listSessionsResponse = new McpResponse();
    await Effect.runPromise(
      Effect.scoped(
        ListSessions.execute(
          { clientId },
          { params: { clientId }, extra: makeTestExtra() },
        ).pipe(
          Effect.provide(
            Layer.merge(
              connectorLayer,
              McpResponseService.layerFromResponse(listSessionsResponse),
            ),
          ),
        ),
      ),
    );
    const sessionsContent = await listSessionsResponse.handle(
      ListSessions.name,
      McpContext.withEffectConnector(connectorLayer),
    );
    const sessions = JSON.parse(
      sessionsContent[0]?.type === 'text' ? sessionsContent[0].text : '[]',
    ) as Array<{ session_id: number; url: string; }>;
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0]?.session_id, 42);

    // 3. GetGlobalSwitch
    const getSwitchResponse = new McpResponse();
    await Effect.runPromise(
      Effect.scoped(
        GetGlobalSwitch.execute(
          { clientId, key: 'enable_devtool' },
          {
            params: { clientId, key: 'enable_devtool' },
            extra: makeTestExtra(),
          },
        ).pipe(
          Effect.provide(
            Layer.merge(
              connectorLayer,
              McpResponseService.layerFromResponse(getSwitchResponse),
            ),
          ),
        ),
      ),
    );
    const getSwitchContent = await getSwitchResponse.handle(
      GetGlobalSwitch.name,
      McpContext.withEffectConnector(connectorLayer),
    );
    assert.deepEqual(
      JSON.parse(
        getSwitchContent[0]?.type === 'text' ? getSwitchContent[0].text : '{}',
      ),
      { key: 'enable_devtool', value: true },
    );

    // 4. SetGlobalSwitch
    const setSwitchResponse = new McpResponse();
    await Effect.runPromise(
      Effect.scoped(
        SetGlobalSwitch.execute(
          { clientId, key: 'enable_devtool', switch: false },
          {
            params: { clientId, key: 'enable_devtool', switch: false },
            extra: makeTestExtra(),
          },
        ).pipe(
          Effect.provide(
            Layer.merge(
              connectorLayer,
              McpResponseService.layerFromResponse(setSwitchResponse),
            ),
          ),
        ),
      ),
    );
    const setSwitchContent = await setSwitchResponse.handle(
      SetGlobalSwitch.name,
      McpContext.withEffectConnector(connectorLayer),
    );
    assert.deepEqual(
      JSON.parse(
        setSwitchContent[0]?.type === 'text' ? setSwitchContent[0].text : '{}',
      ),
      { key: 'enable_devtool', value: false },
    );

    // 5. Reload
    const reloadResponse = new McpResponse();
    await Effect.runPromise(
      Effect.scoped(
        Reload.execute(
          { clientId, sessionId: 42, ignoreCache: true },
          {
            params: { clientId, sessionId: 42, ignoreCache: true },
            extra: makeTestExtra(),
          },
        ).pipe(
          Effect.provide(
            Layer.merge(
              connectorLayer,
              McpResponseService.layerFromResponse(reloadResponse),
            ),
          ),
        ),
      ),
    );
    const reloadContent = await reloadResponse.handle(
      Reload.name,
      McpContext.withEffectConnector(connectorLayer),
    );
    assert.deepEqual(
      JSON.parse(
        reloadContent[0]?.type === 'text' ? reloadContent[0].text : '{}',
      ),
      { reloaded: true },
    );

    // 6. ClosePage
    const closePageResponse = new McpResponse();
    await Effect.runPromise(
      Effect.scoped(
        ClosePage.execute(
          { clientId },
          { params: { clientId }, extra: makeTestExtra() },
        ).pipe(
          Effect.provide(
            Layer.merge(
              connectorLayer,
              McpResponseService.layerFromResponse(closePageResponse),
            ),
          ),
        ),
      ),
    );
    const closePageContent = await closePageResponse.handle(
      ClosePage.name,
      McpContext.withEffectConnector(connectorLayer),
    );
    assert.equal(
      closePageContent[0]?.type === 'text' ? closePageContent[0].text : null,
      '',
    );
  });

  it('registers and executes Effect tools via registerToolWithContext', async () => {
    const connectorLayer = makeProtocolConnectorLayer(defaultResponder);
    const handlers = new Map<
      string,
      (
        params: Record<string, unknown>,
        extra: ReturnType<typeof makeTestExtra>,
      ) => Promise<unknown>
    >();

    const registrar: ToolRegistrar = {
      registerTool(name: string, _config: unknown, handler: unknown) {
        handlers.set(
          name,
          handler as (
            params: Record<string, unknown>,
            extra: ReturnType<typeof makeTestExtra>,
          ) => Promise<unknown>,
        );
        return {} as never;
      },
    };

    registerToolWithContext(
      registrar,
      GetGlobalSwitch,
      async () => McpContext.withEffectConnector(connectorLayer),
    );

    const handler = handlers.get(GetGlobalSwitch.name);
    assert.ok(handler, 'Expected GetGlobalSwitch to be registered');

    const result = (await handler(
      { clientId, key: 'enable_devtool' },
      makeTestExtra(),
    )) as {
      content: Array<{ type: string; text: string; }>;
      isError?: boolean;
    };

    assert.equal(result.isError, undefined, result.content[0]?.text);
    assert.deepEqual(JSON.parse(result.content[0]?.text ?? '{}'), {
      key: 'enable_devtool',
      value: true,
    });
  });

  it('interrupts in-flight Effect fiber and runs Scope finalizers on extra.signal abort', async () => {
    let finalizerRan = false;
    let startedResolve!: () => void;
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve;
    });

    const HangingTool = defineEffectTool({
      name: 'Test_hanging',
      description: 'Hangs until aborted',
      schema: {},
      annotations: { readOnlyHint: true },
      execute: (_params, _request: Request<Record<string, never>>) =>
        Effect.gen(function*() {
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              finalizerRan = true;
            })
          );
          yield* Effect.sync(() => startedResolve());
          yield* Effect.never;
        }),
    });

    const controller = new AbortController();
    const connectorLayer = makeProtocolConnectorLayer(defaultResponder);
    const context = McpContext.withEffectConnector(connectorLayer);
    const response = new McpResponse();

    const promise = HangingTool.handler(
      { params: {}, extra: makeTestExtra(controller.signal) },
      response,
      context,
    );

    await started;
    controller.abort(new Error('client cancelled'));

    await assert.rejects(promise, (err: unknown) => {
      assert.ok(err instanceof McpToolError);
      assert.equal(err.reason, 'Cancelled');
      return true;
    });
    assert.equal(finalizerRan, true);
  });

  it('runMcpEffect runs Scope finalizers even on normal completion', async () => {
    const ref = await Effect.runPromise(Ref.make(false));
    await runMcpEffect(
      Effect.gen(function*() {
        yield* Effect.addFinalizer(() => Ref.set(ref, true));
      }),
      { toolName: 'Test_cleanup' },
    );
    assert.equal(await Effect.runPromise(Ref.get(ref)), true);
  });

  it('runMcpEffect handles pre-aborted and synchronous startup self-abort cleanly', async () => {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      runMcpEffect(Effect.void, {
        toolName: 'Test_preaborted',
        signal: controller.signal,
      }),
      (err: unknown) => {
        assert.ok(err instanceof McpToolError);
        assert.equal(err.reason, 'Cancelled');
        return true;
      },
    );

    const selfAbort = new AbortController();
    let finalizerRan = false;
    await assert.rejects(
      runMcpEffect(
        Effect.gen(function*() {
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              finalizerRan = true;
            })
          );
          yield* Effect.sync(() => selfAbort.abort());
          yield* Effect.never;
        }),
        { toolName: 'Test_sync_abort', signal: selfAbort.signal },
      ),
      (err: unknown) => {
        assert.ok(err instanceof McpToolError);
        assert.equal(err.reason, 'Cancelled');
        return true;
      },
    );
    assert.equal(finalizerRan, true);
  });

  it('forwards AbortSignal to sendAppMessage and setGlobalSwitch in layerFromConnector without late writes', async () => {
    for (
      const scenario of [
        {
          name: 'SetGlobalSwitch',
          invoke: (signal: AbortSignal, context: McpContext) =>
            SetGlobalSwitch.handler(
              {
                params: {
                  clientId: 'p1:dev-1:9999',
                  key: 'enable_devtool',
                  switch: true,
                },
                extra: makeTestExtra(signal),
              },
              new McpResponse(),
              context,
            ),
        },
        {
          name: 'ClosePage',
          invoke: (signal: AbortSignal, context: McpContext) =>
            ClosePage.handler(
              {
                params: { clientId: 'p1:dev-1:9999' },
                extra: makeTestExtra(signal),
              },
              new McpResponse(),
              context,
            ),
        },
      ]
    ) {
      let connectStartedResolve!: () => void;
      const connectStarted = new Promise<void>((resolve) => {
        connectStartedResolve = resolve;
      });
      let releaseConnect!: () => void;
      const connectGate = new Promise<void>((resolve) => {
        releaseConnect = resolve;
      });
      let writes = 0;
      let disposeCount = 0;

      const transport: Transport = {
        id: 'p1',
        listAvailableTargets: async () => [{ deviceId: 'dev-1', port: 9999 }],
        async connect<TInput = unknown, TOutput = unknown>(): Promise<
          Connection<TOutput, TInput>
        > {
          connectStartedResolve();
          await connectGate;
          const readable = new ReadableStream<unknown>({});
          const writable = new WritableStream<unknown>({
            write() {
              writes += 1;
            },
          });
          return {
            readable: readable as ReadableStream<TOutput>,
            writable: writable as WritableStream<TInput>,
            async [Symbol.asyncDispose]() {
              disposeCount += 1;
            },
          };
        },
        close: async () => {},
      };

      const connector = new Connector([transport]);
      const context = await McpContext.withConnector(connector);
      const controller = new AbortController();

      const callPromise = scenario.invoke(controller.signal, context);
      await connectStarted;
      controller.abort(new Error(`cancelled ${scenario.name}`));

      await assert.rejects(callPromise, (err: unknown) => {
        assert.ok(err instanceof McpToolError);
        assert.equal(err.reason, 'Cancelled');
        assert.equal(err.code, 'DEVTOOL_CANCELLED');
        return true;
      });

      releaseConnect();
      // Allow late connect resolution & disposal microtasks to settle
      await new Promise((resolve) => setTimeout(resolve, 20));

      assert.equal(
        writes,
        0,
        `${scenario.name} must not write to transport after abort`,
      );
      assert.equal(
        disposeCount,
        1,
        `${scenario.name} must dispose late connection once`,
      );
    }
  });

  it('maps Effect errors to structuredContent diagnostics without exposing cause', async () => {
    const cases: Array<{
      readonly name: string;
      readonly error: McpToolError;
      readonly expectedCode: string;
      readonly expectedOutcome: string;
      readonly expectedRemoteCode?: number;
    }> = [
      {
        name: 'ConnectTimeout',
        error: toConnectorError('Device_listSessions', { clientId })(
          ConnectionPoolError.make({
            key: clientId,
            reason: 'SetupTimeout',
            message: 'connect timed out',
          }),
        ),
        expectedCode: 'DEVTOOL_CONNECT_TIMEOUT',
        expectedOutcome: 'not_sent',
      },
      {
        name: 'RegisterTimeout',
        error: toConnectorError('Device_listSessions', { clientId })(
          ConnectionPoolError.make({
            key: clientId,
            reason: 'RegisterTimeout',
            message: 'register timed out',
          }),
        ),
        expectedCode: 'DEVTOOL_HANDSHAKE_TIMEOUT',
        expectedOutcome: 'not_sent',
      },
      {
        name: 'SessionClosed',
        error: toConnectorError('Page_reload', { clientId })(
          CdpError.make({
            method: 'Page.reload',
            reason: 'SessionClosed',
            requestId: 1,
            protocolClientId: 1,
            sessionId: 42,
            thread: 'page',
            message: 'session closed',
          }),
        ),
        expectedCode: 'DEVTOOL_SESSION_CLOSED',
        expectedOutcome: 'sent_unknown',
      },
      {
        name: 'CdpError',
        error: toConnectorError('Page_reload', { clientId })(
          CdpError.make({
            method: 'Page.reload',
            reason: 'RemoteError',
            requestId: 1,
            protocolClientId: 1,
            sessionId: 42,
            thread: 'page',
            remoteCode: -32601,
            message: 'Method not found',
          }),
        ),
        expectedCode: 'DEVTOOL_CDP_REMOTE_ERROR',
        expectedOutcome: 'remote_rejected',
        expectedRemoteCode: -32601,
      },
      {
        name: 'ProtocolTimeoutError',
        error: toConnectorError('Device_openPage', {
          mutating: true,
          clientId,
        })(
          ProtocolTimeoutError.make({
            operation: 'Device_openPage',
            clientId,
            timeoutMs: 10000,
            outcome: 'sent_unknown',
            message: 'Device_openPage timed out after 10000ms',
          }),
        ),
        expectedCode: 'DEVTOOL_PROTOCOL_TIMEOUT',
        expectedOutcome: 'sent_unknown',
      },
      {
        name: 'Cancelled',
        error: makeMcpToolError({
          toolName: 'Device_closePage',
          reason: 'Cancelled',
          message: 'Tool Device_closePage was cancelled',
          cause: new Error('secret internal cause'),
        }),
        expectedCode: 'DEVTOOL_CANCELLED',
        expectedOutcome: 'cancelled',
      },
    ];

    const seenCodes = new Set<string>();
    const context = McpContext.withEffectConnector(
      makeProtocolConnectorLayer(defaultResponder),
    );

    for (const testCase of cases) {
      const handlers = new Map<
        string,
        (
          params: Record<string, unknown>,
          extra: ReturnType<typeof makeTestExtra>,
        ) => Promise<unknown>
      >();
      const registrar: ToolRegistrar = {
        registerTool(name: string, _config: unknown, handler: unknown) {
          handlers.set(
            name,
            handler as (
              params: Record<string, unknown>,
              extra: ReturnType<typeof makeTestExtra>,
            ) => Promise<unknown>,
          );
          return {} as never;
        },
      };

      const failingTool = defineEffectTool({
        name: `Test_error_${testCase.name}`,
        description: `Fails with ${testCase.name}`,
        schema: {},
        annotations: { readOnlyHint: true },
        execute: () => Effect.fail(testCase.error),
      });

      registerToolWithContext(registrar, failingTool, async () => context);
      const handler = handlers.get(failingTool.name)!;
      const result = (await handler({}, makeTestExtra())) as {
        isError?: boolean;
        content: Array<{ type: string; text: string; }>;
        structuredContent?: {
          error: DevtoolDiagnostic & { cause?: unknown; };
        };
      };

      assert.equal(result.isError, true, testCase.name);
      const diagnostic = result.structuredContent?.error;
      assert.ok(
        diagnostic,
        `Expected structuredContent.error for ${testCase.name}`,
      );
      assert.equal(diagnostic.code, testCase.expectedCode);
      seenCodes.add(diagnostic.code);
      assert.equal(typeof diagnostic.recoverable, 'boolean');
      assert.equal(typeof diagnostic.retryable, 'boolean');
      assert.equal(diagnostic.outcome, testCase.expectedOutcome);
      assert.ok(
        Array.isArray(diagnostic.nextActions)
          && diagnostic.nextActions.length > 0,
        `Expected nextActions for ${testCase.name}`,
      );
      if (testCase.expectedRemoteCode !== undefined) {
        assert.equal(diagnostic.remoteCode, testCase.expectedRemoteCode);
      }
      assert.equal(
        'cause' in diagnostic,
        false,
        `structuredContent.error must never expose cause (${testCase.name})`,
      );
      const text = result.content[0]?.text ?? '';
      assert.match(text, new RegExp(`Error code: ${testCase.expectedCode}`));
      assert.match(text, /Next steps:/);
    }

    assert.equal(seenCodes.size, cases.length);
  });

  it('maintains parity between registerTool and native EffectConnector layer', async () => {
    function makeStreamTransport(
      responder: Responder,
      options?: { readonly pauseConnect?: boolean; },
    ): {
      transport: Transport;
      clientId: string;
      connectStarted: Promise<void>;
      releaseConnect: () => void;
    } {
      let connectStartedResolve!: () => void;
      const connectStarted = new Promise<void>((resolve) => {
        connectStartedResolve = resolve;
      });
      let releaseConnect!: () => void;
      const connectGate = new Promise<void>((resolve) => {
        releaseConnect = resolve;
      });

      const transport: Transport = {
        id: 'parity',
        listAvailableTargets: async () => [{ deviceId: 'dev-1', port: 9999 }],
        async connect<TInput = unknown, TOutput = unknown>(): Promise<
          Connection<TOutput, TInput>
        > {
          connectStartedResolve();
          if (options?.pauseConnect) {
            await connectGate;
          }
          let controllerRef!: ReadableStreamDefaultController<unknown>;
          const readable = new ReadableStream<unknown>({
            start(controller) {
              controllerRef = controller;
            },
          });
          const writable = new WritableStream<unknown>({
            write(chunk) {
              if (typeof chunk === 'object' && chunk !== null) {
                const reply = responder(chunk as Record<string, unknown>);
                if (reply !== undefined) {
                  controllerRef.enqueue(reply);
                }
              }
            },
          });
          return {
            readable: readable as ReadableStream<TOutput>,
            writable: writable as WritableStream<TInput>,
            async [Symbol.asyncDispose]() {},
          };
        },
        close: async () => {},
      };

      return {
        transport,
        clientId: 'parity:dev-1:9999',
        connectStarted,
        releaseConnect,
      };
    }

    const modes = ['registerTool', 'effectConnector'] as const;
    for (const mode of modes) {
      const { transport, clientId: parityClientId } = makeStreamTransport(
        defaultResponder,
      );
      const handlers = new Map<
        string,
        (
          params: Record<string, unknown>,
          extra: ReturnType<typeof makeTestExtra>,
        ) => Promise<unknown>
      >();
      const fakeServer = {
        registerTool(name: string, _config: unknown, handler: unknown) {
          handlers.set(
            name,
            handler as (
              params: Record<string, unknown>,
              extra: ReturnType<typeof makeTestExtra>,
            ) => Promise<unknown>,
          );
          return {} as never;
        },
      } as unknown as McpServer;

      const effectLayer = McpConnectorService.layerFromEffectConnector.pipe(
        Layer.provide(layerFromTransports([transport])),
      );
      const effectContext = McpContext.withEffectConnector(effectLayer);

      const toolsToRegister = [
        ListClients,
        ListSessions,
        GetGlobalSwitch,
        SetGlobalSwitch,
        Reload,
      ];
      for (const tool of toolsToRegister) {
        if (mode === 'registerTool') {
          registerTool(fakeServer, tool as never, [transport]);
        } else {
          registerToolWithContext(
            fakeServer,
            tool as never,
            async () => effectContext,
          );
        }
      }

      const call = async (
        name: string,
        params: Record<string, unknown>,
        signal?: AbortSignal,
      ) =>
        (await handlers.get(name)!(params, makeTestExtra(signal))) as {
          isError?: boolean;
          content: Array<{ type: string; text: string; }>;
          structuredContent?: { error: DevtoolDiagnostic; };
        };

      // 1. Device_listClients
      const clientsRes = await call(ListClients.name, {});
      assert.equal(clientsRes.isError, undefined, mode);
      const clients = JSON.parse(clientsRes.content[0]?.text ?? '[]') as Array<{
        id: string;
        info: Record<string, string>;
      }>;
      assert.equal(clients.length, 1, mode);
      assert.equal(clients[0]?.id, parityClientId, mode);

      // 2. Device_listSessions
      const sessionsRes = await call(ListSessions.name, {
        clientId: parityClientId,
      });
      assert.equal(sessionsRes.isError, undefined, mode);
      const sessions = JSON.parse(
        sessionsRes.content[0]?.text ?? '[]',
      ) as Array<{ session_id: number; }>;
      assert.equal(sessions[0]?.session_id, 42, mode);

      // 3. App_getGlobalSwitch
      const getSwitchRes = await call(GetGlobalSwitch.name, {
        clientId: parityClientId,
        key: 'enable_devtool',
      });
      assert.equal(getSwitchRes.isError, undefined, mode);
      assert.deepEqual(JSON.parse(getSwitchRes.content[0]?.text ?? '{}'), {
        key: 'enable_devtool',
        value: true,
      });

      // 4. App_setGlobalSwitch
      const setSwitchRes = await call(SetGlobalSwitch.name, {
        clientId: parityClientId,
        key: 'enable_devtool',
        switch: false,
      });
      assert.equal(setSwitchRes.isError, undefined, mode);
      assert.deepEqual(JSON.parse(setSwitchRes.content[0]?.text ?? '{}'), {
        key: 'enable_devtool',
        value: false,
      });

      // 5. Page_reload
      const reloadRes = await call(Reload.name, {
        clientId: parityClientId,
        sessionId: 42,
        ignoreCache: true,
      });
      assert.equal(reloadRes.isError, undefined, mode);
      assert.deepEqual(JSON.parse(reloadRes.content[0]?.text ?? '{}'), {
        reloaded: true,
      });

      // 6. Error code mapping (invalid clientId -> structured diagnostic with Error code + Next steps)
      const invalidIdRes = await call(ListSessions.name, {
        clientId: 'not-a-valid-client-id',
      });
      assert.equal(invalidIdRes.isError, true, mode);
      assert.ok(invalidIdRes.structuredContent?.error.code, mode);
      assert.match(invalidIdRes.content[0]?.text ?? '', /Error code:/);
      assert.match(invalidIdRes.content[0]?.text ?? '', /Next steps:/);

      // 7. Cancellation
      const paused = makeStreamTransport(defaultResponder, {
        pauseConnect: true,
      });
      const cancelHandlers = new Map<
        string,
        (
          params: Record<string, unknown>,
          extra: ReturnType<typeof makeTestExtra>,
        ) => Promise<unknown>
      >();
      const cancelServer = {
        registerTool(name: string, _config: unknown, handler: unknown) {
          cancelHandlers.set(
            name,
            handler as (
              params: Record<string, unknown>,
              extra: ReturnType<typeof makeTestExtra>,
            ) => Promise<unknown>,
          );
          return {} as never;
        },
      } as unknown as McpServer;

      if (mode === 'registerTool') {
        registerTool(cancelServer, SetGlobalSwitch as never, [
          paused.transport,
        ]);
      } else {
        const pausedLayer = McpConnectorService.layerFromEffectConnector.pipe(
          Layer.provide(layerFromTransports([paused.transport])),
        );
        registerToolWithContext(
          cancelServer,
          SetGlobalSwitch as never,
          async () => McpContext.withEffectConnector(pausedLayer),
        );
      }

      const abortController = new AbortController();
      const cancelPromise = cancelHandlers.get(SetGlobalSwitch.name)!(
        {
          clientId: paused.clientId,
          key: 'enable_devtool',
          switch: true,
        },
        makeTestExtra(abortController.signal),
      ) as Promise<{
        isError?: boolean;
        structuredContent?: { error: DevtoolDiagnostic; };
      }>;

      await paused.connectStarted;
      abortController.abort(new Error('parity cancel'));
      paused.releaseConnect();
      const cancelRes = await cancelPromise;

      assert.equal(cancelRes.isError, true, mode);
      assert.equal(
        cancelRes.structuredContent?.error.code,
        'DEVTOOL_CANCELLED',
        mode,
      );
    }
  });

  it('infers CDP method mutability conservatively via isReadOnlyCdpMethod', () => {
    for (
      const method of [
        'DOM.getDocument',
        'DOM.describeNode',
        'DOM.getBoxModel',
        'DOM.getAttributes',
        'DOM.getOuterHTML',
        'DOM.querySelector',
        'DOM.querySelectorAll',
        'DOM.performSearch',
        'DOM.getSearchResults',
        'DOM.getNodeForLocation',
        'DOM.getOriginalNodeIndex',
        'DOM.innerText',
        'DOM.requestChildNodes',
        'DOM.pushNodesByBackendIdsToFrontend',
        'Page.getResourceTree',
        'Page.getResourceContent',
        'Page.getNavigationHistory',
        'Runtime.getProperties',
        'Runtime.getHeapUsage',
        'Debugger.getScriptSource',
        'Lynx.getVersion',
        'UITree.getLynxUITree',
        'CSS.getComputedStyleForNode',
        'Performance.getMetrics',
        'Memory.getDOMCounters',
      ]
    ) {
      assert.equal(isReadOnlyCdpMethod(method), true, method);
    }

    for (
      const method of [
        'Page.reload',
        'Page.navigate',
        'Runtime.evaluate',
        'Input.dispatchTouchEvent',
        'DOM.setAttributeValue',
        'DOM.scrollIntoViewIfNeeded',
        'HeapProfiler.takeHeapSnapshot',
        'Unknown.customMethod',
      ]
    ) {
      assert.equal(isReadOnlyCdpMethod(method), false, method);
    }
  });

  it('preserves mutating vs read-only outcome and retryable on socket disconnect end-to-end via registerTool', async () => {
    function makeDisconnectingTransport(
      disconnectOnEvent: string,
    ): { transport: Transport; clientId: string; } {
      const transport: Transport = {
        id: 'disconnect',
        listAvailableTargets: async () => [{ deviceId: 'dev-1', port: 9999 }],
        async connect<TInput = unknown, TOutput = unknown>(): Promise<
          Connection<TOutput, TInput>
        > {
          let controllerRef!: ReadableStreamDefaultController<unknown>;
          const readable = new ReadableStream<unknown>({
            start(controller) {
              controllerRef = controller;
            },
          });
          const writable = new WritableStream<unknown>({
            write(chunk) {
              if (typeof chunk === 'object' && chunk !== null) {
                const msg = chunk as Record<string, unknown>;
                const event = msg['event'];
                if (event === 'Initialize' || event === 'Register') {
                  const reply = defaultResponder(msg);
                  if (reply !== undefined) {
                    controllerRef.enqueue(reply);
                  }
                  return;
                }
                if (event === disconnectOnEvent) {
                  controllerRef.error(new Error('socket closed'));
                }
              }
            },
          });
          return {
            readable: readable as ReadableStream<TOutput>,
            writable: writable as WritableStream<TInput>,
            async [Symbol.asyncDispose]() {},
          };
        },
        close: async () => {},
      };
      return { transport, clientId: 'disconnect:dev-1:9999' };
    }

    // a) Page_reload (mutating: true) -> DEVTOOL_CONNECTION_LOST, sent_unknown, retryable: false, no cause
    const reloadDisconnect = makeDisconnectingTransport('Customized');
    const reloadHandlers = new Map<
      string,
      (
        params: Record<string, unknown>,
        extra: ReturnType<typeof makeTestExtra>,
      ) => Promise<unknown>
    >();
    const reloadServer = {
      registerTool(name: string, _config: unknown, handler: unknown) {
        reloadHandlers.set(
          name,
          handler as (
            params: Record<string, unknown>,
            extra: ReturnType<typeof makeTestExtra>,
          ) => Promise<unknown>,
        );
        return {} as never;
      },
    } as unknown as McpServer;
    registerTool(reloadServer, Reload as never, [reloadDisconnect.transport]);
    const reloadResult = (await reloadHandlers.get(Reload.name)!(
      {
        clientId: reloadDisconnect.clientId,
        sessionId: 42,
        ignoreCache: true,
      },
      makeTestExtra(),
    )) as {
      isError?: boolean;
      structuredContent?: { error: DevtoolDiagnostic & { cause?: unknown; }; };
    };
    assert.equal(reloadResult.isError, true);
    assert.equal(
      reloadResult.structuredContent?.error.code,
      'DEVTOOL_CONNECTION_LOST',
    );
    assert.equal(
      reloadResult.structuredContent?.error.outcome,
      'sent_unknown',
    );
    assert.equal(reloadResult.structuredContent?.error.retryable, false);
    assert.equal(
      'cause' in (reloadResult.structuredContent?.error ?? {}),
      false,
    );

    // b) Device_listSessions (mutating: false) -> DEVTOOL_CONNECTION_LOST, not_sent, retryable: true
    const listDisconnect = makeDisconnectingTransport('ListSession');
    const listHandlers = new Map<
      string,
      (
        params: Record<string, unknown>,
        extra: ReturnType<typeof makeTestExtra>,
      ) => Promise<unknown>
    >();
    const listServer = {
      registerTool(name: string, _config: unknown, handler: unknown) {
        listHandlers.set(
          name,
          handler as (
            params: Record<string, unknown>,
            extra: ReturnType<typeof makeTestExtra>,
          ) => Promise<unknown>,
        );
        return {} as never;
      },
    } as unknown as McpServer;
    registerTool(listServer, ListSessions as never, [listDisconnect.transport]);
    const listResult = (await listHandlers.get(ListSessions.name)!(
      { clientId: listDisconnect.clientId },
      makeTestExtra(),
    )) as {
      isError?: boolean;
      structuredContent?: { error: DevtoolDiagnostic & { cause?: unknown; }; };
    };
    assert.equal(listResult.isError, true);
    assert.equal(
      listResult.structuredContent?.error.code,
      'DEVTOOL_CONNECTION_LOST',
    );
    assert.equal(listResult.structuredContent?.error.outcome, 'not_sent');
    assert.equal(listResult.structuredContent?.error.retryable, true);
    assert.equal(
      'cause' in (listResult.structuredContent?.error ?? {}),
      false,
    );
  });

  it('strips poisoned cause from diagnostic attached to thrown McpToolError in registerTool', async () => {
    const poisonedError = makeMcpToolError({
      toolName: 'Test_poisoned',
      reason: 'ConnectorFailure',
      message: 'socket closed',
      cause: new Error('socket closed'),
      context: { mutating: true },
    });
    Object.defineProperty(poisonedError, 'diagnostic', {
      value: {
        code: poisonedError.code,
        category: 'transport',
        message: poisonedError.message,
        recoverable: poisonedError.recoverable,
        retryable: poisonedError.retryable,
        outcome: poisonedError.outcome,
        nextActions: [...poisonedError.nextActions],
        cause: { internalSocketHandle: { fd: 99 } },
      },
      enumerable: true,
      configurable: true,
    });

    const handlers = new Map<
      string,
      (
        params: Record<string, unknown>,
        extra: ReturnType<typeof makeTestExtra>,
      ) => Promise<unknown>
    >();
    const registrar: ToolRegistrar = {
      registerTool(name: string, _config: unknown, handler: unknown) {
        handlers.set(
          name,
          handler as (
            params: Record<string, unknown>,
            extra: ReturnType<typeof makeTestExtra>,
          ) => Promise<unknown>,
        );
        return {} as never;
      },
    };
    const poisonedTool = defineEffectTool({
      name: 'Test_poisonedDiagnostic',
      description: 'Throws McpToolError with poisoned diagnostic.cause',
      schema: {},
      annotations: { readOnlyHint: false },
      execute: () => Effect.fail(poisonedError),
    });
    const context = McpContext.withEffectConnector(
      makeProtocolConnectorLayer(defaultResponder),
    );
    registerToolWithContext(registrar, poisonedTool, async () => context);

    const result = (await handlers.get(poisonedTool.name)!(
      {},
      makeTestExtra(),
    )) as {
      isError?: boolean;
      structuredContent?: { error: DevtoolDiagnostic & { cause?: unknown; }; };
    };
    assert.equal(result.isError, true);
    assert.equal(
      result.structuredContent?.error.code,
      'DEVTOOL_CONNECTION_LOST',
    );
    assert.equal(result.structuredContent?.error.outcome, 'sent_unknown');
    assert.equal(result.structuredContent?.error.retryable, false);
    assert.equal('cause' in (result.structuredContent?.error ?? {}), false);
  });
});

// Keep Fiber import check clean if needed
void Fiber;
