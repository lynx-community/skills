// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { withAbortSignal } from "../src/with-abort-signal.ts";

test("withAbortSignal observes late rejection even when the signal was already aborted", async () => {
  const reason = new Error("already aborted");
  const operation = Promise.withResolvers<void>();

  await assert.rejects(withAbortSignal(operation.promise, AbortSignal.abort(reason)), error => error === reason);
  operation.reject(new Error("late operation failure"));
  await setImmediate();
});

test("withAbortSignal aborts even if another listener stops propagation", { timeout: 1_000 }, async () => {
  const controller = new AbortController();
  const reason = new Error("aborted");
  controller.signal.addEventListener("abort", event => event.stopImmediatePropagation(), { once: true });
  const operation = Promise.withResolvers<void>();
  const result = withAbortSignal(operation.promise, controller.signal);

  controller.abort(reason);
  await assert.rejects(result, error => error === reason);
  operation.reject(new Error("late operation failure"));
  await setImmediate();
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("withAbortSignal removes its listener when the operation settles first", async () => {
  const { signal } = new AbortController();
  const operation = Promise.withResolvers<number>();
  const result = withAbortSignal(operation.promise, signal);
  assert.equal(getEventListeners(signal, "abort").length, 1);
  operation.resolve(42);
  assert.equal(await result, 42);
  assert.equal(getEventListeners(signal, "abort").length, 0);

  const failure = new Error("operation failed");
  await assert.rejects(withAbortSignal(Promise.reject(failure), signal), error => error === failure);
  assert.equal(getEventListeners(signal, "abort").length, 0);
});
