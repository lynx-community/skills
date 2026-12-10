// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { Connector } from '@lynx-js/devtool-connector';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
// eslint-disable-next-line n/no-unsupported-features/node-builtins
import { after, before, describe, test, type TestContext } from 'node:test';
import { runRecordingEnd } from '../src/commands/recorder-end.ts';

function createMockConnector(opts: {
  recordingComplete: Record<string, unknown>;
  streamData: Map<number, { data: string; base64Encoded?: boolean; }[]>;
}): Connector {
  return {
    async openCDPSession() {
      let resolveComplete!: (params: Record<string, unknown>) => void;
      const completePromise = new Promise<Record<string, unknown>>(
        (resolve) => {
          resolveComplete = resolve;
        },
      );
      return {
        closed: new Promise<void>(() => {}),
        on() {
          return () => {};
        },
        onAny() {
          return () => {};
        },
        waitForEvent(method: string) {
          if (method === 'Recording.recordingComplete') {
            return completePromise as never;
          }
          return new Promise(() => {}) as never;
        },
        events() {
          throw new Error('unexpected events() call');
        },
        send() {},
        async call(method: string, params?: unknown) {
          if (method === 'Recording.end') {
            resolveComplete(opts.recordingComplete);
            return {} as never;
          }
          if (method === 'IO.read') {
            const p = params as { handle: number; };
            const chunks = opts.streamData.get(p.handle) ?? [];
            const chunk = chunks.shift();
            if (!chunk || chunks.length === 0) {
              return {
                data: chunk?.data ?? '',
                base64Encoded: false,
                eof: true,
              } as never;
            }
            return {
              data: chunk.data,
              base64Encoded: chunk.base64Encoded ?? false,
              eof: false,
            } as never;
          }
          return {} as never;
        },
        async close() {},
        async [Symbol.asyncDispose]() {},
      };
    },
  } as unknown as Connector;
}

describe('runRecordingEnd', () => {
  let tmpDir: string;

  before(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'recorder-end-test-'));
  });

  after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  test('saves single-session recording', async (t: TestContext) => {
    const recording = JSON.stringify([{ 'Function Name': 'loadTemplate' }]);
    const outputPath = path.join(tmpDir, 'single.json');
    const connector = createMockConnector({
      recordingComplete: { stream: [1], sessionIDs: [100] },
      streamData: new Map([[1, [{ data: recording }]]]),
    });

    const result = await runRecordingEnd(connector, 'test-client', outputPath);
    t.assert.equal(result.savedFiles.length, 1);
    const savedFile = result.savedFiles[0];
    t.assert.ok(savedFile);
    const content = await fs.readFile(savedFile, 'utf-8');
    t.assert.equal(content, recording);
    const diagnostic = result.diagnostics[0];
    t.assert.ok(diagnostic);
    t.assert.equal(diagnostic.healthy, true);
    t.assert.equal(diagnostic.hasTemplate, true);
  });

  test('saves multi-session recording with separate files', async (t: TestContext) => {
    const rec1 = JSON.stringify([{ 'Function Name': 'loadTemplate' }]);
    const rec2 = JSON.stringify([{ 'Function Name': 'SendTouchEvent' }]);
    const outputPath = path.join(tmpDir, 'multi.json');
    const connector = createMockConnector({
      recordingComplete: { stream: [10, 20], sessionIDs: [1, 2] },
      streamData: new Map([[10, [{ data: rec1 }]], [20, [{ data: rec2 }]]]),
    });

    const result = await runRecordingEnd(connector, 'test-client', outputPath);
    t.assert.equal(result.savedFiles.length, 2);
    t.assert.ok(result.savedFiles[0] !== result.savedFiles[1]);
  });

  test('skips sessions with sessionID -1', async (t: TestContext) => {
    const recording = JSON.stringify([{ 'Function Name': 'loadTemplate' }]);
    const outputPath = path.join(tmpDir, 'skip.json');
    const connector = createMockConnector({
      recordingComplete: { stream: [1, 2], sessionIDs: [-1, 5] },
      streamData: new Map([[2, [{ data: recording }]]]),
    });

    const result = await runRecordingEnd(connector, 'test-client', outputPath);
    t.assert.equal(result.savedFiles.length, 1);
  });

  test('throws when no streams in recordingComplete', async (t: TestContext) => {
    const outputPath = path.join(tmpDir, 'nostream.json');
    const connector = createMockConnector({
      recordingComplete: { stream: [], sessionIDs: [] },
      streamData: new Map(),
    });

    try {
      await runRecordingEnd(connector, 'test-client', outputPath);
      t.assert.fail('expected error');
    } catch (err) {
      t.assert.ok(
        (err as Error).message.includes('did not include any streams'),
      );
    }
  });

  test('throws when all sessionIDs are -1', async (t: TestContext) => {
    const outputPath = path.join(tmpDir, 'all-neg.json');
    const connector = createMockConnector({
      recordingComplete: {
        stream: [1],
        sessionIDs: [-1],
        filenames: ['/tmp/native-recording.json'],
      },
      streamData: new Map(),
    });

    try {
      await runRecordingEnd(connector, 'test-client', outputPath);
      t.assert.fail('expected error');
    } catch (err) {
      const message = (err as Error).message;
      t.assert.match(message, /no page recording was produced/);
      t.assert.match(message, /sessionIDs=\[-1\]/);
      t.assert.match(message, /streams=1/);
      t.assert.match(message, /list-sessions --client test-client/);
      t.assert.match(message, /open or reload the target page/);
      t.assert.match(message, /Page\.reload/);
      t.assert.match(message, /\/tmp\/native-recording\.json/);
    }
  });
});
