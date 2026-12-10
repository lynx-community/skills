// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { TakeScreenshot } from '../../src/tools/Page/TakeScreenshot.ts';
import { createToolContext } from '../utils/testTool.ts';

test('Page.takeScreenshot acknowledges an empty frame before accepting the next frame', async (t) => {
  const methods: string[] = [];
  const openedTargets: Array<{ clientId: string; sessionId: number; }> = [];
  const frameData = Buffer.from('second frame').toString('base64');
  let pushFrame: ((params: unknown) => void) | undefined;

  const connector = {
    async openCDPSession(clientId: string, sessionId: number) {
      openedTargets.push({ clientId, sessionId });
      return {
        closed: new Promise<void>(() => {}),
        on() {
          return () => {};
        },
        onAny() {
          return () => {};
        },
        async waitForEvent() {
          return undefined as never;
        },
        events() {
          const queue: Array<{ method: string; params?: unknown; }> = [];
          let resolveNext:
            | ((
              value: IteratorResult<{ method: string; params?: unknown; }>,
            ) => void)
            | undefined;
          pushFrame = (params) => {
            const event = { method: 'Page.screencastFrame', params };
            if (resolveNext) {
              const r = resolveNext;
              resolveNext = undefined;
              r({ value: event, done: false });
            } else {
              queue.push(event);
            }
          };
          const iter: AsyncIterableIterator<{
            method: string;
            params?: unknown;
          }> = {
            [Symbol.asyncIterator]() {
              return iter;
            },
            next() {
              if (queue.length > 0) {
                return Promise.resolve({ value: queue.shift()!, done: false });
              }
              return new Promise((resolve) => {
                resolveNext = resolve;
              });
            },
            return() {
              return Promise.resolve({ value: undefined, done: true });
            },
          };
          return iter;
        },
        send(method: string) {
          methods.push(method);
          if (method === 'Page.startScreencast') {
            queueMicrotask(() => pushFrame?.({ data: '' }));
          }
        },
        async call(method: string) {
          methods.push(method);
          if (method === 'Page.screencastFrameAck') {
            const ackCount =
              methods.filter(entry => entry === 'Page.screencastFrameAck')
                .length;
            if (ackCount === 1) {
              queueMicrotask(() => pushFrame?.({ data: frameData }));
            }
          }
          return {};
        },
        async close() {},
        async [Symbol.asyncDispose]() {},
      };
    },
    async sendCDPMessage() {
      assert.fail('Page.stopScreencast should reuse the open CDPSession');
    },
  };

  const { call } = createToolContext(
    TakeScreenshot,
    connector as never,
    'device:8901',
    7,
  );
  const text = await call<string>();
  const outputPath = text.replace('Screenshot saved to ', '');
  t.after(() =>
    fs.rm(path.dirname(outputPath), { force: true, recursive: true })
  );

  assert.deepEqual(methods, [
    'Page.startScreencast',
    'Page.screencastFrameAck',
    'Page.screencastFrameAck',
    'Page.stopScreencast',
  ]);
  assert.deepEqual(openedTargets, [{ clientId: 'device:8901', sessionId: 7 }]);
  assert.equal(await fs.readFile(outputPath, 'utf8'), 'second frame');
});
