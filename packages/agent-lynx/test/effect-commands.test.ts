// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Connector } from '@lynx-js/devtool-connector';
import {
  type CommandClient,
  HttpCommandClient,
  InProcessCommandClient,
} from '@lynx-js/devtool-connector/_internal/command';
import {
  connect,
  type EffectConnectorService,
  makeFrameConnection,
  ProtocolConnection,
} from '@lynx-js/devtool-connector/effect';
import type {
  Client,
  TargetTransport,
  Transport,
} from '@lynx-js/devtool-connector/transport';
import { Command } from 'commander';
import { Effect, Fiber, Layer, Stream } from 'effect';
import assert from 'node:assert/strict';
import http from 'node:http';
import { ReadableStream, WritableStream } from 'node:stream/web';
import { test } from 'node:test';
import { registerAppCommand } from '../src/commands/app.ts';
import { registerCdpCommand } from '../src/commands/cdp.ts';
import { registerGlobalSwitchCommand } from '../src/commands/global-switch.ts';
import { fail, runCommand } from '../src/commands/result.ts';
import type { Context as CliContext } from '../src/commands/utils.ts';
import {
  appCommandEffect,
  cdpCommandEffect,
  CliCommandClient,
  CliCommandError,
  CliOutput,
  CliTelemetry,
  EffectConnector,
  fromCommandFailure,
  globalSwitchGetEffect,
  globalSwitchSetEffect,
  listClientsCommandEffect,
  listSessionsCommandEffect,
  runCliEffect,
  waitForClientCommandEffect,
} from '../src/effect/index.ts';
import { MonitorCode } from '../src/telemetry.ts';

function createSampleClient(id = 'client-1'): Client {
  return {
    id,
    info: {
      App: 'LynxExplorer',
      deviceModel: 'Pixel 8',
      osType: 'Android',
      osVersion: '14',
      sdkVersion: '3.0.0',
    },
  } as unknown as Client;
}

function makeFakeEffectConnectorLayer(
  fc: Effect.Success<ReturnType<typeof makeFrameConnection<never>>>,
): Layer.Layer<EffectConnector> {
  return Layer.effect(
    EffectConnector,
    Effect.gen(function*() {
      const connection = yield* Effect.orDie(connect(Effect.succeed(fc)));
      const service: EffectConnectorService = {
        listClients: () => Effect.succeed([]),
        connect: () => Effect.succeed(connection),
        withClient: <A, E, R>(
          _target: unknown,
          effect: Effect.Effect<A, E, R | ProtocolConnection>,
        ) => Effect.provideService(effect, ProtocolConnection, connection),
      } as unknown as EffectConnectorService;
      return service;
    }),
  );
}

test('listClientsCommandEffect prints clients and records telemetry', async () => {
  const client = createSampleClient();
  const commandClient = {
    async execute(command: string) {
      assert.equal(command, 'list-clients');
      return { ok: true, data: { clients: [client] } };
    },
  } as unknown as CommandClient;

  const output = CliOutput.makeCapture();
  const telemetry = CliTelemetry.makeCapture();

  await runCliEffect(listClientsCommandEffect(), {
    layer: Layer.mergeAll(
      output.layer,
      telemetry.layer,
      CliCommandClient.layerFromCommandClient(commandClient),
    ),
  });

  assert.equal(output.lines.length, 1);
  assert.deepEqual(JSON.parse(output.lines[0]!), [client]);
  assert.equal(telemetry.events.length, 2);
  assert.equal(telemetry.events[0]!.code, MonitorCode.COMMAND_LIST_CLIENTS);
  assert.equal(
    telemetry.events[1]!.code,
    MonitorCode.COMMAND_LIST_CLIENTS_SUCCESS,
  );
  assert.equal(telemetry.events[1]!.data['m1'], 1);
});

test('listClientsCommandEffect records no-clients telemetry parity and fails with CliCommandError', async () => {
  const commandClient = {
    async execute() {
      return {
        ok: false,
        error: { reason: 'no-clients', message: 'No available clients found.' },
      };
    },
  } as unknown as CommandClient;

  const output = CliOutput.makeCapture();
  const telemetry = CliTelemetry.makeCapture();

  await assert.rejects(
    runCliEffect(listClientsCommandEffect(), {
      layer: Layer.mergeAll(
        output.layer,
        telemetry.layer,
        CliCommandClient.layerFromCommandClient(commandClient),
      ),
    }),
    { message: 'No available clients found.' },
  );

  assert.equal(telemetry.events.length, 2);
  assert.equal(
    telemetry.events[1]!.code,
    MonitorCode.COMMAND_LIST_CLIENTS_SUCCESS,
  );
  assert.deepEqual(telemetry.events[1]!.data, { m1: 0, d1: '[]' });
});

test('listSessionsCommandEffect prints sessions and records telemetry', async () => {
  const sessions = [{
    session_id: 1,
    type: 'lynx',
    url: 'https://example.com',
  }];
  const commandClient = {
    async execute(command: string, params: Record<string, unknown>) {
      assert.equal(command, 'list-sessions');
      assert.deepEqual(params, { clientId: 'client-1' });
      return { ok: true, data: { sessions } };
    },
  } as unknown as CommandClient;

  const output = CliOutput.makeCapture();
  const telemetry = CliTelemetry.makeCapture();

  await runCliEffect(listSessionsCommandEffect('client-1'), {
    layer: Layer.mergeAll(
      output.layer,
      telemetry.layer,
      CliCommandClient.layerFromCommandClient(commandClient),
    ),
  });

  assert.deepEqual(JSON.parse(output.lines[0]!), sessions);
  assert.equal(telemetry.events[0]!.code, MonitorCode.COMMAND_LIST_SESSIONS);
  assert.equal(
    telemetry.events[1]!.code,
    MonitorCode.COMMAND_LIST_SESSIONS_SUCCESS,
  );
  assert.equal(telemetry.events[1]!.data['m1'], 1);
});

test('waitForClientCommandEffect consumes CliCommandClient.stream and returns result', async () => {
  const client = createSampleClient();
  const commandClient = {
    async *stream() {
      yield {
        ok: true,
        data: {
          matched: false,
          attempts: 1,
          elapsedMs: 100,
          availableClients: [],
          clients: [],
        },
      };
      yield {
        ok: true,
        data: {
          matched: true,
          attempts: 2,
          elapsedMs: 250,
          availableClients: [client],
          clients: [client],
        },
      };
    },
  } as unknown as CommandClient;

  const output = CliOutput.makeCapture();
  const telemetry = CliTelemetry.makeCapture();

  const result = await runCliEffect(
    waitForClientCommandEffect({ timeoutMs: 5_000, intervalMs: 100 }),
    {
      layer: Layer.mergeAll(
        output.layer,
        telemetry.layer,
        CliCommandClient.layerFromCommandClient(commandClient),
      ),
    },
  );

  assert.deepEqual(result, {
    clients: [client],
    attempts: 2,
    durationMs: 250,
  });
  assert.deepEqual(JSON.parse(output.lines[0]!), [client]);
  assert.equal(
    telemetry.events
      .map((e) => e.code)
      .includes(MonitorCode.COMMAND_WAIT_FOR_CLIENT_SUCCESS),
    true,
  );
});

test('cdpCommandEffect, appCommandEffect, globalSwitchGetEffect, globalSwitchSetEffect work over makeFrameConnection', async () => {
  const client = createSampleClient();
  const fc = Effect.runSync(makeFrameConnection<never>());
  const output = CliOutput.makeCapture();
  const telemetry = CliTelemetry.makeCapture();
  const layer = Layer.mergeAll(
    output.layer,
    telemetry.layer,
    makeFakeEffectConnectorLayer(fc),
  );

  const responder = Effect.runFork(
    Effect.gen(function*() {
      for (let i = 0; i < 4; i++) {
        const msg = (yield* fc.takeMessage) as {
          event: string;
          data: {
            type: string;
            id?: number;
            data: {
              session_id: number;
              message: { id: number; global_key?: string; };
            };
          };
        };
        const type = msg.data.type;
        const inner = msg.data.data.message;

        if (type === 'CDP') {
          yield* fc.send({
            event: 'Customized',
            data: {
              type: 'CDP',
              data: {
                session_id: msg.data.data.session_id,
                message: {
                  id: inner.id,
                  result: { root: { nodeId: 1 } },
                },
              },
            },
          });
        } else if (type === 'App') {
          assert.deepEqual(inner, {
            id: inner.id,
            method: 'App.openPage',
            params: { url: 'https://example.com' },
          });
          yield* fc.send({
            event: 'Customized',
            data: {
              type: 'App',
              data: {
                session_id: -1,
                message: {
                  id: inner.id,
                  result: {
                    code: 0,
                    message: '',
                    data: { opened: true },
                  },
                },
              },
            },
          });
        } else if (type === 'GetGlobalSwitch') {
          yield* fc.send({
            event: 'Customized',
            data: {
              type: 'GetGlobalSwitch',
              id: msg.data.id,
              data: {
                client_id: -1,
                session_id: -1,
                message: 'true',
              },
            },
          });
        } else if (type === 'SetGlobalSwitch') {
          yield* fc.send({
            event: 'Customized',
            data: {
              type: 'SetGlobalSwitch',
              id: msg.data.id,
              data: {
                client_id: -1,
                session_id: -1,
                message: 'true',
              },
            },
          });
        }
      }
    }),
  );

  await runCliEffect(
    Effect.gen(function*() {
      const cdpRes = yield* cdpCommandEffect({
        clientId: client.id,
        sessionId: 1,
        method: 'DOM.getDocument',
        params: {},
      });
      assert.deepEqual(cdpRes, { root: { nodeId: 1 } });

      const appRes = yield* appCommandEffect({
        clientId: client.id,
        method: 'App.openPage',
        params: { url: 'https://example.com' },
      });
      assert.deepEqual(appRes, {
        code: 0,
        message: '',
        data: { opened: true },
      });

      const getRes = yield* globalSwitchGetEffect({
        clientId: client.id,
        key: 'enable_devtool',
      });
      assert.deepEqual(getRes, { key: 'enable_devtool', value: true });

      const setRes = yield* globalSwitchSetEffect({
        clientId: client.id,
        key: 'enable_devtool',
        value: true,
      });
      assert.deepEqual(setRes, { key: 'enable_devtool', value: true });
    }),
    { layer },
  );

  await Effect.runPromise(Fiber.join(responder));
  assert.equal(output.lines.length, 4);
  assert.ok(
    telemetry.events.some((e) => e.code === MonitorCode.COMMAND_CDP_SUCCESS),
  );
  assert.ok(
    telemetry.events.some((e) => e.code === MonitorCode.COMMAND_APP_SUCCESS),
  );
  assert.ok(
    telemetry.events.some(
      (e) => e.code === MonitorCode.COMMAND_GLOBAL_SWITCH_GET_SUCCESS,
    ),
  );
  assert.ok(
    telemetry.events.some(
      (e) => e.code === MonitorCode.COMMAND_GLOBAL_SWITCH_SET_SUCCESS,
    ),
  );
});

test('runCliEffect skips work when pre-aborted, interrupts on AbortSignal, and enforces protocol timeouts', async () => {
  let ranPreAborted = false;
  const preAborted = new AbortController();
  preAborted.abort(new Error('already cancelled'));
  await assert.rejects(
    runCliEffect(
      Effect.sync(() => {
        ranPreAborted = true;
      }),
      { signal: preAborted.signal },
    ),
    /already cancelled/u,
  );
  assert.equal(ranPreAborted, false);

  const controller = new AbortController();
  const promise = runCliEffect(Effect.never, { signal: controller.signal });
  controller.abort();
  await assert.rejects(promise);

  await assert.rejects(
    runCliEffect(
      Effect.fail(
        CliCommandError.make({
          command: 'test',
          reason: 'InvalidArgument',
          message: 'bad arg',
        }),
      ),
    ),
    (err: unknown) => err instanceof Error && err.message === 'bad arg',
  );
});

test('CliCommandClient.execute forwards fiber AbortSignal over HttpCommandClient and disconnects server request', async () => {
  let reqArrived!: () => void;
  const arrivedPromise = new Promise<void>((resolve) => {
    reqArrived = resolve;
  });
  let reqDisconnected!: () => void;
  const disconnectedPromise = new Promise<void>((resolve) => {
    reqDisconnected = resolve;
  });
  let serverWroteResponse = false;

  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/command/tap') {
      req.resume();
      reqArrived();
      req.on('close', () => {
        if (!res.writableEnded) {
          reqDisconnected();
        }
      });
      // Intentionally hold response open until aborted
      const timer = setTimeout(() => {
        if (!res.destroyed) {
          serverWroteResponse = true;
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true, data: {} }));
        }
      }, 5_000);
      req.on('close', () => clearTimeout(timer));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;

  try {
    const httpClient = new HttpCommandClient({
      port,
      ensureDaemon: false,
    });
    const controller = new AbortController();

    const execPromise = runCliEffect(
      Effect.gen(function*() {
        const client = yield* CliCommandClient;
        return yield* client.execute('tap', { ref: '@e1' });
      }),
      {
        signal: controller.signal,
        layer: CliCommandClient.layerFromCommandClient(httpClient),
      },
    );

    await arrivedPromise;
    controller.abort(new Error('outer-abort'));

    await assert.rejects(execPromise);
    await disconnectedPromise;
    assert.equal(serverWroteResponse, false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('CliCommandClient.execute forwards fiber AbortSignal into InProcessCommandClient and disposes late connection with zero writes', async () => {
  let connectStarted!: () => void;
  const connectStartedPromise = new Promise<void>((resolve) => {
    connectStarted = resolve;
  });
  let resolveConnect!: () => void;
  const connectGate = new Promise<void>((resolve) => {
    resolveConnect = resolve;
  });
  let writeCount = 0;
  let disposeCount = 0;

  const transport: TargetTransport = {
    id: 'controllable-abort',
    async close() {},
    async listAvailableTargets() {
      return [{ deviceId: 'dev-1', port: 9100 }];
    },
    async connect<TInput = unknown, TOutput = unknown>() {
      connectStarted();
      await connectGate;
      const readable = new ReadableStream<TOutput>({
        start() {},
      });
      const writable = new WritableStream<TInput>({
        write() {
          writeCount += 1;
        },
      });
      return {
        readable,
        writable,
        async [Symbol.asyncDispose]() {
          disposeCount += 1;
        },
      };
    },
  };

  const inProcess = new InProcessCommandClient(new Connector([transport]));
  const controller = new AbortController();

  const execPromise = runCliEffect(
    Effect.gen(function*() {
      const client = yield* CliCommandClient;
      return yield* client.execute('list-sessions', {
        clientId: 'controllable-abort:dev-1:9100',
      });
    }),
    {
      signal: controller.signal,
      layer: CliCommandClient.layerFromCommandClient(inProcess),
    },
  );

  await connectStartedPromise;
  controller.abort(new Error('abort-during-connect'));

  await assert.rejects(execPromise);
  resolveConnect();
  // Allow any microtask disposal of the late connection to settle
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(writeCount, 0);
  assert.equal(disposeCount, 1);
});

test('CliCommandClient.stream is repeatable across multiple runs and cleans up on early cancellation', async () => {
  let generatorCalls = 0;
  let cleanupCount = 0;
  const client1 = createSampleClient('c1');

  const commandClient = {
    async execute() {
      throw new Error('unused');
    },
    stream(
      _command: string,
      _params: unknown,
      options?: { signal?: AbortSignal; },
    ) {
      generatorCalls += 1;
      async function* gen() {
        try {
          yield {
            ok: true as const,
            action: 'wait-for-client',
            data: {
              matched: false,
              attempts: 1,
              elapsedMs: 10,
              availableClients: [],
              clients: [],
            },
          };
          if (options?.signal?.aborted) return;
          yield {
            ok: true as const,
            action: 'wait-for-client',
            data: {
              matched: true,
              attempts: 2,
              elapsedMs: 20,
              availableClients: [client1],
              clients: [client1],
            },
          };
        } finally {
          cleanupCount += 1;
        }
      }
      return gen();
    },
  } as unknown as CommandClient;

  const layer = CliCommandClient.layerFromCommandClient(commandClient);

  // (a) Run the exact same Stream value twice consecutively
  const [run1, run2] = await runCliEffect(
    Effect.gen(function*() {
      const client = yield* CliCommandClient;
      const s = client.stream('wait-for-client', {});
      const first = yield* Stream.runCollect(s);
      const second = yield* Stream.runCollect(s);
      return [first, second] as const;
    }),
    { layer },
  );

  assert.equal(run1.length, 2);
  assert.equal(run2.length, 2);
  assert.equal(generatorCalls, 2);
  assert.equal(cleanupCount, 2);

  // (b) Early cancellation via Stream.runHead then full Stream.runCollect on the same Stream
  const [head, full] = await runCliEffect(
    Effect.gen(function*() {
      const client = yield* CliCommandClient;
      const s = client.stream('wait-for-client', {});
      const firstOnly = yield* Stream.runHead(s);
      const all = yield* Stream.runCollect(s);
      return [firstOnly, all] as const;
    }),
    { layer },
  );

  assert.equal(head._tag, 'Some');
  assert.equal(full.length, 2);
  assert.equal(generatorCalls, 4);
  assert.equal(cleanupCount, 4);
});

test('runCommand maps wrapped CliCommandError from runCliEffect to structured error code and metadata', async (t) => {
  const jsonLines: string[] = [];
  t.mock.method(
    console,
    'log',
    (line: unknown) => jsonLines.push(String(line)),
  );

  try {
    await runCommand(
      'cdp',
      { json: true },
      async () => {
        const fc = Effect.runSync(makeFrameConnection<never>());
        const output = CliOutput.makeCapture();
        const telemetry = CliTelemetry.makeCapture();
        await runCliEffect(
          cdpCommandEffect({
            clientId: 'c-timeout',
            sessionId: 1,
            method: 'Runtime.evaluate',
            timeout: '10 millis',
          }),
          {
            layer: Layer.mergeAll(
              output.layer,
              telemetry.layer,
              makeFakeEffectConnectorLayer(fc),
            ),
          },
        );
        return { ok: true, action: 'cdp', data: {} };
      },
      () => 'ok',
    );
  } finally {
    process.exitCode = undefined;
  }

  const parsed = JSON.parse(jsonLines[0] ?? 'null') as {
    ok: boolean;
    error?: {
      code?: string;
      recoverable?: boolean;
      retryable?: boolean;
      outcome?: string;
      nextActions?: string[];
    };
  };
  assert.equal(parsed.ok, false);
  assert.equal(parsed.error?.code, 'DEVTOOL_PROTOCOL_TIMEOUT');
  assert.equal(typeof parsed.error?.recoverable, 'boolean');
  assert.equal(typeof parsed.error?.retryable, 'boolean');
  assert.equal(parsed.error?.outcome, 'sent_unknown');
  assert.ok((parsed.error?.nextActions?.length ?? 0) > 0);
});

test('Commander cdp, app, and global-switch commands execute over non-empty controlled transports with exact wire envelopes', async (t) => {
  const sentEnvelopes: Array<Record<string, unknown>> = [];
  const printedLines: string[] = [];
  t.mock.method(
    console,
    'log',
    (line: unknown) => printedLines.push(String(line)),
  );

  const controlledTransport: Transport = {
    id: 'controlled-wire',
    async close() {},
    async listAvailableTargets() {
      return [{ deviceId: 'wire-dev', port: 9200 }];
    },
    async connect<TInput = unknown, TOutput = unknown>() {
      let enqueue!: (value: TOutput) => void;
      const readable = new ReadableStream<TOutput>({
        start(controller) {
          enqueue = (value) => controller.enqueue(value);
        },
      });
      const writable = new WritableStream<TInput>({
        write(chunk) {
          const msg = chunk as Record<string, unknown>;
          sentEnvelopes.push(msg);
          const event = msg['event'];
          const data = msg['data'] as Record<string, unknown> | undefined;

          if (event === 'Customized' && data?.['type'] === 'CDP') {
            const inner = data['data'] as {
              session_id: number;
              message: { id: number; method: string; };
            };
            enqueue({
              event: 'Customized',
              data: {
                type: 'CDP',
                data: {
                  session_id: inner.session_id,
                  message: {
                    id: inner.message.id,
                    result: { result: { value: 2 } },
                  },
                },
              },
            } as TOutput);
          } else if (event === 'Customized' && data?.['type'] === 'App') {
            const inner = data['data'] as {
              message: { id: number; method: string; };
            };
            enqueue({
              event: 'Customized',
              data: {
                type: 'App',
                data: {
                  session_id: -1,
                  message: {
                    id: inner.message.id,
                    result: {
                      code: 0,
                      message: '',
                      data: { appName: 'LynxExplorer' },
                    },
                  },
                },
              },
            } as TOutput);
          } else if (
            event === 'Customized'
            && data?.['type'] === 'SetGlobalSwitch'
          ) {
            enqueue({
              event: 'Customized',
              data: {
                type: 'SetGlobalSwitch',
                id: data['id'],
                data: {
                  client_id: -1,
                  session_id: -1,
                  message: 'true',
                },
              },
            } as TOutput);
          }
        },
      });
      return {
        readable,
        writable,
        async [Symbol.asyncDispose]() {},
      };
    },
  };

  const clientId = 'controlled-wire:wire-dev:9200';
  const context: CliContext = {
    transports: [controlledTransport],
  };

  const program = new Command();
  registerCdpCommand(program, context);
  registerAppCommand(program, context);
  registerGlobalSwitchCommand(program, context);

  // 1. cdp --thread main
  await program.parseAsync([
    'node',
    'agent-lynx',
    'cdp',
    '-c',
    clientId,
    '-s',
    '7',
    '-m',
    'Runtime.evaluate',
    '{"expression":"1+1"}',
    '--thread',
    'main',
  ]);

  const cdpEnvelope = sentEnvelopes.find(
    (e) =>
      e['event'] === 'Customized'
      && (e['data'] as Record<string, unknown> | undefined)?.['type'] === 'CDP',
  );
  assert.ok(cdpEnvelope);
  const cdpData = (cdpEnvelope['data'] as {
    data: {
      session_id: number;
      message: {
        method: string;
        params: Record<string, unknown>;
        sessionId?: string;
      };
    };
  }).data;
  assert.equal(cdpData.session_id, 7);
  assert.equal(cdpData.message.method, 'Runtime.evaluate');
  assert.deepEqual(cdpData.message.params, { expression: '1+1' });
  assert.equal(cdpData.message.sessionId, 'Main');
  assert.deepEqual(JSON.parse(printedLines[0]!), { result: { value: 2 } });

  // 2. app -m App.info
  await program.parseAsync([
    'node',
    'agent-lynx',
    'app',
    '-c',
    clientId,
    '-m',
    'App.info',
  ]);

  const appEnvelope = sentEnvelopes.find(
    (e) =>
      e['event'] === 'Customized'
      && (e['data'] as Record<string, unknown> | undefined)?.['type'] === 'App',
  );
  assert.ok(appEnvelope);
  const appData = (appEnvelope['data'] as {
    data: { message: { method: string; params: Record<string, unknown>; }; };
  }).data;
  assert.equal(appData.message.method, 'App.info');
  assert.deepEqual(appData.message.params, {});
  assert.deepEqual(JSON.parse(printedLines[1]!), {
    code: 0,
    message: '',
    data: { appName: 'LynxExplorer' },
  });

  // 3. global-switch set --key enable_devtool --status on
  await program.parseAsync([
    'node',
    'agent-lynx',
    'global-switch',
    'set',
    '-c',
    clientId,
    '--key',
    'enable_devtool',
    '--status',
    'on',
  ]);

  const gsEnvelope = sentEnvelopes.find(
    (e) =>
      e['event'] === 'Customized'
      && (e['data'] as Record<string, unknown> | undefined)?.['type']
        === 'SetGlobalSwitch',
  );
  assert.ok(gsEnvelope);
  const gsMsg = (gsEnvelope['data'] as {
    data: { message: { global_key: string; global_value: boolean; }; };
  }).data.message;
  assert.equal(gsMsg.global_key, 'enable_devtool');
  assert.equal(gsMsg.global_value, true);
  assert.deepEqual(JSON.parse(printedLines[2]!), {
    key: 'enable_devtool',
    value: true,
  });
});

test('runCommand preserves outer Error message and does not leak raw plain-object cause', async (t) => {
  const jsonLines: string[] = [];
  t.mock.method(
    console,
    'log',
    (line: unknown) => jsonLines.push(String(line)),
  );

  try {
    await runCommand(
      'tap',
      { json: true },
      async () => {
        throw new Error('Could not tap the selected element', {
          cause: new Error('socket closed'),
        });
      },
      () => 'ok',
    );
    await runCommand(
      'tap',
      { json: true },
      async () => {
        throw new Error('Could not tap the selected element', {
          cause: { internalSocketHandle: { fd: 99 } },
        });
      },
      () => 'ok',
    );
  } finally {
    process.exitCode = undefined;
  }

  const first = JSON.parse(jsonLines[0] ?? 'null') as {
    ok: boolean;
    error?: { message?: string; cause?: unknown; };
  };
  assert.equal(first.ok, false);
  assert.equal(first.error?.message, 'Could not tap the selected element');
  assert.equal(first.error?.cause, 'socket closed');

  const secondRaw = jsonLines[1] ?? '';
  assert.equal(secondRaw.includes('internalSocketHandle'), false);
  const second = JSON.parse(secondRaw) as {
    ok: boolean;
    error?: { message?: string; cause?: unknown; };
  };
  assert.equal(second.ok, false);
  assert.equal(second.error?.message, 'Could not tap the selected element');
  assert.equal(second.error?.cause, undefined);
});

test('runCommand handles cyclic Error.cause without throwing RangeError', async (t) => {
  const jsonLines: string[] = [];
  t.mock.method(
    console,
    'log',
    (line: unknown) => jsonLines.push(String(line)),
  );

  try {
    await runCommand(
      'tap',
      { json: true },
      async () => {
        const e = new Error('boom');
        e.cause = e;
        throw e;
      },
      () => 'ok',
    );
  } finally {
    process.exitCode = undefined;
  }

  const parsed = JSON.parse(jsonLines[0] ?? 'null') as {
    ok: boolean;
    error?: { message?: string; cause?: unknown; };
  };
  assert.equal(parsed.ok, false);
  assert.equal(parsed.error?.message, 'boom');
  assert.equal(parsed.error?.cause, undefined);
});

test('fromCommandFailure -> runCliEffect -> runCommand preserves custom CommandFailure fields including empty nextActions', async (t) => {
  const jsonLines: string[] = [];
  t.mock.method(
    console,
    'log',
    (line: unknown) => jsonLines.push(String(line)),
  );

  try {
    await runCommand(
      'tap',
      { json: true },
      async () => {
        const customFailure = fail('tap', 'Custom tap failure', {
          reason: 'custom',
          recoverable: false,
          nextActions: ['Use the device UI'],
        });
        await runCliEffect(
          Effect.fail(fromCommandFailure('tap', customFailure)),
        );
        return { ok: true, action: 'tap', data: {} };
      },
      () => 'ok',
    );

    await runCommand(
      'tap',
      { json: true },
      async () => {
        const emptyNextActionsFailure = fail('tap', 'No next actions', {
          reason: 'custom',
          recoverable: false,
          nextActions: [],
        });
        await runCliEffect(
          Effect.fail(fromCommandFailure('tap', emptyNextActionsFailure)),
        );
        return { ok: true, action: 'tap', data: {} };
      },
      () => 'ok',
    );
  } finally {
    process.exitCode = undefined;
  }

  const first = JSON.parse(jsonLines[0] ?? 'null') as {
    ok: boolean;
    error?: {
      message?: string;
      reason?: string;
      recoverable?: boolean;
      nextActions?: string[];
    };
  };
  assert.equal(first.ok, false);
  assert.equal(first.error?.message, 'Custom tap failure');
  assert.equal(first.error?.reason, 'custom');
  assert.equal(first.error?.recoverable, false);
  assert.deepEqual(first.error?.nextActions, ['Use the device UI']);

  const second = JSON.parse(jsonLines[1] ?? 'null') as {
    ok: boolean;
    error?: {
      message?: string;
      reason?: string;
      recoverable?: boolean;
      nextActions?: string[];
    };
  };
  assert.equal(second.ok, false);
  assert.equal(second.error?.message, 'No next actions');
  assert.equal(second.error?.reason, 'custom');
  assert.equal(second.error?.recoverable, false);
  assert.deepEqual(second.error?.nextActions, []);
});
