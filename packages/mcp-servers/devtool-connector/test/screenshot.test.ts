// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import assert from "node:assert/strict";
import { ReadableStream, WritableStream } from "node:stream/web";
import { test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { captureScreenshotFrame, ScreenshotTimeoutError } from "../src/command/screenshot.ts";
import { type CDPSession, ClientId, Connector } from "../src/index.ts";
import type { Connection, TargetTransport, TransportConnectOptions } from "../src/transport/transport.ts";
import type { CDPRequest } from "../src/types.ts";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

function makeFrameEvents(
  closed: Promise<void>,
  signal: AbortSignal | undefined,
  register: (push: (params: unknown) => void) => void,
): AsyncIterableIterator<{ method: string; params?: unknown }> {
  const queue: Array<{ method: string; params?: unknown }> = [];
  let pending:
    | { resolve: (r: IteratorResult<{ method: string; params?: unknown }>) => void; reject: (e: unknown) => void }
    | undefined;
  let ended = false;
  let failure: unknown;
  let hasFailure = false;

  const done = () => {
    if (ended) return;
    ended = true;
    if (pending) {
      const p = pending;
      pending = undefined;
      p.resolve({ value: undefined, done: true });
    }
  };
  const fail = (err: unknown) => {
    if (ended) return;
    ended = true;
    hasFailure = true;
    failure = err;
    if (pending) {
      const p = pending;
      pending = undefined;
      p.reject(err);
    }
  };

  register(params => {
    if (ended) return;
    const item = { method: "Page.screencastFrame", params };
    if (pending) {
      const p = pending;
      pending = undefined;
      p.resolve({ value: item, done: false });
    } else {
      queue.push(item);
    }
  });

  if (signal) {
    if (signal.aborted) fail(signal.reason);
    else signal.addEventListener("abort", () => fail(signal.reason), { once: true });
  }
  void closed.then(done, fail);

  const iter: AsyncIterableIterator<{ method: string; params?: unknown }> = {
    [Symbol.asyncIterator]() {
      return iter;
    },
    next() {
      if (queue.length > 0) return Promise.resolve({ value: queue.shift()!, done: false });
      if (hasFailure) return Promise.reject(failure);
      if (ended) return Promise.resolve({ value: undefined, done: true });
      return new Promise((resolve, reject) => {
        pending = { resolve, reject };
      });
    },
    return() {
      done();
      return Promise.resolve({ value: undefined, done: true });
    },
  };
  return iter;
}

interface ScreenshotSessionHarness {
  connector: Connector;
  opened: Promise<void>;
  acknowledgementStarted: Promise<void>;
  closed: Promise<void>;
  methods: string[];
  sessionSignal: () => AbortSignal;
  emitFrame(data: string): void;
  closePeer(): void;
  releaseAcknowledgement(): void;
}

function createScreenshotSessionHarness(
  harnessOptions: { blockAcknowledgement?: boolean } = {},
): ScreenshotSessionHarness {
  const opened = deferred<void>();
  const acknowledgementStarted = deferred<void>();
  const acknowledgementReleased = deferred<void>();
  const closed = deferred<void>();
  const peerClosed = deferred<void>();
  const methods: string[] = [];
  let pushFrame: ((params: unknown) => void) | undefined;
  let signal!: AbortSignal;

  const connector = {
    async openCDPSession(
      _clientId: string,
      _sessionId: number,
      options: { signal?: AbortSignal } = {},
    ): Promise<CDPSession> {
      signal = options.signal!;
      signal.addEventListener("abort", () => acknowledgementReleased.resolve(), { once: true });
      opened.resolve();
      const close = async () => {
        closed.resolve();
      };
      return {
        closed: peerClosed.promise,
        on() {
          return () => {};
        },
        onAny() {
          return () => {};
        },
        async waitForEvent() {
          return undefined as never;
        },
        events(_method?: unknown, streamOpts?: { signal?: AbortSignal }) {
          return makeFrameEvents(peerClosed.promise, streamOpts?.signal ?? signal, push => {
            pushFrame = push;
          }) as never;
        },
        send(method: string) {
          methods.push(method);
        },
        async call(method: string) {
          methods.push(method);
          if (method === "Page.screencastFrameAck") {
            acknowledgementStarted.resolve();
            if (harnessOptions.blockAcknowledgement) await acknowledgementReleased.promise;
            signal.throwIfAborted();
          }
          return {} as never;
        },
        close,
        [Symbol.asyncDispose]: close,
      };
    },
    async sendCDPMessage(_clientId: string, _sessionId: number, method: string) {
      methods.push(method);
      return {};
    },
  } as unknown as Connector;

  return {
    connector,
    opened: opened.promise,
    acknowledgementStarted: acknowledgementStarted.promise,
    closed: closed.promise,
    methods,
    sessionSignal: () => signal,
    emitFrame(data: string) {
      pushFrame?.({ data });
    },
    closePeer() {
      peerClosed.resolve();
    },
    releaseAcknowledgement() {
      acknowledgementReleased.resolve();
    },
  };
}

test("screenshot returns a normal frame after its CDP acknowledgement response", async () => {
  const harness = createScreenshotSessionHarness();
  const capture = captureScreenshotFrame(harness.connector, "device:8901", 5, { timeoutMs: 200 });
  await harness.opened;
  harness.emitFrame("captured-frame");

  const capturedFrame = await capture;
  assert.equal(capturedFrame.data, "captured-frame");
  assert.deepEqual(harness.methods, [
    "Page.startScreencast",
    "Page.screencastFrameAck",
    "Page.stopScreencast",
  ]);
});

test("screenshot returns the confirmed frame when Page.stopScreencast or session disposal fails", async () => {
  const methods: string[] = [];
  let pushFrame: ((params: unknown) => void) | undefined;
  const connector = {
    async sendCDPMessage() {
      assert.fail("post-capture stopScreencast failure must not open a second connection");
    },
    async openCDPSession(): Promise<CDPSession> {
      const peerClosed = new Promise<void>(() => {});
      const close = async () => {
        throw new Error("Transport DaemonTransport closed during session disposal");
      };
      return {
        closed: peerClosed,
        on() {
          return () => {};
        },
        onAny() {
          return () => {};
        },
        async waitForEvent() {
          return undefined as never;
        },
        events() {
          return makeFrameEvents(peerClosed, undefined, push => {
            pushFrame = push;
          }) as never;
        },
        send(method: string) {
          methods.push(method);
          if (method === "Page.startScreencast") {
            queueMicrotask(() =>
              pushFrame?.({ data: "confirmed-frame", metadata: { deviceWidth: 390, deviceHeight: 844 } })
            );
          }
        },
        async call(method: string) {
          methods.push(method);
          if (method === "Page.stopScreencast") {
            throw new Error(
              "Transport DaemonTransport ended cleanly (EOF) while waiting for a response to method Page.stopScreencast on clientId: device:8901.",
            );
          }
          return {} as never;
        },
        close,
        [Symbol.asyncDispose]: close,
      };
    },
  } as unknown as Connector;

  const capturedFrame = await captureScreenshotFrame(connector, "device:8901", 5, { timeoutMs: 200 });
  assert.equal(capturedFrame.data, "confirmed-frame");
  assert.deepEqual(capturedFrame.metadata, { deviceWidth: 390, deviceHeight: 844 });
  assert.deepEqual(methods, [
    "Page.startScreencast",
    "Page.screencastFrameAck",
    "Page.stopScreencast",
  ]);
});

test("screenshot still rejects when caller aborts during Page.stopScreencast", async () => {
  const controller = new AbortController();
  const reason = new Error("caller aborted during stopScreencast");
  let pushFrame: ((params: unknown) => void) | undefined;
  const connector = {
    async sendCDPMessage() {},
    async openCDPSession(): Promise<CDPSession> {
      const peerClosed = new Promise<void>(() => {});
      return {
        closed: peerClosed,
        on() {
          return () => {};
        },
        onAny() {
          return () => {};
        },
        async waitForEvent() {
          return undefined as never;
        },
        events() {
          return makeFrameEvents(peerClosed, undefined, push => {
            pushFrame = push;
          }) as never;
        },
        send(method: string) {
          if (method === "Page.startScreencast") {
            queueMicrotask(() => pushFrame?.({ data: "confirmed-frame" }));
          }
        },
        async call(method: string) {
          if (method === "Page.stopScreencast") {
            controller.abort(reason);
            throw reason;
          }
          return {} as never;
        },
        async close() {},
        async [Symbol.asyncDispose]() {},
      };
    },
  } as unknown as Connector;

  await assert.rejects(
    captureScreenshotFrame(connector, "device:8901", 5, { signal: controller.signal, timeoutMs: 200 }),
    error => error === reason,
  );
});

test("screenshot times out while an open session produces no frame", async () => {
  const harness = createScreenshotSessionHarness();
  const capture = captureScreenshotFrame(harness.connector, "device:8901", 5, { timeoutMs: 20 });
  await harness.opened;

  await assert.rejects(
    capture,
    error => error instanceof ScreenshotTimeoutError && /no Page\.screencastFrame event received/u.test(error.message),
  );
  assert.equal(harness.sessionSignal().aborted, true);
  assert.deepEqual(harness.methods, ["Page.startScreencast", "Page.stopScreencast"]);
});

test("screenshot reports a clean EOF without pretending it reached the frame timeout", async () => {
  const harness = createScreenshotSessionHarness();
  const capture = captureScreenshotFrame(harness.connector, "device:8901", 5, { timeoutMs: 1_000 });
  await harness.opened;
  harness.closePeer();

  await assert.rejects(
    capture,
    error =>
      error instanceof Error
      && !(error instanceof ScreenshotTimeoutError)
      && error.message === "Screenshot stream ended before a usable Page.screencastFrame event was received.",
  );
  assert.deepEqual(harness.methods, ["Page.startScreencast", "Page.stopScreencast"]);
});

test("screenshot reports its acknowledgement phase when the original deadline expires", async () => {
  const harness = createScreenshotSessionHarness({ blockAcknowledgement: true });
  const capture = captureScreenshotFrame(harness.connector, "device:8901", 5, { timeoutMs: 20 });
  await harness.opened;
  harness.emitFrame("captured-frame");
  await harness.acknowledgementStarted;

  await assert.rejects(
    capture,
    error => error instanceof ScreenshotTimeoutError && /acknowledgement was not confirmed/u.test(error.message),
  );
  assert.equal(harness.sessionSignal().aborted, true);
  await harness.closed;
  assert.deepEqual(harness.methods, [
    "Page.startScreencast",
    "Page.screencastFrameAck",
    "Page.stopScreencast",
  ]);
});

test("screenshot acknowledges empty frames and waits for screencast cleanup", async () => {
  const methods: string[] = [];
  const cleanupMessages: string[] = [];
  const lifecycle: string[] = [];
  const cleanupStarted = deferred<void>();
  const cleanupReleased = deferred<void>();
  let pushFrame: ((params: unknown) => void) | undefined;
  let emptyAckResolve!: () => void;
  const emptyAckPromise = new Promise<void>(resolve => {
    emptyAckResolve = resolve;
  });

  const connector = {
    async sendCDPMessage() {
      assert.fail("healthy screenshot session should stop screencast without opening a second connection");
    },
    async openCDPSession(): Promise<CDPSession> {
      const peerClosed = new Promise<void>(() => {});
      const close = async () => {
        lifecycle.push("session-dispose");
      };
      return {
        closed: peerClosed,
        on() {
          return () => {};
        },
        onAny() {
          return () => {};
        },
        async waitForEvent() {
          return undefined as never;
        },
        events() {
          return makeFrameEvents(peerClosed, undefined, push => {
            pushFrame = push;
          }) as never;
        },
        send(method: string) {
          methods.push(method);
          if (method === "Page.startScreencast") {
            queueMicrotask(() => pushFrame?.({ data: "" }));
          }
        },
        async call(method: string) {
          if (method === "Page.stopScreencast") {
            lifecycle.push("stop");
            cleanupMessages.push(method);
            cleanupStarted.resolve();
            await cleanupReleased.promise;
            return {} as never;
          }
          methods.push(method);
          if (method === "Page.screencastFrameAck") {
            const ackCount = methods.filter(entry => entry === "Page.screencastFrameAck").length;
            if (ackCount === 1) {
              queueMicrotask(() => pushFrame?.({ data: "usable-frame" }));
              await emptyAckPromise;
              return {} as never;
            }
            emptyAckResolve();
          }
          return {} as never;
        },
        close,
        [Symbol.asyncDispose]: close,
      };
    },
  } as unknown as Connector;

  let settled = false;
  const capture = captureScreenshotFrame(connector, "device:8901", 5, { timeoutMs: 200 });
  void capture.then(() => {
    settled = true;
  });
  await cleanupStarted.promise;
  await Promise.resolve();
  assert.equal(settled, false);
  cleanupReleased.resolve();
  const result = await capture;

  assert.equal(result.data, "usable-frame");
  assert.deepEqual(methods, ["Page.startScreencast", "Page.screencastFrameAck", "Page.screencastFrameAck"]);
  assert.deepEqual(cleanupMessages, ["Page.stopScreencast"]);
  assert.deepEqual(lifecycle, ["stop", "session-dispose"]);
});

class DelayedScreenshotTransport implements TargetTransport {
  readonly id = "delayed-screenshot";
  readonly acknowledgement = deferred<Error | undefined>();
  readonly acknowledgementStarted = deferred<void>();
  readonly acknowledgementWritten = deferred<void>();
  readonly events: string[] = [];
  readonly methods: string[] = [];
  #acknowledgementResponse: ((error?: { code: number; message: string }) => void) | undefined;

  respondToAcknowledgement(error?: { code: number; message: string }): void {
    const respond = this.#acknowledgementResponse;
    this.#acknowledgementResponse = undefined;
    respond?.(error);
  }

  async close(): Promise<void> {}

  async listAvailableTargets() {
    return [{ deviceId: "screenshot-device", port: 8901 }];
  }

  async connect<TInput, TOutput>({ signal }: TransportConnectOptions): Promise<Connection<TOutput, TInput>> {
    signal?.throwIfAborted();
    const lifetime = new AbortController();
    let output!: ReadableStreamDefaultController<TOutput>;
    const closed = new Promise<never>((_resolve, reject) => {
      lifetime.signal.addEventListener("abort", () => {
        output.error(lifetime.signal.reason);
        reject(lifetime.signal.reason);
      }, { once: true });
    });
    void closed.catch(() => {});
    const respond = (message: unknown) => {
      output.enqueue({
        event: "Customized",
        data: { type: "CDP", data: { session_id: 5, message: JSON.stringify(message) } },
      } as TOutput);
    };
    const readable = new ReadableStream<TOutput>({
      start(controller) {
        output = controller;
      },
      cancel: () => {
        this.events.push("cancel");
        lifetime.abort(new Error("Screenshot connection canceled"));
      },
    });
    const writable = new WritableStream<TInput>({
      write: async (chunk) => {
        const rawMsg = (chunk as CDPRequest).data.data.message;
        const { id, method } = typeof rawMsg === "string"
          ? JSON.parse(rawMsg) as { id: number; method: string }
          : rawMsg;
        this.methods.push(method);
        if (method === "Page.startScreencast") {
          respond({ id, result: {} });
          respond({ method: "Page.screencastFrame", params: { data: "captured-frame" } });
        } else if (method === "Page.screencastFrameAck") {
          this.events.push("ack-started");
          this.acknowledgementStarted.resolve();
          const error = await Promise.race([this.acknowledgement.promise, closed]);
          if (error) throw error;
          this.events.push("ack-written");
          this.acknowledgementWritten.resolve();
          this.#acknowledgementResponse = (error) => {
            this.events.push("ack-response");
            respond(error ? { id, error } : { id, result: {} });
          };
        } else if (method === "Page.stopScreencast") {
          this.events.push("stop");
          respond({ id, result: {} });
        }
      },
    });
    return {
      readable,
      writable,
      [Symbol.asyncDispose]: async () => {
        this.events.push("dispose");
        lifetime.abort(new Error("Screenshot connection disposed"));
      },
    };
  }
}

const screenshotClientId = ClientId.serialize("delayed-screenshot", "screenshot-device", 8901);

test(
  "screenshot waits for a CDP frame acknowledgement response before closing the connection",
  { timeout: 2_000 },
  async () => {
    const transport = new DelayedScreenshotTransport();
    const capture = captureScreenshotFrame(new Connector([transport]), screenshotClientId, 5);
    void capture.catch(() => {});
    try {
      await transport.acknowledgementStarted.promise;
      await nextTurn();
      assert.deepEqual(transport.events, ["ack-started"]);
      transport.acknowledgement.resolve(undefined);
      await transport.acknowledgementWritten.promise;
      await nextTurn();
      assert.equal(transport.events.includes("dispose"), false);
      transport.respondToAcknowledgement();
      const capturedFrame = await capture;
      assert.equal(capturedFrame.data, "captured-frame");
      assert.deepEqual(transport.events.filter(event => event !== "cancel"), [
        "ack-started",
        "ack-written",
        "ack-response",
        "stop",
        "dispose",
      ]);
      assert.deepEqual(transport.methods, ["Page.startScreencast", "Page.screencastFrameAck", "Page.stopScreencast"]);
    } finally {
      transport.acknowledgement.resolve(undefined);
      if (!transport.events.includes("dispose")) transport.respondToAcknowledgement();
      await capture.catch(() => {});
    }
  },
);

test("screenshot preserves an acknowledgement write failure after receiving a frame", { timeout: 2_000 }, async () => {
  const transport = new DelayedScreenshotTransport();
  const failure = new Error("Acknowledgement write failed");
  const capture = captureScreenshotFrame(new Connector([transport]), screenshotClientId, 5);
  const rejected = assert.rejects(capture, error => error === failure);
  await transport.acknowledgementStarted.promise;
  transport.acknowledgement.resolve(failure);
  await rejected;
  assert.equal(transport.events.includes("stop"), true);
  assert.equal(transport.events.filter(event => event === "dispose").length, 2);
});

test("screenshot reports a CDP frame acknowledgement error", { timeout: 2_000 }, async () => {
  const transport = new DelayedScreenshotTransport();
  const capture = captureScreenshotFrame(new Connector([transport]), screenshotClientId, 5);
  await transport.acknowledgementStarted.promise;
  transport.acknowledgement.resolve(undefined);
  await transport.acknowledgementWritten.promise;
  transport.respondToAcknowledgement({ code: -32000, message: "ack rejected" });

  await assert.rejects(capture, error => error instanceof Error && error.message === "CDP request error: ack rejected");
  assert.equal(transport.events.includes("stop"), true);
});

test(
  "screenshot times out when the runtime does not respond to the frame acknowledgement",
  { timeout: 2_000 },
  async () => {
    const transport = new DelayedScreenshotTransport();
    const capture = captureScreenshotFrame(new Connector([transport]), screenshotClientId, 5, { timeoutMs: 50 });
    await transport.acknowledgementStarted.promise;
    transport.acknowledgement.resolve(undefined);
    await transport.acknowledgementWritten.promise;

    await assert.rejects(
      capture,
      error => error instanceof ScreenshotTimeoutError && /acknowledgement was not confirmed/u.test(error.message),
    );
    assert.equal(transport.events.includes("ack-response"), false);
    assert.equal(transport.events.includes("stop"), true);
  },
);

test("screenshot cancellation interrupts a pending acknowledgement and stops casting", { timeout: 2_000 }, async () => {
  const transport = new DelayedScreenshotTransport();
  const controller = new AbortController();
  const reason = new Error("Screenshot caller canceled");
  const capture = captureScreenshotFrame(new Connector([transport]), screenshotClientId, 5, {
    signal: controller.signal,
  });
  const rejected = assert.rejects(capture, error => error === reason);
  await transport.acknowledgementStarted.promise;
  controller.abort(reason);
  await rejected;
  assert.equal(transport.events.includes("ack-written"), false);
  assert.equal(transport.events.includes("stop"), true);
  assert.equal(transport.events.filter(event => event === "dispose").length, 2);
});

test("screenshot timeout interrupts a pending acknowledgement with its phase", { timeout: 2_000 }, async () => {
  const transport = new DelayedScreenshotTransport();
  const capture = captureScreenshotFrame(new Connector([transport]), screenshotClientId, 5, { timeoutMs: 50 });
  await assert.rejects(
    capture,
    error => error instanceof ScreenshotTimeoutError && /acknowledgement was not confirmed/u.test(error.message),
  );
  assert.equal(transport.events.includes("ack-written"), false);
  assert.equal(transport.events.includes("stop"), true);
  assert.equal(transport.events.filter(event => event === "dispose").length, 2);
});

test(
  "screenshot re-requests startScreencast once past the 1s static-frame throttle window",
  { timeout: 4_000 },
  async () => {
    let startCount = 0;
    let pushFrame: ((params: unknown) => void) | undefined;
    const methods: string[] = [];
    const peerClosed = new Promise<void>(() => {});
    const connector = {
      async openCDPSession(): Promise<CDPSession> {
        return {
          closed: peerClosed,
          on() {
            return () => {};
          },
          onAny() {
            return () => {};
          },
          async waitForEvent() {
            return undefined as never;
          },
          events() {
            return makeFrameEvents(peerClosed, undefined, push => {
              pushFrame = push;
            }) as never;
          },
          send(method: string) {
            methods.push(method);
            if (method === "Page.startScreencast") {
              startCount += 1;
              if (startCount === 2) {
                queueMicrotask(() => pushFrame?.({ data: "woken-static-frame" }));
              }
            }
          },
          async call(method: string) {
            methods.push(method);
            return {} as never;
          },
          async close() {},
          async [Symbol.asyncDispose]() {},
        };
      },
      async sendCDPMessage(_clientId: string, _sessionId: number, method: string) {
        methods.push(method);
        return {};
      },
    } as unknown as Connector;

    const captured = await captureScreenshotFrame(connector, "device:8901", 5, { timeoutMs: 2_500 });
    assert.equal(captured.data, "woken-static-frame");
    assert.deepEqual(methods, [
      "Page.startScreencast",
      "Page.startScreencast",
      "Page.screencastFrameAck",
      "Page.stopScreencast",
    ]);
  },
);
