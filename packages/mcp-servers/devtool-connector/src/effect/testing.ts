// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Cause, Effect, Queue, Stream } from "effect";
import { decode, encode, PeertalkError } from "./peertalk.ts";

/**
 * A queue-backed byte connection for deterministic protocol tests.
 * Message helpers exercise the real Peertalk framing codec without OS sockets.
 */
export interface FrameConnection<E = never> {
  readonly readable: Stream.Stream<Uint8Array, E>;
  readonly write: (frame: Uint8Array) => Effect.Effect<void>;
  readonly close: Effect.Effect<void>;
  readonly writes: ReadonlyArray<Uint8Array>;
  readonly takeWrite: Effect.Effect<Uint8Array>;
  readonly pendingWrites: Effect.Effect<number>;
  readonly takeMessage: Effect.Effect<unknown, PeertalkError>;
  readonly send: (message: unknown) => Effect.Effect<void, PeertalkError>;
  readonly sendFrame: (frame: Uint8Array) => Effect.Effect<void>;
  readonly end: Effect.Effect<void>;
  readonly fail: (error: E) => Effect.Effect<void>;
  readonly closeCount: () => number;
}

/** Decodes and validates that `frame` contains exactly one complete Peertalk message. */
export const decodeFrame = Effect.fn("Test.decodeFrame")(
  function*(frame: Uint8Array): Effect.fn.Return<unknown, PeertalkError> {
    const messages = yield* Stream.make(frame).pipe(
      Stream.pipeThroughChannel(decode()),
      Stream.runCollect,
    );
    if (messages.length === 0) {
      return yield* PeertalkError.make({
        operation: "decode",
        reason: "TruncatedFrame",
        message: "Expected one Peertalk message, received an empty frame",
      });
    }
    if (messages.length > 1) {
      return yield* PeertalkError.make({
        operation: "decode",
        reason: "InvalidLength",
        message: `Expected exactly one Peertalk message, received ${messages.length}`,
      });
    }
    return messages[0];
  },
);

/** Creates an in-memory Peertalk byte connection whose lifecycle is controlled by the test. */
export const makeFrameConnection = Effect.fn("Test.makeFrameConnection")(
  function*<E>(): Effect.fn.Return<FrameConnection<E>> {
    const incoming = yield* Queue.unbounded<Uint8Array, E | Cause.Done>();
    const outgoing = yield* Queue.unbounded<Uint8Array>();
    const writes: Array<Uint8Array> = [];
    let closes = 0;

    const end = Queue.end(incoming).pipe(Effect.asVoid);
    const close = Effect.uninterruptible(
      Effect.suspend(() => {
        if (closes > 0) {
          return Effect.void;
        }
        closes += 1;
        return Effect.all([end, Queue.shutdown(outgoing)], { discard: true });
      }),
    );

    return {
      readable: Stream.fromQueue(incoming),
      write: frame =>
        Queue.offer(outgoing, frame).pipe(
          Effect.tap(accepted => (accepted ? Effect.sync(() => void writes.push(frame)) : Effect.void)),
          Effect.asVoid,
        ),
      close,
      writes,
      takeWrite: Queue.take(outgoing),
      pendingWrites: Queue.size(outgoing),
      takeMessage: Queue.take(outgoing).pipe(Effect.flatMap(decodeFrame)),
      send: message => Effect.flatMap(encode(message), frame => Queue.offer(incoming, frame)).pipe(Effect.asVoid),
      sendFrame: frame => Queue.offer(incoming, frame).pipe(Effect.asVoid),
      end,
      fail: error => Queue.fail(incoming, error).pipe(Effect.asVoid),
      closeCount: () => closes,
    };
  },
);
