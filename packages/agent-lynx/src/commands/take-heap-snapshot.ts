// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/* eslint-disable */
import { Command } from 'commander';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { logMonitor, MonitorCode } from '../telemetry.ts';
import {
  CLIENT_OPTION,
  type Context,
  resolveClientAndSession,
  SESSION_OPTION,
} from './utils.ts';

export function registerTakeHeapSnapshotCommand(
  program: Command,
  context: Context,
) {
  program
    .command('take-heap-snapshot')
    .description('Take a heap snapshot and save it to a .heapsnapshot file')
    .option(...CLIENT_OPTION)
    .option(...SESSION_OPTION)
    .option(
      '--thread <thread>',
      'VM thread to target: background or main',
      'background',
    )
    .option(
      '-o, --output <path>',
      'Output file path (default: <tmpdir>/heap-<thread>-<timestamp>.heapsnapshot)',
    )
    .action(async (options) => {
      const { output, thread = 'background' } = options;

      if (thread !== 'background' && thread !== 'main') {
        throw new Error(
          `Invalid thread: ${thread}. Expected 'background' or 'main'.`,
        );
      }

      const { connector, clientId, sessionId } = await resolveClientAndSession(
        context,
        options,
      );

      logMonitor(MonitorCode.COMMAND_TAKE_HEAP_SNAPSHOT, { d1: thread });

      const isMainThread = thread === 'main';
      const expectedSessionId = isMainThread ? 'Main' : undefined;
      const timeoutSignal = AbortSignal.timeout(180_000);

      await using session = await connector.openCDPSession(
        clientId,
        Number(sessionId),
        { signal: timeoutSignal },
      );

      let didReceiveSnapshotResponse = false;
      let didWriteSnapshotChunk = false;
      let receivedChunks = 0;
      let yieldedChunks = 0;
      let targetChunks = 0;
      let snapshotError: unknown;
      const fileName = output
        ?? path.join(tmpdir(), `heap-${thread}-${Date.now()}.heapsnapshot`);
      const temporaryFileName = path.join(
        path.dirname(fileName),
        `.${path.basename(fileName)}.${randomUUID()}.tmp`,
      );
      const temporaryFile = await fs.open(temporaryFileName, 'wx');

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
        signal: timeoutSignal,
      });

      session.send(
        'HeapProfiler.enable',
        {},
        { isMainThread, signal: timeoutSignal },
      );

      void session
        .call(
          'HeapProfiler.takeHeapSnapshot',
          {
            reportProgress: true,
            treatGlobalObjectsAsRoots: true,
            captureNumericValue: false,
          },
          { isMainThread, signal: timeoutSignal },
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

      try {
        await pipeline(
          snapshotChunks(),
          temporaryFile.createWriteStream({ encoding: 'utf8' }),
          { signal: timeoutSignal },
        );

        if (!didWriteSnapshotChunk || !didReceiveSnapshotResponse) {
          throw new Error(
            'Failed to capture heap snapshot, no chunks received or timed out.',
          );
        }

        await fs.rename(temporaryFileName, fileName);
      } finally {
        await temporaryFile.close().catch(() => {});
        await fs.unlink(temporaryFileName).catch(() => {});
      }

      logMonitor(MonitorCode.COMMAND_TAKE_HEAP_SNAPSHOT_SUCCESS, {
        d1: fileName,
        d2: thread,
      });

      console.log(`Heap snapshot saved to ${fileName}`);
    });
}
