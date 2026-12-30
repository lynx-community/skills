// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Effect, Exit, Option, Schema, Stream, type Tracer } from "effect";
import assert from "node:assert/strict";
import test from "node:test";
import { makeObservability, observe } from "../src/effect/observability.ts";
import { decode, decodeSchema, encode, encodeChannel, encodeSchema, PeertalkError } from "../src/effect/peertalk.ts";

const HEADER_SIZE = 20;
const MAX_PAYLOAD_SIZE = 16 * 1024 * 1024;

function findSpan(spans: ReadonlyArray<Tracer.NativeSpan>, name: string): Tracer.NativeSpan {
  const span = spans.find(candidate => candidate.name === name);
  assert.ok(span, `Expected span ${name}`);
  return span;
}

function assertSuccessfulSpan(span: Tracer.NativeSpan): void {
  assert.equal(span.status._tag, "Ended");
  if (span.status._tag === "Ended") {
    assert(Exit.isSuccess(span.status.exit));
  }
}

function assertFailedSpan(span: Tracer.NativeSpan): void {
  assert.equal(span.status._tag, "Ended");
  if (span.status._tag === "Ended") {
    assert(Exit.isFailure(span.status.exit));
  }
}

function assertChildSpan(child: Tracer.NativeSpan, parent: Tracer.NativeSpan): void {
  assert(Option.isSome(child.parent));
  if (Option.isSome(child.parent)) {
    assert.strictEqual(child.parent.value, parent);
  }
}

test("encodes the Peertalk header and UTF-8 JSON payload", () =>
  Effect.runPromise(
    Stream.make({ message: "你好", count: 2 }).pipe(
      Stream.pipeThroughChannel(encodeChannel()),
      Stream.runCollect,
      Effect.map(frames => {
        const frame = frames[0];
        assert.ok(frame);
        const header = new DataView(frame.buffer, frame.byteOffset, HEADER_SIZE);
        const payload = frame.subarray(HEADER_SIZE);

        assert.equal(header.getUint32(0), 1);
        assert.equal(header.getUint32(4), 101);
        assert.equal(header.getUint32(8), 0);
        assert.equal(header.getUint32(12), payload.length + 4);
        assert.equal(header.getUint32(16), payload.length);
        assert.deepEqual(JSON.parse(new TextDecoder().decode(payload)), { message: "你好", count: 2 });
      }),
    ),
  ));

test("keeps unary and channel encoding equivalent and records frame metadata", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const observability = makeObservability();
      const message = { id: 1, text: "Lynx" };
      const unary = yield* observe(encode(message), observability);
      const channelFrames = yield* observe(
        Stream.make(message).pipe(
          Stream.pipeThroughChannel(encodeChannel()),
          Stream.runCollect,
        ),
        observability,
      );
      const channel = channelFrames[0];

      assert.ok(channel);
      assert.deepEqual(channel, unary);

      const encodeSpans = observability.spans.filter(span => span.name === "Peertalk.encode");
      assert.equal(encodeSpans.length, 2);
      for (const span of encodeSpans) {
        assertSuccessfulSpan(span);
        assert.equal(span.attributes.get("peertalk.frame.bytes"), unary.byteLength);
        assert.equal(span.attributes.get("peertalk.payload.bytes"), unary.byteLength - HEADER_SIZE);
      }
      assertSuccessfulSpan(findSpan(observability.spans, "Peertalk.encodeChannel"));
    }),
  ));

test("encodes every channel element in order", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const messages = [{ id: 1 }, { id: 2 }, { id: 3 }];
      const frames = yield* Stream.fromIterable(messages).pipe(
        Stream.pipeThroughChannel(encodeChannel()),
        Stream.runCollect,
      );

      assert.deepEqual(yield* decodeChunks(frames), messages);
    }),
  ));

test("records encoding failure as a failed span without logging the payload", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const observability = makeObservability();
      const circular: { readonly secret: string; self?: unknown } = { secret: "private-payload" };
      circular.self = circular;

      const error = yield* observe(encode(circular), observability).pipe(Effect.flip);
      assertPeertalkError(error, "EncodeFailed");

      assertFailedSpan(findSpan(observability.spans, "Peertalk.encode"));
      const failureLog = observability.logs.find(log => log.annotations["peertalk.operation"] === "encode");
      assert.ok(failureLog);
      assert.equal(failureLog.level, "Debug");
      assert.equal(failureLog.annotations["devtool.component"], "peertalk");
      assert.equal(failureLog.annotations["peertalk.error.reason"], "EncodeFailed");
      assert(
        findSpan(observability.spans, "Peertalk.encode").events.some(([name]) => name === "Peertalk operation failed"),
      );
      const logText = [
        failureLog.level,
        String(failureLog.message),
        ...Object.values(failureLog.annotations).map(String),
        failureLog.spanName,
      ].join(" ");
      assert.doesNotMatch(logText, /private-payload/);
      assert.doesNotMatch(logText, /secret/);
    }),
  ));

test("records decode channel and payload spans as parent and child", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const frame = yield* encodeValue({ id: 1 });
      const observability = makeObservability();
      const messages = yield* observe(
        Stream.make(frame).pipe(
          Stream.pipeThroughChannel(decode()),
          Stream.runCollect,
        ),
        observability,
      );
      assert.deepEqual(messages, [{ id: 1 }]);

      const channelSpan = findSpan(observability.spans, "Peertalk.decode");
      const payloadSpan = findSpan(observability.spans, "Peertalk.decodePayload");
      assertSuccessfulSpan(channelSpan);
      assertSuccessfulSpan(payloadSpan);
      assert(Option.isNone(channelSpan.parent));
      assertChildSpan(payloadSpan, channelSpan);
      assert.equal(payloadSpan.attributes.get("peertalk.payload.bytes"), frame.byteLength - HEADER_SIZE);
    }),
  ));

test("ends both decode spans with failure for invalid JSON", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const observability = makeObservability();
      const invalidJson = makeFrame(new TextEncoder().encode("not json"));
      const error = yield* observe(
        Stream.make(invalidJson).pipe(
          Stream.pipeThroughChannel(decode()),
          Stream.runCollect,
        ),
        observability,
      ).pipe(Effect.flip);
      assertPeertalkError(error, "InvalidJson");

      const channelSpan = findSpan(observability.spans, "Peertalk.decode");
      const payloadSpan = findSpan(observability.spans, "Peertalk.decodePayload");
      assertFailedSpan(channelSpan);
      assertFailedSpan(payloadSpan);
      assertChildSpan(payloadSpan, channelSpan);
    }),
  ));

test("logs channel-level decoding failures", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const observability = makeObservability();
      const error = yield* observe(decodeChunks([new Uint8Array(HEADER_SIZE)]), observability).pipe(Effect.flip);
      assertPeertalkError(error, "InvalidHeader");

      const failureLog = observability.logs.find(log => log.annotations["peertalk.operation"] === "decode");
      assert.ok(failureLog);
      assert.equal(failureLog.annotations["devtool.component"], "peertalk");
      assert.equal(failureLog.annotations["peertalk.error.reason"], "InvalidHeader");
    }),
  ));

test("decodes frames split into one-byte chunks", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const frame = yield* encodeValue({ id: 1 });
      const messages = yield* decodeChunks(Array.from(frame, (_, index) => frame.subarray(index, index + 1)));
      assert.deepEqual(messages, [{ id: 1 }]);
    }),
  ));

test("decodes coalesced frames and views with a non-zero byte offset", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const first = yield* encodeValue({ id: 1 });
      const second = yield* encodeValue(["two"]);
      const storage = new Uint8Array(7 + first.length + second.length);
      storage.set(first, 7);
      storage.set(second, 7 + first.length);

      const messages = yield* decodeChunks([storage.subarray(7)]);
      assert.deepEqual(messages, [{ id: 1 }, ["two"]]);
    }),
  ));

test("compacts buffered bytes before appending the next frame", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const firstMessage = { method: "same-size-frame", params: { value: 1 } };
      const secondMessage = { method: "same-size-frame", params: { value: 2 } };
      const first = yield* encodeValue(firstMessage);
      const second = yield* encodeValue(secondMessage);
      const secondHeaderBytes = 5;
      const firstFragment = new Uint8Array(first.length + secondHeaderBytes);
      firstFragment.set(first);
      firstFragment.set(second.subarray(0, secondHeaderBytes), first.length);

      const messages = yield* decodeChunks([
        firstFragment,
        second.subarray(secondHeaderBytes),
      ]);
      assert.deepEqual(messages, [firstMessage, secondMessage]);
    }),
  ));

test("decodes an 8 MiB payload split into 4 KiB chunks in O(N) time", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const payload = "x".repeat(8 * 1024 * 1024);
      const message = { method: "Page.screencastFrame", params: { data: payload } };
      const encoded = yield* encodeValue(message);
      const fragmentSize = 4 * 1024;
      const fragments = Array.from(
        { length: Math.ceil(encoded.length / fragmentSize) },
        (_, index) => encoded.subarray(index * fragmentSize, (index + 1) * fragmentSize),
      );

      const messages = yield* decodeChunks(fragments);
      assert.deepEqual(messages, [message]);
    }),
  ));

test("does not inspect a trailing frame until downstream requests it", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const first = yield* encodeValue({ id: 1 });
      const invalid = yield* encodeValue({ id: 2 });
      new DataView(invalid.buffer, invalid.byteOffset, HEADER_SIZE).setUint32(0, 2);
      const coalesced = new Uint8Array(first.length + invalid.length);
      coalesced.set(first);
      coalesced.set(invalid, first.length);

      const messages = yield* Stream.make(coalesced).pipe(
        Stream.pipeThroughChannel(decode()),
        Stream.take(1),
        Stream.runCollect,
      );
      assert.deepEqual(messages, [{ id: 1 }]);
    }),
  ));

test("accepts frames whose message length is the complete frame size", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const frame = yield* encodeValue({ event: "Register" });
      new DataView(frame.buffer, frame.byteOffset, HEADER_SIZE).setUint32(12, frame.length);

      const messages = yield* decodeChunks([frame]);
      assert.deepEqual(messages, [{ event: "Register" }]);
    }),
  ));

test("rejects unsupported header fields", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      for (
        const [offset, value] of [
          [0, 2],
          [4, 100],
          [8, 1],
        ] as const
      ) {
        const frame = yield* encodeValue(null);
        new DataView(frame.buffer, frame.byteOffset, HEADER_SIZE).setUint32(offset, value);
        const error = yield* decodeChunks([frame]).pipe(Effect.flip);
        assertPeertalkError(error, "InvalidHeader");
      }
    }),
  ));

test("rejects inconsistent message and payload lengths", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const frame = yield* encodeValue(null);
      new DataView(frame.buffer, frame.byteOffset, HEADER_SIZE).setUint32(12, 4);

      const error = yield* decodeChunks([frame]).pipe(Effect.flip);
      assertPeertalkError(error, "InvalidLength");
    }),
  ));

test("rejects payloads larger than 16 MiB before buffering the payload", () => {
  const frame = makeFrame(new Uint8Array(0));
  const header = new DataView(frame.buffer, frame.byteOffset, HEADER_SIZE);
  header.setUint32(12, MAX_PAYLOAD_SIZE + 5);
  header.setUint32(16, MAX_PAYLOAD_SIZE + 1);

  return Effect.runPromise(
    Effect.gen(function*() {
      const error = yield* decodeChunks([frame]).pipe(Effect.flip);
      assertPeertalkError(error, "FrameTooLarge");
    }),
  );
});

test("rejects encoding payloads larger than 16 MiB", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const oversized = "a".repeat(MAX_PAYLOAD_SIZE + 1);
      const error = yield* encode(oversized).pipe(Effect.flip);
      assertPeertalkError(error, "FrameTooLarge");
    }),
  ));

test("encodeSchema and decodeSchema forward PeertalkCodecOptions maxPayloadSize", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const schema = Schema.Struct({ text: Schema.String });
      const encodeMsg = encodeSchema(schema);
      const decodeMsg = decodeSchema(schema);

      const encodeErr = yield* Stream.make({ text: "hello-world" }).pipe(
        Stream.pipeThroughChannel(encodeMsg({ maxPayloadSize: 8 })),
        Stream.runCollect,
        Effect.flip,
      );
      assertPeertalkError(encodeErr, "FrameTooLarge");

      const frames = yield* Stream.make({ text: "hello-world" }).pipe(
        Stream.pipeThroughChannel(encodeMsg({ maxPayloadSize: 64 })),
        Stream.runCollect,
      );

      const decodeErr = yield* Stream.fromIterable(frames).pipe(
        Stream.pipeThroughChannel(decodeMsg({ maxPayloadSize: 8 })),
        Stream.runCollect,
        Effect.flip,
      );
      assertPeertalkError(decodeErr, "FrameTooLarge");

      const decoded = yield* Stream.fromIterable(frames).pipe(
        Stream.pipeThroughChannel(decodeMsg({ maxPayloadSize: 64 })),
        Stream.runCollect,
      );
      assert.deepEqual(decoded, [{ text: "hello-world" }]);
    }),
  ));

test("distinguishes invalid UTF-8 from invalid JSON", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const utf8Error = yield* decodeChunks([makeFrame(Uint8Array.of(0xc3, 0x28))]).pipe(Effect.flip);
      assertPeertalkError(utf8Error, "InvalidUtf8");

      const jsonError = yield* decodeChunks([makeFrame(new TextEncoder().encode("not json"))]).pipe(Effect.flip);
      assertPeertalkError(jsonError, "InvalidJson");
    }),
  ));

test("reports partial headers and payloads at EOF", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const frame = yield* encodeValue({ value: true });
      for (const partial of [frame.subarray(0, 7), frame.subarray(0, frame.length - 1)]) {
        const error = yield* decodeChunks([partial]).pipe(Effect.flip);
        assertPeertalkError(error, "TruncatedFrame");
      }
    }),
  ));

test("rejects values that JSON cannot encode", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const circular: { self?: unknown } = {};
      circular.self = circular;

      for (const value of [undefined, 1n, circular]) {
        const error = yield* Stream.make(value).pipe(
          Stream.pipeThroughChannel(encodeChannel()),
          Stream.runCollect,
          Effect.flip,
        );
        assertPeertalkError(error, "EncodeFailed");
      }
    }),
  ));

test("composes framing with Schema encoding and decoding", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const Message = Schema.Struct({ id: Schema.Int, name: Schema.String });
      const frames = yield* Stream.make({ id: 1, name: "Lynx" }).pipe(
        Stream.pipeThroughChannel(encodeSchema(Message)()),
        Stream.runCollect,
      );
      const messages = yield* Stream.fromIterable(frames).pipe(
        Stream.pipeThroughChannel(decodeSchema(Message)()),
        Stream.runCollect,
      );

      assert.deepEqual(messages, [{ id: 1, name: "Lynx" }]);
    }),
  ));

test("keeps schema failures distinct from Peertalk protocol failures", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const frame = yield* encodeValue({ id: "not-an-int" });
      const error = yield* Stream.make(frame).pipe(
        Stream.pipeThroughChannel(decodeSchema(Schema.Struct({ id: Schema.Int }))()),
        Stream.runCollect,
        Effect.flip,
      );

      assert.equal(error._tag, "SchemaError");
    }),
  ));

test("preserves upstream failures", () => {
  const upstreamError = { _tag: "UpstreamError" } as const;
  return Effect.runPromise(
    Effect.gen(function*() {
      const error = yield* Stream.fail(upstreamError).pipe(
        Stream.pipeThroughChannel(decode()),
        Stream.runCollect,
        Effect.flip,
      );
      assert.equal(error, upstreamError);
    }),
  );
});

test("creates independent decoder state for each channel run", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const channel = decode();
      const frame = yield* encodeValue({ id: 1 });
      yield* Stream.make(frame.subarray(0, 4)).pipe(
        Stream.pipeThroughChannel(channel),
        Stream.runCollect,
        Effect.flip,
      );

      const messages = yield* Stream.make(frame).pipe(
        Stream.pipeThroughChannel(channel),
        Stream.runCollect,
      );
      assert.deepEqual(messages, [{ id: 1 }]);
    }),
  ));

function encodeValue(value: unknown): Effect.Effect<Uint8Array, never> {
  return encode(value).pipe(Effect.orDie);
}

test("consumes multi-chunk batches incrementally without inspecting unrequested trailing chunks", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const valid = yield* encodeValue({ id: 1 });
      const corrupt = new Uint8Array(HEADER_SIZE);
      new DataView(corrupt.buffer).setUint32(0, 99);

      const messages = yield* Stream.fromArray([valid, corrupt]).pipe(
        Stream.pipeThroughChannel(decode()),
        Stream.take(1),
        Stream.runCollect,
      );
      assert.deepEqual(messages, [{ id: 1 }]);
    }),
  ));

test("propagates upstream failure after buffering a partial header", () => {
  const upstreamError = { _tag: "SocketReset" } as const;
  return Effect.runPromise(
    Effect.gen(function*() {
      const frame = yield* encodeValue({ id: 1 });
      const error = yield* Stream.make(frame.subarray(0, 6)).pipe(
        Stream.concat(Stream.fail(upstreamError)),
        Stream.pipeThroughChannel(decode()),
        Stream.runCollect,
        Effect.flip,
      );
      assert.equal(error, upstreamError);
    }),
  );
});

function decodeChunks(chunks: Iterable<Uint8Array>): Effect.Effect<
  ReadonlyArray<unknown>,
  PeertalkError
> {
  return Stream.fromIterable(chunks).pipe(
    Stream.rechunk(1),
    Stream.pipeThroughChannel(decode()),
    Stream.runCollect,
  );
}

function makeFrame(payload: Uint8Array): Uint8Array {
  const frame = new Uint8Array(HEADER_SIZE + payload.length);
  const header = new DataView(frame.buffer, frame.byteOffset, HEADER_SIZE);
  header.setUint32(0, 1);
  header.setUint32(4, 101);
  header.setUint32(8, 0);
  header.setUint32(12, payload.length + 4);
  header.setUint32(16, payload.length);
  frame.set(payload, HEADER_SIZE);
  return frame;
}

function assertPeertalkError(error: unknown, reason: PeertalkError["reason"]): asserts error is PeertalkError {
  assert.ok(Schema.is(PeertalkError)(error));
  assert.equal(error.reason, reason);
}

test("supports custom PeertalkCodecOptions.maxPayloadSize above 16 MiB", async () => {
  const largeString = "x".repeat(17 * 1024 * 1024);
  const customLimit = { maxPayloadSize: 32 * 1024 * 1024 };
  const frame = await Effect.runPromise(encode({ payload: largeString }, customLimit));
  const decoded = await Effect.runPromise(
    Stream.make(frame).pipe(
      Stream.pipeThroughChannel(decode(customLimit)),
      Stream.runCollect,
    ),
  );
  assert.equal(decoded.length, 1);
  assert.deepEqual(decoded[0], { payload: largeString });
});
