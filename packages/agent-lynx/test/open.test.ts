// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  Connector,
  type ListSessionResponse,
  type Session,
} from '@lynx-js/devtool-connector';
import {
  type CommandClient,
  type CommandResult,
  fail,
  HttpCommandClient,
  ok,
  type OpenData,
} from '@lynx-js/devtool-connector/_internal/command';
import assert from 'node:assert/strict';
import test from 'node:test';
import { runOpenCommand } from '../src/commands/open.ts';
import { createProgram } from '../src/devtool.ts';
import { MonitorCode } from '../src/telemetry.ts';

interface MonitorEvent {
  code: number;
  data: Record<string, unknown>;
}

function createSession(
  sessionId = 7,
  url = 'lynx://example/page',
): Session {
  return {
    session_id: sessionId,
    type: 'lynx',
    url,
  };
}

function createResponse(
  sessions: Session[] = [createSession()],
): ListSessionResponse {
  return {
    event: 'Customized',
    data: {
      type: 'SessionList',
      data: sessions,
    },
  };
}

function createCommandClient(
  result: CommandResult<OpenData>,
  calls: Array<{ action: string; params: unknown; options: unknown; }> = [],
): CommandClient {
  const client = {
    async execute(
      ...[action, params, options]: Parameters<CommandClient['execute']>
    ) {
      calls.push({ action, params, options });
      return result as never;
    },
    async *stream() {
      yield await Promise.reject<never>(new Error('open must not use SSE'));
    },
  } satisfies CommandClient;

  return client;
}

test('open preserves raw SessionList output and optional telemetry', async () => {
  const url = 'lynx://example/page';
  const response = createResponse();
  const calls: Array<{ action: string; params: unknown; options: unknown; }> =
    [];
  const monitorEvents: MonitorEvent[] = [];
  const lines: string[] = [];

  await runOpenCommand(
    createCommandClient(
      ok('open', { clientId: 'device:8901', response }),
      calls,
    ),
    url,
    undefined,
    {
      logMonitor(code, data) {
        monitorEvents.push({ code, data: { ...data } });
      },
      print(line) {
        lines.push(line);
      },
    },
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.action, 'open');
  assert.deepEqual(calls[0]?.params, { url });
  assert.equal(
    (calls[0]?.options as { timeoutMs?: unknown; } | undefined)?.timeoutMs,
    undefined,
  );
  assert.ok(
    (calls[0]?.options as { signal?: unknown; } | undefined)?.signal
      instanceof AbortSignal,
  );
  assert.deepEqual(lines.map(line => JSON.parse(line) as unknown), [response]);
  assert.deepEqual(monitorEvents, [
    { code: MonitorCode.COMMAND_OPEN, data: {} },
    { code: MonitorCode.COMMAND_OPEN_SUCCESS, data: { d1: url } },
  ]);
});

test('open preserves ActionCore failures without success telemetry or stdout', async () => {
  const monitorEvents: MonitorEvent[] = [];

  await assert.rejects(
    () =>
      runOpenCommand(
        createCommandClient(
          fail('open', 'Unable to open page', { reason: 'open-failed' }),
        ),
        'lynx://example/page',
        undefined,
        {
          logMonitor(code, data) {
            monitorEvents.push({ code, data: { ...data } });
          },
          print() {
            assert.fail('a failed open command must not print a response');
          },
        },
      ),
    { message: 'Unable to open page' },
  );

  assert.deepEqual(monitorEvents, [{
    code: MonitorCode.COMMAND_OPEN,
    data: {},
  }]);
});

test('open preserves explicit targets and raw output without selecting a transport timeout in the CLI', async () => {
  const response = createResponse([
    createSession(9, 'lynx://desktop/page'),
  ]);
  const calls: Array<{ action: string; params: unknown; options: unknown; }> =
    [];
  const lines: string[] = [];

  await runOpenCommand(
    createCommandClient(
      ok('open', { clientId: 'desktop:1', response }),
      calls,
    ),
    'lynx://desktop/page',
    'desktop:1',
    {
      logMonitor() {},
      print(line) {
        lines.push(line);
      },
    },
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.action, 'open');
  assert.deepEqual(calls[0]?.params, {
    url: 'lynx://desktop/page',
    clientId: 'desktop:1',
  });
  assert.equal(
    (calls[0]?.options as { timeoutMs?: unknown; } | undefined)?.timeoutMs,
    undefined,
  );
  assert.ok(
    (calls[0]?.options as { signal?: unknown; } | undefined)?.signal
      instanceof AbortSignal,
  );
  assert.deepEqual(JSON.parse(lines[0] ?? '{}'), response);
});

test('default open uses daemon HTTP and never invokes Connector directly', async (t) => {
  const url = 'lynx://example/page';
  const response = createResponse();
  const lines: string[] = [];
  let connectorCalls = 0;
  let httpCalls = 0;
  t.mock.method(console, 'log', (line: unknown) => lines.push(String(line)));
  t.mock.method(
    HttpCommandClient.prototype,
    'execute',
    async function(
      ...[action, params, options]: Parameters<CommandClient['execute']>
    ) {
      httpCalls += 1;
      assert.equal(action, 'open');
      assert.deepEqual(params, { url, clientId: 'device:8901' });
      assert.equal(options?.timeoutMs, undefined);
      assert.ok(options?.signal instanceof AbortSignal);
      return ok('open', { clientId: 'device:8901', response }) as never;
    },
  );
  t.mock.method(Connector.prototype, 'openPage', async () => {
    connectorCalls += 1;
    return response;
  });

  await createProgram({ env: {} }).parseAsync([
    'node',
    'agent-lynx',
    'open',
    url,
    '--client',
    'device:8901',
  ]);

  assert.equal(httpCalls, 1);
  assert.equal(connectorCalls, 0);
  assert.deepEqual(JSON.parse(lines.at(-1) ?? '{}'), response);
});

test('--no-daemon open invokes ActionCore in-process and never uses HTTP', async (t) => {
  const url = 'lynx://example/page';
  const response = createResponse();
  const lines: string[] = [];
  let openCalls = 0;
  let httpCalls = 0;
  t.mock.method(console, 'log', (line: unknown) => lines.push(String(line)));
  t.mock.method(HttpCommandClient.prototype, 'execute', async () => {
    httpCalls += 1;
    return ok('open', { clientId: 'device:8901', response }) as never;
  });
  t.mock.method(
    Connector.prototype,
    'openPage',
    async (clientId: string, openedUrl: string) => {
      openCalls += 1;
      assert.deepEqual(
        { clientId, openedUrl },
        { clientId: 'device:8901', openedUrl: url },
      );
      return response;
    },
  );

  await createProgram({ env: {} }).parseAsync([
    'node',
    'agent-lynx',
    '--no-daemon',
    'open',
    url,
    '--client',
    'device:8901',
  ]);

  assert.equal(openCalls, 1);
  assert.equal(httpCalls, 0);
  assert.deepEqual(JSON.parse(lines.at(-1) ?? '{}'), response);
});

test('open encodes Simulator rendering options in the OpenCard URL', async (t) => {
  const target = 'file:///tmp/simulator%20fixture/template.js';
  const clientId = 'simulator:localhost:8901';
  const response = createResponse();
  t.mock.method(console, 'log', () => {});
  const execute = t.mock.method(
    HttpCommandClient.prototype,
    'execute',
    async function(
      ...[action, params]: Parameters<CommandClient['execute']>
    ) {
      assert.equal(action, 'open');
      assert.ok(params && 'url' in params && typeof params.url === 'string');
      const url = new URL(params.url);
      assert.deepEqual(params, { url: url.href, clientId });
      assert.equal(url.protocol, 'lynx-simulator:');
      assert.equal(url.hostname, 'open');
      assert.deepEqual(Object.fromEntries(url.searchParams), {
        url: target,
        windowless: 'true',
        dpr: '2.625',
        'background-color': '#123456',
      });
      return ok('open', { clientId, response }) as never;
    },
  );

  await createProgram({ env: {} }).parseAsync(
    [
      'open',
      target,
      '--client',
      clientId,
      '--simulator-windowless',
      '--simulator-dpr',
      '2.625',
      '--simulator-window-background-color',
      '#123456',
    ],
    { from: 'user' },
  );

  assert.equal(execute.mock.callCount(), 1);
});

test('open rejects invalid Simulator device pixel ratios', async () => {
  for (const factor of ['0', '-1', 'Infinity', 'NaN', '']) {
    const program = createProgram({ env: {} });
    const open = program.commands.find((command) => command.name() === 'open');
    assert.ok(open);
    open.exitOverride().configureOutput({ writeErr: () => {} });
    await assert.rejects(
      program.parseAsync(
        ['open', 'file:///tmp/template.js', '--simulator-dpr', factor],
        { from: 'user' },
      ),
      {
        code: 'commander.invalidArgument',
        message: /Expected a positive finite number/,
      },
    );
  }
});
