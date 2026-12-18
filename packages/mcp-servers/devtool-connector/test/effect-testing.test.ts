// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Cause, Effect, Exit, Fiber, Option, Stream } from "effect";
import assert from "node:assert/strict";
import test from "node:test";
import { decodeFrame, encode, makeFrameConnection } from "../src/effect/index.ts";

test("frame connection captures writes and exchanges real Peertalk messages", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const connection = yield* makeFrameConnection<never>();

      yield* connection.write(yield* encode({ id: 1, method: "Runtime.enable" }));
      assert.deepEqual(yield* connection.takeMessage, { id: 1, method: "Runtime.enable" });
      assert.equal(connection.writes.length, 1);

      yield* connection.send({ id: 2, result: { ok: true } });
      const inbound = yield* connection.readable.pipe(Stream.runHead);
      assert(Option.isSome(inbound));
      if (Option.isSome(inbound)) {
        assert.deepEqual(yield* decodeFrame(inbound.value), { id: 2, result: { ok: true } });
      }
    }),
  ));

test("frame connection closes idempotently and terminates readable cleanly", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const connection = yield* makeFrameConnection<never>();

      yield* connection.close;
      yield* connection.close;
      assert.equal(connection.closeCount(), 1);
      assert.deepEqual(yield* connection.readable.pipe(Stream.runCollect), []);
    }),
  ));

test("frame connection close interrupts pending outbound readers and drops subsequent writes", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const connection = yield* makeFrameConnection<never>();
      const waiter = yield* connection.takeWrite.pipe(Effect.forkChild);
      yield* Effect.yieldNow;

      yield* connection.close;
      const exit = yield* Fiber.await(waiter);
      assert(Exit.isFailure(exit));
      assert(Cause.hasInterruptsOnly(exit.cause));

      yield* connection.write(new Uint8Array([1]));
      assert.deepEqual(connection.writes, []);
    }),
  ));

test("frame connection propagates remote stream failures intact", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const error = new Error("socket reset by peer");
      const connection = yield* makeFrameConnection<Error>();

      const failed = yield* connection.fail(error).pipe(Effect.exit);
      assert(Exit.isSuccess(failed));
      const exit = yield* connection.readable.pipe(Stream.runCollect, Effect.exit);
      assert(Exit.isFailure(exit));
      assert.strictEqual(Cause.squash(exit.cause), error);
    }),
  ));

test("decodeFrame rejects empty and multi-frame byte buffers with PeertalkError", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const emptyError = yield* decodeFrame(new Uint8Array(0)).pipe(Effect.flip);
      assert.equal(emptyError._tag, "PeertalkError");
      assert.equal(emptyError.reason, "TruncatedFrame");

      const first = yield* encode({ id: 1 });
      const second = yield* encode({ id: 2 });
      const combined = new Uint8Array(first.length + second.length);
      combined.set(first, 0);
      combined.set(second, first.length);

      const multiError = yield* decodeFrame(combined).pipe(Effect.flip);
      assert.equal(multiError._tag, "PeertalkError");
      assert.equal(multiError.reason, "InvalidLength");
    }),
  ));
