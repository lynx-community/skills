// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { ClientId, Connector } from '@lynx-js/devtool-connector';
import { Command } from 'commander';
import assert from 'node:assert/strict';
import { ReadableStream, WritableStream } from 'node:stream/web';
import { test, type TestContext } from 'node:test';
import { registerGetConsoleCommand } from '../src/commands/get-console.ts';
import { createProgram, type CreateProgramOptions } from '../src/devtool.ts';
import { MonitorCode, withTelemetry } from '../src/telemetry.ts';

function consoleEvent(params: Record<string, unknown>) {
  return { method: 'Runtime.consoleAPICalled', params };
}

async function captureConsole(
  t: TestContext,
  messages: unknown[],
  options: string[] = [],
  rootOptions?: CreateProgramOptions,
  globalOptions: string[] = [],
) {
  let disposed = 0;
  let emitted = false;
  let controller!: ReadableStreamDefaultController<unknown>;
  const transport = {
    id: 'android',
    async close() {},
    async listDevices() {
      return [{ id: 'device', os: 'Android' as const }];
    },
    async listAvailableApps() {
      return [];
    },
    async openApp() {},
    async connect() {
      return {
        readable: new ReadableStream({
          start(c) {
            controller = c;
          },
        }),
        writable: new WritableStream({
          write() {
            if (emitted) return;
            emitted = true;
            queueMicrotask(() => {
              for (const msg of messages) {
                controller.enqueue({
                  event: 'Customized',
                  data: {
                    type: 'CDP',
                    data: {
                      session_id: 7,
                      message: JSON.stringify(msg),
                    },
                  },
                });
              }
              controller.close();
            });
          },
        }),
        async [Symbol.asyncDispose]() {
          disposed++;
          try {
            controller.close();
          } catch {
            // Already closed.
          }
        },
      };
    },
  };

  const originalOpenCDPSession = Connector.prototype.openCDPSession;
  t.mock.method(Connector.prototype, 'openCDPSession', function(
    this: Connector,
    _clientId: string,
    sessionId: number,
    opts?: { signal?: AbortSignal; },
  ) {
    return originalOpenCDPSession.call(
      new Connector([transport as never]),
      ClientId.serialize('android', 'device', 8901),
      sessionId,
      opts,
    );
  });

  const output: string[] = [];
  t.mock.method(console, 'log', (line: string) => output.push(line));
  const program = rootOptions
    ? createProgram(rootOptions).exitOverride()
    : new Command().exitOverride();
  if (!rootOptions) registerGetConsoleCommand(program, { transports: [] });
  await program.parseAsync([
    'node',
    'test',
    ...globalOptions,
    'get-console',
    '--client',
    'device:8901',
    '--session',
    '7',
    ...options,
  ]);
  assert.equal(disposed, 1, 'the console session should be disposed');
  return output.join('\n');
}

for (const watch of [false, true]) {
  const mode = watch ? 'watch' : 'one-shot';
  const options = watch ? ['--watch'] : [];

  test(`get-console ${mode} prints cached event timestamps for both threads and preserves error details`, async (t) => {
    const output = await captureConsole(
      t,
      [
        consoleEvent({
          type: 'log',
          timestamp: 1_700_000_000_123,
          args: [
            { type: 'string', value: 'hello' },
            {
              type: 'object',
              objectId: 'obj-1',
              description: 'Map(1)',
            },
          ],
          stackTrace: {
            callFrames: [{
              url: 'background.js',
              lineNumber: 10,
              columnNumber: 2,
            }],
          },
        }),
        consoleEvent({
          type: 'error',
          timestamp: 1_700_000_000_456,
          consoleTag: 'Lepus',
          args: [{ type: 'string', value: 'boom' }],
          stackTrace: {
            callFrames: [{
              url: 'main-thread.js',
              lineNumber: 3,
              columnNumber: 4,
            }],
          },
        }),
      ],
      options,
    );
    assert.equal(
      output,
      [
        '[22:13:20.123Z] [log/background] hello <Map(1) (objectId:obj-1)>',
        '[22:13:20.456Z] [error/main-thread] boom',
        '    at main-thread.js:3:4',
      ].join('\n'),
    );
  });

  test(`get-console ${mode} tolerates missing and invalid timestamps`, async (t) => {
    const timestamps = [
      undefined,
      null,
      '1700000000123',
      Number.NaN,
      Infinity,
      8.64e15 + 1,
    ];
    const output = await captureConsole(
      t,
      timestamps.map((timestamp, index) =>
        consoleEvent({
          type: 'log',
          timestamp,
          args: [{ type: 'string', value: `message-${index}` }],
        })
      ),
      options,
    );
    assert.equal(
      output,
      timestamps.map((_, index) => `[log/background] message-${index}`).join(
        '\n',
      ),
    );
  });

  test(`get-console ${mode} retains the selected event timestamp after level, offset and limit filters`, async (t) => {
    const output = await captureConsole(
      t,
      [
        { method: 'Debugger.scriptParsed', params: {} },
        ...['log', 'warning', 'warning', 'warning'].map((type, index) =>
          consoleEvent({
            type,
            timestamp: 1_700_000_000_123 + index,
            args: [{ type: 'string', value: `message-${index}` }],
            stackTrace: {
              callFrames: [{
                url: 'background.js',
                lineNumber: 1,
                columnNumber: 0,
              }],
            },
          })
        ),
      ],
      [...options, '--level', 'warning', '--offset', '1', '--limit', '1'],
    );
    assert.equal(output, '[22:13:20.125Z] [warning/background] message-2');
  });

  test(`get-console ${mode} emits JSON console payloads with --json`, async (t) => {
    const first = {
      type: 'log',
      timestamp: 1_700_000_000_123,
      args: [{ type: 'string', value: 'first' }],
      stackTrace: {
        callFrames: [{ url: 'background.js', lineNumber: 1, columnNumber: 2 }],
      },
    };
    const second = {
      type: 'error',
      timestamp: 1_700_000_000_456,
      consoleTag: 'Lepus',
      args: [{ type: 'string', value: 'second' }],
    };
    const output = await captureConsole(
      t,
      [consoleEvent(first), consoleEvent(second)],
      [...options, '--json'],
    );
    if (watch) {
      assert.deepEqual(
        output.split('\n').map((line) => JSON.parse(line)),
        [first, second],
      );
    } else {
      assert.deepEqual(JSON.parse(output), [first, second]);
    }
  });

  test(`get-console ${mode} JSON retains level, offset and limit filters without removing stack traces`, async (t) => {
    const params = ['log', 'warning', 'warning', 'warning'].map((
      type,
      index,
    ) => ({
      type,
      timestamp: 1_700_000_000_123 + index,
      args: [{ type: 'string', value: `message-${index}` }],
      stackTrace: {
        callFrames: [{ url: 'background.js', lineNumber: 1, columnNumber: 0 }],
      },
    }));
    const output = await captureConsole(t, [
      { method: 'Debugger.scriptParsed', params: {} },
      ...params.map(consoleEvent),
    ], [
      ...options,
      '--json',
      '--level',
      'warning',
      '--offset',
      '1',
      '--limit',
      '1',
    ]);
    assert.deepEqual(JSON.parse(output), watch ? params[2] : [params[2]]);
  });

  test(`get-console ${mode} JSON handles an empty console`, async (t) => {
    const output = await captureConsole(t, [], [...options, '--json']);
    assert.equal(output, watch ? '' : '[]');
  });

  if (!watch) {
    test('get-console one-shot waits past idleMs until Runtime.enable is acknowledged', async (t) => {
      let disposed = 0;
      const methods: string[] = [];
      let controller!: ReadableStreamDefaultController<unknown>;
      const transport = {
        id: 'android',
        async close() {},
        async listDevices() {
          return [{ id: 'device', os: 'Android' as const }];
        },
        async listAvailableApps() {
          return [];
        },
        async openApp() {},
        async connect() {
          return {
            readable: new ReadableStream({
              start(c) {
                controller = c;
              },
            }),
            writable: new WritableStream({
              async write(chunk) {
                const raw = chunk as {
                  data?: {
                    data?: {
                      message?: { id?: number; method: string; } | string;
                    };
                  };
                };
                const msg = raw.data?.data?.message;
                if (!msg) return;
                const parsed = typeof msg === 'string'
                  ? (JSON.parse(msg) as { id?: number; method: string; })
                  : msg;
                methods.push(parsed.method);
                if (parsed.method === 'Page.enable') {
                  controller.enqueue({
                    event: 'Customized',
                    data: {
                      type: 'CDP',
                      data: {
                        session_id: 7,
                        message: JSON.stringify({ id: parsed.id, result: {} }),
                      },
                    },
                  });
                } else if (parsed.method === 'Runtime.enable') {
                  void (async () => {
                    await new Promise((resolve) => setTimeout(resolve, 650));
                    controller.enqueue({
                      event: 'Customized',
                      data: {
                        type: 'CDP',
                        data: {
                          session_id: 7,
                          message: JSON.stringify(
                            consoleEvent({
                              type: 'log',
                              timestamp: 1_700_000_000_123,
                              args: [{
                                type: 'string',
                                value: 'delayed cached log',
                              }],
                            }),
                          ),
                        },
                      },
                    });
                    controller.enqueue({
                      event: 'Customized',
                      data: {
                        type: 'CDP',
                        data: {
                          session_id: 7,
                          message: JSON.stringify({
                            id: parsed.id,
                            result: {},
                          }),
                        },
                      },
                    });
                    controller.close();
                  })();
                }
              },
            }),
            async [Symbol.asyncDispose]() {
              disposed++;
            },
          };
        },
      };

      const output: string[] = [];
      t.mock.method(console, 'log', (line: string) => output.push(line));
      const program = new Command().exitOverride();
      registerGetConsoleCommand(program, { transports: [transport as never] });
      await program.parseAsync([
        'node',
        'test',
        'get-console',
        '--client',
        ClientId.serialize('android', 'device', 8901),
        '--session',
        '7',
        '--thread',
        'background',
      ]);
      assert.equal(
        methods.includes('Debugger.enable'),
        false,
        'get-console must not send Debugger.enable or trigger full scriptParsed bursts',
      );
      assert.equal(disposed, 1);
      assert.equal(
        output.join('\n'),
        '[22:13:20.123Z] [log/background] delayed cached log',
      );
    });
  }
}

for (
  const { name, options, threads } of [
    { name: 'default threads', options: [], threads: ['background', 'main'] },
    {
      name: 'selected thread',
      options: ['--thread', 'main'],
      threads: ['main'],
    },
  ]
) {
  test(`get-console reports ${name} as a scalar telemetry field`, async (t) => {
    const events: Array<{ code: number; data: Record<string, unknown>; }> = [];
    await withTelemetry((code, data) => {
      events.push({ code, data });
    }, () => captureConsole(t, [], options));

    assert.deepEqual(events.map(event => event.code), [
      MonitorCode.COMMAND_GET_CONSOLE,
      MonitorCode.COMMAND_GET_CONSOLE_SUCCESS,
    ]);
    assert.equal(typeof events[0]?.data['d3'], 'string');
    assert.deepEqual(JSON.parse(events[0]?.data['d3'] as string), threads);
    assert.ok(
      Object.values(events[0]?.data ?? {}).every(value =>
        value === undefined
        || ['string', 'number', 'boolean'].includes(typeof value)
      ),
      'call telemetry fields must be scalars',
    );
  });
}

for (
  const { name, rootOptions, globalOptions } of [
    {
      name: 'root --json',
      rootOptions: { env: {} },
      globalOptions: ['--json'],
    },
    {
      name: 'host JSON preference',
      rootOptions: { env: { AGENT_LYNX_FORCE_JSON: '1' } },
      globalOptions: [],
    },
    { name: 'root CLI --json', rootOptions: { env: {} }, globalOptions: [] },
  ]
) {
  test(`get-console honors ${name}`, async (t) => {
    const params = {
      type: 'log',
      timestamp: 1_700_000_000_123,
      args: [{ type: 'string', value: 'raw event' }],
    };
    const output = await captureConsole(
      t,
      [consoleEvent(params)],
      name === 'root CLI --json' ? ['--json'] : [],
      rootOptions,
      globalOptions,
    );
    assert.deepEqual(JSON.parse(output), [params]);
  });
}
