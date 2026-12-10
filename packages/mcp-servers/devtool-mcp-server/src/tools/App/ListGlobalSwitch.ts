// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  type ClientSession,
  createCorrelatedFilter,
  isGetGlobalSwitchResponse,
  nextRequestId,
} from '@lynx-js/devtool-connector';
import { clientId } from '../../schema/index.ts';
import { defineTool } from '../defineTool.ts';
import { GLOBAL_SWITCH_KEYS } from './globalSwitch.ts';

export const ListGlobalSwitch = /*#__PURE__*/ defineTool({
  name: 'App_listGlobalSwitch',
  description: 'List all global switch states by querying each supported key.',
  schema: {
    clientId,
  },
  annotations: {
    readOnlyHint: true,
  },
  async handler({ params }, response, context) {
    const connector = context.connector();
    const switches: Array<{ key: string; value?: boolean; error?: string; }> =
      [];

    const parseSwitchValue = (message: unknown): boolean => {
      if (typeof message === 'object' && message !== null) {
        const globalValue = (message as { global_value?: unknown; })
          .global_value;
        return globalValue === 'true' || globalValue === true;
      }
      return message === 'true' || message === true;
    };

    const readOnSession = async (
      session: ClientSession,
      key: string,
    ): Promise<boolean> => {
      const id = nextRequestId();
      const signal = AbortSignal.timeout(10_000);
      const responsePromise = session.waitForMessage(
        createCorrelatedFilter(isGetGlobalSwitchResponse, id),
        {
          description: 'Customized GetGlobalSwitch',
          signal,
        },
      );
      session.sendCustomized('GetGlobalSwitch', { global_key: key }, -1, id);
      const [{ data: { data: { message } } }] = await Promise.all([
        responsePromise,
        session.writesSettled,
      ]);
      return parseSwitchValue(message);
    };

    let session: ClientSession | undefined;
    const sessionUnavailable =
      typeof connector.openClientSession !== 'function';
    try {
      for (const key of GLOBAL_SWITCH_KEYS) {
        try {
          let value: boolean;
          if (!sessionUnavailable) {
            session ??= await connector.openClientSession(params.clientId);
            value = await readOnSession(session, key);
          } else {
            value = await connector.getGlobalSwitch(params.clientId, key);
          }
          switches.push({ key, value });
        } catch (error) {
          if (session) {
            await session.close().catch(() => {});
            session = undefined;
          }
          switches.push({
            key,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    } finally {
      await session?.close().catch(() => {});
    }

    response.appendLines(JSON.stringify({ switches }));
  },
});
