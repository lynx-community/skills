// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { CDPSessionMessage, Connector } from '@lynx-js/devtool-connector';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildReactLynxOutboundFrame as buildOutboundFrame,
  type PreactEnvelope,
  runReactLynxSession,
} from '../../mcp-servers/devtool-connector/src/command/reactlynx/session.ts';

test('does not send a snapshot follow-up after the hard deadline', async () => {
  const outboundTypes: string[] = [];
  let afterSnapshotCalls = 0;
  const connector = {
    async openCDPSession() {
      return {
        closed: new Promise<void>(() => {}),
        on() {
          return () => {};
        },
        onAny() {
          return () => {};
        },
        send() {},
        call(_method: string, params?: unknown) {
          const envelope = JSON.parse(
            (params as { data: string; }).data,
          ) as PreactEnvelope;
          outboundTypes.push(envelope.type);
          return new Promise(() => {});
        },
        async close() {},
        async [Symbol.asyncDispose]() {},
      };
    },
  } as unknown as Connector;

  await runReactLynxSession({
    connector,
    clientId: 'device:8901',
    sessionId: 1,
    outbound: [buildOutboundFrame('refresh')],
    afterSnapshot: () => {
      afterSnapshotCalls += 1;
      return ['inspect', 84];
    },
    snapshotIdleMs: 100,
    maxMs: 20,
  });

  assert.equal(afterSnapshotCalls, 0);
  assert.deepEqual(outboundTypes, ['init', 'refresh']);
});

test('preserves the session failure reason instead of enqueueing a follow-up', async () => {
  const cancellation = new Error('device stream stopped accepting input');
  const outboundTypes: string[] = [];
  let afterSnapshotCalls = 0;
  const connector = {
    async openCDPSession() {
      let rejectClosed!: (reason: unknown) => void;
      const closed = new Promise<void>((_resolve, reject) => {
        rejectClosed = reject;
      });
      closed.catch(() => {});
      return {
        closed,
        on() {
          return () => {};
        },
        onAny() {
          return () => {};
        },
        send() {},
        call(_method: string, params?: unknown) {
          const envelope = JSON.parse(
            (params as { data: string; }).data,
          ) as PreactEnvelope;
          outboundTypes.push(envelope.type);
          if (outboundTypes.length === 2) {
            queueMicrotask(() => rejectClosed(cancellation));
          }
          return new Promise(() => {});
        },
        async close() {},
        async [Symbol.asyncDispose]() {},
      };
    },
  } as unknown as Connector;

  let caught: unknown;
  try {
    await runReactLynxSession({
      connector,
      clientId: 'device:8901',
      sessionId: 1,
      outbound: [buildOutboundFrame('refresh')],
      afterSnapshot: () => {
        afterSnapshotCalls += 1;
        return ['inspect', 84];
      },
      snapshotIdleMs: 1,
    });
  } catch (error) {
    caught = error;
  }

  assert.equal(caught, cancellation);
  assert.equal(afterSnapshotCalls, 0);
  assert.deepEqual(outboundTypes, ['init', 'refresh']);
});

test('keeps the pending read after follow-up idle while awaiting an explicit envelope', async () => {
  const outboundTypes: string[] = [];
  let closed = false;
  let replyTimer: NodeJS.Timeout | undefined;
  const connector = {
    async openCDPSession() {
      const anyListeners = new Set<(message: CDPSessionMessage) => void>();
      const close = async () => {
        closed = true;
        if (replyTimer) clearTimeout(replyTimer);
      };
      return {
        closed: new Promise<void>(() => {}),
        on() {
          return () => {};
        },
        onAny(listener: (message: CDPSessionMessage) => void) {
          anyListeners.add(listener);
          return () => anyListeners.delete(listener);
        },
        send() {},
        call(_method: string, params?: unknown) {
          const envelope = JSON.parse(
            (params as { data: string; }).data,
          ) as PreactEnvelope;
          outboundTypes.push(envelope.type);
          if (envelope.type === 'inspect') {
            replyTimer = setTimeout(() => {
              if (closed) return;
              const event: CDPSessionMessage = {
                method: 'Lynx.onVMEvent',
                params: {
                  event: 'PreactDevtools',
                  data: JSON.stringify({
                    source: 'preact-page-hook',
                    type: 'inspect-result',
                    data: { id: 84 },
                  }),
                },
              };
              for (const listener of [...anyListeners]) listener(event);
            }, 25);
          }
          return new Promise(() => {});
        },
        close,
        [Symbol.asyncDispose]: close,
      };
    },
  } as unknown as Connector;

  let receivedReply = false;
  await runReactLynxSession({
    connector,
    clientId: 'device:8901',
    sessionId: 1,
    outbound: [buildOutboundFrame('refresh')],
    afterSnapshot: () => ['inspect', 84],
    snapshotIdleMs: 5,
    idleMs: 5,
    maxMs: 250,
    awaitEnvelope: true,
    onEnvelope: (envelope) => {
      if (envelope.type !== 'inspect-result') return 'continue';
      receivedReply = true;
      return 'stop';
    },
  });

  assert.equal(receivedReply, true);
  assert.deepEqual(outboundTypes, ['init', 'refresh', 'inspect']);
});
