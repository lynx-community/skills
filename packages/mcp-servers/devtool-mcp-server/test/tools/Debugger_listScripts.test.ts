// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { ClientId, Connector } from '@lynx-js/devtool-connector';
import assert from 'node:assert/strict';
import { ReadableStream, WritableStream } from 'node:stream/web';
import { describe, test } from 'node:test';
import { ListScripts } from '../../src/tools/Debugger/ListScripts.ts';
import { createToolContext } from '../utils/testTool.ts';

const testClientId = ClientId.serialize('android', 'test-device', 8901);

describe('Debugger_listScripts', () => {
  test('resets Debugger before enabling and drains all scriptParsed events before Debugger.enable ack', async () => {
    const methods: string[] = [];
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
              if (
                parsed.method === 'Debugger.enable'
                && methods.filter((m) => m === 'Debugger.enable').length === 2
              ) {
                queueMicrotask(() => {
                  for (
                    const [scriptId, url] of [
                      ['1', 'app-service.js'],
                      ['2', 'chunk.js'],
                    ] as const
                  ) {
                    controller.enqueue({
                      event: 'Customized',
                      data: {
                        type: 'CDP',
                        data: {
                          session_id: 1,
                          message: JSON.stringify({
                            method: 'Debugger.scriptParsed',
                            params: { scriptId, url },
                          }),
                        },
                      },
                    });
                  }
                  controller.enqueue({
                    event: 'Customized',
                    data: {
                      type: 'CDP',
                      data: {
                        session_id: 1,
                        message: JSON.stringify({ id: parsed.id, result: {} }),
                      },
                    },
                  });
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

    const connector = new Connector([transport as never]);
    const { call } = createToolContext(
      ListScripts,
      connector as never,
      testClientId,
      1,
    );
    const output = await call<string>({});
    assert.deepEqual(methods, [
      'Debugger.disable',
      'Debugger.enable',
      'Debugger.enable',
    ]);
    assert.equal(
      output,
      '- scriptId: 1, url: app-service.js\n- scriptId: 2, url: chunk.js',
    );
  });
});
