// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Cause, Effect, Exit, Fiber, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deflateSync } from "node:zlib";
import * as App from "../src/effect/app.ts";
import * as Cdp from "../src/effect/cdp.ts";
import { connect, type Connection, ProtocolConnection } from "../src/effect/connection.ts";
import * as Screenshot from "../src/effect/screenshot.ts";
import * as Test from "../src/effect/testing.ts";

const encodeJson = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const TARGET = { protocolClientId: 8901, sessionId: 3 } as const;

const provideTarget = (
  connection: Connection,
  protocolClientId: string | number = TARGET.protocolClientId,
) =>
  Effect.provideService(ProtocolConnection, {
    ...connection,
    protocolClientId,
  });

function cdpEnvelope(message: string, sessionId?: number) {
  return {
    event: "Customized",
    data: {
      type: "CDP",
      data: {
        ...(sessionId === undefined ? {} : { session_id: sessionId }),
        message,
      },
    },
  };
}

function appEnvelope(message: unknown) {
  return {
    event: "Customized",
    data: {
      type: "App",
      data: {
        message: encodeJson(message),
      },
    },
  };
}

describe("Effect CDP", () => {
  it("sends a CDP request, correlates response by id, and decodes optional schema", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* Test.makeFrameConnection<never>();
      const connection = yield* connect(Effect.succeed(fake));
      const ResultSchema = Schema.Struct({ value: Schema.Int });

      const fiber = yield* Effect.forkChild(
        Cdp.request(TARGET.sessionId, "Runtime.evaluate", {
          params: { expression: "1 + 1" },
          schema: ResultSchema,
        }).pipe(provideTarget(connection)),
      );

      const outbound = (yield* fake.takeMessage) as {
        event: string;
        data: {
          type: string;
          sender: number;
          data: {
            client_id: number;
            session_id: number;
            message: { id: number; method: string; params: unknown; sessionId?: string };
          };
        };
      };
      assert.equal(outbound.event, "Customized");
      assert.equal(outbound.data.type, "CDP");
      assert.equal(outbound.data.sender, TARGET.protocolClientId);
      assert.equal(outbound.data.data.client_id, TARGET.protocolClientId);
      assert.equal(outbound.data.data.session_id, TARGET.sessionId);
      assert.equal(outbound.data.data.message.method, "Runtime.evaluate");
      assert.deepEqual(outbound.data.data.message.params, { expression: "1 + 1" });
      assert.equal(outbound.data.data.message.sessionId, undefined);

      yield* fake.send(cdpEnvelope(encodeJson({ id: outbound.data.data.message.id, result: { value: 2 } })));
      const result = yield* Fiber.join(fiber);
      assert.deepEqual(result, { value: 2 });
    }))));

  it("validates main thread methods and sets sessionId: 'Main'", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* Test.makeFrameConnection<never>();
      const connection = yield* connect(Effect.succeed(fake));

      const unsupportedExit = yield* Effect.exit(
        Cdp.request(TARGET.sessionId, "DOM.getDocument", { thread: "main" }).pipe(
          provideTarget(connection),
        ),
      );
      assert.equal(Exit.isFailure(unsupportedExit), true);
      if (Exit.isFailure(unsupportedExit)) {
        const err = Cause.squash(unsupportedExit.cause);
        assert.ok(err instanceof Cdp.CdpError);
        assert.equal(err.reason, "UnsupportedMainThreadMethod");
        assert.equal(err.thread, "main");
      }

      const fiber = yield* Effect.forkChild(
        Cdp.request(TARGET.sessionId, "Debugger.enable", { thread: "main" }).pipe(
          provideTarget(connection),
        ),
      );
      const outbound = (yield* fake.takeMessage) as {
        data: { data: { message: { id: number; sessionId?: string } } };
      };
      assert.equal(outbound.data.data.message.sessionId, "Main");
      yield* fake.send(cdpEnvelope(encodeJson({ id: outbound.data.data.message.id, result: {} })));
      const res = yield* Fiber.join(fiber);
      assert.deepEqual(res, {});
    }))));

  it("isolates responses by LynxView session_id", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* Test.makeFrameConnection<never>();
      const connection = yield* connect(Effect.succeed(fake));

      const fiber = yield* Effect.forkChild(
        Cdp.request(3, "Page.reload").pipe(provideTarget(connection)),
      );
      const outbound = (yield* fake.takeMessage) as {
        data: { data: { message: { id: number } } };
      };
      const reqId = outbound.data.data.message.id;

      // Response for another session_id >= 0 must be ignored
      yield* fake.send(cdpEnvelope(encodeJson({ id: reqId, result: { from: "other" } }), 9));
      // Response for matching session_id is accepted
      yield* fake.send(cdpEnvelope(encodeJson({ id: reqId, result: { from: "mine" } }), 3));

      const res = yield* Fiber.join(fiber);
      assert.deepEqual(res, { from: "mine" });
    }))));

  it("decompresses compressed CDP payloads before returning or schema-decoding", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* Test.makeFrameConnection<never>();
      const connection = yield* connect(Effect.succeed(fake));
      const DocSchema = Schema.Struct({
        root: Schema.Struct({ nodeId: Schema.Int }),
        compress: Schema.Literal(false),
      });

      const fiber = yield* Effect.forkChild(
        Cdp.request(TARGET.sessionId, "DOM.getDocument", { schema: DocSchema }).pipe(
          provideTarget(connection),
        ),
      );
      const outbound = (yield* fake.takeMessage) as {
        data: { data: { message: { id: number } } };
      };
      const compressed = deflateSync(Buffer.from(JSON.stringify({ nodeId: 42 }), "utf8")).toString("base64");
      yield* fake.send(
        cdpEnvelope(
          encodeJson({
            id: outbound.data.data.message.id,
            result: { compress: true, root: compressed },
          }),
        ),
      );

      const res = yield* Fiber.join(fiber);
      assert.deepEqual(res, { compress: false, root: { nodeId: 42 } });

      // Corrupt compressed payload maps to MalformedResponse
      const badFiber = yield* Effect.forkChild(
        Cdp.request(TARGET.sessionId, "DOM.getDocument").pipe(provideTarget(connection)),
      );
      const badOut = (yield* fake.takeMessage) as {
        data: { data: { message: { id: number } } };
      };
      yield* fake.send(
        cdpEnvelope(
          encodeJson({
            id: badOut.data.data.message.id,
            result: { compress: true, root: "not-valid-zlib-base64!!!" },
          }),
        ),
      );
      const badExit = yield* Fiber.await(badFiber);
      assert.equal(Exit.isFailure(badExit), true);
      if (Exit.isFailure(badExit)) {
        const err = Cause.squash(badExit.cause);
        assert.ok(err instanceof Cdp.CdpError);
        assert.equal(err.reason, "MalformedResponse");
      }
    }))));

  it("maps remote CDP errors to CdpError with RemoteError reason", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* Test.makeFrameConnection<never>();
      const connection = yield* connect(Effect.succeed(fake));

      const fiber = yield* Effect.forkChild(
        Cdp.request(TARGET.sessionId, "Runtime.evaluate").pipe(provideTarget(connection)),
      );
      const outbound = (yield* fake.takeMessage) as {
        data: { data: { message: { id: number } } };
      };
      yield* fake.send(
        cdpEnvelope(
          encodeJson({
            id: outbound.data.data.message.id,
            error: { code: -32000, message: "boom", data: { detail: 1 } },
          }),
        ),
      );

      const exit = yield* Fiber.await(fiber);
      assert.equal(Exit.isFailure(exit), true);
      if (Exit.isFailure(exit)) {
        const err = Cause.squash(exit.cause);
        assert.ok(err instanceof Cdp.CdpError);
        assert.equal(err.reason, "RemoteError");
        assert.equal(err.remoteCode, -32000);
        assert.equal(err.remoteMessage, "boom");
        assert.deepEqual(err.remoteData, { detail: 1 });
      }
    }))));

  it("supports Cdp.send and Cdp.subscribe with session isolation and schema decoding", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* Test.makeFrameConnection<never>();
      const connection = yield* connect(Effect.succeed(fake));

      yield* Cdp.send(TARGET.sessionId, "Runtime.enable").pipe(provideTarget(connection));
      const sent = (yield* fake.takeMessage) as {
        data: { data: { message: { method: string } } };
      };
      assert.equal(sent.data.data.message.method, "Runtime.enable");

      const EventSchema = Schema.Struct({ text: Schema.String });
      const events = yield* Cdp.subscribeForSession(3, "Runtime.consoleAPICalled", EventSchema).pipe(
        provideTarget(connection),
      );

      // Ignored: wrong session_id
      yield* fake.send(
        cdpEnvelope(encodeJson({ method: "Runtime.consoleAPICalled", params: { text: "other" } }), 9),
      );
      // Ignored: has id (not an event)
      yield* fake.send(
        cdpEnvelope(encodeJson({ id: 1, method: "Runtime.consoleAPICalled", params: { text: "req" } }), 3),
      );
      // Accepted: matching session_id
      yield* fake.send(
        cdpEnvelope(encodeJson({ method: "Runtime.consoleAPICalled", params: { text: "hello" } }), 3),
      );

      const first = yield* events.pipe(Stream.take(1), Stream.runCollect);
      assert.deepEqual(first, [{ text: "hello" }]);
    }))));
});

describe("Effect App", () => {
  it("handles Android code 0, iOS code '0', RemoteError, and schema decoding", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* Test.makeFrameConnection<never>();
      const connection = yield* connect(Effect.succeed(fake));
      const ResultSchema = Schema.Struct({
        code: Schema.Union([Schema.Int, Schema.String]),
        data: Schema.String,
      });

      // Android code === 0
      const androidFiber = yield* Effect.forkChild(
        App.request("App.getInfo", { params: { verbose: true }, schema: ResultSchema }).pipe(
          provideTarget(connection),
        ),
      );
      const out1 = (yield* fake.takeMessage) as {
        data: { type: string; data: { session_id: number; message: { id: number; method: string } } };
      };
      assert.equal(out1.data.type, "App");
      assert.equal(out1.data.data.session_id, -1);
      yield* fake.send(
        appEnvelope({
          id: out1.data.data.message.id,
          result: encodeJson({ code: 0, data: "android" }),
        }),
      );
      assert.deepEqual(yield* Fiber.join(androidFiber), { code: 0, data: "android" });

      // iOS code === "0"
      const iosFiber = yield* Effect.forkChild(
        App.request("App.getInfo").pipe(provideTarget(connection)),
      );
      const out2 = (yield* fake.takeMessage) as {
        data: { data: { message: { id: number } } };
      };
      yield* fake.send(
        appEnvelope({
          id: out2.data.data.message.id,
          result: encodeJson({ code: "0", data: "ios" }),
        }),
      );
      assert.deepEqual(yield* Fiber.join(iosFiber), { code: "0", data: "ios" });

      // RemoteError
      const errFiber = yield* Effect.forkChild(
        App.request("App.fail").pipe(provideTarget(connection)),
      );
      const out3 = (yield* fake.takeMessage) as {
        data: { data: { message: { id: number } } };
      };
      yield* fake.send(
        appEnvelope({
          id: out3.data.data.message.id,
          result: encodeJson({ code: 500, message: "internal failure" }),
        }),
      );
      const exit = yield* Fiber.await(errFiber);
      assert.equal(Exit.isFailure(exit), true);
      if (Exit.isFailure(exit)) {
        const err = Cause.squash(exit.cause);
        assert.ok(err instanceof App.AppError);
        assert.equal(err.reason, "RemoteError");
        assert.equal(err.remoteCode, 500);
        assert.equal(err.remoteMessage, "internal failure");
      }
    }))));

  it("accepts already-decoded object envelopes in Cdp and App", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* Test.makeFrameConnection<never>();
      const connection = yield* connect(Effect.succeed(fake));

      const cdpFiber = yield* Effect.forkChild(
        Cdp.request(TARGET.sessionId, "Runtime.evaluate", {
          schema: Schema.Struct({ ok: Schema.Boolean }),
        }).pipe(provideTarget(connection)),
      );
      const cdpOut = (yield* fake.takeMessage) as { data: { data: { message: { id: number } } } };
      yield* fake.send({
        event: "Customized",
        data: {
          type: "CDP",
          data: {
            session_id: TARGET.sessionId,
            message: { id: cdpOut.data.data.message.id, result: { ok: true } },
          },
        },
      });
      assert.deepEqual(yield* Fiber.join(cdpFiber), { ok: true });

      const appFiber = yield* Effect.forkChild(
        App.request("GetInfo", {
          params: { detail: true },
          schema: Schema.Struct({ code: Schema.Int, version: Schema.String }),
        }).pipe(provideTarget(connection)),
      );
      const appOut = (yield* fake.takeMessage) as { data: { data: { message: { id: number } } } };
      yield* fake.send({
        event: "Customized",
        data: {
          type: "App",
          data: {
            message: { id: appOut.data.data.message.id, result: { code: 0, version: "3.4" } },
          },
        },
      });
      assert.deepEqual(yield* Fiber.join(appFiber), { code: 0, version: "3.4" });
    }))));
});

describe("Effect Screenshot", () => {
  it("uses JPEG defaults without blocking on start reply, ACKs empty and image frames, returns metadata, and awaits stop", () =>
    Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const fake = yield* Test.makeFrameConnection<never>();
      const connection = yield* connect(Effect.succeed(fake));

      const fiber = yield* Effect.forkChild(
        Screenshot.capture(TARGET.sessionId).pipe(provideTarget(connection)),
      );

      // 1. Page.startScreencast is sent immediately without requiring a reply
      const startMsg = (yield* fake.takeMessage) as {
        data: { data: { message: { id: number; method: string; params: unknown } } };
      };
      assert.equal(startMsg.data.data.message.method, "Page.startScreencast");
      assert.deepEqual(startMsg.data.data.message.params, {
        format: "jpeg",
        quality: 80,
        mode: "lynxview",
      });

      // 2. Empty frame arrives even before any startScreencast reply -> ACKed and discarded
      yield* fake.send(
        cdpEnvelope(encodeJson({ method: "Page.screencastFrame", params: { data: "" } })),
      );
      const ack1 = (yield* fake.takeMessage) as {
        data: { data: { message: { id: number; method: string } } };
      };
      assert.equal(ack1.data.data.message.method, "Page.screencastFrameAck");
      yield* fake.send(cdpEnvelope(encodeJson({ id: ack1.data.data.message.id, result: {} })));

      // 3. Non-empty frame is ACKed and returned
      yield* fake.send(
        cdpEnvelope(
          encodeJson({
            method: "Page.screencastFrame",
            params: { data: "base64-jpeg", metadata: { deviceWidth: 390, deviceHeight: 844 } },
          }),
        ),
      );
      const ack2 = (yield* fake.takeMessage) as {
        data: { data: { message: { id: number; method: string } } };
      };
      assert.equal(ack2.data.data.message.method, "Page.screencastFrameAck");
      yield* fake.send(cdpEnvelope(encodeJson({ id: ack2.data.data.message.id, result: {} })));

      // 4. Page.stopScreencast is awaited before capture resolves
      const stopMsg = (yield* fake.takeMessage) as {
        data: { data: { message: { id: number; method: string } } };
      };
      assert.equal(stopMsg.data.data.message.method, "Page.stopScreencast");
      yield* fake.send(cdpEnvelope(encodeJson({ id: stopMsg.data.data.message.id, result: {} })));

      const shot = yield* Fiber.join(fiber);
      assert.deepEqual(shot, {
        data: "base64-jpeg",
        metadata: { deviceWidth: 390, deviceHeight: 844 },
      });
    }))));

  it("retries Page.startScreencast at 1200ms on throttled static pages and runs stopScreencast on mid-capture interrupt", () =>
    Effect.runPromise(
      Effect.scoped(Effect.gen(function*() {
        const fake = yield* Test.makeFrameConnection<never>();
        const connection = yield* connect(Effect.succeed(fake));

        const staticCapture = yield* Effect.forkChild(
          Screenshot.capture(TARGET.sessionId).pipe(provideTarget(connection)),
        );

        const firstStart = (yield* fake.takeMessage) as {
          data: { data: { message: { method: string } } };
        };
        assert.equal(firstStart.data.data.message.method, "Page.startScreencast");
        assert.equal(yield* fake.pendingWrites, 0);

        // Native 1s throttle drops initial startScreencast; wakeup fires at 1200ms
        yield* TestClock.adjust("1200 millis");
        const secondStart = (yield* fake.takeMessage) as {
          data: { data: { message: { method: string } } };
        };
        assert.equal(secondStart.data.data.message.method, "Page.startScreencast");

        yield* fake.send(
          cdpEnvelope(encodeJson({ method: "Page.screencastFrame", params: { data: "woken-frame" } })),
        );
        const ack = (yield* fake.takeMessage) as {
          data: { data: { message: { id: number; method: string } } };
        };
        yield* fake.send(cdpEnvelope(encodeJson({ id: ack.data.data.message.id, result: {} })));
        const stop = (yield* fake.takeMessage) as {
          data: { data: { message: { id: number; method: string } } };
        };
        yield* fake.send(cdpEnvelope(encodeJson({ id: stop.data.data.message.id, result: {} })));
        assert.deepEqual(yield* Fiber.join(staticCapture), { data: "woken-frame" });

        // Mid-capture interruption still sends Page.stopScreencast uninterruptibly
        const interrupted = yield* Effect.forkChild(
          Screenshot.capture(TARGET.sessionId).pipe(provideTarget(connection)),
        );
        const startInterrupted = (yield* fake.takeMessage) as {
          data: { data: { message: { method: string } } };
        };
        assert.equal(startInterrupted.data.data.message.method, "Page.startScreencast");

        const interruptWaiter = yield* Effect.forkChild(Fiber.interrupt(interrupted));
        const stopOnInterrupt = (yield* fake.takeMessage) as {
          data: { data: { message: { id: number; method: string } } };
        };
        assert.equal(stopOnInterrupt.data.data.message.method, "Page.stopScreencast");
        yield* fake.send(cdpEnvelope(encodeJson({ id: stopOnInterrupt.data.data.message.id, result: {} })));

        yield* Fiber.join(interruptWaiter);
        const exit = yield* Fiber.await(interrupted);
        assert.equal(Exit.isFailure(exit), true);
      })).pipe(Effect.provide(TestClock.layer())),
    ));

  it("serializes concurrent captures on one connection and bounds stopScreencast by 2s timeout", () =>
    Effect.runPromise(
      Effect.scoped(Effect.gen(function*() {
        const fake = yield* Test.makeFrameConnection<never>();
        const connection = yield* connect(Effect.succeed(fake));

        const first = yield* Effect.forkChild(
          Screenshot.capture(TARGET.sessionId).pipe(provideTarget(connection)),
        );
        const second = yield* Effect.forkChild(
          Screenshot.capture(TARGET.sessionId).pipe(provideTarget(connection)),
        );

        // Only one startScreencast should be sent while first holds the lock
        const start1 = (yield* fake.takeMessage) as {
          data: { data: { message: { id: number; method: string } } };
        };
        assert.equal(start1.data.data.message.method, "Page.startScreencast");
        assert.equal(yield* fake.pendingWrites, 0);

        yield* fake.send(
          cdpEnvelope(encodeJson({ method: "Page.screencastFrame", params: { data: "frame-1" } })),
        );
        const ack1 = (yield* fake.takeMessage) as {
          data: { data: { message: { id: number; method: string } } };
        };
        yield* fake.send(cdpEnvelope(encodeJson({ id: ack1.data.data.message.id, result: {} })));

        // Do not respond to stopScreencast -> should timeout after 2 seconds
        const stop1 = (yield* fake.takeMessage) as {
          data: { data: { message: { id: number; method: string } } };
        };
        assert.equal(stop1.data.data.message.method, "Page.stopScreencast");
        yield* TestClock.adjust("2 seconds");

        const firstExit = yield* Fiber.await(first);
        assert.equal(Exit.isFailure(firstExit), true);

        // Second capture can now proceed
        const start2 = (yield* fake.takeMessage) as {
          data: { data: { message: { id: number; method: string } } };
        };
        assert.equal(start2.data.data.message.method, "Page.startScreencast");
        yield* fake.send(
          cdpEnvelope(encodeJson({ method: "Page.screencastFrame", params: { data: "frame-2" } })),
        );
        const ack2 = (yield* fake.takeMessage) as {
          data: { data: { message: { id: number; method: string } } };
        };
        yield* fake.send(cdpEnvelope(encodeJson({ id: ack2.data.data.message.id, result: {} })));
        const stop2 = (yield* fake.takeMessage) as {
          data: { data: { message: { id: number; method: string } } };
        };
        yield* fake.send(cdpEnvelope(encodeJson({ id: stop2.data.data.message.id, result: {} })));

        assert.deepEqual(yield* Fiber.join(second), { data: "frame-2" });
      })).pipe(Effect.provide(TestClock.layer())),
    ));

  it("cancelling Screenshot.capture joins wakeup retry before stopScreencast even when stopScreencast ACK is delayed past 1200ms", () =>
    Effect.runPromise(
      Effect.scoped(Effect.gen(function*() {
        const fake = yield* Test.makeFrameConnection<never>();
        const connection = yield* connect(Effect.succeed(fake));

        const capFiber = yield* Effect.forkChild(
          Screenshot.capture(TARGET.sessionId).pipe(provideTarget(connection)),
        );
        const start1 = (yield* fake.takeMessage) as {
          data: { data: { message: { id: number; method: string } } };
        };
        assert.equal(start1.data.data.message.method, "Page.startScreencast");

        // Advance 500ms, then interrupt capture while stopScreencast ACK is withheld past 1200ms!
        yield* TestClock.adjust("500 millis");
        const interruptFiber = yield* Effect.forkChild(Fiber.interrupt(capFiber));

        const stopMsg = (yield* fake.takeMessage) as {
          data: { data: { message: { id: number; method: string } } };
        };
        assert.equal(stopMsg.data.data.message.method, "Page.stopScreencast");

        // Advance past the 1200ms wakeup threshold while stopScreencast is still awaiting ACK:
        // NO second startScreencast may ever be emitted!
        yield* TestClock.adjust("1000 millis");
        assert.equal(yield* fake.pendingWrites, 0);

        yield* fake.send(cdpEnvelope(encodeJson({ id: stopMsg.data.data.message.id, result: {} })));
        yield* Fiber.join(interruptFiber);
        assert.equal(yield* fake.pendingWrites, 0);
      })).pipe(Effect.provide(TestClock.layer())),
    ));

  it("fails pending Cdp.request and Cdp.subscribeForSession with SessionClosed when SessionList omits sessionId", () =>
    Effect.runPromise(
      Effect.scoped(Effect.gen(function*() {
        const fake = yield* Test.makeFrameConnection<never>();
        const connection = yield* connect(Effect.succeed(fake));

        const reqSession4A = yield* Effect.forkChild(
          Cdp.request(4, "DOM.getDocument").pipe(provideTarget(connection)),
        );
        const reqSession4B = yield* Effect.forkChild(
          Cdp.request(4, "Runtime.evaluate").pipe(provideTarget(connection)),
        );
        const reqSession5 = yield* Effect.forkChild(
          Cdp.request(5, "DOM.getDocument").pipe(provideTarget(connection)),
        );
        const reqGlobal = yield* Effect.forkChild(
          Cdp.request(-1, "Runtime.evaluate").pipe(provideTarget(connection)),
        );
        const sub4Stream = yield* Cdp.subscribeForSession(4, "Runtime.consoleAPICalled").pipe(
          provideTarget(connection),
        );
        const sub4Fiber = yield* Effect.forkChild(Stream.runCollect(sub4Stream));

        const out4A = (yield* fake.takeMessage) as { data: { data: { message: { id: number } } } };
        yield* fake.takeMessage;
        const out5 = (yield* fake.takeMessage) as { data: { data: { message: { id: number } } } };
        const outGlobal = (yield* fake.takeMessage) as { data: { data: { message: { id: number } } } };

        // SessionList removes session 4 while keeping session 5
        yield* fake.send({
          event: "Customized",
          data: {
            type: "SessionList",
            data: [{ session_id: 5, type: "lynx", url: "https://alive" }],
          },
        });

        for (const fiber of [reqSession4A, reqSession4B, sub4Fiber]) {
          const exit = yield* Fiber.await(fiber);
          assert.equal(Exit.isFailure(exit), true);
          if (Exit.isFailure(exit)) {
            const err = Cause.squash(exit.cause);
            assert.ok(err instanceof Cdp.CdpError);
            assert.equal(err.reason, "SessionClosed");
            assert.equal(err.sessionId, 4);
          }
        }

        // Late reply for closed session 4 is ignored cleanly while session 5 and -1 succeed
        yield* fake.send(cdpEnvelope(encodeJson({ id: out4A.data.data.message.id, result: { late: true } }), 4));
        yield* fake.send(cdpEnvelope(encodeJson({ id: out5.data.data.message.id, result: { ok: 5 } }), 5));
        yield* fake.send(cdpEnvelope(encodeJson({ id: outGlobal.data.data.message.id, result: { ok: -1 } }), -1));

        assert.deepEqual(yield* Fiber.join(reqSession5), { ok: 5 });
        assert.deepEqual(yield* Fiber.join(reqGlobal), { ok: -1 });
      })),
    ));
});
