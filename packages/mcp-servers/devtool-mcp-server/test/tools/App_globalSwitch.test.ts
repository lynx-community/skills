// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import assert from 'node:assert';
import { describe, test } from 'node:test';
import { GetGlobalSwitch } from '../../src/tools/App/GetGlobalSwitch.ts';
import { ListGlobalSwitch } from '../../src/tools/App/ListGlobalSwitch.ts';
import { SetGlobalSwitch } from '../../src/tools/App/SetGlobalSwitch.ts';
import { createToolContext } from '../utils/testTool.ts';

const createMockConnector = (overrides: Record<string, unknown> = {}) => {
  const getGlobalSwitch = (
    overrides['getGlobalSwitch'] as
      | ((clientId: string, key: string) => Promise<boolean>)
      | undefined
  ) ?? (async () => false);
  return {
    getGlobalSwitch,
    setGlobalSwitch: async () => {},
    sendListSessionMessage: async () => [{ session_id: 'mock_session' }],
    openClientSession: async (clientId: string) => ({
      getGlobalSwitch: (key: string) => getGlobalSwitch(clientId, key),
      close: async () => {},
      [Symbol.asyncDispose]: async () => {},
    }),
    ...overrides,
  };
};

describe('App global switch tools', () => {
  const testClientId = 'test-client-id';

  test('App_getGlobalSwitch should read one key', async () => {
    let called: { clientId: string; key: string; } | null = null;
    const mockConnector = createMockConnector({
      getGlobalSwitch: async (clientId: string, key: string) => {
        called = { clientId, key };
        return true;
      },
    });

    const { call } = createToolContext(
      GetGlobalSwitch,
      mockConnector as never,
      testClientId,
    );
    const result = await call<{ key: string; value: boolean; }>({
      key: 'enable_devtool',
    });

    assert.deepStrictEqual(called, {
      clientId: testClientId,
      key: 'enable_devtool',
    });
    assert.deepStrictEqual(result, { key: 'enable_devtool', value: true });
  });

  test('App_setGlobalSwitch should write one key', async () => {
    let called: { clientId: string; key: string; value: boolean; } | null =
      null;
    const mockConnector = createMockConnector({
      setGlobalSwitch: async (
        clientId: string,
        key: string,
        value: boolean,
      ) => {
        called = { clientId, key, value };
      },
    });

    const { call } = createToolContext(
      SetGlobalSwitch,
      mockConnector as never,
      testClientId,
    );
    const result = await call<{ key: string; value: boolean; }>({
      key: 'enable_devtool',
      switch: false,
    });

    assert.deepStrictEqual(called, {
      clientId: testClientId,
      key: 'enable_devtool',
      value: false,
    });
    assert.deepStrictEqual(result, { key: 'enable_devtool', value: false });
  });

  test('App_listGlobalSwitch should return all key states', async () => {
    const mockConnector = createMockConnector({
      getGlobalSwitch: async (_clientId: string, key: string) =>
        key !== 'enable_logbox',
    });

    const { call } = createToolContext(
      ListGlobalSwitch,
      mockConnector as never,
      testClientId,
    );
    const result = await call<
      { switches: Array<{ key: string; value?: boolean; error?: string; }>; }
    >({});

    assert.equal(result.switches.length, 15);
    assert.deepStrictEqual(
      result.switches.find(item => item.key === 'enable_devtool'),
      { key: 'enable_devtool', value: true },
    );
    assert.deepStrictEqual(
      result.switches.find(item => item.key === 'enable_logbox'),
      { key: 'enable_logbox', value: false },
    );
  });

  test('App_listGlobalSwitch should keep per-key failure', async () => {
    const mockConnector = createMockConnector({
      getGlobalSwitch: async (_clientId: string, key: string) => {
        if (key === 'enable_v8') {
          throw new Error('transport timeout');
        }

        return true;
      },
    });

    const { call } = createToolContext(
      ListGlobalSwitch,
      mockConnector as never,
      testClientId,
    );
    const result = await call<
      { switches: Array<{ key: string; value?: boolean; error?: string; }>; }
    >({});
    const failed = result.switches.find(item => item.key === 'enable_v8');

    assert.equal(typeof failed?.error, 'string');
  });

  test('App_listGlobalSwitch reuses one ClientSession across all keys', async () => {
    const { Connector } = await import('@lynx-js/devtool-connector');
    const { ReadableStream, WritableStream } = await import('node:stream/web');
    let connectCount = 0;
    const connector = new Connector([{
      id: 'gs',
      async close() {},
      async listAvailableTargets() {
        return [{ deviceId: 'dev', port: 8901 }];
      },
      async connect() {
        connectCount += 1;
        let enqueue!: (value: unknown) => void;
        const readable = new ReadableStream<unknown>({
          start(controller) {
            enqueue = value => controller.enqueue(value);
          },
        });
        const writable = new WritableStream<unknown>({
          write(chunk) {
            const msg = chunk as {
              data?: {
                id?: number;
                data?: { message?: { global_key?: string; }; };
              };
            };
            const key = msg.data?.data?.message?.global_key;
            enqueue({
              event: 'Customized',
              data: {
                type: 'GetGlobalSwitch',
                ...(msg.data?.id === undefined ? {} : { id: msg.data.id }),
                data: {
                  client_id: 8901,
                  session_id: -1,
                  message: { global_value: key !== 'enable_logbox' },
                },
              },
            });
          },
        });
        return {
          readable,
          writable,
          async [Symbol.asyncDispose]() {},
        };
      },
    }]);

    const { call } = createToolContext(
      ListGlobalSwitch,
      connector,
      'gs:dev:8901',
    );
    const result = await call<
      { switches: Array<{ key: string; value?: boolean; }>; }
    >({});
    assert.equal(connectCount, 1);
    assert.equal(result.switches.length, 15);
    assert.deepStrictEqual(
      result.switches.find(item => item.key === 'enable_logbox'),
      { key: 'enable_logbox', value: false },
    );
  });
});
