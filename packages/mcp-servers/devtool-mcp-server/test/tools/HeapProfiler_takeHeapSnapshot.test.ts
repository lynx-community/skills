// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { ClientId, Connector } from '@lynx-js/devtool-connector';
import assert from 'node:assert';
import fs from 'node:fs/promises';
import { ReadableStream, WritableStream } from 'node:stream/web';
import { describe, test } from 'node:test';
import { TakeHeapSnapshot } from '../../src/tools/HeapProfiler/TakeHeapSnapshot.ts';
import { createToolContext } from '../utils/testTool.ts';

type ParsedCdpMessage = {
  method?: string;
  params?: {
    chunk?: string;
    finished?: boolean;
  };
  id?: number;
  result?: Record<string, never>;
  sessionId?: string;
};

const testClientId = ClientId.serialize('android', 'test-device', 8901);

function createMockConnector(
  buildMessages: (requestId: number) => ParsedCdpMessage[],
) {
  let controller!: ReadableStreamDefaultController<unknown>;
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
              event?: string;
              data?: {
                type?: string;
                data?: {
                  message?: { id: number; method: string; } | string;
                };
              };
            };
            const msg = raw.data?.data?.message;
            if (!msg) return;
            const parsed = typeof msg === 'string'
              ? (JSON.parse(msg) as { id: number; method: string; })
              : msg;
            if (parsed.method === 'HeapProfiler.takeHeapSnapshot') {
              queueMicrotask(() => {
                for (const response of buildMessages(parsed.id)) {
                  controller.enqueue({
                    event: 'Customized',
                    data: {
                      type: 'CDP',
                      data: {
                        session_id: 1,
                        message: JSON.stringify(response),
                      },
                    },
                  });
                }
                controller.close();
              });
            }
          },
        }),
        async [Symbol.asyncDispose]() {
          try {
            controller.close();
          } catch {
            // Already closed.
          }
        },
      };
    },
  };
  return new Connector([transport as never]);
}

describe('HeapProfiler.takeHeapSnapshot', () => {
  test('flushes all queued chunks under file backpressure when response arrives in the same burst', async () => {
    const manyChunks = Array.from({ length: 64 }, (_, i) =>
      i === 0
        ? `{"chunks":[${JSON.stringify('x'.repeat(32_768))}`
        : i === 63
        ? `,${JSON.stringify('y'.repeat(32_768))}]}`
        : `,${JSON.stringify(String(i).repeat(8_192))}`);
    const connector = createMockConnector((requestId) => [
      ...manyChunks.map((chunk) => ({
        method: 'HeapProfiler.addHeapSnapshotChunk',
        params: { chunk },
      })),
      { id: requestId, result: {} },
    ]);
    const { call } = createToolContext(
      TakeHeapSnapshot,
      connector as never,
      testClientId,
      1,
    );
    const result = await call<string>({ thread: 'background' });
    const filePath = result.replace('Heap snapshot saved to ', '');
    try {
      const content = await fs.readFile(filePath, 'utf8');
      const parsed = JSON.parse(content) as { chunks: string[]; };
      assert.strictEqual(parsed.chunks.length, 64);
    } finally {
      await fs.unlink(filePath).catch(() => {});
    }
  });

  test('does not retain idle timeout handles after a successful snapshot', async () => {
    const connector = createMockConnector((requestId) => [
      {
        method: 'HeapProfiler.addHeapSnapshotChunk',
        params: { chunk: JSON.stringify({ snapshot: { complete: true } }) },
      },
      { id: requestId, result: {} },
    ]);
    const timeoutCountBefore =
      process.getActiveResourcesInfo().filter((resource) =>
        resource === 'Timeout'
      ).length;
    const { call } = createToolContext(
      TakeHeapSnapshot,
      connector as never,
      testClientId,
      1,
    );
    const result = await call<string>({ thread: 'background' });
    const filePath = result.replace('Heap snapshot saved to ', '');

    try {
      const timeoutCountAfter =
        process.getActiveResourcesInfo().filter((resource) =>
          resource === 'Timeout'
        ).length;
      assert.equal(timeoutCountAfter, timeoutCountBefore);
    } finally {
      await fs.unlink(filePath).catch(() => {});
    }
  });

  test('preserves chunk order when writing a background snapshot', async () => {
    const firstChunk =
      '{"snapshot":{"meta":{},"node_count":1,"edge_count":0,"trace_function_count":0},';
    const secondChunk = '"nodes":[],"edges":[],"strings":[]}';

    const connector = createMockConnector((requestId) => [
      {
        method: 'HeapProfiler.reportHeapSnapshotProgress',
        params: { finished: true },
      },
      {
        method: 'HeapProfiler.addHeapSnapshotChunk',
        params: { chunk: firstChunk },
      },
      {
        method: 'HeapProfiler.addHeapSnapshotChunk',
        params: { chunk: secondChunk },
      },
      { id: requestId, result: {} },
    ]);

    const { call } = createToolContext(
      TakeHeapSnapshot,
      connector as never,
      testClientId,
      1,
    );
    const result = await call<string>({ thread: 'background' });
    const filePath = result.replace('Heap snapshot saved to ', '');

    try {
      const content = await fs.readFile(filePath, 'utf8');
      assert.deepStrictEqual(JSON.parse(content), {
        snapshot: {
          meta: {},
          node_count: 1,
          edge_count: 0,
          trace_function_count: 0,
        },
        nodes: [],
        edges: [],
        strings: [],
      });
    } finally {
      await fs.unlink(filePath).catch(() => {});
    }
  });

  test('streams snapshot chunks to disk without joining them in memory', async () => {
    const firstChunk = '{"snapshot":{"streamed":true},';
    const secondChunk = '"strings":["large-snapshot"]}';

    const connector = createMockConnector((requestId) => [
      {
        method: 'HeapProfiler.addHeapSnapshotChunk',
        params: { chunk: firstChunk },
      },
      {
        method: 'HeapProfiler.addHeapSnapshotChunk',
        params: { chunk: secondChunk },
      },
      { id: requestId, result: {} },
    ]);

    const { call } = createToolContext(
      TakeHeapSnapshot,
      connector as never,
      testClientId,
      1,
    );
    const originalJoin = Array.prototype.join;
    let result: string;

    try {
      Array.prototype.join = function patchedJoin(
        this: unknown[],
        separator?: string,
      ) {
        if (
          Array.isArray(this)
          && this.some((value) => value === firstChunk || value === secondChunk)
        ) {
          throw new Error(
            'Array.prototype.join should not be used to assemble heap snapshots',
          );
        }

        return originalJoin.call(this, separator);
      } as typeof Array.prototype.join;

      result = await call<string>({ thread: 'background' });
    } finally {
      Array.prototype.join = originalJoin;
    }

    const filePath = result.replace('Heap snapshot saved to ', '');

    try {
      const content = await fs.readFile(filePath, 'utf8');
      assert.deepStrictEqual(JSON.parse(content), {
        snapshot: { streamed: true },
        strings: ['large-snapshot'],
      });
    } finally {
      await fs.unlink(filePath).catch(() => {});
    }
  });

  test('ignores chunks from another VM while capturing main-thread snapshot', async () => {
    const backgroundSnapshot = JSON.stringify({
      snapshot: { source: 'background' },
    });
    const mainSnapshot = JSON.stringify({ snapshot: { source: 'main' } });

    const connector = createMockConnector((requestId) => [
      {
        method: 'HeapProfiler.addHeapSnapshotChunk',
        params: { chunk: backgroundSnapshot },
      },
      {
        method: 'HeapProfiler.reportHeapSnapshotProgress',
        params: { finished: true },
        sessionId: 'Main',
      },
      {
        method: 'HeapProfiler.addHeapSnapshotChunk',
        params: { chunk: mainSnapshot },
        sessionId: 'Main',
      },
      {
        id: requestId,
        result: {},
      },
    ]);

    const { call } = createToolContext(
      TakeHeapSnapshot,
      connector as never,
      testClientId,
      1,
    );
    const result = await call<string>({ thread: 'main' });
    const filePath = result.replace('Heap snapshot saved to ', '');

    try {
      const content = await fs.readFile(filePath, 'utf8');
      assert.deepStrictEqual(JSON.parse(content), JSON.parse(mainSnapshot));
    } finally {
      await fs.unlink(filePath).catch(() => {});
    }
  });

  test('waits for the matching snapshot response instead of stopping on unrelated ids', async () => {
    const firstChunk = '{"snapshot":{"phase":"first"},';
    const secondChunk = '"strings":["renderPage"]}';

    const connector = createMockConnector((requestId) => [
      {
        method: 'HeapProfiler.reportHeapSnapshotProgress',
        params: { finished: true },
      },
      {
        method: 'HeapProfiler.addHeapSnapshotChunk',
        params: { chunk: firstChunk },
      },
      {
        id: requestId + 1,
        result: {},
      },
      {
        method: 'HeapProfiler.addHeapSnapshotChunk',
        params: { chunk: secondChunk },
      },
      {
        id: requestId,
        result: {},
      },
    ]);

    const { call } = createToolContext(
      TakeHeapSnapshot,
      connector as never,
      testClientId,
      1,
    );
    const result = await call<string>({ thread: 'background' });
    const filePath = result.replace('Heap snapshot saved to ', '');

    try {
      const content = await fs.readFile(filePath, 'utf8');
      assert.deepStrictEqual(JSON.parse(content), {
        snapshot: { phase: 'first' },
        strings: ['renderPage'],
      });
    } finally {
      await fs.unlink(filePath).catch(() => {});
    }
  });

  test('rejects and removes the temporary file when the stream ends before the snapshot response', async () => {
    const connector = createMockConnector(() => [
      {
        method: 'HeapProfiler.addHeapSnapshotChunk',
        params: { chunk: '{"snapshot":{"truncated":true}' },
      },
    ]);

    const { call } = createToolContext(
      TakeHeapSnapshot,
      connector as never,
      testClientId,
      1,
    );
    await assert.rejects(
      () => call<string>({ thread: 'background' }),
      /Failed to capture heap snapshot, no chunks received or timed out\./,
    );
  });
});
