// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Array as Arr, Cause, Channel, Effect, Pull, Schema } from "effect";

const HEADER_SIZE = 20;
const VERSION = 1;
const MESSAGE_TYPE = 101;
const TAG = 0;
const MESSAGE_LENGTH_PREFIX_SIZE = 4;
const MAX_PAYLOAD_SIZE = 16 * 1024 * 1024;
const SHRINK_BUFFER_THRESHOLD = 64 * 1024;
const SHRINK_RETAINED_LIMIT = 4 * 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const JsonString = Schema.fromJsonString(Schema.Unknown);
const encodeJson = Schema.encodeEffect(JsonString);
const decodeJson = Schema.decodeUnknownEffect(JsonString);

export class PeertalkError extends Schema.TaggedError<PeertalkError, { readonly brand: unique symbol }>()(
  "PeertalkError",
  {
    operation: Schema.Literals(["encode", "decode"]),
    reason: Schema.Literals([
      "InvalidHeader",
      "InvalidLength",
      "FrameTooLarge",
      "InvalidUtf8",
      "InvalidJson",
      "TruncatedFrame",
      "EncodeFailed",
    ]),
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

export interface PeertalkCodecOptions {
  readonly maxPayloadSize?: number;
}

/** Encodes one JSON-compatible value into a Peertalk frame. */
export const encode = Effect.fn("Peertalk.encode")(
  function*(value: unknown, options?: PeertalkCodecOptions): Effect.fn.Return<Uint8Array, PeertalkError> {
    const maxPayloadSize = options?.maxPayloadSize ?? MAX_PAYLOAD_SIZE;
    const json = yield* encodeJson(value).pipe(
      Effect.mapError(cause => peertalkError("encode", "EncodeFailed", "Unable to encode Peertalk JSON", cause)),
    );
    const payload = encoder.encode(json);
    if (payload.length > maxPayloadSize) {
      return yield* peertalkError(
        "encode",
        "FrameTooLarge",
        `Peertalk payload exceeds the ${maxPayloadSize}-byte limit: ${payload.length}`,
      );
    }

    const frame = makeFrame(payload);
    yield* Effect.annotateCurrentSpan({
      "peertalk.frame.bytes": frame.byteLength,
      "peertalk.payload.bytes": payload.byteLength,
    });
    return frame;
  },
  Effect.tapError(logPeertalkError),
);

/** Encodes JSON-compatible values into Peertalk frames. */
export const encodeChannel = <IE = never, Done = unknown>(
  options?: PeertalkCodecOptions,
): Channel.Channel<
  Arr.NonEmptyReadonlyArray<Uint8Array>,
  IE | PeertalkError,
  Done,
  Arr.NonEmptyReadonlyArray<unknown>,
  IE,
  Done
> =>
  Channel.identity<Arr.NonEmptyReadonlyArray<unknown>, IE, Done>().pipe(
    Channel.mapEffect(Effect.forEach(value => encode(value, options))),
    Channel.withSpan("Peertalk.encodeChannel"),
  );

/** Encodes schema values before framing them as Peertalk messages. */
export const encodeSchema = <S extends Schema.Constraint>(schema: S) => {
  const encodeValue = Schema.encodeEffect(schema);
  return <IE = never, Done = unknown>(
    options?: PeertalkCodecOptions,
  ): Channel.Channel<
    Arr.NonEmptyReadonlyArray<Uint8Array>,
    Schema.SchemaError | PeertalkError | IE,
    Done,
    Arr.NonEmptyReadonlyArray<S["Type"]>,
    IE,
    Done,
    S["EncodingServices"]
  > =>
    Channel.identity<Arr.NonEmptyReadonlyArray<S["Type"]>, IE, Done>().pipe(
      Channel.mapEffect(Effect.forEach(value => encodeValue(value))),
      Channel.pipeTo(encodeChannel<Schema.SchemaError | IE, Done>(options)),
    );
};

/** Decodes Peertalk byte chunks into untrusted JSON values. */
export const decode = <IE = never, Done = unknown>(
  options?: PeertalkCodecOptions,
): Channel.Channel<
  Arr.NonEmptyReadonlyArray<unknown>,
  IE | PeertalkError,
  Done,
  Arr.NonEmptyReadonlyArray<Uint8Array>,
  IE,
  Done
> => {
  const maxPayloadSize = options?.maxPayloadSize ?? MAX_PAYLOAD_SIZE;
  const channel: Channel.Channel<
    Arr.NonEmptyReadonlyArray<unknown>,
    IE | PeertalkError,
    Done,
    Arr.NonEmptyReadonlyArray<Uint8Array>,
    IE,
    Done
  > = Channel.fromTransform((upstream) =>
    Effect.sync(() => {
      let buffer: Uint8Array = new Uint8Array(0);
      let start = 0;
      let end = 0;
      let pendingBatch: ReadonlyArray<Uint8Array> = [];
      let pendingIndex = 0;

      const pull: Pull.Pull<
        Arr.NonEmptyReadonlyArray<unknown>,
        IE | PeertalkError,
        Done
      > = Effect.suspend(function decodeNext() {
        const buffered = end - start;
        if (buffered < HEADER_SIZE) {
          return readMore();
        }

        const header = new DataView(buffer.buffer, buffer.byteOffset + start, HEADER_SIZE);
        const version = header.getUint32(0);
        const messageType = header.getUint32(4);
        const tag = header.getUint32(8);
        const messageLength = header.getUint32(12);
        const payloadSize = header.getUint32(16);

        if (version !== VERSION || messageType !== MESSAGE_TYPE || tag !== TAG) {
          return decodeFailure(
            "InvalidHeader",
            "Invalid Peertalk header: "
              + `expected version/type/tag ${VERSION}/${MESSAGE_TYPE}/${TAG}, `
              + `received ${version}/${messageType}/${tag}`,
          );
        }
        if (payloadSize > maxPayloadSize) {
          return decodeFailure(
            "FrameTooLarge",
            `Peertalk payload exceeds the ${maxPayloadSize}-byte limit: ${payloadSize}`,
          );
        }

        // Both length conventions are produced by Lynx endpoints. The
        // payload length at offset 16 remains authoritative in either case.
        const prefixedPayloadLength = payloadSize + MESSAGE_LENGTH_PREFIX_SIZE;
        const frameSize = payloadSize + HEADER_SIZE;
        if (messageLength !== prefixedPayloadLength && messageLength !== frameSize) {
          return decodeFailure(
            "InvalidLength",
            `Invalid Peertalk message length: ${messageLength} `
              + `(expected ${prefixedPayloadLength} or ${frameSize})`,
          );
        }

        if (buffered < frameSize) {
          return readMore();
        }

        // Copy the payload out before mutating/compacting or releasing the buffer.
        const payload = buffer.slice(start + HEADER_SIZE, start + frameSize);
        start += frameSize;
        const remaining = end - start;
        if (remaining === 0) {
          start = 0;
          end = 0;
          buffer = new Uint8Array(0);
        } else if (buffer.length > SHRINK_BUFFER_THRESHOLD && remaining <= SHRINK_RETAINED_LIMIT) {
          buffer = buffer.slice(start, end);
          start = 0;
          end = remaining;
        }
        return Effect.map(decodePayload(payload), Arr.of);
      });

      function appendOneChunk(chunk: Uint8Array): void {
        if (chunk.length === 0) {
          return;
        }
        const buffered = end - start;
        if (buffer.length - end < chunk.length) {
          if (buffered + chunk.length <= buffer.length) {
            buffer.copyWithin(0, start, end);
            start = 0;
            end = buffered;
          } else {
            const nextCapacity = Math.max(
              buffered + chunk.length,
              Math.max(HEADER_SIZE, buffer.length * 2),
            );
            const next = new Uint8Array(nextCapacity);
            if (buffered > 0) {
              next.set(buffer.subarray(start, end));
            }
            buffer = next;
            start = 0;
            end = buffered;
          }
        }

        buffer.set(chunk, end);
        end += chunk.length;
      }

      function readMore(): Pull.Pull<
        Arr.NonEmptyReadonlyArray<unknown>,
        IE | PeertalkError,
        Done
      > {
        while (pendingIndex < pendingBatch.length) {
          const nextChunk = pendingBatch[pendingIndex]!;
          pendingIndex += 1;
          if (pendingIndex === pendingBatch.length) {
            pendingBatch = [];
            pendingIndex = 0;
          }
          if (nextChunk.length > 0) {
            appendOneChunk(nextChunk);
            return pull;
          }
        }

        return Pull.matchEffect(upstream, {
          onSuccess: chunks => {
            pendingBatch = chunks;
            pendingIndex = 0;
            return readMore();
          },
          onFailure: Effect.failCause,
          onDone: (done): Pull.Pull<never, PeertalkError, Done> => {
            const remaining = end - start;
            return remaining === 0
              ? Cause.done(done)
              : decodeFailure(
                "TruncatedFrame",
                `Peertalk stream ended with an incomplete frame (${remaining} bytes)`,
              );
          },
        });
      }

      return pull;
    })
  );
  return channel.pipe(Channel.withSpan("Peertalk.decode"));
};

/** Decodes Peertalk frames and validates each JSON value with a schema. */
export const decodeSchema = <S extends Schema.Constraint>(schema: S) => {
  const decodeValue = Schema.decodeUnknownEffect(schema);
  return <IE = never, Done = unknown>(
    options?: PeertalkCodecOptions,
  ): Channel.Channel<
    Arr.NonEmptyReadonlyArray<S["Type"]>,
    Schema.SchemaError | PeertalkError | IE,
    Done,
    Arr.NonEmptyReadonlyArray<Uint8Array>,
    IE,
    Done,
    S["DecodingServices"]
  > =>
    decode<IE, Done>(options).pipe(
      Channel.mapEffect(Effect.forEach(value => decodeValue(value))),
    );
};

const decodePayload = Effect.fn("Peertalk.decodePayload")(
  function*(payload: Uint8Array): Effect.fn.Return<unknown, PeertalkError> {
    const json = yield* Effect.try({
      try: () => decoder.decode(payload),
      catch: cause => peertalkError("decode", "InvalidUtf8", "Invalid Peertalk UTF-8 payload", cause),
    });
    const value = yield* decodeJson(json).pipe(
      Effect.mapError(cause => peertalkError("decode", "InvalidJson", "Invalid Peertalk JSON", cause)),
    );
    yield* Effect.annotateCurrentSpan("peertalk.payload.bytes", payload.byteLength);
    return value;
  },
  Effect.tapError(logPeertalkError),
);

function makeFrame(payload: Uint8Array): Uint8Array {
  const frame = new Uint8Array(HEADER_SIZE + payload.length);
  const header = new DataView(frame.buffer, frame.byteOffset, HEADER_SIZE);
  header.setUint32(0, VERSION);
  header.setUint32(4, MESSAGE_TYPE);
  header.setUint32(8, TAG);
  header.setUint32(12, payload.length + MESSAGE_LENGTH_PREFIX_SIZE);
  header.setUint32(16, payload.length);
  frame.set(payload, HEADER_SIZE);
  return frame;
}

function peertalkError(
  operation: "encode" | "decode",
  reason: PeertalkError["reason"],
  message: string,
  cause?: unknown,
): PeertalkError {
  return PeertalkError.make({
    operation,
    reason,
    message,
    ...(cause === undefined ? {} : { cause }),
  });
}

function decodeFailure(
  reason: PeertalkError["reason"],
  message: string,
): Effect.Effect<never, PeertalkError> {
  const error = peertalkError("decode", reason, message);
  return logPeertalkError(error).pipe(Effect.andThen(error));
}

function logPeertalkError(error: PeertalkError): Effect.Effect<void> {
  return Effect.logDebug("Peertalk operation failed").pipe(
    Effect.annotateLogs({
      "devtool.component": "peertalk",
      "error.message": error.message,
      "peertalk.error.reason": error.reason,
      "peertalk.operation": error.operation,
    }),
  );
}
