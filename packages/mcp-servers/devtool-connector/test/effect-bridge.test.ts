// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Effect, Exit, Fiber, Option, Scope, Stream } from "effect";
import assert from "node:assert/strict";
import { ReadableStream, WritableStream } from "node:stream/web";
import test from "node:test";
import {
  connectLegacyTransport,
  LegacyTransportConnectError,
  provideLegacyProtocolConnection,
  toLegacyConnection,
} from "../src/effect/bridge.ts";
import {
  connect,
  ConnectionTransportError,
  connectMessages,
  type MessageConnection,
  ProtocolConnection,
} from "../src/effect/connection.ts";
import { PeertalkError } from "../src/effect/peertalk.ts";
import { makeFrameConnection } from "../src/effect/testing.ts";
import type { Connection as LegacyConnection, TargetTransport } from "../src/transport/transport.ts";

interface MockLegacyPair {
  readonly connection: LegacyConnection<unknown, unknown>;
  readonly push: (msg: unknown) => void;
  readonly closeInbound: () => void;
  readonly written: Array<unknown>;
  readonly disposedCount: () => number;
}

function makeMockLegacyConnection(): MockLegacyPair {
  let controller: ReadableStreamDefaultController<unknown> | undefined;
  let disposed = 0;
  const written: Array<unknown> = [];

  const readable = new ReadableStream<unknown>({
    start(ctrl) {
      controller = ctrl;
    },
  });

  const writable = new WritableStream<unknown>({
    write(chunk) {
      written.push(chunk);
    },
  });

  const connection: LegacyConnection<unknown, unknown> = {
    readable,
    writable,
    async [Symbol.asyncDispose]() {
      disposed += 1;
      try {
        controller?.close();
      } catch {
        // already closed or errored
      }
    },
  };

  return {
    connection,
    push: msg => controller?.enqueue(msg),
    closeInbound: () => controller?.close(),
    written,
    disposedCount: () => disposed,
  };
}

function makeMockTransport(
  impl: (
    options: { deviceId: string; port: number | string; signal?: AbortSignal | undefined },
  ) => Promise<LegacyConnection<unknown, unknown>>,
): TargetTransport {
  return {
    id: "mock-transport",
    async listAvailableTargets() {
      return [];
    },
    async close() {},
    connect<TInput = unknown, TOutput = unknown>(options: {
      deviceId: string;
      port: number | string;
      signal?: AbortSignal | undefined;
    }) {
      return impl(options) as Promise<LegacyConnection<TOutput, TInput>>;
    },
  };
}

test("connectLegacyTransport exchanges correlated requests and disposes cleanly while reader is idle", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const pair = makeMockLegacyConnection();
      const transport = makeMockTransport(async () => pair.connection);

      yield* Effect.scoped(
        Effect.gen(function*() {
          const conn = yield* connectLegacyTransport(transport, {
            deviceId: "dev-1",
            port: 8901,
          });

          const req = yield* conn.request(
            { id: 42, cmd: "ping" },
            msg => {
              const m = msg as { id?: number; reply?: string };
              return m.id === 42 ? Option.some(m.reply ?? "") : Option.none();
            },
          ).pipe(Effect.forkChild);

          yield* Effect.yieldNow;
          assert.deepEqual(pair.written, [{ id: 42, cmd: "ping" }]);

          pair.push({ id: 42, reply: "pong" });
          const result = yield* Fiber.join(req);
          assert.equal(result, "pong");
        }),
      );

      // Scope closed while reader was idle: must have disposed without hanging
      assert.equal(pair.disposedCount(), 1);
    }),
  ));

test("connectLegacyTransport setupTimeout only applies during dial, not after dial succeeds", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function*() {
        let capturedSignal: AbortSignal | undefined;
        const pair = makeMockLegacyConnection();
        const transport = makeMockTransport(async opts => {
          capturedSignal = opts.signal;
          return pair.connection;
        });

        const conn = yield* connectLegacyTransport(transport, {
          deviceId: "dev-1",
          port: 8901,
          setupTimeout: "30 millis",
        });

        yield* Effect.sleep("80 millis");

        assert.equal(capturedSignal?.aborted ?? false, false);
        assert.equal(yield* conn.isClosed, false);

        const req = yield* conn.request(
          { id: 7 },
          msg => ((msg as { id?: number }).id === 7 ? Option.some("alive") : Option.none()),
        ).pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        pair.push({ id: 7 });
        assert.equal(yield* Fiber.join(req), "alive");
      }),
    ),
  ));

test("connectLegacyTransport times out hanging dial, aborts signal, and disposes non-cooperative late connection", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function*() {
        let signalAborted = false;
        let resolveLate: ((conn: LegacyConnection<unknown, unknown>) => void) | undefined;
        const latePair = makeMockLegacyConnection();
        const transport = makeMockTransport(
          opts =>
            new Promise(resolve => {
              resolveLate = resolve;
              opts.signal?.addEventListener("abort", () => {
                signalAborted = true;
              });
            }),
        );

        const exit = yield* Effect.exit(
          connectLegacyTransport(transport, {
            deviceId: "dev-hang",
            port: 8902,
            setupTimeout: "30 millis",
          }),
        );

        assert.equal(Exit.isFailure(exit), true);
        if (Exit.isFailure(exit)) {
          const failure = exit.cause.reasons.find(r => r._tag === "Fail");
          assert.ok(failure && failure._tag === "Fail");
          assert.ok(failure.error instanceof LegacyTransportConnectError);
          assert.equal(failure.error.reason, "ConnectTimeout");
          assert.equal(failure.error.transportId, "mock-transport");
          assert.equal(failure.error.deviceId, "dev-hang");
          assert.equal(failure.error.port, 8902);
        }
        assert.equal(signalAborted, true);

        // Non-cooperative transport resolves after timeout: socket must still be disposed once
        resolveLate?.(latePair.connection);
        yield* Effect.sleep("10 millis");
        assert.equal(latePair.disposedCount(), 1);
      }),
    ),
  ));

test("connectLegacyTransport caller interruption aborts hung dial without setupTimeout and disposes late connection", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function*() {
        let signalAborted = false;
        let resolveLate: ((conn: LegacyConnection<unknown, unknown>) => void) | undefined;
        const latePair = makeMockLegacyConnection();
        const transport = makeMockTransport(
          opts =>
            new Promise(resolve => {
              resolveLate = resolve;
              opts.signal?.addEventListener("abort", () => {
                signalAborted = true;
              });
            }),
        );

        const dialFiber = yield* Effect.forkChild(
          connectLegacyTransport(transport, {
            deviceId: "dev-cancel",
            port: 8904,
          }),
        );
        yield* Effect.yieldNow;
        assert.equal(signalAborted, false);

        yield* Fiber.interrupt(dialFiber);
        const interruptExit = yield* Fiber.await(dialFiber);
        assert.equal(Exit.isFailure(interruptExit), true);
        assert.equal(signalAborted, true);

        resolveLate?.(latePair.connection);
        yield* Effect.sleep("10 millis");
        assert.equal(latePair.disposedCount(), 1);
      }),
    ),
  ));

test("provideLegacyProtocolConnection provides ProtocolConnection with protocolClientId", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const pair = makeMockLegacyConnection();
      const transport = makeMockTransport(async () => pair.connection);
      const layer = provideLegacyProtocolConnection(transport, {
        deviceId: "dev-proto",
        port: 8903,
        protocolClientId: "client-99",
      });

      const clientId = yield* Effect.gen(function*() {
        const proto = yield* ProtocolConnection;
        yield* proto.send({ hello: "world" });
        return proto.protocolClientId;
      }).pipe(Effect.provide(layer));

      assert.equal(clientId, "client-99");
      assert.deepEqual(pair.written, [{ hello: "world" }]);
      assert.equal(pair.disposedCount(), 1);
    }),
  ));

test("toLegacyConnection round-trips, wakes backpressured reader on dispose, and rejects post-dispose writes without closing shared connection", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function*() {
        const frames = yield* makeFrameConnection<never>();
        const conn = yield* connect(Effect.succeed(frames));
        let onDisposeCalls = 0;

        const legacy = yield* toLegacyConnection<{ ping: number }, { pong: number }>(conn, {
          onDispose: Effect.gen(function*() {
            yield* Effect.sleep("15 millis");
            onDisposeCalls += 1;
          }),
        });

        const writer = legacy.writable.getWriter();
        const reader = legacy.readable.getReader();

        yield* Effect.promise(() => writer.write({ ping: 1 }));
        const outbound = yield* frames.takeMessage;
        assert.deepEqual(outbound, { ping: 1 });

        yield* frames.send({ pong: 1 });
        const inbound = yield* Effect.promise(() => reader.read());
        assert.equal(inbound.done, false);
        assert.deepEqual(inbound.value, { pong: 1 });

        reader.releaseLock();

        // Fill readable queue without pulling to create backpressure
        for (let i = 0; i < 20; i++) {
          yield* frames.send({ pong: i + 2 });
        }
        yield* Effect.yieldNow;

        // Concurrent disposals must both await the first onDispose completion
        let firstResolved = false;
        let secondSawOnDispose = false;
        yield* Effect.promise(() =>
          Promise.all([
            legacy[Symbol.asyncDispose]().then(() => {
              firstResolved = true;
            }),
            legacy[Symbol.asyncDispose]().then(() => {
              secondSawOnDispose = onDisposeCalls === 1;
            }),
          ])
        );
        assert.equal(firstResolved, true);
        assert.equal(secondSawOnDispose, true);
        assert.equal(onDisposeCalls, 1);

        // Post-dispose writes reject cleanly while keeping shared Connection alive
        yield* Effect.promise(() => assert.rejects(() => writer.write({ ping: 99 })));
        writer.releaseLock();
        assert.equal(yield* conn.isClosed, false);

        // writable.close() on a second adapter also converges on onDispose
        let secondDisposeCalls = 0;
        const legacy2 = yield* toLegacyConnection(conn, {
          onDispose: Effect.sync(() => {
            secondDisposeCalls += 1;
          }),
        });
        yield* Effect.promise(() => legacy2.writable.close());
        assert.equal(secondDisposeCalls, 1);
      }),
    ),
  ));

test("toLegacyConnection delivers PeertalkError and transport read failures to reader before disposing once", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      // 1. Malformed Peertalk JSON frame ("#") rejects reader.read() instead of returning { done: true }
      yield* Effect.scoped(
        Effect.gen(function*() {
          const frames = yield* makeFrameConnection<never>();
          const conn = yield* connect(Effect.succeed(frames));
          let disposed = 0;
          const legacy = yield* toLegacyConnection(conn, {
            onDispose: Effect.sync(() => {
              disposed += 1;
            }),
          });
          const reader = legacy.readable.getReader();

          const badPayload = new TextEncoder().encode("#");
          const rawFrame = new Uint8Array(20 + badPayload.byteLength);
          const header = new DataView(rawFrame.buffer);
          header.setUint32(0, 1);
          header.setUint32(4, 101);
          header.setUint32(8, 0);
          header.setUint32(12, badPayload.byteLength + 4);
          header.setUint32(16, badPayload.byteLength);
          rawFrame.set(badPayload, 20);
          yield* frames.sendFrame(rawFrame);

          const rejected = yield* Effect.promise(() =>
            reader.read().then(
              res => ({ ok: true as const, res }),
              err => ({ ok: false as const, err }),
            )
          );
          assert.equal(rejected.ok, false);
          if (!rejected.ok) {
            assert.ok(rejected.err instanceof PeertalkError);
            assert.equal(rejected.err.reason, "InvalidJson");
          }
          reader.releaseLock();
          yield* Effect.sleep("10 millis");
          assert.equal(disposed, 1);
        }),
      );

      // 2. Remote socket read reset rejects reader.read() with ConnectionTransportError
      yield* Effect.scoped(
        Effect.gen(function*() {
          const frames = yield* makeFrameConnection<Error>();
          const conn = yield* connect(Effect.succeed(frames));
          let disposed = 0;
          const legacy = yield* toLegacyConnection(conn, {
            onDispose: Effect.sync(() => {
              disposed += 1;
            }),
          });
          const reader = legacy.readable.getReader();
          yield* frames.fail(new Error("ECONNRESET"));

          yield* Effect.promise(() =>
            assert.rejects(
              () => reader.read(),
              (err: unknown) => err instanceof ConnectionTransportError && err.operation === "read",
            )
          );
          reader.releaseLock();
          yield* Effect.sleep("10 millis");
          assert.equal(disposed, 1);
        }),
      );

      // 3. Clean remote EOF resolves { done: true } and disposes once; readable.cancel() also disposes once
      yield* Effect.scoped(
        Effect.gen(function*() {
          const frames = yield* makeFrameConnection<never>();
          const conn = yield* connect(Effect.succeed(frames));
          let disposed = 0;
          const legacy = yield* toLegacyConnection(conn, {
            onDispose: Effect.sync(() => {
              disposed += 1;
            }),
          });
          const reader = legacy.readable.getReader();
          yield* frames.close;
          const eof = yield* Effect.promise(() => reader.read());
          assert.equal(eof.done, true);
          reader.releaseLock();
          yield* Effect.sleep("10 millis");
          assert.equal(disposed, 1);
        }),
      );

      yield* Effect.scoped(
        Effect.gen(function*() {
          const frames = yield* makeFrameConnection<never>();
          const conn = yield* connect(Effect.succeed(frames));
          let disposed = 0;
          const legacy = yield* toLegacyConnection(conn, {
            onDispose: Effect.sync(() => {
              disposed += 1;
            }),
          });
          yield* Effect.promise(() => legacy.readable.cancel("user cancelled"));
          assert.equal(disposed, 1);
        }),
      );
    }),
  ));

test("borrowed toLegacyConnection abort or asyncDispose ends caller write without closing shared Connection", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function*() {
        const inbound = new ReadableStream<unknown>();
        let releaseGate!: () => void;
        let writeStarted!: () => void;
        const gateStarted = new Promise<void>(r => {
          writeStarted = r;
        });
        let gateOpen = false;
        const gatePromise = new Promise<void>(r => {
          releaseGate = () => {
            gateOpen = true;
            r();
          };
        });
        const written: unknown[] = [];

        const raw: MessageConnection<never> = {
          readable: Stream.fromReadableStream({
            evaluate: () => inbound as unknown as globalThis.ReadableStream<unknown>,
            onError: () => undefined as never,
          }),
          write: message =>
            Effect.promise(async () => {
              writeStarted();
              if (!gateOpen) {
                await gatePromise;
              }
              written.push(message);
            }),
          close: Effect.void,
        };

        const shared = yield* connectMessages(Effect.succeed(raw));
        const adapterA = yield* toLegacyConnection(shared);
        const adapterB = yield* toLegacyConnection(shared);

        const writerA = adapterA.writable.getWriter();
        const pendingWriteA = writerA.write({ from: "A" });
        yield* Effect.promise(() => gateStarted);

        // Borrower A aborts while write is gated: A ends immediately, shared stays open!
        yield* Effect.promise(() => writerA.abort(new Error("borrower A cancelled")));
        yield* Effect.promise(() => assert.rejects(() => pendingWriteA));
        writerA.releaseLock();
        assert.equal(yield* shared.isClosed, false);

        // Release physical gate: Borrower B still sends & receives on the shared Connection
        releaseGate();
        const writerB = adapterB.writable.getWriter();
        yield* Effect.promise(() => writerB.write({ from: "B" }));
        writerB.releaseLock();
        assert.deepEqual(written, [{ from: "A" }, { from: "B" }]);
        assert.equal(yield* shared.isClosed, false);

        // Also verify asyncDispose() wakes a gated borrower write promptly
        gateOpen = false;
        let releaseGate2!: () => void;
        let writeStarted2!: () => void;
        const gateStarted2 = new Promise<void>(r => {
          writeStarted2 = r;
        });
        const gatePromise2 = new Promise<void>(r => {
          releaseGate2 = r;
        });
        const raw2: MessageConnection<never> = {
          readable: Stream.never,
          write: () =>
            Effect.promise(async () => {
              writeStarted2();
              await gatePromise2;
            }),
          close: Effect.void,
        };
        const shared2 = yield* connectMessages(Effect.succeed(raw2));
        const adapterC = yield* toLegacyConnection(shared2);
        const writerC = adapterC.writable.getWriter();
        const pendingWriteC = writerC.write({ from: "C" });
        yield* Effect.promise(() => gateStarted2);
        yield* Effect.promise(() => adapterC[Symbol.asyncDispose]());
        yield* Effect.promise(() => assert.rejects(() => pendingWriteC));
        writerC.releaseLock();
        assert.equal(yield* shared2.isClosed, false);
        releaseGate2();
      }),
    ),
  ));

test("owned toLegacyConnection whose onDispose closes parentScope still rejects awaiting reader with PeertalkError", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const parentScope = Scope.makeUnsafe();
      let parentClosedCount = 0;
      yield* Scope.addFinalizer(
        parentScope,
        Effect.sync(() => {
          parentClosedCount += 1;
        }),
      );

      const frames = yield* makeFrameConnection<never>().pipe(
        Effect.provideService(Scope.Scope, parentScope),
      );
      const conn = yield* connect(Effect.succeed(frames)).pipe(
        Effect.provideService(Scope.Scope, parentScope),
      );
      const legacy = yield* toLegacyConnection(conn, {
        owned: true,
        onDispose: Scope.close(parentScope, Exit.void),
      }).pipe(
        Effect.provideService(Scope.Scope, parentScope),
      );

      const reader = legacy.readable.getReader();
      const pendingRead = reader.read().then(
        res => ({ ok: true as const, res }),
        err => ({ ok: false as const, err }),
      );
      yield* Effect.yieldNow;

      const badPayload = new TextEncoder().encode("#");
      const rawFrame = new Uint8Array(20 + badPayload.byteLength);
      const header = new DataView(rawFrame.buffer);
      header.setUint32(0, 1);
      header.setUint32(4, 101);
      header.setUint32(8, 0);
      header.setUint32(12, badPayload.byteLength + 4);
      header.setUint32(16, badPayload.byteLength);
      rawFrame.set(badPayload, 20);
      yield* frames.sendFrame(rawFrame);

      const outcome = yield* Effect.promise(() => pendingRead);
      assert.equal(outcome.ok, false);
      if (!outcome.ok) {
        assert.ok(outcome.err instanceof PeertalkError);
        assert.equal(outcome.err.reason, "InvalidJson");
      }
      reader.releaseLock();
      yield* Effect.sleep("10 millis");
      assert.equal(parentClosedCount, 1);
    }),
  ));
