// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { clientId, sessionId, thread } from '../../schema/index.ts';
import { defineTool } from '../defineTool.ts';

export const TakeHeapSnapshot = /*#__PURE__*/ defineTool({
  name: 'HeapProfiler_takeHeapSnapshot',
  description: 'Take a heap snapshot and save it to a .heapsnapshot file.',
  schema: {
    clientId,
    sessionId,
    thread,
  },
  annotations: {
    readOnlyHint: true,
  },
  async handler({ params, extra }, response, context) {
    const connector = context.connector();
    const isMainThread = params.thread === 'main';
    const expectedSessionId = isMainThread ? 'Main' : undefined;

    const timeoutSignal = AbortSignal.timeout(180_000); // 180s total budget; idleMs still catches stalls in 15s
    const signal = extra.signal
      ? AbortSignal.any([extra.signal, timeoutSignal])
      : timeoutSignal;

    await using session = await connector.openCDPSession(
      params.clientId,
      params.sessionId,
      { signal },
    );

    let didReceiveSnapshotResponse = false;
    let didWriteSnapshotChunk = false;
    let receivedChunks = 0;
    let yieldedChunks = 0;
    let targetChunks = 0;
    let shouldKeepSnapshotFile = false;
    let snapshotError: unknown;
    const tmpFile = path.join(
      tmpdir(),
      `heap-${isMainThread ? 'main' : 'background'}-${Date.now()}.heapsnapshot`,
    );

    session.onAny((message) => {
      if (
        message.method === 'HeapProfiler.addHeapSnapshotChunk'
        && message.sessionId === expectedSessionId
      ) {
        const chunk = (message.params as { chunk?: string; } | undefined)
          ?.chunk;
        if (chunk) receivedChunks++;
      } else if (typeof message.id === 'number') {
        targetChunks = receivedChunks;
      }
    });

    const events = session.events({
      idleMs: 15_000,
      maxMs: 180_000,
      signal,
    });

    session.send('HeapProfiler.enable', {}, { isMainThread, signal });

    void session
      .call(
        'HeapProfiler.takeHeapSnapshot',
        {
          reportProgress: true,
          treatGlobalObjectsAsRoots: true,
          captureNumericValue: false,
        },
        { isMainThread, signal },
      )
      .then(
        () => {
          didReceiveSnapshotResponse = true;
          if (didWriteSnapshotChunk && yieldedChunks >= targetChunks) {
            void events.return?.();
          }
        },
        (error) => {
          if (
            !(error instanceof Error
              && error.message.includes('ended cleanly (EOF)'))
          ) {
            snapshotError = error;
          }
          void events.return?.();
        },
      );

    try {
      async function* snapshotChunks() {
        for await (const value of events) {
          if (snapshotError !== undefined) throw snapshotError;

          if (value.method === 'HeapProfiler.addHeapSnapshotChunk') {
            if (value.sessionId !== expectedSessionId) continue;

            const chunk = (value.params as { chunk?: string; } | undefined)
              ?.chunk;
            if (!chunk) continue;

            didWriteSnapshotChunk = true;
            yieldedChunks++;
            yield chunk;
            if (didReceiveSnapshotResponse && yieldedChunks >= targetChunks) {
              break;
            }
          }
        }
        if (snapshotError !== undefined) throw snapshotError;
      }

      await pipeline(
        snapshotChunks(),
        createWriteStream(tmpFile, { encoding: 'utf8' }),
        { signal },
      );

      if (!didWriteSnapshotChunk || !didReceiveSnapshotResponse) {
        throw new Error(
          'Failed to capture heap snapshot, no chunks received or timed out.',
        );
      }

      shouldKeepSnapshotFile = true;
    } finally {
      if (!shouldKeepSnapshotFile) {
        await fs.unlink(tmpFile).catch(() => {});
      }
    }

    response.appendLines(`Heap snapshot saved to ${tmpFile}`);
  },
});
