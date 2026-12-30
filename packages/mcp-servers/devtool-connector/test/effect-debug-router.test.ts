// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Cause, Effect, Exit, Fiber, Option, Schema, Tracer, type Types } from "effect";
import { TestClock } from "effect/testing";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { connect, type Connection, ConnectionClosed, ProtocolConnection } from "../src/effect/connection.ts";
import {
  DebugRouterError,
  getGlobalSwitch,
  getGlobalSwitchOrFalse,
  GlobalSwitchKey,
  identify,
  listSessions,
  openCard,
  openPage,
  type Session,
  setGlobalSwitch,
} from "../src/effect/debug-router.ts";
import { makeObservability, observe } from "../src/effect/observability.ts";
import { makeFrameConnection } from "../src/effect/testing.ts";
import { GLOBAL_SWITCH_KEYS } from "../src/types.ts";

interface TransportError {
  readonly _tag: "TransportError";
  readonly message: string;
}

interface CustomizedRequest {
  readonly event: "Customized";
  readonly data: {
    readonly type: string;
    readonly id?: number;
    readonly data: Record<string, unknown>;
    readonly sender: string | number;
  };
}

const TARGET = { protocolClientId: 8901 } as const;

const provideTarget = (
  connection: Connection,
  target: { readonly protocolClientId: string | number } = TARGET,
) =>
  Effect.provideService(ProtocolConnection, {
    ...connection,
    protocolClientId: target.protocolClientId,
  });

const makeFakeConnection = Effect.fn("Test.makeFakeConnection")(
  function*() {
    const connection = yield* makeFrameConnection<TransportError>();

    return {
      raw: connection,
      takeRequest: connection.takeMessage,
      requestCount: connection.pendingWrites,
      send: connection.send,
      end: connection.end,
      closeCount: connection.closeCount,
    };
  },
);

describe("DebugRouter", () => {
  it("declares ProtocolConnection as the only service requirement", () => {
    const _operations = [
      identify(),
      listSessions(),
      openCard("lynx://page"),
      getGlobalSwitch("enable_devtool"),
      setGlobalSwitch("enable_pixel_copy", false),
    ] as const;

    expectType<Types.Equals<Effect.Services<(typeof _operations)[number]>, ProtocolConnection>>(true);
  });

  it("supports every established global switch key", () => {
    const isGlobalSwitchKey = Schema.is(GlobalSwitchKey);

    assert(GLOBAL_SWITCH_KEYS.every(isGlobalSwitchKey));
    assert.equal(isGlobalSwitchKey("unknown_switch"), false);
  });

  it("identifies the current route without hidden setup requests", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const connection = yield* connect(Effect.succeed(fake.raw));
      const operation = yield* identify().pipe(provideTarget(connection), Effect.forkChild);

      assert.deepEqual(yield* fake.takeRequest, { event: "Initialize", data: 8901 });
      yield* fake.send(sessionList([]));
      yield* Effect.yieldNow;
      assert.equal(operation.pollUnsafe(), undefined);
      yield* fake.send({
        event: "Register",
        data: {
          id: 8901,
          info: {
            debugRouterId: "router-1",
            App: "LynxExample",
            AppVersion: "1.2.3",
            osType: "Android",
          },
        },
      });

      assert.deepEqual(yield* Fiber.join(operation), {
        debugRouterId: "router-1",
        App: "LynxExample",
        AppVersion: "1.2.3",
        osType: "Android",
      });
      assert.equal(fake.closeCount(), 0);
    }))));

  it("rejects Register responses without a debugRouterId", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const connection = yield* connect(Effect.succeed(fake.raw));
      const operation = yield* identify().pipe(provideTarget(connection), Effect.forkChild);
      yield* fake.takeRequest;
      yield* fake.send({ event: "Register", data: { id: 8901, info: { App: "LynxExample" } } });

      const error = yield* Fiber.join(operation).pipe(Effect.flip);
      assertDebugRouterError(error, "identify");
      assert.equal(error.reason, "MalformedResponse");
      assert.equal(error.protocolClientId, 8901);
    }))));

  it("serializes concurrent identify operations on the same connection", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const connection = yield* connect(Effect.succeed(fake.raw));
      const first = yield* identify().pipe(provideTarget(connection), Effect.forkChild);
      assert.deepEqual(yield* fake.takeRequest, { event: "Initialize", data: 8901 });

      const second = yield* identify().pipe(provideTarget(connection), Effect.forkChild);
      yield* Effect.yieldNow;
      assert.equal(yield* fake.requestCount, 0);

      yield* fake.send({ event: "Register", data: { id: 8901, info: { debugRouterId: "first" } } });
      assert.deepEqual(yield* Fiber.join(first), { debugRouterId: "first" });
      assert.deepEqual(yield* fake.takeRequest, { event: "Initialize", data: 8901 });

      yield* fake.send({ event: "Register", data: { id: 8901, info: { debugRouterId: "second" } } });
      assert.deepEqual(yield* Fiber.join(second), { debugRouterId: "second" });
    }))));

  it("releases the identify lock after a malformed response", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const connection = yield* connect(Effect.succeed(fake.raw));
      const first = yield* identify().pipe(provideTarget(connection), Effect.forkChild);
      yield* fake.takeRequest;
      yield* fake.send({ event: "Register", data: { id: 8901, info: {} } });

      const error = yield* Fiber.join(first).pipe(Effect.flip);
      assertDebugRouterError(error, "identify");

      const second = yield* identify().pipe(provideTarget(connection), Effect.forkChild);
      assert.deepEqual(yield* fake.takeRequest, { event: "Initialize", data: 8901 });
      yield* fake.send({ event: "Register", data: { id: 8901, info: { debugRouterId: "recovered" } } });
      assert.deepEqual(yield* Fiber.join(second), { debugRouterId: "recovered" });
    }))));

  it("closes after an active identify is interrupted", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const connection = yield* connect(Effect.succeed(fake.raw));
      const first = yield* identify().pipe(provideTarget(connection), Effect.forkChild);
      yield* fake.takeRequest;
      yield* Fiber.interrupt(first);
      assert.equal(fake.closeCount(), 1);

      const second = yield* identify().pipe(provideTarget(connection), Effect.forkChild);
      const secondExit = yield* Fiber.join(second).pipe(Effect.exit);
      assert(Exit.isFailure(secondExit));
      assert(Schema.is(ConnectionClosed)(Cause.squash(secondExit.cause)));
      assert.equal(yield* fake.requestCount, 0);

      const retryFake = yield* makeFakeConnection();
      const retryConnection = yield* connect(Effect.succeed(retryFake.raw));
      const retry = yield* identify().pipe(provideTarget(retryConnection), Effect.forkChild);
      assert.deepEqual(yield* retryFake.takeRequest, { event: "Initialize", data: 8901 });
      yield* retryFake.send({ event: "Register", data: { id: 8901, info: { debugRouterId: "retry" } } });
      assert.deepEqual(yield* Fiber.join(retry), { debugRouterId: "retry" });
    }))));

  it("does not send an identify request cancelled while waiting for the lock", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const connection = yield* connect(Effect.succeed(fake.raw));
      const first = yield* identify().pipe(provideTarget(connection), Effect.forkChild);
      assert.deepEqual(yield* fake.takeRequest, { event: "Initialize", data: 8901 });

      const cancelled = yield* identify().pipe(
        provideTarget(connection),
        Effect.forkChild,
      );
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(cancelled);
      assert.equal(yield* fake.requestCount, 0);

      yield* fake.send({ event: "Register", data: { id: 8901, info: { debugRouterId: "first" } } });
      assert.deepEqual(yield* Fiber.join(first), { debugRouterId: "first" });
    }))));

  it("lists and normalizes sessions while preserving extensible metadata", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const connection = yield* connect(Effect.succeed(fake.raw));
      const operation = yield* listSessions().pipe(provideTarget(connection), Effect.forkChild);
      const outbound = assertCustomizedRequest(yield* fake.takeRequest);

      assert.deepEqual(outbound, {
        event: "Customized",
        data: {
          type: "ListSession",
          id: 1,
          data: { client_id: 8901 },
          sender: 8901,
        },
      });
      yield* fake.send(sessionList([
        { session_id: 3, type: "", url: "lynx://page" },
        {
          session_id: 4,
          type: "future-runtime",
          url: "lynx://headless",
          headless: { pid: 42, logFile: "/tmp/renderer.log" },
        },
      ], outbound.data.id));

      const sessions = yield* Fiber.join(operation);
      expectType<Types.Equals<typeof sessions, ReadonlyArray<Session>>>(true);
      assert.deepEqual(sessions, [
        { sessionId: 3, type: "lynx", url: "lynx://page" },
        {
          sessionId: 4,
          type: "future-runtime",
          url: "lynx://headless",
          headless: { pid: 42, logFile: "/tmp/renderer.log" },
        },
      ]);
    }))));

  it("returns a legal empty SessionList", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const connection = yield* connect(Effect.succeed(fake.raw));
      const operation = yield* listSessions().pipe(provideTarget(connection), Effect.forkChild);
      const request = assertCustomizedRequest(yield* fake.takeRequest);
      yield* fake.send(sessionList([], request.data.id));

      assert.deepEqual(yield* Fiber.join(operation), []);
    }))));

  it("accepts legacy SessionList responses without an id and ignores unrelated responses", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const connection = yield* connect(Effect.succeed(fake.raw));
      const operation = yield* listSessions().pipe(provideTarget(connection), Effect.forkChild);
      yield* fake.takeRequest;

      yield* fake.send({ event: "Register", data: { id: 8901, info: {} } });
      yield* fake.send(sessionList([{ session_id: 99, type: "lynx", url: "wrong" }], -1));
      yield* fake.send(sessionList([{ session_id: 98, type: "lynx", url: "wrong" }], 999));
      yield* fake.send({
        event: "Customized",
        data: {
          type: "SessionList",
          id: "1",
          data: [{ session_id: 97, type: "lynx", url: "wrong" }],
        },
      });
      yield* Effect.yieldNow;
      assert.equal(operation.pollUnsafe(), undefined);

      yield* fake.send(sessionList([{ session_id: 7, type: "web", url: "matched" }]));
      assert.deepEqual(yield* Fiber.join(operation), [
        { sessionId: 7, type: "web", url: "matched" },
      ]);
    }))));

  it("opens a card with one OpenCard request and waits for a non-empty SessionList", () =>
    Effect.runPromise(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();

      yield* Effect.scoped(Effect.gen(function*() {
        const connection = yield* connect(Effect.succeed(fake.raw));
        const operation = yield* openCard("sslocal://lynxview?url=lynx://requested").pipe(
          provideTarget(connection),
          Effect.forkChild,
        );

        assert.deepEqual(yield* fake.takeRequest, openCardRequest("sslocal://lynxview?url=lynx://requested"));
        yield* fake.send(sessionList([]));
        yield* Effect.yieldNow;
        assert.equal(operation.pollUnsafe(), undefined);

        yield* fake.send(sessionList([
          { session_id: 42, type: "", url: "lynx://requested" },
        ]));
        const sessions = yield* Fiber.join(operation);
        expectType<Types.Equals<typeof sessions, ReadonlyArray<Session>>>(true);
        assert.deepEqual(sessions, [{ sessionId: 42, type: "lynx", url: "lynx://requested" }]);
      }));

      assert.equal(fake.closeCount(), 1);
    })));

  it("serializes OpenCard requests on the same connection", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const connection = yield* connect(Effect.succeed(fake.raw));
      const first = yield* openCard("lynx://first").pipe(
        provideTarget(connection),
        Effect.forkChild,
      );
      assert.deepEqual(yield* fake.takeRequest, openCardRequest("lynx://first"));

      const second = yield* openCard("lynx://second").pipe(
        provideTarget(connection),
        Effect.forkChild,
      );
      yield* Effect.yieldNow;
      assert.equal(yield* fake.requestCount, 0);

      yield* fake.send(sessionList([{ session_id: 1, type: "lynx", url: "first" }]));
      assert.deepEqual(yield* Fiber.join(first), [{ sessionId: 1, type: "lynx", url: "first" }]);
      assert.deepEqual(yield* fake.takeRequest, openCardRequest("lynx://second"));
      yield* fake.send(sessionList([{ session_id: 2, type: "lynx", url: "second" }]));
      assert.deepEqual(yield* Fiber.join(second), [{ sessionId: 2, type: "lynx", url: "second" }]);
    }))));

  it("does not send an OpenCard request cancelled while waiting for the connection gate", () =>
    Effect.runPromise(
      Effect.gen(function*() {
        const fake = yield* makeFakeConnection();

        yield* Effect.scoped(Effect.gen(function*() {
          const connection = yield* connect(Effect.succeed(fake.raw));
          const first = yield* openCard("lynx://first").pipe(
            provideTarget(connection),
            Effect.forkChild,
          );
          yield* fake.takeRequest;

          const cancelled = yield* openCard("lynx://cancelled").pipe(
            provideTarget(connection),
            Effect.timeoutOption("100 millis"),
            Effect.forkChild,
          );
          yield* TestClock.adjust("100 millis");
          assert(Option.isNone(yield* Fiber.join(cancelled)));
          assert.equal(yield* fake.requestCount, 0);

          yield* fake.send(sessionList([{ session_id: 1, type: "lynx", url: "first" }]));
          yield* Fiber.join(first);
          yield* Effect.yieldNow;
          assert.equal(yield* fake.requestCount, 0);
        }));

        assert.equal(fake.closeCount(), 1);
      }).pipe(Effect.provide(TestClock.layer())),
    ));

  it("accepts a non-empty SessionList even when its URL differs from the requested URL", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const connection = yield* connect(Effect.succeed(fake.raw));
      const operation = yield* openCard("sslocal://lynxview?url=lynx://requested").pipe(
        provideTarget(connection),
        Effect.forkChild,
      );
      yield* fake.takeRequest;
      yield* fake.send(sessionList([
        { session_id: 7, type: "lynx", url: "lynx://returned-by-router" },
      ]));

      assert.deepEqual(yield* Fiber.join(operation), [
        { sessionId: 7, type: "lynx", url: "lynx://returned-by-router" },
      ]);
    }))));

  it("reports malformed sessions from a non-empty SessionList", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const connection = yield* connect(Effect.succeed(fake.raw));
      const operation = yield* openCard("lynx://requested").pipe(
        provideTarget(connection),
        Effect.forkChild,
      );
      yield* fake.takeRequest;
      yield* fake.send(sessionList([
        { session_id: "not-an-integer", type: "lynx", url: "lynx://returned" },
      ]));

      const error = yield* Fiber.join(operation).pipe(Effect.flip);
      assertDebugRouterError(error, "openCard");
      assert.equal(error.reason, "MalformedResponse");
      assert.equal(fake.closeCount(), 0);
    }))));

  it("propagates remote EOF while opening a card and closes the connection once", () =>
    Effect.runPromise(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();

      yield* Effect.scoped(Effect.gen(function*() {
        const connection = yield* connect(Effect.succeed(fake.raw));
        const operation = yield* openCard("lynx://requested").pipe(
          provideTarget(connection),
          Effect.forkChild,
        );
        yield* fake.takeRequest;
        yield* fake.end;

        const error = yield* Fiber.join(operation).pipe(Effect.flip);
        assert(Schema.is(ConnectionClosed)(error));
      }));

      assert.equal(fake.closeCount(), 1);
    })));

  it("times out without replaying OpenCard and closes the connection", () =>
    Effect.runPromise(
      Effect.gen(function*() {
        const fake = yield* makeFakeConnection();

        yield* Effect.scoped(Effect.gen(function*() {
          const connection = yield* connect(Effect.succeed(fake.raw));
          const operation = yield* openCard("lynx://requested").pipe(
            provideTarget(connection),
            Effect.timeoutOption("100 millis"),
            Effect.forkChild,
          );
          yield* fake.takeRequest;
          yield* TestClock.adjust("100 millis");

          assert(Option.isNone(yield* Fiber.join(operation)));
          assert.equal(fake.closeCount(), 1);
        }));

        assert.equal(fake.closeCount(), 1);
      }).pipe(Effect.provide(TestClock.layer())),
    ));

  it("serializes ListSession and OpenCard on the same connection", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const connection = yield* connect(Effect.succeed(fake.raw));
      const listed = yield* listSessions().pipe(
        provideTarget(connection),
        Effect.forkChild,
      );
      const listRequest = assertCustomizedRequest(yield* fake.takeRequest);

      const opened = yield* openCard("lynx://next").pipe(
        provideTarget(connection),
        Effect.forkChild,
      );
      yield* Effect.yieldNow;
      assert.equal(yield* fake.requestCount, 0);

      yield* fake.send(sessionList([
        { session_id: 1, type: "lynx", url: "current" },
      ], listRequest.data.id));
      assert.deepEqual(yield* Fiber.join(listed), [
        { sessionId: 1, type: "lynx", url: "current" },
      ]);

      assert.deepEqual(yield* fake.takeRequest, openCardRequest("lynx://next"));
      yield* fake.send(sessionList([{ session_id: 2, type: "lynx", url: "next" }]));
      assert.deepEqual(yield* Fiber.join(opened), [
        { sessionId: 2, type: "lynx", url: "next" },
      ]);
    }))));

  it("isolates request ids and routes across connection contexts", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const firstFake = yield* makeFakeConnection();
      const secondFake = yield* makeFakeConnection();
      const firstConnection = yield* connect(Effect.succeed(firstFake.raw));
      const secondConnection = yield* connect(Effect.succeed(secondFake.raw));
      const operations = yield* Effect.all([
        listSessions().pipe(provideTarget(firstConnection, { protocolClientId: 8901 })),
        listSessions().pipe(provideTarget(secondConnection, { protocolClientId: "desktop" })),
      ], { concurrency: "unbounded" }).pipe(Effect.forkChild);
      const first = assertCustomizedRequest(yield* firstFake.takeRequest);
      const second = assertCustomizedRequest(yield* secondFake.takeRequest);

      assert.equal(first.data.id, 1);
      assert.equal(second.data.id, 1);
      assert.deepEqual(first.data.data, { client_id: 8901 });
      assert.deepEqual(second.data.data, { client_id: "desktop" });
      yield* firstFake.send(sessionList([{ session_id: 1, type: "lynx", url: "first" }], 1));
      yield* secondFake.send(sessionList([{ session_id: 2, type: "web", url: "second" }], 1));
      assert.deepEqual((yield* Fiber.join(operations)).map(([session]) => session?.url), ["first", "second"]);
    }))));

  it("decodes every supported GetGlobalSwitch response representation", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const connection = yield* connect(Effect.succeed(fake.raw));
      const cases = [
        [true, true],
        ["true", true],
        [{ global_value: true }, true],
        [false, false],
        ["false", false],
        [{ global_value: "false" }, false],
      ] as const;

      let expectedId = 1;
      for (const [response, expected] of cases) {
        const operation = yield* getGlobalSwitch("enable_quickjs_debug").pipe(
          provideTarget(connection),
          Effect.forkChild,
        );
        assert.deepEqual(
          yield* fake.takeRequest,
          switchRequest("GetGlobalSwitch", {
            global_key: "enable_quickjs_debug",
          }, expectedId),
        );
        yield* fake.send(switchResponse("GetGlobalSwitch", response, expectedId));
        assert.equal(yield* Fiber.join(operation), expected);
        expectedId += 1;
      }
    }))));

  it("sets each supported switch with the exact wire shape", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const connection = yield* connect(Effect.succeed(fake.raw));
      const cases = [
        ["enable_devtool", true],
        ["enable_quickjs_debug", true],
        ["enable_pixel_copy", false],
      ] as const;

      let expectedId = 1;
      for (const [key, value] of cases) {
        const operation = yield* setGlobalSwitch(key, value).pipe(
          provideTarget(connection),
          Effect.forkChild,
        );
        assert.deepEqual(
          yield* fake.takeRequest,
          switchRequest("SetGlobalSwitch", {
            global_key: key,
            global_value: value,
          }, expectedId),
        );
        yield* fake.send(switchResponse("SetGlobalSwitch", "ok", expectedId));
        assert.equal(yield* Fiber.join(operation), undefined);
        expectedId += 1;
      }
    }))));

  it("serializes global switch reads and writes on the same connection", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const connection = yield* connect(Effect.succeed(fake.raw));
      const read = yield* getGlobalSwitch("enable_debug_mode").pipe(
        provideTarget(connection),
        Effect.forkChild,
      );
      assert.deepEqual(
        yield* fake.takeRequest,
        switchRequest("GetGlobalSwitch", { global_key: "enable_debug_mode" }, 1),
      );

      const write = yield* setGlobalSwitch("enable_pixel_copy", false).pipe(
        provideTarget(connection),
        Effect.forkChild,
      );
      yield* Effect.yieldNow;
      assert.equal(yield* fake.requestCount, 0);

      // Foreign switch replies with another client's id or -1 are ignored
      yield* fake.send(switchResponse("GetGlobalSwitch", false, 999));
      yield* fake.send(switchResponse("GetGlobalSwitch", false, -1));
      // Legacy reply omitting id still resolves
      yield* fake.send(switchResponse("GetGlobalSwitch", true));
      assert.equal(yield* Fiber.join(read), true);
      assert.deepEqual(
        yield* fake.takeRequest,
        switchRequest("SetGlobalSwitch", {
          global_key: "enable_pixel_copy",
          global_value: false,
        }, 2),
      );
      yield* fake.send(switchResponse("SetGlobalSwitch", "ok"));
      assert.equal(yield* Fiber.join(write), undefined);
    }))));

  it("serializes same-kind global switch operations on the same connection", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const connection = yield* connect(Effect.succeed(fake.raw));

      const firstGet = yield* getGlobalSwitch("enable_debug_mode").pipe(
        provideTarget(connection),
        Effect.forkChild,
      );
      assert.deepEqual(
        yield* fake.takeRequest,
        switchRequest("GetGlobalSwitch", { global_key: "enable_debug_mode" }, 1),
      );
      const secondGet = yield* getGlobalSwitch("enable_quickjs_debug").pipe(
        provideTarget(connection),
        Effect.forkChild,
      );
      yield* Effect.yieldNow;
      assert.equal(yield* fake.requestCount, 0);

      yield* fake.send(switchResponse("GetGlobalSwitch", true, 1));
      assert.equal(yield* Fiber.join(firstGet), true);
      assert.deepEqual(
        yield* fake.takeRequest,
        switchRequest("GetGlobalSwitch", { global_key: "enable_quickjs_debug" }, 2),
      );
      yield* fake.send(switchResponse("GetGlobalSwitch", false, 2));
      assert.equal(yield* Fiber.join(secondGet), false);

      const firstSet = yield* setGlobalSwitch("enable_debug_mode", true).pipe(
        provideTarget(connection),
        Effect.forkChild,
      );
      assert.deepEqual(
        yield* fake.takeRequest,
        switchRequest("SetGlobalSwitch", { global_key: "enable_debug_mode", global_value: true }, 3),
      );
      const secondSet = yield* setGlobalSwitch("enable_pixel_copy", false).pipe(
        provideTarget(connection),
        Effect.forkChild,
      );
      yield* Effect.yieldNow;
      assert.equal(yield* fake.requestCount, 0);

      yield* fake.send(switchResponse("SetGlobalSwitch", "ok", 3));
      assert.equal(yield* Fiber.join(firstSet), undefined);
      assert.deepEqual(
        yield* fake.takeRequest,
        switchRequest("SetGlobalSwitch", { global_key: "enable_pixel_copy", global_value: false }, 4),
      );
      yield* fake.send(switchResponse("SetGlobalSwitch", "ok"));
      assert.equal(yield* Fiber.join(secondSet), undefined);
    }))));

  it("does not send an interrupted global switch waiting for the lock", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const connection = yield* connect(Effect.succeed(fake.raw));

      const first = yield* setGlobalSwitch("enable_debug_mode", true).pipe(
        provideTarget(connection),
        Effect.forkChild,
      );
      yield* fake.takeRequest;

      const cancelled = yield* setGlobalSwitch("enable_pixel_copy", false).pipe(
        provideTarget(connection),
        Effect.forkChild,
      );
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(cancelled);
      assert.equal(yield* fake.requestCount, 0);

      yield* fake.send(switchResponse("SetGlobalSwitch", "ok"));
      assert.equal(yield* Fiber.join(first), undefined);

      const third = yield* setGlobalSwitch("enable_quickjs_debug", true).pipe(
        provideTarget(connection),
        Effect.forkChild,
      );
      assert.deepEqual(
        yield* fake.takeRequest,
        switchRequest("SetGlobalSwitch", { global_key: "enable_quickjs_debug", global_value: true }, 3),
      );
      yield* fake.send(switchResponse("SetGlobalSwitch", "ok", 3));
      assert.equal(yield* Fiber.join(third), undefined);
    }))));

  it("openPage sends fire-and-forget enable_devtool and enable_quickjs_debug switches before OpenCard", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const connection = yield* connect(Effect.succeed(fake.raw));

      const opened = yield* openPage("https://example.com/card.js").pipe(
        provideTarget(connection),
        Effect.forkChild,
      );

      assert.deepEqual(
        yield* fake.takeRequest,
        switchRequest("SetGlobalSwitch", { global_key: "enable_devtool", global_value: true }, 1),
      );
      assert.deepEqual(
        yield* fake.takeRequest,
        switchRequest("SetGlobalSwitch", { global_key: "enable_quickjs_debug", global_value: true }, 2),
      );
      assert.deepEqual(yield* fake.takeRequest, openCardRequest("https://example.com/card.js"));
      yield* fake.send(sessionList([{ session_id: 9, type: "lynx", url: "https://example.com/card.js" }]));

      const sessions = yield* Fiber.join(opened);
      assert.equal(sessions.length, 1);
      assert.equal(sessions[0]?.sessionId, 9);
    }))));

  it("distinguishes legacy 'null' UnsupportedSwitch from MalformedResponse and supports getGlobalSwitchOrFalse", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const connection = yield* connect(Effect.succeed(fake.raw));

      for (const payload of ["null", { global_value: "null" }] as const) {
        const direct = yield* getGlobalSwitch("enable_fsp_screenshot").pipe(
          provideTarget(connection),
          Effect.forkChild,
        );
        const req1 = assertCustomizedRequest(yield* fake.takeRequest);
        yield* fake.send(switchResponse("GetGlobalSwitch", payload, req1.data.id));
        const err = yield* Fiber.join(direct).pipe(Effect.flip);
        assertDebugRouterError(err, "getGlobalSwitch");
        assert.equal(err.reason, "UnsupportedSwitch");

        const fallback = yield* getGlobalSwitchOrFalse("enable_fsp_screenshot").pipe(
          provideTarget(connection),
          Effect.forkChild,
        );
        const req2 = assertCustomizedRequest(yield* fake.takeRequest);
        yield* fake.send(switchResponse("GetGlobalSwitch", payload, req2.data.id));
        assert.equal(yield* Fiber.join(fallback), false);
      }
    }))));

  it("reports malformed correlated protocol responses without closing the connection", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const connection = yield* connect(Effect.succeed(fake.raw));

      const sessions = yield* listSessions().pipe(provideTarget(connection), Effect.forkChild);
      const sessionsRequest = assertCustomizedRequest(yield* fake.takeRequest);
      yield* fake.send(sessionList([{ session_id: "invalid", type: "lynx", url: "page" }], sessionsRequest.data.id));
      assertDebugRouterError(yield* Fiber.join(sessions).pipe(Effect.flip), "listSessions");

      const switchValue = yield* getGlobalSwitch("enable_devtool").pipe(
        provideTarget(connection),
        Effect.forkChild,
      );
      yield* fake.takeRequest;
      yield* fake.send(switchResponse("GetGlobalSwitch", "not-a-boolean"));
      assertDebugRouterError(yield* Fiber.join(switchValue).pipe(Effect.flip), "getGlobalSwitch");

      const setSwitch = yield* setGlobalSwitch("enable_pixel_copy", false).pipe(
        provideTarget(connection),
        Effect.forkChild,
      );
      yield* fake.takeRequest;
      yield* fake.send(switchResponse("SetGlobalSwitch", false));
      assertDebugRouterError(yield* Fiber.join(setSwitch).pipe(Effect.flip), "setGlobalSwitch");

      const rejected = yield* setGlobalSwitch("enable_pixel_copy", false).pipe(
        provideTarget(connection),
        Effect.forkChild,
      );
      yield* fake.takeRequest;
      yield* fake.send(switchResponse("SetGlobalSwitch", "null"));
      const rejectedError = yield* Fiber.join(rejected).pipe(Effect.flip);
      assertDebugRouterError(rejectedError, "setGlobalSwitch");
      assert.equal(rejectedError.reason, "RemoteError");
      assert.equal(fake.closeCount(), 0);
    }))));

  it("propagates remote EOF without converting it to a DebugRouter error", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const connection = yield* connect(Effect.succeed(fake.raw));
      const operation = yield* listSessions().pipe(provideTarget(connection), Effect.forkChild);
      yield* fake.takeRequest;
      yield* fake.end;

      const error = yield* Fiber.join(operation).pipe(Effect.flip);
      assert(Schema.is(ConnectionClosed)(error));
      assert.equal(error.message, "The remote endpoint closed the connection");
    }))));

  it("creates Effect.fn spans and preserves connection nesting", () =>
    Effect.runPromise(Effect.gen(function*() {
      const fake = yield* makeFakeConnection();
      const observability = makeObservability();

      yield* observe(
        Effect.gen(function*() {
          const connection = yield* connect(Effect.succeed(fake.raw));
          const operation = yield* listSessions().pipe(provideTarget(connection), Effect.forkChild);
          const request = assertCustomizedRequest(yield* fake.takeRequest);
          yield* fake.send(sessionList([
            { session_id: 5, type: "lynx", url: "trace-page" },
          ], request.data.id));
          yield* Fiber.join(operation);

          const failed = yield* identify().pipe(provideTarget(connection), Effect.forkChild);
          yield* fake.takeRequest;
          yield* fake.send({ event: "Register", data: { id: 8901, info: {} } });
          assertDebugRouterError(yield* Fiber.join(failed).pipe(Effect.flip), "identify");
        }).pipe(Effect.scoped),
        observability,
      );

      const { spans } = observability;
      const listSpan = spans.find(candidate => candidate.name === "DebugRouter.listSessions");
      const identifySpan = spans.find(candidate => candidate.name === "DebugRouter.identify");
      assert.ok(listSpan);
      assert.ok(identifySpan);
      assertSpanExit(listSpan, "success");
      assertSpanExit(identifySpan, "failure");

      const connectionSpans = spans.filter(candidate => candidate.name === "Connection.request");
      assert.equal(connectionSpans.length, 2);
      assert(connectionSpans.some(span => isChildOf(span, listSpan)));
      assert(connectionSpans.some(span => isChildOf(span, identifySpan)));
    })));
});

function sessionList(sessions: ReadonlyArray<unknown>, id?: number): unknown {
  return {
    event: "Customized",
    data: {
      type: "SessionList",
      data: sessions,
      ...(id === undefined ? {} : { id }),
    },
  };
}

function openCardRequest(url: string): unknown {
  return {
    event: "Customized",
    data: {
      type: "OpenCard",
      data: {
        type: "url",
        url,
        client_id: TARGET.protocolClientId,
      },
      sender: TARGET.protocolClientId,
    },
  };
}

function switchRequest(
  type: "GetGlobalSwitch" | "SetGlobalSwitch",
  message: Record<string, unknown>,
  id?: number,
): unknown {
  return {
    event: "Customized",
    data: {
      type,
      data: { client_id: 8901, session_id: -1, message },
      sender: 8901,
      ...(id === undefined ? {} : { id }),
    },
  };
}

function switchResponse(
  type: "GetGlobalSwitch" | "SetGlobalSwitch",
  message: unknown,
  id?: number,
): unknown {
  return {
    event: "Customized",
    data: {
      type,
      data: { client_id: 8901, session_id: -1, message },
      ...(id === undefined ? {} : { id }),
    },
  };
}

function assertCustomizedRequest(message: unknown): CustomizedRequest {
  assert.equal(typeof message, "object");
  assert.notEqual(message, null);
  return message as CustomizedRequest;
}

function assertDebugRouterError(
  error: unknown,
  operation: DebugRouterError["operation"],
): asserts error is DebugRouterError {
  assert(Schema.is(DebugRouterError)(error));
  assert.equal(error.operation, operation);
}

function assertSpanExit(span: Tracer.NativeSpan, expected: "success" | "failure"): void {
  assert.equal(span.status._tag, "Ended");
  if (span.status._tag === "Ended") {
    assert.equal(Exit.isSuccess(span.status.exit), expected === "success");
  }
}

function isChildOf(span: Tracer.NativeSpan, parent: Tracer.NativeSpan): boolean {
  return Option.isSome(span.parent) && span.parent.value.spanId === parent.spanId;
}

function expectType<T extends true>(_value: T): void {}
