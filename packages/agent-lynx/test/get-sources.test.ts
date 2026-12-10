// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { ClientId, Connector } from '@lynx-js/devtool-connector';
import { Command } from 'commander';
import assert from 'node:assert/strict';
import { syncBuiltinESMExports } from 'node:module';
import { ReadableStream, WritableStream } from 'node:stream/web';
import { test, type TestContext } from 'node:test';
import { registerGetSourcesCommand } from '../src/commands/get-sources.ts';

const scripts = [
  { scriptId: '1', url: 'app-service.js' },
  { scriptId: '2', url: 'file://fixture/backgroundbundle.js' },
];
const parsed = (index: number) => ({
  method: 'Debugger.scriptParsed',
  params: {
    ...scripts[index],
    startLine: 0,
    endLine: 42,
    hash: `hash-${index}`,
    sourceMapURL: 'data:application/json;base64,e30=',
  },
});
async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

function fixture(t: TestContext, args: string[] = []) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.timers.reset();
    syncBuiltinESMExports();
  });
  let controller!: ReadableStreamDefaultController<unknown>;
  let disposed = 0;
  const requests: Array<{ id?: number; method: string; }> = [];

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
          write(chunk) {
            const raw = chunk as {
              data?: {
                data?: {
                  message?: { id?: number; method: string; } | string;
                };
              };
            };
            const msg = raw.data?.data?.message;
            if (!msg) return;
            const parsedMsg = typeof msg === 'string'
              ? (JSON.parse(msg) as { id?: number; method: string; })
              : msg;
            requests.push(parsedMsg);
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

  const output: string[] = [];
  t.mock.method(console, 'log', (line: string) => output.push(line));
  const program = new Command().exitOverride();
  program.configureOutput({ writeErr() {} });
  let settled = false;
  registerGetSourcesCommand(program, { transports: [transport as never] });
  const done = program.parseAsync([
    'node',
    'test',
    'get-sources',
    '--client',
    ClientId.serialize('android', 'device', 8901),
    '--session',
    '7',
    ...args,
  ]);
  // Keep the original rejection available to assertions without a late unhandled rejection.
  void done.finally(() => {
    settled = true;
  }).catch(() => {});
  return {
    done,
    settled: () => settled,
    output,
    send: (value: unknown) =>
      controller.enqueue({
        event: 'Customized',
        data: {
          type: 'CDP',
          data: {
            session_id: 7,
            message: JSON.stringify(value),
          },
        },
      }),
    close: () => controller.close(),
    requests: () => requests,
    checkCleanup() {
      assert.equal(disposed, 1);
      assert.ok(Connector);
    },
  };
}

test('default collection completes only on its matching successful ack after scripts', async t => {
  const f = fixture(t);
  await flush();
  const requests = f.requests();
  assert.equal(requests.length, 3);
  assert.deepEqual(
    requests.map(r => r.method),
    ['Debugger.disable', 'Debugger.enable', 'Debugger.enable'],
  );
  const id = requests[2]?.id;
  assert.equal(typeof id, 'number');
  f.send(parsed(0));
  f.send({ id: Number(id) + 1, result: {} });
  await flush();
  assert.deepEqual(f.output, []);
  f.send(parsed(1));
  f.send({ id, result: {} });
  await f.done;
  assert.deepEqual(JSON.parse(f.output[0]!), scripts);
  assert.equal(Date.now(), 1000);
  f.checkCleanup();
});

test('waits past idleMs when Debugger.enable has not responded yet', async t => {
  const f = fixture(t);
  await flush();
  const id = f.requests()[2]?.id;
  t.mock.timers.tick(2500);
  await flush();
  assert.deepEqual(f.output, []);
  f.send(parsed(0));
  f.send({ id, result: {} });
  await f.done;
  assert.deepEqual(JSON.parse(f.output[0]!), [scripts[0]]);
  f.checkCleanup();
});

test('Debugger.disable response does not satisfy the enable barrier', async t => {
  const f = fixture(t);
  await flush();
  const disableId = f.requests()[0]?.id;
  const id = f.requests()[2]?.id;
  assert.equal(typeof disableId, 'number');
  assert.equal(typeof id, 'number');

  f.send({ id: disableId, result: {} });
  await flush();
  t.mock.timers.tick(2000);
  await flush();
  assert.equal(f.settled(), false);

  t.mock.timers.tick(1000);
  f.send(parsed(0));
  f.send({ id, result: {} });
  await f.done;
  assert.deepEqual(JSON.parse(f.output[0]!), [scripts[0]]);
  f.checkCleanup();
});

test('scriptParsed events do not satisfy the enable barrier', async t => {
  const f = fixture(t);
  await flush();
  const id = f.requests()[2]?.id;
  assert.equal(typeof id, 'number');

  f.send(parsed(0));
  await flush();
  t.mock.timers.tick(2000);
  await flush();
  assert.equal(f.settled(), false);

  f.send(parsed(1));
  f.send({ id, result: {} });
  await f.done;
  assert.deepEqual(JSON.parse(f.output[0]!), scripts);
  f.checkCleanup();
});

for (const kind of ['early', 'error', 'missing-result', 'missing', 'empty']) {
  const fallback = kind === 'missing' ? 'hard deadline' : 'idle timeout';
  test(`barrier ${kind} falls back to the ${fallback}`, async t => {
    const f = fixture(t);
    await flush();
    const id = f.requests()[2]?.id;
    if (kind === 'early') f.send({ id, result: {} });
    if (kind !== 'empty') f.send(parsed(0));
    if (kind === 'error') {
      f.send({ id, result: {}, error: { message: 'unsupported' } });
    }
    if (kind === 'missing-result') f.send({ id });
    if (kind === 'empty') f.send({ id, result: {} });
    await flush();
    assert.deepEqual(f.output, []);
    t.mock.timers.tick(kind === 'missing' ? 15_000 : 2000);
    await f.done;
    assert.deepEqual(
      JSON.parse(f.output[0]!),
      kind === 'empty' ? [] : [scripts[0]],
    );
    f.checkCleanup();
  });
}

test('unrelated traffic cannot extend the 15-second hard deadline', async t => {
  const f = fixture(t);
  await flush();
  f.send(parsed(0));
  await flush();
  for (let i = 0; i < 15; i++) {
    t.mock.timers.tick(1000);
    if (i < 14) f.send({ method: 'Runtime.consoleAPICalled', params: {} });
    await flush();
  }
  await f.done;
  assert.deepEqual(JSON.parse(f.output[0]!), [scripts[0]]);
  f.checkCleanup();
});

test('natural completion preserves script order and duplicates', async t => {
  const f = fixture(t);
  await flush();
  f.send(parsed(1));
  f.send(parsed(0));
  f.send(parsed(1));
  f.close();
  await f.done;
  assert.deepEqual(JSON.parse(f.output[0]!), [
    scripts[1],
    scripts[0],
    scripts[1],
  ]);
  f.checkCleanup();
});

test('completion mode option is removed', async t => {
  const f = fixture(t, ['--completion-mode', 'barrier']);
  await assert.rejects(f.done, { code: 'commander.unknownOption' });
  assert.deepEqual(f.requests(), []);
});
