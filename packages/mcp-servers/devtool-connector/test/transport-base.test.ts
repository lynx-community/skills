// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ReadableStream, WritableStream } from "node:stream/web";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { ClientId, Connector } from "../src/index.ts";
import { connectWithPeertalk } from "../src/transport/base.ts";
import type { Connection, Transport, TransportConnectOptions } from "../src/transport/transport.ts";

test("Peertalk writes await the raw sink and preserve its failure", async () => {
  const started = deferred<void>();
  const finished = deferred<void>();
  const writeFailure = new Error("raw write failure");
  const cleanupFailure = new Error("cleanup failure");
  let disposeCount = 0;
  const raw = rawConnection({
    async write() {
      started.resolve();
      await finished.promise;
      throw writeFailure;
    },
  }, () => {
    disposeCount += 1;
    throw cleanupFailure;
  });
  const connection = await connectRaw(raw);
  const writer = connection.writable.getWriter();
  const write = writer.write(1);

  await started.promise;
  assert.equal(await isSettled(write), false);
  finished.resolve();
  await assert.rejects(write, error => error === writeFailure);
  await assert.rejects(connection[Symbol.asyncDispose](), error => error === cleanupFailure);
  writer.releaseLock();
  assert.equal(disposeCount, 1);
});

test("closing the Peertalk writer keeps raw open and disposal is exact once", async () => {
  let closeCount = 0;
  let disposeCount = 0;
  const connection = await connectRaw(rawConnection({ close: () => closeCount++ }, () => disposeCount++));
  const writer = connection.writable.getWriter();

  await writer.close();
  writer.releaseLock();
  await Promise.all([connection[Symbol.asyncDispose](), connection[Symbol.asyncDispose]()]);
  assert.deepEqual({ closeCount, disposeCount }, { closeCount: 0, disposeCount: 1 });
});

test("Connector aborts a pending Peertalk write before physical disposal", async () => {
  const started = deferred<void>();
  const finished = deferred<void>();
  const events: string[] = [];
  let disposeCount = 0;
  const raw = rawConnection({
    async write(_chunk, controller) {
      const signal = (controller as WritableStreamDefaultController & { readonly signal: AbortSignal }).signal;
      signal.addEventListener("abort", () => events.push("abort"), { once: true });
      started.resolve();
      await finished.promise;
    },
  }, () => {
    disposeCount += 1;
    events.push("dispose");
    assert.deepEqual(events, ["abort", "dispose"]);
    finished.resolve();
  });
  const input = new ReadableStream<string>({ start: controller => controller.enqueue("request") });
  const output = await new Connector([peertalkTransport(raw)]).sendStream<string, string>(
    ClientId.serialize("peertalk", "device", 8901),
    input,
  );
  await started.promise;

  const disposal = output[Symbol.asyncDispose]();
  await setImmediate();
  try {
    assert.deepEqual(events, ["abort", "dispose"]);
  } finally {
    finished.resolve();
  }
  await disposal;
  assert.equal(disposeCount, 1);
});

test("idle Peertalk writable.abort releases the writer without disposing the raw connection", async () => {
  let disposeCount = 0;
  const connection = await connectWithPeertalk(
    () => Promise.resolve(rawConnection({}, () => disposeCount++)),
    { deviceId: "device", port: 8901 },
    false,
  );
  await connection.writable.abort(new Error("idle abort"));
  assert.equal(disposeCount, 0);
  await connection[Symbol.asyncDispose]();
  assert.equal(disposeCount, 1);
});

test("connectWithPeertalk does not overwrite LatestDriverProcess when connectRaw fails", async (t) => {
  const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "lynx-takeover-test-"));
  const previousHome = process.env["HOME"];
  const previousUserProfile = process.env["USERPROFILE"];
  process.env["HOME"] = tempHome;
  process.env["USERPROFILE"] = tempHome;
  t.after(async () => {
    if (previousHome === undefined) delete process.env["HOME"];
    else process.env["HOME"] = previousHome;
    if (previousUserProfile === undefined) delete process.env["USERPROFILE"];
    else process.env["USERPROFILE"] = previousUserProfile;
    await fs.rm(tempHome, { recursive: true, force: true });
  });

  const latestDir = path.join(tempHome, ".DebugRouterConnector");
  const latestFile = path.join(latestDir, "LatestDriverProcess");
  await fs.mkdir(latestDir, { recursive: true });
  await fs.writeFile(latestFile, "999999", "utf-8");

  const connectFailure = new Error("connect ECONNREFUSED 127.0.0.1:8909");
  await assert.rejects(
    connectWithPeertalk(() => Promise.reject(connectFailure), { deviceId: "localhost", port: 8909 }, true),
    error => error === connectFailure,
  );
  assert.equal(await fs.readFile(latestFile, "utf-8"), "999999");

  const connection = await connectWithPeertalk(
    () => Promise.resolve(rawConnection({}, () => {})),
    { deviceId: "localhost", port: 8901 },
    true,
  );
  await connection[Symbol.asyncDispose]();
  assert.equal(await fs.readFile(latestFile, "utf-8"), `${process.pid}`);
});

function connectRaw(raw: Connection<Uint8Array, Uint8Array>) {
  return connectWithPeertalk(() => Promise.resolve(raw), { deviceId: "device", port: 8901 });
}

function peertalkTransport(raw: Connection): Transport {
  return {
    id: "peertalk",
    close: () => Promise.resolve(),
    listDevices: () => Promise.resolve([{ id: "device", os: "Android" }]),
    listAvailableApps: () => Promise.resolve([]),
    openApp: () => Promise.resolve(),
    connect<TInput, TOutput>(options: TransportConnectOptions): Promise<Connection<TOutput, TInput>> {
      return connectWithPeertalk<TInput, TOutput>(() => Promise.resolve(raw), options);
    },
  };
}

function rawConnection(
  sink: UnderlyingSink<Uint8Array>,
  dispose: () => void | Promise<void>,
): Connection<Uint8Array, Uint8Array> {
  return {
    readable: new ReadableStream(),
    writable: new WritableStream(sink),
    async [Symbol.asyncDispose]() {
      await dispose();
    },
  };
}

async function isSettled(promise: Promise<unknown>) {
  let settled = false;
  void promise.then(() => {
    settled = true;
  }, () => {
    settled = true;
  });
  await setImmediate();
  return settled;
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>(res => {
    resolve = res;
  });
  return { promise, resolve };
}

test("Connector serializes concurrent short messages on a single-socket direct transport", async () => {
  let activeSockets = 0;
  let maxConcurrentSockets = 0;
  const firstStarted = deferred<void>();
  const releaseFirst = deferred<void>();
  const transport: Transport = {
    id: "single-socket",
    close: () => Promise.resolve(),
    listDevices: () => Promise.resolve([{ id: "device", os: "Android" }]),
    listAvailableApps: () => Promise.resolve([]),
    openApp: () => Promise.resolve(),
    async connect<TInput, TOutput>(): Promise<Connection<TOutput, TInput>> {
      activeSockets += 1;
      maxConcurrentSockets = Math.max(maxConcurrentSockets, activeSockets);
      if (activeSockets > 1) {
        throw new Error("DebugRouter evicted concurrent socket on same port");
      }
      let outputController!: ReadableStreamDefaultController<TOutput>;
      const readable = new ReadableStream<TOutput>({
        start(controller) {
          outputController = controller;
        },
      });
      const writable = new WritableStream<TInput>({
        async write(chunk) {
          const msg = chunk as { data?: { data?: { message?: unknown } } };
          const rawCheck = msg.data?.data?.message;
          const parsedCheck = (typeof rawCheck === "string" ? JSON.parse(rawCheck) : rawCheck ?? {}) as {
            params?: { value?: number };
          };
          if (parsedCheck.params?.value === 1) {
            firstStarted.resolve();
            await releaseFirst.promise;
          } else {
            await setImmediate();
          }
          const rawMessage = msg.data?.data?.message;
          const parsed = (typeof rawMessage === "string" ? JSON.parse(rawMessage) : rawMessage ?? {}) as {
            id?: number;
            params?: { value?: number };
          };
          outputController.enqueue({
            event: "Customized",
            data: {
              type: "CDP",
              data: {
                client_id: 8901,
                session_id: 3,
                message: JSON.stringify({ id: parsed.id, result: { echoed: parsed.params?.value } }),
              },
            },
          } as TOutput);
        },
      });
      return {
        readable,
        writable,
        async [Symbol.asyncDispose]() {
          activeSockets -= 1;
          try {
            outputController.close();
          } catch {
            // Already closed.
          }
        },
      };
    },
  };

  const connector = new Connector([transport]);
  const clientId = ClientId.serialize("single-socket", "device", 8901);
  const abortedController = new AbortController();
  const first = connector.sendCDPMessage<{ echoed: number }, { value: number }>(clientId, 3, "Runtime.evaluate", {
    value: 1,
  });
  await firstStarted.promise;
  const abortedQueued = connector.sendCDPMessage<{ echoed: number }, { value: number }>(
    clientId,
    3,
    "Runtime.evaluate",
    { value: 2 },
    false,
    abortedController.signal,
  );
  const abortReason = new Error("caller canceled queued request");
  abortedController.abort(abortReason);
  await assert.rejects(abortedQueued, error => error === abortReason);

  // Enqueue a new request after the tail entry aborted while `first` is still holding the socket.
  const third = connector.sendCDPMessage<{ echoed: number }, { value: number }>(clientId, 3, "Runtime.evaluate", {
    value: 3,
  });
  await setImmediate();
  releaseFirst.resolve();

  assert.deepEqual(await Promise.all([first, third]), [{ echoed: 1 }, { echoed: 3 }]);
  assert.equal(maxConcurrentSockets, 1);
});
