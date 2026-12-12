// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { setTimeout } from "node:timers";
import type { CDPSession, Connector } from "../index.ts";
import { withAbortSignal } from "../with-abort-signal.ts";

export interface CaptureScreenshotOptions {
  fullscreen?: boolean;
  quality?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  session?: CDPSession | undefined;
}

/** Coordinate metadata attached to `Page.screencastFrame` by the Lynx runtime. */
export interface ScreencastFrameMetadata {
  offsetTop?: number;
  pageScaleFactor?: number;
  deviceWidth?: number;
  deviceHeight?: number;
  scrollOffsetX?: number;
  scrollOffsetY?: number;
  timestamp?: number;
}

export interface CapturedScreenshot {
  data: string;
  metadata?: ScreencastFrameMetadata;
}

export class ScreenshotTimeoutError extends Error {
  constructor(timeoutMs: number, phase: "frame" | "acknowledgement" = "frame") {
    super(
      phase === "frame"
        ? `Failed to capture screenshot, no Page.screencastFrame event received within ${timeoutMs / 1_000} seconds.`
        : `Failed to capture screenshot, the Page.screencastFrame acknowledgement was not confirmed within ${
          timeoutMs / 1_000
        } seconds.`,
    );
    this.name = "ScreenshotTimeoutError";
  }
}

const STATIC_FRAME_WAKEUP_MS = 1_200;
const STOP_SCREENCAST_CLEANUP_TIMEOUT_MS = 2_000;

/** Capture one JPEG screencast frame, including its logical coordinate metadata. */
export async function captureScreenshotFrame(
  connector: Connector,
  clientId: string,
  sessionId: number,
  options: CaptureScreenshotOptions = {},
): Promise<CapturedScreenshot> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const timeoutController = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeoutController.signal])
    : timeoutController.signal;
  let timeoutPhase: "frame" | "acknowledgement" = "frame";
  using timeout = setTimeout(() => {
    timeoutController.abort(new ScreenshotTimeoutError(timeoutMs, timeoutPhase));
  }, timeoutMs);
  timeout.unref();

  const screencastParams = {
    format: "jpeg",
    quality: options.quality ?? 80,
    mode: options.fullscreen === true ? "fullscreen" : "lynxview",
  };

  let result: CapturedScreenshot | undefined;
  let screencastStarted = false;
  let screencastStopped = false;
  let primaryFailed = false;
  let primaryError: unknown;
  let cleanupFailed = false;
  let cleanupError: unknown;
  let wakeupTimer: ReturnType<typeof setTimeout> | undefined;

  try {
    let ownedSession: CDPSession | undefined;
    try {
      const session = options.session
        ?? (ownedSession = await connector.openCDPSession(clientId, sessionId, { signal }));
      const frames = session.events<{ data?: unknown; metadata?: unknown }>("Page.screencastFrame", { signal });
      let anyFrameReceived = false;
      const pendingAcks: Promise<unknown>[] = [];

      try {
        screencastStarted = true;
        session.send("Page.startScreencast", screencastParams, { signal });

        if (timeoutMs > STATIC_FRAME_WAKEUP_MS) {
          // Native Lynx FrameCapturer throttles snapshots to 1s and drops an
          // initial startScreencast on a static page if <1s elapsed since the
          // previous capture. Re-request once on the open session past 1s.
          wakeupTimer = setTimeout(() => {
            if (anyFrameReceived || signal.aborted) return;
            session.send("Page.startScreencast", screencastParams, { signal });
          }, STATIC_FRAME_WAKEUP_MS);
          wakeupTimer.unref();
        }

        for await (const { params } of frames) {
          anyFrameReceived = true;
          if (wakeupTimer !== undefined) {
            clearTimeout(wakeupTimer);
            wakeupTimer = undefined;
          }

          const { data, metadata } = params ?? {};
          const usable = typeof data === "string" && data.length > 0;
          if (usable) timeoutPhase = "acknowledgement";

          const ackPromise = session.call("Page.screencastFrameAck", undefined, { signal });
          void ackPromise.catch(() => {});
          pendingAcks.push(ackPromise);

          if (usable) {
            await withAbortSignal(Promise.all(pendingAcks), signal);
            result = metadata !== null && typeof metadata === "object"
              ? { data, metadata: metadata as ScreencastFrameMetadata }
              : { data };
            break;
          }
        }

        if (result === undefined) {
          if (signal.aborted) throw signal.reason;
          const error = new Error(
            "Screenshot stream ended before a usable Page.screencastFrame event was received.",
          );
          timeoutController.abort(error);
          throw error;
        }

        // Disarm the capture timeout once the frame and its acknowledgement are
        // confirmed, then stop screencasting over the already-open session.
        clearTimeout(timeout);
        try {
          await session.call("Page.stopScreencast", undefined, {
            signal: AbortSignal.timeout(STOP_SCREENCAST_CLEANUP_TIMEOUT_MS),
          });
          screencastStopped = true;
        } catch (error) {
          cleanupFailed = true;
          cleanupError = error;
        }
      } catch (error) {
        if (!timeoutController.signal.aborted) timeoutController.abort(error);
        throw error;
      } finally {
        if (wakeupTimer !== undefined) clearTimeout(wakeupTimer);
      }
    } finally {
      if (ownedSession) {
        await ownedSession[Symbol.asyncDispose]();
      }
    }
  } catch (error) {
    primaryFailed = true;
    if (timeoutController.signal.aborted && options.signal?.aborted !== true) {
      const reason = timeoutController.signal.reason;
      primaryError = reason instanceof ScreenshotTimeoutError ? reason : error;
    } else {
      primaryError = error;
    }
  }

  try {
    if (screencastStarted && !screencastStopped && !cleanupFailed) {
      let stoppedOnSession = false;
      if (options.session) {
        try {
          await options.session.call("Page.stopScreencast", undefined, {
            signal: AbortSignal.timeout(STOP_SCREENCAST_CLEANUP_TIMEOUT_MS),
          });
          stoppedOnSession = true;
        } catch {
          try {
            await options.session[Symbol.asyncDispose]();
          } catch {
            // Best-effort close before opening a fallback cleanup connection.
          }
        }
      }
      if (!stoppedOnSession) {
        await connector.sendCDPMessage(
          clientId,
          sessionId,
          "Page.stopScreencast",
          undefined,
          false,
          AbortSignal.timeout(STOP_SCREENCAST_CLEANUP_TIMEOUT_MS),
        );
      }
    }
  } catch (error) {
    cleanupFailed = true;
    cleanupError = error;
  }

  if (primaryFailed) throw primaryError;
  if (cleanupFailed) throw cleanupError;
  if (result === undefined) throw new Error("Screenshot capture ended without a result.");
  return result;
}

/** Capture one JPEG screencast frame and return only its base64 image data. */
export async function captureScreenshot(
  connector: Connector,
  clientId: string,
  sessionId: number,
  options: CaptureScreenshotOptions = {},
): Promise<string> {
  const frame = await captureScreenshotFrame(connector, clientId, sessionId, options);
  return frame.data;
}
