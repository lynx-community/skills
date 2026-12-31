// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Cause, Deferred, Effect, Exit, Fiber, Option, Queue, Stream } from "effect";
import assert from "node:assert/strict";
import test from "node:test";
import {
  connect,
  ConnectionClosed,
  ConnectionTransportError,
  connectMessages,
  makeCustomizedEnvelope,
  makeRequestIdAllocator,
  MAX_PROTOCOL_REQUEST_ID,
  type MessageConnection,
} from "../src/effect/connection.ts";
import { makeFrameConnection } from "../src/effect/testing.ts";

test("connect correlates out-of-order responses over real Peertalk byte frames", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function*() {
        const frames = yield* makeFrameConnection<never>();
        const conn = yield* connect(Effect.succeed(frames));

        const req1 = yield* conn.request(
          makeCustomizedEnvelope(1, "CDP", { id: 1 }),
          msg => {
            const m = msg as { id?: number; value?: string };
            return m.id === 1 ? Option.some(m.value ?? "") : Option.none();
          },
        ).pipe(Effect.forkChild);

        const req2 = yield* conn.request(
          makeCustomizedEnvelope(1, "CDP", { id: 2 }),
          msg => {
            const m = msg as { id?: number; value?: string };
            return m.id === 2 ? Option.some(m.value ?? "") : Option.none();
          },
        ).pipe(Effect.forkChild);

        const outbound1 = yield* frames.takeMessage;
        const outbound2 = yield* frames.takeMessage;
        assert.ok(outbound1);
        assert.ok(outbound2);

        // Reply in reverse order (id 2 before id 1)
        yield* frames.send({ id: 2, value: "second" });
        yield* frames.send({ id: 1, value: "first" });

        assert.equal(yield* Fiber.join(req2), "second");
        assert.equal(yield* Fiber.join(req1), "first");
      }),
    ),
  ));

test("caller interruption while awaiting response keeps shared connection alive unless closeOnInterruptAfterSend is set", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function*() {
        const frames = yield* makeFrameConnection<never>();
        const conn = yield* connect(Effect.succeed(frames));

        const slow = yield* conn.request(
          { id: 10 },
          msg => ((msg as { id?: number }).id === 10 ? Option.some("done") : Option.none()),
        ).pipe(Effect.forkChild);

        yield* frames.takeMessage;
        yield* Fiber.interrupt(slow);
        assert.equal(yield* conn.isClosed, false);

        // Follow-up request still works on the same connection
        const fast = yield* conn.request(
          { id: 11 },
          msg => ((msg as { id?: number }).id === 11 ? Option.some("still-alive") : Option.none()),
        ).pipe(Effect.forkChild);
        yield* frames.takeMessage;
        yield* frames.send({ id: 11 });
        assert.equal(yield* Fiber.join(fast), "still-alive");

        // Uncorrelated request interrupted after write closes ambiguous connection
        const uncorrelated = yield* conn.request(
          { event: "Initialize", data: 1 },
          msg => ((msg as { event?: string }).event === "Register" ? Option.some(true) : Option.none()),
          { closeOnInterruptAfterSend: "interrupted uncorrelated handshake" },
        ).pipe(Effect.forkChild);
        yield* frames.takeMessage;
        yield* Fiber.interrupt(uncorrelated);

        assert.equal(yield* conn.isClosed, true);
        assert.equal(frames.closeCount(), 1);
      }),
    ),
  ));

test("connectMessages multiplexes subscribers and fails in-flight waiters on EOF or transport error", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      // 1. Subscriber isolation + EOF
      yield* Effect.scoped(
        Effect.gen(function*() {
          const inbound = yield* Queue.unbounded<unknown, never | Cause.Done>();
          const writes: Array<unknown> = [];
          let closedCount = 0;
          const msgConn: MessageConnection<never> = {
            readable: Stream.fromQueue(inbound),
            write: msg => Effect.sync(() => void writes.push(msg)),
            close: Effect.sync(() => {
              closedCount += 1;
            }),
          };

          const conn = yield* connectMessages(Effect.succeed(msgConn));
          const collected = yield* Deferred.make<ReadonlyArray<unknown>>();

          yield* Effect.scoped(
            Effect.gen(function*() {
              const stream = yield* conn.subscribe;
              const readerFiber = yield* stream.pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);
              yield* Effect.yieldNow;
              yield* Queue.offer(inbound, { seq: 1 });
              yield* Queue.offer(inbound, { seq: 2 });
              yield* Deferred.succeed(collected, yield* Fiber.join(readerFiber));
            }),
          );

          assert.deepEqual(yield* Deferred.await(collected), [{ seq: 1 }, { seq: 2 }]);
          // Ending subscriber scope does NOT close the shared connection!
          assert.equal(yield* conn.isClosed, false);
          assert.equal(closedCount, 0);

          // Remote EOF fails pending request with ConnectionClosed
          const waiter = yield* conn.request(
            { ping: 1 },
            () => Option.none(),
          ).pipe(Effect.forkChild);
          yield* Effect.yieldNow;
          yield* Queue.end(inbound);

          const exit = yield* Fiber.await(waiter);
          assert(Exit.isFailure(exit));
          const err = Cause.squash(exit.cause);
          assert.ok(err instanceof ConnectionClosed);
        }),
      );

      // 2. Write transport failure wraps as ConnectionTransportError
      yield* Effect.scoped(
        Effect.gen(function*() {
          const inbound = yield* Queue.unbounded<unknown, Error | Cause.Done>();
          const msgConn: MessageConnection<Error> = {
            readable: Stream.fromQueue(inbound),
            write: () => Effect.fail(new Error("broken pipe")),
            close: Effect.void,
          };
          const conn = yield* connectMessages(Effect.succeed(msgConn));
          const err = yield* conn.send({ hello: "world" }).pipe(Effect.flip);
          assert.ok(err instanceof ConnectionTransportError);
          assert.equal(err.operation, "write");
        }),
      );
    }),
  ));

test("makeRequestIdAllocator stays within signed 32-bit positive integer range and wraps to 1", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const nextId = makeRequestIdAllocator(MAX_PROTOCOL_REQUEST_ID - 1);
      const key = {};
      assert.equal(yield* nextId(key), 0x7FFF_FFFE);
      assert.equal(yield* nextId(key), 0x7FFF_FFFF);
      assert.equal(yield* nextId(key), 1);
      assert.equal(yield* nextId(key), 2);
    }),
  ));

test("connection sustains 1, 10, and 50 concurrent correlated requests alongside a stalled slow subscriber", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function*() {
        const inbound = yield* Queue.unbounded<unknown, never | Cause.Done>();
        const writes: Array<unknown> = [];
        const msgConn: MessageConnection<never> = {
          readable: Stream.fromQueue(inbound),
          write: msg => Effect.sync(() => void writes.push(msg)),
          close: Effect.void,
        };

        const conn = yield* connectMessages(Effect.succeed(msgConn), {
          subscriberBufferCapacity: 64,
        });

        // Stalled subscriber that never pulls from its stream
        const _stalledStream = yield* conn.subscribe;

        for (const concurrency of [1, 10, 50]) {
          writes.length = 0;
          const fibers = yield* Effect.forEach(
            Array.from({ length: concurrency }, (_, idx) => idx + 1),
            id =>
              conn.request(
                makeCustomizedEnvelope(8901, "CDP", {
                  client_id: 8901,
                  session_id: 1,
                  message: { id, method: "Runtime.evaluate" },
                }),
                msg => {
                  const env = msg as {
                    data?: { data?: { message?: string } };
                  };
                  const raw = env.data?.data?.message;
                  if (typeof raw !== "string") return Option.none();
                  const parsed = JSON.parse(raw) as { id?: number; result?: number };
                  return parsed.id === id ? Option.some(parsed.result ?? -1) : Option.none();
                },
                { correlationKey: `CDP:${id}` },
              ).pipe(Effect.forkChild),
          );

          yield* Effect.yieldNow;
          // Pump 200 unrelated high-frequency events while stalled subscriber is inactive
          for (let e = 0; e < 200; e++) {
            yield* Queue.offer(inbound, {
              event: "Customized",
              data: {
                type: "CDP",
                data: { session_id: 1, message: JSON.stringify({ method: "Runtime.consoleAPICalled", params: { e } }) },
              },
            });
          }

          // Cancel the last request when concurrency >= 10 to verify pending map cleanup
          if (concurrency >= 10) {
            const last = fibers.pop()!;
            yield* Fiber.interrupt(last);
          }

          // Reply in reverse order
          for (let id = fibers.length; id >= 1; id--) {
            yield* Queue.offer(inbound, {
              event: "Customized",
              data: {
                type: "CDP",
                data: { session_id: 1, message: JSON.stringify({ id, result: id * 10 }) },
              },
            });
          }

          const results = yield* Effect.forEach(fibers, Fiber.join);
          assert.deepEqual(
            results,
            Array.from({ length: fibers.length }, (_, idx) => (idx + 1) * 10),
          );
        }
      }),
    ),
  ));

test("interrupting uncorrelated request while raw.write is pending closes connection and invokes onClosed", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function*() {
        const writeStarted = yield* Deferred.make<void>();
        const releaseWrite = yield* Deferred.make<void>();
        let onClosedCount = 0;
        let rawCloseCount = 0;

        const msgConn: MessageConnection<never> = {
          readable: Stream.never,
          write: () =>
            Deferred.succeed(writeStarted, undefined).pipe(
              Effect.andThen(Deferred.await(releaseWrite)),
            ),
          close: Effect.sync(() => {
            rawCloseCount += 1;
          }),
        };

        const conn = yield* connectMessages(Effect.succeed(msgConn), {
          terminateOnWriteInterrupt: false,
          onClosed: Effect.sync(() => {
            onClosedCount += 1;
          }),
        });

        const req = yield* conn.request(
          { event: "ListSessions" },
          () => Option.none(),
          { closeOnInterruptAfterSend: "uncorrelated write interrupted" },
        ).pipe(Effect.forkChild);

        yield* Deferred.await(writeStarted);
        yield* Fiber.interrupt(req);

        assert.equal(yield* conn.isClosed, true);
        assert.equal(onClosedCount, 1);
        assert.equal(rawCloseCount, 1);
        yield* Deferred.succeed(releaseWrite, undefined);
      }),
    ),
  ));

test("conn.subscribe({ lossless: true }) delivers 2,500 rapid frames in exact order with 0 drops", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function*() {
        const inbound = yield* Queue.unbounded<unknown, never | Cause.Done>();
        const msgConn: MessageConnection<never> = {
          readable: Stream.fromQueue(inbound),
          write: () => Effect.void,
          close: Effect.void,
        };

        const conn = yield* connectMessages(Effect.succeed(msgConn), {
          subscriberBufferCapacity: 64,
        });

        const total = 2500;
        const stream = yield* conn.subscribe({ lossless: true });
        const consumer = yield* Effect.gen(function*() {
          // Yield briefly so the producer can surge well past the 64-item sliding PubSub capacity.
          yield* Effect.sleep("10 millis");
          return yield* stream.pipe(Stream.take(total), Stream.runCollect);
        }).pipe(Effect.forkChild);

        for (let i = 0; i < total; i++) {
          yield* Queue.offer(inbound, { seq: i });
        }

        const received = yield* Fiber.join(consumer);
        assert.equal(received.length, total);
        for (let i = 0; i < total; i++) {
          assert.deepEqual(received[i], { seq: i });
        }
      }),
    ),
  ));
