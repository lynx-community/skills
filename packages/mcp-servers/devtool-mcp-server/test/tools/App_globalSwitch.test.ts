// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Connector } from '@lynx-js/devtool-connector';
import type { Connection } from '@lynx-js/devtool-connector/transport';
import assert from 'node:assert';
import { ReadableStream, WritableStream } from 'node:stream/web';
import { describe, test } from 'node:test';
import { GetGlobalSwitch } from '../../src/tools/App/GetGlobalSwitch.ts';
import { ListGlobalSwitch } from '../../src/tools/App/ListGlobalSwitch.ts';
import { SetGlobalSwitch } from '../../src/tools/App/SetGlobalSwitch.ts';
import { createToolContext } from '../utils/testTool.ts';

const createMockConnector = (overrides: Record<string, unknown> = {}) => ({
  getGlobalSwitch: async () => false,
  setGlobalSwitch: async () => {},
  sendListSessionMessage: async () => [{ session_id: 'mock_session' }],
  ...overrides,
});

function createSwitchSessionConnector(
  onKey: (key: string) => boolean,
): { connector: Connector; clientId: string; getConnectCount: () => number; } {
  let connectCount = 0;
  const connector = new Connector([{
    id: 'gs',
    async close() {},
    async listAvailableTargets() {
      return [{ deviceId: 'dev', port: 8901 }];
    },
    async connect<TInput = unknown, TOutput = unknown>(): Promise<
      Connection<TOutput, TInput>
    > {
      connectCount += 1;
      let controllerRef!: ReadableStreamDefaultController<unknown>;
      const readable = new ReadableStream<unknown>({
        start(controller) {
          controllerRef = controller;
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
          const key = msg.data?.data?.message?.global_key ?? '';
          try {
            const value = onKey(key);
            controllerRef.enqueue({
              event: 'Customized',
              data: {
                type: 'GetGlobalSwitch',
                ...(msg.data?.id === undefined ? {} : { id: msg.data.id }),
                data: {
                  client_id: 8901,
                  session_id: -1,
                  message: { global_value: value },
                },
              },
            });
          } catch (error) {
            controllerRef.error(error);
          }
        },
      });
      return {
        readable: readable as ReadableStream<TOutput>,
        writable: writable as WritableStream<TInput>,
        async [Symbol.asyncDispose]() {},
      };
    },
  }]);
  return {
    connector,
    clientId: 'gs:dev:8901',
    getConnectCount: () => connectCount,
  };
}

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

  test('App_listGlobalSwitch should return all key states and reuse one ClientSession', async () => {
    const { connector, clientId, getConnectCount } =
      createSwitchSessionConnector(
        key => key !== 'enable_logbox',
      );

    const { call } = createToolContext(ListGlobalSwitch, connector, clientId);
    const result = await call<{
      switches: Array<{ key: string; value?: boolean; error?: string; }>;
    }>({});

    assert.equal(getConnectCount(), 1);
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

  test('App_listGlobalSwitch should keep per-key failure and reconnect for remaining keys', async () => {
    const { connector, clientId, getConnectCount } =
      createSwitchSessionConnector(
        (key) => {
          if (key === 'enable_v8') {
            throw new Error('transport timeout');
          }
          return true;
        },
      );

    const { call } = createToolContext(ListGlobalSwitch, connector, clientId);
    const result = await call<{
      switches: Array<{ key: string; value?: boolean; error?: string; }>;
    }>({});
    const failed = result.switches.find(item => item.key === 'enable_v8');

    assert.equal(getConnectCount(), 2);
    assert.match(failed?.error ?? '', /transport timeout/);
    assert.deepStrictEqual(
      result.switches.find(item => item.key === 'enable_quickjs_debug'),
      { key: 'enable_quickjs_debug', value: true },
    );
  });
});
