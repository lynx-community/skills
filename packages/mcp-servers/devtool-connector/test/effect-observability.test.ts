// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Effect, Exit, Option } from "effect";
import assert from "node:assert/strict";
import test from "node:test";
import { disable, enable, namespaces } from "obug";
import { debugLoggerLayer, makeObservability, observe } from "../src/effect/observability.ts";

test("observability captures spans, log annotations, and span nesting", () =>
  Effect.runPromise(Effect.gen(function*() {
    const observability = makeObservability();
    const result = yield* observe(
      Effect.gen(function*() {
        yield* Effect.logDebug("hello").pipe(Effect.annotateLogs({ "test.key": "value" }));
        return yield* Effect.succeed(42).pipe(Effect.withSpan("child"));
      }).pipe(Effect.withLogSpan("root-log"), Effect.withSpan("root")),
      observability,
    );

    assert.equal(result, 42);
    const root = observability.spans.find(span => span.name === "root");
    const child = observability.spans.find(span => span.name === "child");
    assert.ok(root);
    assert.ok(child);
    assert(Option.isSome(child.parent));
    if (Option.isSome(child.parent)) {
      assert.strictEqual(child.parent.value, root);
    }
    const log = observability.logs.find(record =>
      record.message === "hello" || Array.isArray(record.message) && record.message.includes("hello")
    );
    assert.ok(log);
    assert.equal(log.level, "Debug");
    assert.equal(log.annotations["test.key"], "value");
    assert.deepEqual(log.logSpans, ["root-log"]);
    assert.equal(log.spanName, "root");
  })));

test("observability records failed spans", () =>
  Effect.runPromise(Effect.gen(function*() {
    const observability = makeObservability();
    const exit = yield* observe(
      Effect.fail("failure").pipe(Effect.withSpan("failed"), Effect.exit),
      observability,
    );

    assert(Exit.isFailure(exit));
    const span = observability.spans.find(candidate => candidate.name === "failed");
    assert.ok(span);
    assert.equal(span.status._tag, "Ended");
    if (span.status._tag === "Ended") {
      assert(Exit.isFailure(span.status.exit));
    }
  })));

test("debugLoggerLayer bridges Debug and above logs with annotations and span name to obug", async () => {
  const previous = namespaces();
  const captured: Array<string> = [];
  const ns = "devtool-mcp-server:connector:test-enabled";
  enable(ns);

  try {
    await Effect.runPromise(
      Effect.gen(function*() {
        yield* Effect.logTrace("ignored-trace");
        yield* Effect.logDebug("debug-event").pipe(Effect.annotateLogs({ clientId: "c1" }));
        yield* Effect.logInfo("info-event");
      }).pipe(
        Effect.withSpan("connector.connect"),
        Effect.provide(debugLoggerLayer(ns, {
          useColors: false,
          log: (...args: Array<unknown>) => {
            captured.push(args.map(String).join(" "));
          },
        })),
      ),
    );
  } finally {
    if (previous) {
      enable(previous);
    } else {
      disable();
    }
  }

  assert.equal(captured.length, 2);
  const debugLine = captured[0];
  const infoLine = captured[1];
  assert.ok(debugLine);
  assert.ok(infoLine);
  assert.match(debugLine, /Debug/);
  assert.match(debugLine, /connector\.connect/);
  assert.match(debugLine, /debug-event/);
  assert.match(debugLine, /clientId/);
  assert.match(debugLine, /c1/);
  assert.match(infoLine, /Info/);
  assert.match(infoLine, /info-event/);
});

test("debugLoggerLayer emits nothing when obug namespace is disabled", async () => {
  const previous = namespaces();
  const captured: Array<string> = [];
  const ns = "devtool-mcp-server:connector:test-disabled";
  disable();

  try {
    await Effect.runPromise(
      Effect.logInfo("should-not-appear").pipe(
        Effect.provide(debugLoggerLayer(ns, {
          useColors: false,
          log: (...args: Array<unknown>) => {
            captured.push(args.map(String).join(" "));
          },
        })),
      ),
    );
  } finally {
    if (previous) {
      enable(previous);
    } else {
      disable();
    }
  }

  assert.deepEqual(captured, []);
});

test("debugLoggerLayer never throws on null-prototype or unserializable log values", async () => {
  const previous = namespaces();
  const captured: Array<string> = [];
  const ns = "devtool-mcp-server:connector:test-null-proto";
  enable(ns);

  const nullProto = Object.assign(Object.create(null) as Record<string, unknown>, { key: "val" });
  const throwingObj = {
    toString(): string {
      throw new Error("boom");
    },
  };
  const circular: { self?: unknown } = {};
  circular.self = circular;
  Object.setPrototypeOf(circular, null);

  try {
    await Effect.runPromise(
      Effect.logDebug(nullProto, throwingObj).pipe(
        Effect.annotateLogs({ bad: circular }),
        Effect.provide(debugLoggerLayer(ns, {
          useColors: false,
          log: (...args: Array<unknown>) => {
            captured.push(args.map(String).join(" "));
          },
        })),
      ),
    );
  } finally {
    if (previous) {
      enable(previous);
    } else {
      disable();
    }
  }

  assert.equal(captured.length, 1);
  assert.match(captured[0]!, /\[Unprintable\]/);
});
