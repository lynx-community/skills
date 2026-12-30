// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Cause, Effect, Exit, Ref, Schema, Semaphore, Stream } from "effect";
import * as Cdp from "./cdp.ts";
import { type ConnectionError, ProtocolConnection, resolveConnectionLockKey } from "./connection.ts";

const STATIC_FRAME_WAKEUP_DELAY = "1200 millis";
const STOP_SCREENCAST_TIMEOUT = "2 seconds";

/** Logical coordinates supplied by the runtime, independent of JPEG pixel size. */
export const ScreencastFrameMetadata = Schema.Struct({
  offsetTop: Schema.optionalKey(Schema.Finite),
  pageScaleFactor: Schema.optionalKey(Schema.Finite),
  deviceWidth: Schema.optionalKey(Schema.Finite),
  deviceHeight: Schema.optionalKey(Schema.Finite),
  scrollOffsetX: Schema.optionalKey(Schema.Finite),
  scrollOffsetY: Schema.optionalKey(Schema.Finite),
  timestamp: Schema.optionalKey(Schema.Finite),
});
export type ScreencastFrameMetadata = typeof ScreencastFrameMetadata.Type;

export const CapturedScreenshot = Schema.Struct({
  /** Base64-encoded JPEG. */
  data: Schema.String,
  metadata: Schema.optionalKey(ScreencastFrameMetadata),
});
export type CapturedScreenshot = typeof CapturedScreenshot.Type;

export interface CaptureOptions {
  readonly quality?: number;
  readonly mode?: "lynxview" | "fullscreen";
}

const captureLocks = new WeakMap<object, Semaphore.Semaphore>();

/**
 * Captures one frame using the provided connection; it never opens or closes it.
 *
 * `Page.startScreencast` is sent without waiting for an RPC reply, and re-sent once
 * at 1,200 ms inside an inner `Scope` if no frame has arrived yet (working around native
 * Lynx `FrameCapturer`'s 1-second throttle on static pages). Closing that inner `Scope`
 * always interrupts and joins the wakeup fiber BEFORE `Page.stopScreencast` runs on exit.
 *
 * Captures on one physical connection are serialized because events lack a reliable page id.
 */
export const capture = Effect.fn("Screenshot.capture")(
  function*(
    sessionId: number,
    options: CaptureOptions = {},
  ): Effect.fn.Return<
    CapturedScreenshot,
    Cdp.CdpError | Cdp.CdpEventError | ConnectionError | Cause.NoSuchElementError | Cause.TimeoutError,
    ProtocolConnection
  > {
    const target = yield* ProtocolConnection;
    const lock = yield* captureLock(target.request);
    const screencastParams = {
      format: "jpeg",
      quality: options.quality ?? 80,
      mode: options.mode ?? "lynxview",
    };

    return yield* lock.withPermit(
      Effect.scoped(
        Effect.gen(function*() {
          const frames = yield* Cdp.subscribe("Page.screencastFrame", {
            sessionId,
            schema: CapturedScreenshot,
          });
          const anyFrameReceived = yield* Ref.make(false);

          // Inner `Effect.scoped` ensures the wakeup retry fiber is interrupted and
          // awaited BEFORE `onExit` dispatches `Page.stopScreencast`.
          return yield* Effect.scoped(
            Effect.gen(function*() {
              yield* Cdp.send(sessionId, "Page.startScreencast", {
                params: screencastParams,
              });

              yield* Effect.gen(function*() {
                yield* Effect.sleep(STATIC_FRAME_WAKEUP_DELAY);
                if (!(yield* Ref.get(anyFrameReceived))) {
                  yield* Cdp.send(sessionId, "Page.startScreencast", {
                    params: screencastParams,
                  });
                }
              }).pipe(Effect.ignore, Effect.forkScoped);

              return yield* frames.pipe(
                Stream.tap(() =>
                  Ref.set(anyFrameReceived, true).pipe(
                    Effect.andThen(Cdp.request(sessionId, "Page.screencastFrameAck")),
                  )
                ),
                Stream.filter(frame => frame.data.length > 0),
                Stream.runHead,
                Effect.flatMap(
                  Effect.fromOption(() =>
                    new Cause.NoSuchElementError("Screencast subscription ended without an image")
                  ),
                ),
              );
            }),
          ).pipe(
            Effect.onExit(exit =>
              Cdp.request(sessionId, "Page.stopScreencast").pipe(
                Effect.timeout(STOP_SCREENCAST_TIMEOUT),
                Effect.asVoid,
                Effect.catchCause(cause =>
                  Exit.isFailure(exit)
                    ? Effect.logWarning("Screenshot cleanup failed", cause)
                    : Effect.failCause(cause)
                ),
              )
            ),
          );
        }),
      ),
    );
  },
);

function captureLock(request: object): Effect.Effect<Semaphore.Semaphore> {
  return Effect.sync(() => {
    const key = resolveConnectionLockKey(request);
    let lock = captureLocks.get(key);
    if (lock === undefined) {
      lock = Semaphore.makeUnsafe(1);
      captureLocks.set(key, lock);
    }
    return lock;
  });
}
