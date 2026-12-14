// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import assert from "node:assert/strict";
import { ReadableStream, WritableStream } from "node:stream/web";
import { describe, test } from "node:test";
import { deflateSync } from "node:zlib";
import { ClientId, Connector } from "../src/index.ts";
import type { Transport } from "../src/transport/transport.ts";

interface RecordedEnvelope {
  sessionId: number;
  message: {
    id: number;
    method: string;
    params?: unknown;
    sessionId?: string;
  };
}

function createFakeCdpTransport(options: {
  onMessage?: (
    envelope: RecordedEnvelope,
    reply: (payload: Record<string, unknown>, sessionId?: number) => void,
  ) => void;
} = {}) {
  let connectCount = 0;
  let disposeCount = 0;
  let outputController: ReadableStreamDefaultController<unknown> | undefined;
  const recorded: RecordedEnvelope[] = [];

  const sendRaw = (payload: Record<string, unknown>, sessionId = 7) => {
    outputController?.enqueue({
      event: "Customized",
      data: {
        type: "CDP",
        data: {
          session_id: sessionId,
          message: JSON.stringify(payload),
        },
      },
    });
  };

  const transport: Transport = {
    id: "android",
    async close() {},
    async listAvailableTargets() {
      return [{ deviceId: "device-1", port: 8901 }];
    },
    async connect() {
      connectCount += 1;
      const readable = new ReadableStream<unknown>({
        start(controller) {
          outputController = controller;
        },
      });
      const writable = new WritableStream<unknown>({
        write(chunk) {
          const raw = chunk as {
            data?: {
              data?: {
                session_id?: number;
                message?: RecordedEnvelope["message"] | string;
              };
            };
          };
          const rawMessage = raw.data?.data?.message;
          if (!rawMessage) return;
          const message = typeof rawMessage === "string"
            ? JSON.parse(rawMessage) as RecordedEnvelope["message"]
            : rawMessage;
          const envelope: RecordedEnvelope = {
            sessionId: raw.data?.data?.session_id ?? -1,
            message,
          };
          recorded.push(envelope);
          options.onMessage?.(envelope, sendRaw);
        },
      });
      return {
        readable,
        writable,
        async [Symbol.asyncDispose]() {
          disposeCount += 1;
          try {
            outputController?.close();
          } catch {
            // Already closed.
          }
        },
      };
    },
  };

  return {
    transport,
    clientId: ClientId.serialize("android", "device-1", 8901),
    get connectCount() {
      return connectCount;
    },
    get disposeCount() {
      return disposeCount;
    },
    recorded,
    emitEvent(method: string, params: unknown, extra: { sessionId?: string; envelopeSessionId?: number } = {}) {
      sendRaw(
        {
          method,
          params,
          ...(extra.sessionId === undefined ? {} : { sessionId: extra.sessionId }),
        },
        extra.envelopeSessionId ?? 7,
      );
    },
    emitSessionList(sessionIds: number[]) {
      outputController?.enqueue({
        event: "Customized",
        data: {
          type: "SessionList",
          data: sessionIds.map(id => ({ session_id: id, type: "lynx", url: "https://example.com" })),
        },
      });
    },
    closePeer() {
      outputController?.close();
    },
  };
}

describe("Connector.openCDPSession", () => {
  test("multiplexes sequential and concurrent RPCs, inflates compressed results, and delivers events on one connection", async () => {
    const rootTree = { nodeId: 1, localName: "page" };
    const compressedRoot = deflateSync(Buffer.from(JSON.stringify(rootTree))).toString("base64");

    const harness = createFakeCdpTransport({
      onMessage({ message }, reply) {
        if (message.method === "Runtime.enable") {
          harness.emitEvent("Runtime.consoleAPICalled", { type: "log", value: "hello" });
          reply({ id: message.id, result: {} });
          return;
        }
        if (message.method === "DOM.getDocument") {
          reply({ id: message.id, result: { compress: true, root: compressedRoot } });
          return;
        }
        if (message.method === "Runtime.evaluate") {
          reply({ id: message.id, result: { echoed: message.params, thread: message.sessionId ?? "bg" } });
          return;
        }
        if (message.method === "DOM.focus") {
          reply({ id: message.id, error: { code: -32602, message: "Invalid nodeId" } });
        }
      },
    });

    const connector = new Connector([harness.transport]);
    const events: Array<{ type: string; value: string }> = [];

    {
      await using session = await connector.openCDPSession(harness.clientId, 7);
      const off = session.on<{ type: string; value: string }>("Runtime.consoleAPICalled", params => {
        events.push(params);
      });

      await session.call("Runtime.enable");
      assert.deepEqual(events, [{ type: "log", value: "hello" }]);
      off();

      // One-way send() returns void and never creates an unhandled pending RPC rejection on close.
      assert.equal(session.send("Page.enable"), undefined);

      harness.emitEvent("Runtime.consoleAPICalled", { type: "log", value: "ignored-after-off" });

      const [doc, mainEval] = await Promise.all([
        session.call<{ root: unknown; compress: boolean }>("DOM.getDocument"),
        session.call<{ echoed: unknown; thread: string }>(
          "Runtime.evaluate",
          { expression: "1+1" },
          { isMainThread: true },
        ),
      ]);

      assert.deepEqual(doc, { compress: false, root: rootTree });
      assert.deepEqual(mainEval, { echoed: { expression: "1+1" }, thread: "Main" });

      await assert.rejects(
        () => session.call("DOM.focus", { nodeId: -1 }),
        /CDP request error: Invalid nodeId/u,
      );
      await assert.rejects(
        () => session.call("DOM.getDocument", undefined, { isMainThread: true }),
        /Method DOM\.getDocument is not supported for main thread/u,
      );
      assert.throws(
        () => session.send("DOM.getDocument", undefined, { isMainThread: true }),
        /Method DOM\.getDocument is not supported for main thread/u,
      );
    }

    assert.equal(harness.connectCount, 1);
    assert.equal(harness.disposeCount, 1);
    assert.equal(events.length, 1);
  });

  test("waitForEvent resolves matching event and rejects on EOF or abort", async () => {
    const harness = createFakeCdpTransport({
      onMessage({ message }, reply) {
        if (message.method === "Recording.end") {
          reply({ id: message.id, result: {} });
          harness.emitEvent("Recording.recordingComplete", { url: "ignored" });
          harness.emitEvent("Recording.recordingComplete", { url: "file:///trace.json" });
        }
      },
    });
    const connector = new Connector([harness.transport]);

    await using session = await connector.openCDPSession(harness.clientId, 7);
    const completePromise = session.waitForEvent<{ url: string }>("Recording.recordingComplete", {
      filter: params => params.url.startsWith("file://"),
    });
    await session.call("Recording.end");
    assert.deepEqual(await completePromise, { url: "file:///trace.json" });

    const abortController = new AbortController();
    const abortedWait = session.waitForEvent("Page.screencastFrame", { signal: abortController.signal });
    abortController.abort(new Error("stop waiting"));
    await assert.rejects(abortedWait, /stop waiting/u);

    const eofWait = session.waitForEvent("Page.screencastFrame");
    harness.closePeer();
    await assert.rejects(eofWait, /ended cleanly \(EOF\) while waiting for event Page\.screencastFrame/u);
  });

  test("events() iterates filtered events until idleMs or SessionList removal", async () => {
    const harness = createFakeCdpTransport({
      onMessage({ message }, reply) {
        if (message.method === "Debugger.enable") {
          harness.emitEvent("Debugger.scriptParsed", { scriptId: "1", url: "app.js" });
          harness.emitEvent("Debugger.scriptParsed", { scriptId: "2", url: "vendor.js" });
          reply({ id: message.id, result: {} });
        }
      },
    });
    const connector = new Connector([harness.transport]);

    await using session = await connector.openCDPSession(harness.clientId, 7);
    const stream = session.events<{ scriptId: string; url: string }>("Debugger.scriptParsed", {
      idleMs: 30,
      maxMs: 500,
    });
    session.send("Debugger.enable");

    const scripts: string[] = [];
    for await (const { params } of stream) {
      if (params) scripts.push(params.url);
    }
    assert.deepEqual(scripts, ["app.js", "vendor.js"]);

    const watchStream = session.events("Runtime.consoleAPICalled");
    harness.emitSessionList([99]);
    const remaining: unknown[] = [];
    for await (const item of watchStream) {
      remaining.push(item);
    }
    assert.deepEqual(remaining, []);
    await session.closed;
  });

  test("rejects in-flight requests with EOF context when the peer closes cleanly", async () => {
    const harness = createFakeCdpTransport({
      onMessage() {
        harness.closePeer();
      },
    });
    const connector = new Connector([harness.transport]);

    await using session = await connector.openCDPSession(harness.clientId, 7);
    await assert.rejects(
      () => session.call("Runtime.evaluate", { expression: "1 + 1" }),
      /ended cleanly \(EOF\) while waiting for a response to method Runtime\.evaluate/u,
    );
    await session.closed;
  });

  test("per-request abort cancels only that pending call while keeping the session usable", async () => {
    const harness = createFakeCdpTransport({
      onMessage({ message }, reply) {
        if (message.method === "Fast.ping") {
          reply({ id: message.id, result: { ok: true } });
        }
      },
    });
    const connector = new Connector([harness.transport]);

    await using session = await connector.openCDPSession(harness.clientId, 7);
    const abortController = new AbortController();
    const slow = session.call("Slow.hang", undefined, { signal: abortController.signal });
    abortController.abort(new Error("cancelled slow call"));

    await assert.rejects(slow, /cancelled slow call/u);
    assert.deepEqual(await session.call("Fast.ping"), { ok: true });
    assert.equal(harness.connectCount, 1);
  });

  test("does not connect when session signal is already aborted", async () => {
    const harness = createFakeCdpTransport();
    const connector = new Connector([harness.transport]);
    const abortController = new AbortController();
    abortController.abort(new Error("already aborted"));

    await assert.rejects(
      () => connector.openCDPSession(harness.clientId, 7, { signal: abortController.signal }),
      /already aborted/u,
    );
    assert.equal(harness.connectCount, 0);
  });

  test("rejects in-flight requests and session.closed when the underlying writable sink fails", async () => {
    const writeFailure = new Error("broken transport sink");
    const transport: Transport = {
      id: "android",
      async close() {},
      async listAvailableTargets() {
        return [{ deviceId: "device-1", port: 8901 }];
      },
      async connect() {
        return {
          readable: new ReadableStream<unknown>({}),
          writable: new WritableStream<unknown>({
            write() {
              throw writeFailure;
            },
          }),
          async [Symbol.asyncDispose]() {},
        };
      },
    };

    const connector = new Connector([transport]);
    await using session = await connector.openCDPSession(
      ClientId.serialize("android", "device-1", 8901),
      7,
    );

    await assert.rejects(
      () => session.call("Runtime.evaluate", { expression: "1 + 1" }),
      error => error === writeFailure,
    );
    await assert.rejects(session.closed, error => error === writeFailure);
  });

  test("events({ until }) drains buffered events on resolution and propagates rejection", async () => {
    const harness = createFakeCdpTransport({
      onMessage({ message }, reply) {
        if (message.method === "HeapProfiler.takeHeapSnapshot") {
          harness.emitEvent("HeapProfiler.addHeapSnapshotChunk", { chunk: "part-1" });
          harness.emitEvent("HeapProfiler.addHeapSnapshotChunk", { chunk: "part-2" });
          reply({ id: message.id, result: {} });
          return;
        }
        if (message.method === "HeapProfiler.fail") {
          harness.emitEvent("HeapProfiler.addHeapSnapshotChunk", { chunk: "discarded" });
          reply({ id: message.id, error: { code: -32000, message: "snapshot failed" } });
        }
      },
    });
    const connector = new Connector([harness.transport]);

    await using session = await connector.openCDPSession(harness.clientId, 7);

    const { promise: untilDone, resolve: resolveDone } = Promise.withResolvers<void>();
    const stream = session.events<{ chunk: string }>("HeapProfiler.addHeapSnapshotChunk", {
      until: untilDone,
      maxMs: 5_000,
    });
    await session.call("HeapProfiler.takeHeapSnapshot");
    resolveDone();

    const chunks: string[] = [];
    for await (const { params } of stream) {
      if (params) chunks.push(params.chunk);
    }
    assert.deepEqual(chunks, ["part-1", "part-2"]);

    const failingCall = session.call("HeapProfiler.fail");
    const failingStream = session.events<{ chunk: string }>("HeapProfiler.addHeapSnapshotChunk", {
      until: failingCall,
      maxMs: 5_000,
    });
    await assert.rejects(
      async () => {
        for await (const _event of failingStream) {
          // Rejection from until terminates iteration.
        }
      },
      /snapshot failed/u,
    );
  });

  test("events() settles next() when scheduleIdle() finishes synchronously on idleMs() error or expired maxMs", async () => {
    const harness = createFakeCdpTransport();
    const connector = new Connector([harness.transport]);
    await using session = await connector.openCDPSession(harness.clientId, 7);

    let calls = 0;
    const throwingIdleStream = session.events<{ text: string }>("Runtime.consoleAPICalled", {
      idleMs: () => {
        calls += 1;
        if (calls >= 3) throw new Error("dynamic idleMs failed");
        return 5_000;
      },
    });
    harness.emitEvent("Runtime.consoleAPICalled", { text: "first" });
    const first = await throwingIdleStream.next();
    assert.equal(first.done, false);
    await assert.rejects(() => throwingIdleStream.next(), /dynamic idleMs failed/u);

    const expiredMaxStream = session.events<{ text: string }>("Runtime.consoleAPICalled", {
      idleMs: 5_000,
      maxMs: 10,
    });
    harness.emitEvent("Runtime.consoleAPICalled", { text: "before-deadline" });
    await new Promise(resolve => setTimeout(resolve, 25));
    const drained = await expiredMaxStream.next();
    assert.equal(drained.done, false);
    const done = await expiredMaxStream.next();
    assert.equal(done.done, true);
  });

  test("keeps app-global sessionId -1 sessions open across SessionList updates and flushes send() before close", async () => {
    const harness = createFakeCdpTransport({
      onMessage({ message }, reply) {
        if (message.method === "Memory.getAllMemoryUsage") {
          reply({ id: message.id, result: { totalBytes: 4096 } }, -1);
        }
      },
    });
    const connector = new Connector([harness.transport]);
    const setupController = new AbortController();

    {
      await using session = await connector.openCDPSession(harness.clientId, -1, {
        signal: setupController.signal,
      });
      // Dial-only connect signals must not kill an already established session.
      setupController.abort(new Error("setup deadline elapsed"));
      harness.emitSessionList([42]);
      const usage = await session.call<{ totalBytes: number }>("Memory.getAllMemoryUsage");
      assert.deepEqual(usage, { totalBytes: 4096 });
      session.send("Tracing.end");
    }

    assert.equal(harness.disposeCount, 1);
    assert.deepEqual(harness.recorded.map(entry => entry.message.method), [
      "Memory.getAllMemoryUsage",
      "Tracing.end",
    ]);
  });
});
