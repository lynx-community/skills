// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { CDPSession, Connector } from '@lynx-js/devtool-connector';

export const DEFAULT_CDP_CALL_TIMEOUT_MS = 10_000;

export function createCdpCallSignal(
  requestSignal?: AbortSignal,
  timeoutMs = DEFAULT_CDP_CALL_TIMEOUT_MS,
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return requestSignal
    ? AbortSignal.any([requestSignal, timeoutSignal])
    : timeoutSignal;
}

export async function openCallCdpSession(
  connector: Connector,
  clientId: string,
  sessionId: number,
  requestSignal?: AbortSignal,
): Promise<CDPSession> {
  return await connector.openCDPSession(clientId, sessionId, {
    signal: createCdpCallSignal(requestSignal),
  });
}
