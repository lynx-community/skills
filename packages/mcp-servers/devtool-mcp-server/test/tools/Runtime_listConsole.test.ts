// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  type CDPSessionMessage,
  ClientId,
  Connector,
} from '@lynx-js/devtool-connector';
import assert from 'node:assert/strict';
import { ReadableStream, WritableStream } from 'node:stream/web';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { ListConsole } from '../../src/tools/Runtime/ListConsole.ts';
import { createToolContext } from '../utils/testTool.ts';

interface Request {
  id: number;
  method: string;
  sessionId?: string | undefined;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 30; i++) await Promise.resolve();
}

async function startConsole(options: {
  offset?: number;
  limit?: number;
  includeStackTraces?: boolean;
  level?: Array<'log' | 'info' | 'warning' | 'error'>;
  thread?: Array<'background' | 'main'>;
} = {}) {
  const ready = Promise.withResolvers<void>();
  const requests: Request[] = [];
  let controller!: ReadableStreamDefaultController<unknown>;
  let disposed = 0;
  let settled = false;

  const transport = {
    id: 'android',
    async close() {},
    async listDevices() {
      return [{ id: 'test-device', os: 'Android' as const }];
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
                  message?:
                    | { id: number; method: string; sessionId?: string; }
                    | string;
                };
              };
            };
            const msg = raw.data?.data?.message;
            if (!msg) return;
            const parsed = typeof msg === 'string'
              ? (JSON.parse(msg) as Request)
              : msg;
            requests.push(parsed);
            if (requests.length >= 1) queueMicrotask(() => ready.resolve());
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

  const connector = new Connector([transport as never]);
  const { call } = createToolContext(
    ListConsole,
    connector as never,
    ClientId.serialize('android', 'test-device', 8901),
    1,
  );
  const result = call(options).finally(() => {
    settled = true;
  });
  await ready.promise;
  await flush();
  return {
    requests,
    result,
    emit(message: CDPSessionMessage) {
      controller.enqueue({
        event: 'Customized',
        data: {
          type: 'CDP',
          data: {
            session_id: 1,
            message: JSON.stringify(message),
          },
        },
      });
    },
    close() {
      controller.close();
    },
    error(reason: Error) {
      controller.error(reason);
    },
    status: () => ({ disposed, settled }),
  };
}

function consoleMessage(text: string): CDPSessionMessage {
  return {
    method: 'Runtime.consoleAPICalled',
    params: { type: 'log', args: [{ value: text }] },
  };
}

test('ListConsole prints cached event timestamps for both threads and preserves error details', async () => {
  const console = await startConsole();
  console.emit({
    method: 'Runtime.consoleAPICalled',
    params: {
      type: 'log',
      timestamp: 1_700_000_000_123,
      args: [
        { value: 'hello' },
        { objectId: 'obj-1', description: 'Map(1)' },
      ],
      stackTrace: {
        callFrames: [{ url: 'background.js', lineNumber: 10, columnNumber: 2 }],
      },
    },
  });
  console.emit({
    method: 'Runtime.consoleAPICalled',
    params: {
      type: 'error',
      timestamp: 1_700_000_000_456,
      consoleTag: 'Lepus',
      args: [{ value: 'boom' }],
      stackTrace: {
        callFrames: [{ url: 'main-thread.js', lineNumber: 3, columnNumber: 4 }],
      },
    },
  });
  console.close();

  assert.equal(
    await console.result,
    [
      '[22:13:20.123Z] [log/background] hello <Map(1) (objectId:obj-1)>',
      '[22:13:20.456Z] [error/main-thread] boom',
      '    at main-thread.js:3:4',
    ].join('\n'),
  );
  assert.deepEqual(
    console.requests.map(({ method, sessionId }) => ({ method, sessionId })),
    [
      { method: 'Page.enable', sessionId: undefined },
      { method: 'Runtime.disable', sessionId: undefined },
      { method: 'Runtime.enable', sessionId: undefined },
      { method: 'Runtime.disable', sessionId: 'Main' },
      { method: 'Runtime.enable', sessionId: 'Main' },
    ],
  );
});

test('ListConsole tolerates missing and invalid timestamps', async () => {
  const console = await startConsole();
  const timestamps = [
    undefined,
    null,
    '1700000000123',
    Number.NaN,
    Infinity,
    8.64e15 + 1,
  ];
  for (const [index, timestamp] of timestamps.entries()) {
    console.emit({
      method: 'Runtime.consoleAPICalled',
      params: {
        type: 'log',
        timestamp,
        args: [{ value: `message-${index}` }],
      },
    });
  }
  console.close();

  assert.equal(
    await console.result,
    timestamps.map((_, index) => `[log/background] message-${index}`).join(
      '\n',
    ),
  );
});

test('ListConsole retains the selected event timestamp after level, offset and limit filters', async () => {
  const console = await startConsole({
    level: ['warning'],
    offset: 1,
    limit: 1,
  });
  console.emit({ method: 'Debugger.scriptParsed', params: {} });
  for (
    const [index, type] of ['log', 'warning', 'warning', 'warning'].entries()
  ) {
    console.emit({
      method: 'Runtime.consoleAPICalled',
      params: {
        type,
        timestamp: 1_700_000_000_123 + index,
        args: [{ value: `message-${index}` }],
        stackTrace: {
          callFrames: [{
            url: 'background.js',
            lineNumber: 1,
            columnNumber: 0,
          }],
        },
      },
    });
  }
  assert.equal(
    await console.result,
    '[22:13:20.125Z] [warning/background] message-2',
  );
  assert.deepEqual(console.status(), {
    disposed: 1,
    settled: true,
  });
});

test('ListConsole waits for every enable response before applying its idle timeout', async () => {
  const console = await startConsole();
  assert.equal(console.requests[0]?.method, 'Page.enable');
  console.emit({ id: console.requests[0]!.id, result: {} });
  await flush();

  await delay(800);
  assert.equal(
    console.status().settled,
    false,
    'pending enable responses must keep the session open',
  );
  assert.equal(new Set(console.requests.map(request => request.id)).size, 5);
  console.emit(consoleMessage('late-console-marker'));
  for (const request of console.requests.slice(1)) {
    console.emit({ id: request.id, result: {} });
  }
  assert.match(await console.result as string, /late-console-marker/u);
  assert.deepEqual(console.status(), {
    disposed: 1,
    settled: true,
  });
});

test('ListConsole still finishes after enabling is acknowledged and the console becomes idle', async () => {
  const console = await startConsole();
  for (const request of console.requests) {
    console.emit({ id: request.id, result: {} });
  }
  await console.result;
  assert.deepEqual(console.status(), {
    disposed: 1,
    settled: true,
  });
});

test(
  'ListConsole preserves the five-second deadline when enable never responds',
  { timeout: 10_000 },
  async () => {
    const console = await startConsole();
    await delay(800);
    assert.equal(
      console.status().settled,
      false,
      'silence during setup must not use the console idle cutoff',
    );
    await console.result;
    assert.deepEqual(console.status(), {
      disposed: 1,
      settled: true,
    });
  },
);

test(
  'ListConsole bounds an active console by the same five-second deadline',
  { timeout: 10_000 },
  async (t) => {
    const console = await startConsole();
    for (const request of console.requests) {
      console.emit({ id: request.id, result: {} });
    }
    const interval = setInterval(
      () => console.emit(consoleMessage('active-console')),
      100,
    );
    t.after(() => clearInterval(interval));
    assert.match(await console.result as string, /active-console/u);
    assert.deepEqual(console.status(), {
      disposed: 1,
      settled: true,
    });
  },
);

test('ListConsole releases its session when the connection fails', async () => {
  const console = await startConsole();
  const failure = new Error('device disconnected');
  const rejected = assert.rejects(console.result, failure);
  console.error(failure);
  await rejected;
  assert.equal(console.status().disposed, 1);
});
