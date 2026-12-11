// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import assert from "node:assert/strict";
import { ReadableStream, WritableStream } from "node:stream/web";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket, WebSocketServer } from "ws";
import { ClientId, Connector } from "../src/index.ts";
import { HDTTransport } from "../src/transport/hdt.ts";
import { wsStreams } from "../src/transport/ws-stream.ts";
import { raceWithTimeout } from "./raceWithTimeout.ts";

test("HDTTransport waits for RoomJoined before sending driver messages", async (t) => {
  const server = new WebSocketServer({ port: 0, path: "/mdevices/page/android" });
  t.after(() => {
    server.close();
  });

  const address = server.address();
  assert.equal(typeof address, "object");
  assert.ok(address);

  let customizedBeforeReady = false;
  let customizedAfterReady = false;
  let customizedDebugRouterId: unknown;
  let listClientsRequests = 0;
  let resolveCustomized: (() => void) | undefined;
  const customizedReceived = new Promise<void>((resolve) => {
    resolveCustomized = resolve;
  });

  server.on("connection", (socket) => {
    socket.send(JSON.stringify({ event: "Initialize", data: 123 }));

    let ready = false;
    socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString()) as { debugRouterId?: unknown; event?: string };

      if (message.event === "Register") {
        setTimeout(() => {
          ready = true;
          socket.send(JSON.stringify({ event: "RoomJoined", data: { room: "", id: 123 } }));
        }, 20);
        return;
      }

      if (message.event === "ListClients") {
        listClientsRequests += 1;
      }

      if (message.event === "Customized") {
        customizedDebugRouterId = message.debugRouterId;
        if (ready) {
          customizedAfterReady = true;
        } else {
          customizedBeforeReady = true;
        }
        socket.send(JSON.stringify({ event: "RouteRejected", data: { reason: "legacy-frame" } }));
        resolveCustomized?.();
      }
    });
  });

  const transport = new HDTTransport(`ws://127.0.0.1:${address.port}/mdevices/page/android`);
  await using conn = await transport.connect({
    deviceId: String(address.port),
    port: 2,
    signal: AbortSignal.timeout(1_000),
  });

  const writer = conn.writable.getWriter();
  try {
    await writer.write({
      event: "Customized",
      data: {
        type: "ListSession",
        data: {},
      },
    });
  } finally {
    writer.releaseLock();
  }

  const timeout = Symbol("timeout");
  const result = await raceWithTimeout(customizedReceived, 500, timeout);
  if (result === timeout) throw new Error("Timed out waiting for Customized message");

  assert.equal(customizedBeforeReady, false);
  assert.equal(customizedAfterReady, true);
  assert.equal(customizedDebugRouterId, undefined);
  assert.equal(listClientsRequests, 0);

  const reader = conn.readable.getReader();
  try {
    assert.deepEqual(await reader.read(), {
      done: false,
      value: { event: "RouteRejected", data: { reason: "legacy-frame" } },
    });
  } finally {
    reader.releaseLock();
  }
});

test("HDTTransport preserves an abnormal websocket close across disposal", async (t) => {
  const server = new WebSocketServer({ port: 0, path: "/mdevices/page/android" });
  t.after(() => {
    for (const socket of server.clients) socket.terminate();
    server.close();
  });

  const address = server.address();
  assert(address && typeof address !== "string");
  const reason = "RouteRejected: 路由不可用🚫";

  server.on("connection", (socket) => {
    socket.send(JSON.stringify({ event: "Initialize", data: 123 }));
    socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString()) as { event?: string };
      if (message.event === "Register") {
        socket.send(JSON.stringify({ event: "RoomJoined", data: { room: "", id: 123 } }));
      } else if (message.event === "Customized") {
        socket.close(1011, reason);
      }
    });
  });

  const transport = new HDTTransport(`ws://127.0.0.1:${address.port}/mdevices/page/android`);
  const conn = await transport.connect({
    deviceId: String(address.port),
    port: 2,
    signal: AbortSignal.timeout(1_000),
  });
  t.after(() => conn[Symbol.asyncDispose]().catch(() => {}));

  const reader = conn.readable.getReader();
  const writer = conn.writable.getWriter();
  let primaryError: unknown;
  try {
    await writer.write({
      event: "Customized",
      data: { type: "ListSession", data: {} },
    });
    primaryError = await reader.read().then(
      () => {
        throw new Error("Expected HDT readable to reject");
      },
      error => error,
    );
  } finally {
    writer.releaseLock();
    reader.releaseLock();
  }

  assert(primaryError instanceof Error);
  assert.match(primaryError.message, /1011/);
  assert.match(primaryError.message, /RouteRejected: 路由不可用🚫/);
  assert.equal((primaryError as Error & { code?: number }).code, 1011);
  assert.equal((primaryError as Error & { reason?: string }).reason, reason);
  await conn[Symbol.asyncDispose]();
});

test("Connector preserves the request timeout when an HDT socket closes without a response", async (t) => {
  const server = new WebSocketServer({ port: 0, path: "/mdevices/page/android" });
  t.after(() => {
    for (const socket of server.clients) socket.terminate();
    server.close();
  });

  const address = server.address();
  assert(address && typeof address !== "string");
  const cdpRequestReceived = deferred<void>();

  server.on("connection", (socket) => {
    socket.send(JSON.stringify({ event: "Initialize", data: 123 }));
    socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString()) as { event?: string; data?: { type?: string } };
      if (message.event === "Register") {
        socket.send(JSON.stringify({ event: "RoomJoined", data: { room: "", id: 123 } }));
        socket.send(JSON.stringify({
          event: "ClientList",
          data: [{ id: 4, info: { App: "TestApp", debugRouterId: "router-uuid" } }],
        }));
      } else if (message.event === "ListClients") {
        socket.send(JSON.stringify({
          event: "ClientList",
          data: [{ id: 4, info: { App: "TestApp", debugRouterId: "router-uuid" } }],
        }));
      } else if (message.event === "Customized") {
        if (message.data?.type === "CDP") cdpRequestReceived.resolve();
      }
    });
  });

  const connector = new Connector([
    new HDTTransport(`ws://127.0.0.1:${address.port}/mdevices/page/android`),
  ]);
  const clientId = ClientId.serialize("hdt", String(address.port), "router-uuid");

  const controller = new AbortController();
  const timeout = new DOMException("The operation timed out", "TimeoutError");
  t.mock.method(AbortSignal, "timeout", () => controller.signal);

  const request = connector.sendCDPMessage(clientId, 2, "Runtime.evaluate", { expression: "1 + 1" });
  try {
    const timedOut = Symbol("timed out waiting for CDP request");
    const sent = await raceWithTimeout(cdpRequestReceived.promise, 2_000, timedOut);
    if (sent === timedOut) throw new Error("Timed out waiting for the CDP request to reach the HDT service");

    await new Promise<void>(resolve => setImmediate(resolve));
    controller.abort(timeout);

    await assert.rejects(request, error => error === timeout);
  } finally {
    if (!controller.signal.aborted) controller.abort(new Error("Test cleanup"));
    await request.catch(() => {});
  }
});

test("HDTTransport exposes debugRouterId as the client target", async (t) => {
  const server = new WebSocketServer({ port: 0, path: "/mdevices/page/android" });
  t.after(() => {
    server.close();
  });

  const address = server.address();
  assert.equal(typeof address, "object");
  assert.ok(address);
  let listClientsRequests = 0;

  server.on("connection", (socket) => {
    socket.send(JSON.stringify({ event: "Initialize", data: 123 }));
    socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString()) as { event?: string };
      if (message.event === "Register") {
        socket.send(JSON.stringify({ event: "RoomJoined", data: { room: "", id: 123 } }));
        socket.send(JSON.stringify({ event: "ClientList", data: [] }));
      } else if (message.event === "ListClients") {
        listClientsRequests += 1;
        socket.send(JSON.stringify({
          event: "ClientList",
          data: [{
            id: 2,
            type: "runtime",
            info: {
              App: "TestApp",
              AppVersion: "1.0.0",
              debugRouterId: "router-uuid",
              debugRouterVersion: "1.0.0",
              deviceModel: "TestDevice",
              network: "USB",
              osVersion: "1",
              sdkVersion: "1.0.0",
            },
          }],
        }));
      }
    });
  });

  const transport = new HDTTransport(`ws://127.0.0.1:${address.port}/mdevices/page/android`);
  const clients = await transport.listClients();

  assert.equal(listClientsRequests, 1);
  assert.equal(clients[0]?.id, `hdt:${address.port}:router-uuid`);
});

test("HDTTransport lists clients when the fresh ClientList is delayed", async (t) => {
  const server = new WebSocketServer({ port: 0, path: "/mdevices/page/android" });
  t.after(() => {
    for (const socket of server.clients) socket.terminate();
    server.close();
  });

  const address = server.address();
  assert(address && typeof address !== "string");
  let connectionCount = 0;
  let listClientsRequests = 0;
  let responseTimer: ReturnType<typeof setTimeout> | undefined;
  t.after(() => clearTimeout(responseTimer));

  const target = {
    id: 4,
    info: { App: "TestApp", debugRouterId: "router-uuid" },
  };
  server.on("connection", socket => {
    connectionCount++;
    socket.send(JSON.stringify({ event: "Initialize", data: 123 }));
    socket.on("message", raw => {
      const message = JSON.parse(raw.toString()) as { event?: string };
      if (message.event === "Register") {
        socket.send(JSON.stringify({ event: "RoomJoined", data: { room: "", id: 123 } }));
        socket.send(JSON.stringify({ event: "ClientList", data: [] }));
      } else if (message.event === "ListClients") {
        listClientsRequests++;
        responseTimer = setTimeout(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ event: "ClientList", data: [target] }));
          }
        }, 600);
      }
    });
  });

  const transport = new HDTTransport(`ws://127.0.0.1:${address.port}/mdevices/page/android`);
  const clients = await transport.listClients();

  assert.equal(connectionCount, 1);
  assert.equal(listClientsRequests, 1);
  assert.deepEqual(clients.map(client => client.id), [`hdt:${address.port}:router-uuid`]);
});

test("HDTTransport isolates the selected sender and follows ClientList updates", async (t) => {
  const server = new WebSocketServer({ port: 0, path: "/mdevices/page/android" });
  t.after(() => {
    for (const socket of server.clients) socket.terminate();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  let selectedSender = 9;
  let otherSender = 10;
  const customizedTargets: Array<{ to?: unknown; clientId?: unknown }> = [];
  const clientList = () => ({
    event: "ClientList",
    data: [
      { id: selectedSender, info: { App: "Selected", debugRouterId: "selected-router" } },
      { id: otherSender, info: { App: "Other", debugRouterId: "other-router" } },
    ],
  });
  const replies = () => [
    { event: "Customized", data: { type: "SessionList", sender: otherSender, data: [{ session_id: 2 }] } },
    { event: "Customized", data: { type: "SessionList", sender: selectedSender, data: [{ session_id: 2 }] } },
    { event: "Customized", data: { type: "CDP", sender: otherSender, data: { session_id: 2, message: "other" } } },
    {
      event: "Customized",
      data: { type: "CDP", sender: String(selectedSender), data: { session_id: 2, message: "selected" } },
    },
    { event: "Customized", data: { type: "SessionList", sender: -1, data: [] } },
    { event: "Customized", data: { type: "SessionList", sender: 0xffffffff, data: [] } },
  ];
  const broadcast = (message: unknown) => {
    for (const socket of server.clients) socket.send(JSON.stringify(message));
  };
  server.on("connection", socket => {
    const send = (message: unknown) => socket.send(JSON.stringify(message));
    send({ event: "Initialize", data: 123 });
    socket.on("message", raw => {
      const message = JSON.parse(raw.toString()) as { event: string };
      if (message.event === "Register") {
        send({ event: "RoomJoined", data: { room: "", id: 123 } });
        send(clientList());
      } else if (message.event === "ListClients") send(clientList());
      else if (message.event === "Customized") {
        const customized = message as {
          to?: unknown;
          data?: { data?: { client_id?: unknown } };
        };
        customizedTargets.push({
          to: customized.to,
          clientId: customized.data?.data?.client_id,
        });
        for (const reply of replies()) send(reply);
      }
    });
  });
  const transport = new HDTTransport(`ws://127.0.0.1:${address.port}/mdevices/page/android`);
  for (const port of ["selected-router", 9]) {
    selectedSender = 9;
    otherSender = 10;
    await using connection = await transport.connect({
      deviceId: String(address.port),
      port,
      signal: AbortSignal.timeout(6_000),
    });
    const reader = connection.readable.getReader();
    const writer = connection.writable.getWriter();
    const readReplies = async (expected: unknown[]) => {
      await writer.write({ event: "Customized", data: { type: "ListSession", data: {} } });
      const received = [];
      for (let i = 0; i < expected.length; i++) {
        const result = await reader.read();
        assert.equal(result.done, false);
        received.push(result.value);
      }
      return received;
    };
    const scopedReplies = () =>
      replies().filter(reply =>
        String(reply.data.sender) === String(selectedSender) || reply.data.sender === -1
        || reply.data.sender === 0xffffffff
      );
    const normalizedReplies = () =>
      scopedReplies().map(reply =>
        String(reply.data.sender) === String(selectedSender)
          ? { ...reply, data: { ...reply.data, sender: port } }
          : reply
      );
    try {
      // Discovery messages remain visible on a numeric connection.
      if (typeof port === "number") {
        const discoveryChunk = await reader.read();
        assert.deepEqual(discoveryChunk.value, clientList());
      }
      const expected = typeof port === "string" ? normalizedReplies() : scopedReplies();
      assert.deepEqual(await readReplies(expected), expected);
      if (typeof port === "number") continue;

      // HDT can reuse the old numeric ID for another App while this socket stays open.
      selectedSender = 11;
      otherSender = 9;
      broadcast(clientList());
      const reboundChunk = await reader.read();
      assert.deepEqual(reboundChunk.value, clientList());
      assert.deepEqual(await readReplies(normalizedReplies()), normalizedReplies());
      assert.deepEqual(customizedTargets.at(-1), { to: 11, clientId: 11 });

      for (const data of [[], [{ id: "invalid", info: { debugRouterId: "selected-router" } }]]) {
        broadcast({ event: "ClientList", data });
        const clientListChunk = await reader.read();
        assert.deepEqual(clientListChunk.value, { event: "ClientList", data });
        const legacyReplies = replies().filter(reply => reply.data.sender === -1 || reply.data.sender === 0xffffffff);
        assert.deepEqual(
          await readReplies(legacyReplies),
          legacyReplies,
          "an absent or invalid mapping must not admit routed replies",
        );
      }
    } finally {
      reader.releaseLock();
      writer.releaseLock();
    }
  }
});

test("HDTTransport resolves a stable target and closes failed target resolution", async (t) => {
  const server = new WebSocketServer({ port: 0, path: "/mdevices/page/android" });
  t.after(() => {
    server.close();
  });

  const address = server.address();
  assert.equal(typeof address, "object");
  assert.ok(address);

  let resolveCustomized: ((message: Record<string, unknown>) => void) | undefined;
  const customizedReceived = new Promise<Record<string, unknown>>((resolve) => {
    resolveCustomized = resolve;
  });
  let connectionCount = 0;
  let listClientsRequests = 0;
  let streamCount = 0;
  const failedConnectionClosed = deferred<void>();
  const failedConnectionCloseStarted = deferred<void>();
  const originalCreate = wsStreams.create;
  t.after(() => {
    wsStreams.create = originalCreate;
  });
  wsStreams.create = (url) => {
    const stream = originalCreate(url);
    if (++streamCount === 1) return stream;
    return {
      opened: stream.opened,
      closed: failedConnectionClosed.promise,
      close() {
        stream.close();
        failedConnectionCloseStarted.resolve();
      },
    } as never;
  };

  server.on("connection", (socket) => {
    const routes = ++connectionCount === 1 ? [4] : [];
    socket.send(JSON.stringify({ event: "Initialize", data: 123 }));
    socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString()) as Record<string, unknown>;
      if (message["event"] === "Register") {
        socket.send(JSON.stringify({ event: "RoomJoined", data: { room: "", id: 123 } }));
        socket.send(JSON.stringify({ event: "ClientList", data: [] }));
        return;
      }

      if (message["event"] === "ListClients") {
        listClientsRequests += 1;
        socket.send(JSON.stringify({
          event: "ClientList",
          data: routes.map(id => ({
            id,
            type: "runtime",
            info: {
              App: "TestApp",
              AppVersion: "1.0.0",
              debugRouterId: "router-uuid",
              debugRouterVersion: "1.0.0",
              deviceModel: "TestDevice",
              network: "USB",
              osVersion: "1",
              sdkVersion: "1.0.0",
            },
          })),
        }));
        return;
      }

      if (message["event"] === "Customized") {
        resolveCustomized?.(message);
      }
    });
  });

  const transport = new HDTTransport(`ws://127.0.0.1:${address.port}/mdevices/page/android`);
  await using conn = await transport.connect({
    deviceId: String(address.port),
    port: "router-uuid",
    signal: AbortSignal.timeout(1_000),
  });

  const writer = conn.writable.getWriter();
  try {
    await writer.write({
      event: "Customized",
      data: {
        type: "ListSession",
        data: {},
      },
    });
  } finally {
    writer.releaseLock();
  }

  const timeout = Symbol("timeout");
  const message = await raceWithTimeout(customizedReceived, 500, timeout);
  if (message === timeout) throw new Error("Timed out waiting for Customized message");

  assert.equal(message["to"], 4);
  assert.equal(message["debugRouterId"], "router-uuid");
  assert.deepStrictEqual(message["data"], {
    type: "ListSession",
    data: { client_id: 4 },
    sender: 123,
  });
  assert.equal(listClientsRequests, 1);

  const failedConnection = transport.connect({
    deviceId: String(address.port),
    port: "router-uuid",
    signal: AbortSignal.timeout(1_000),
  });
  await failedConnectionCloseStarted.promise;

  let settled = false;
  void failedConnection.then(() => {
    settled = true;
  }, () => {
    settled = true;
  });
  await Promise.resolve();
  assert.equal(settled, false);

  const cleanupError = new Error("controlled cleanup failure");
  failedConnectionClosed.reject(cleanupError);
  await assert.rejects(failedConnection, error => {
    assert.notEqual(error, cleanupError);
    assert.match(String(error), /HDT client with debugRouterId router-uuid was not found/);
    return true;
  });
  assert.equal(listClientsRequests, 2);
});

test("HDTTransport writable waits for the websocket write to finish", async (t) => {
  const originalCreate = wsStreams.create;
  t.after(() => {
    wsStreams.create = originalCreate;
  });

  const websocketWrite = deferred<void>();
  const customizedWriteStarted = deferred<void>();
  const websocketClosed = deferred<void>();
  let hdtWriteFinished = false;
  let enqueueReadable: ((chunk: string) => void) | undefined;

  const readable = new ReadableStream<string>({
    start(controller) {
      enqueueReadable = chunk => controller.enqueue(chunk);
      controller.enqueue(JSON.stringify({ event: "Initialize", data: 123 }));
    },
  });

  const writable = new WritableStream<string>({
    write(chunk) {
      const message = JSON.parse(chunk) as { event?: string };
      if (message.event === "Register") {
        queueMicrotask(() => {
          enqueueReadable?.(JSON.stringify({ event: "RoomJoined", data: { room: "", id: 123 } }));
        });
        return Promise.resolve();
      }

      if (message.event === "Customized") {
        customizedWriteStarted.resolve();
        return websocketWrite.promise;
      }

      return Promise.resolve();
    },
  });

  wsStreams.create = () =>
    ({
      opened: Promise.resolve({ readable, writable }),
      closed: websocketClosed.promise,
      close() {
        websocketWrite.resolve();
        websocketClosed.resolve();
      },
    }) as never;

  const transport = new HDTTransport("ws://127.0.0.1:19783/mdevices/page/android");
  await using conn = await transport.connect({
    deviceId: "19783",
    port: 2,
    signal: AbortSignal.timeout(1_000),
  });

  const writer = conn.writable.getWriter();
  try {
    const writePromise = writer.write({
      event: "Customized",
      data: {
        type: "OpenCard",
        data: {},
      },
    }).then(() => {
      hdtWriteFinished = true;
    });

    await customizedWriteStarted.promise;
    await sleep(20);

    assert.equal(hdtWriteFinished, false);

    websocketWrite.resolve();
    await writePromise;

    assert.equal(hdtWriteFinished, true);
  } finally {
    writer.releaseLock();
  }
});

test("HDTTransport surfaces a rejected stable route as a readable error", async (t) => {
  const originalCreate = wsStreams.create;
  t.after(() => {
    wsStreams.create = originalCreate;
  });

  const websocketClosed = deferred<void>();
  let enqueueReadable: ((chunk: string) => void) | undefined;
  const readable = new ReadableStream<string>({
    start(controller) {
      enqueueReadable = chunk => controller.enqueue(chunk);
      controller.enqueue(JSON.stringify({ event: "Initialize", data: 123 }));
    },
  });
  const writable = new WritableStream<string>({
    write(chunk) {
      const message = JSON.parse(chunk) as { event?: string };
      if (message.event === "Register") {
        queueMicrotask(() => {
          enqueueReadable?.(JSON.stringify({ event: "RoomJoined", data: { room: "", id: 123 } }));
          enqueueReadable?.(JSON.stringify({ event: "ClientList", data: [] }));
        });
      } else if (message.event === "ListClients") {
        queueMicrotask(() => {
          enqueueReadable?.(JSON.stringify({
            event: "ClientList",
            data: [{ id: 4, info: { debugRouterId: "router-uuid" } }],
          }));
        });
      } else if (message.event === "Customized") {
        queueMicrotask(() => {
          enqueueReadable?.(JSON.stringify({
            event: "RouteRejected",
            data: {
              debugRouterId: "router-uuid",
              reason: "not_found",
              target: 4,
            },
          }));
        });
      }
    },
  });

  wsStreams.create = () =>
    ({
      opened: Promise.resolve({ readable, writable }),
      closed: websocketClosed.promise,
      close() {
        websocketClosed.resolve();
      },
    }) as never;

  const transport = new HDTTransport("ws://127.0.0.1:19783/mdevices/page/android");
  await using conn = await transport.connect({
    deviceId: "19783",
    port: "router-uuid",
    signal: AbortSignal.timeout(1_000),
  });
  const reader = conn.readable.getReader();
  const writer = conn.writable.getWriter();
  try {
    await writer.write({ event: "Customized", data: { type: "ListSession", data: {} } });
    await assert.rejects(
      () => reader.read(),
      /HDT route router-uuid \(numeric fallback 4\) was rejected: not_found/,
    );
  } finally {
    writer.releaseLock();
    reader.releaseLock();
  }
});

test("HDTTransport listClients rejects when the server never sends ClientList", async (t) => {
  const originalCreate = wsStreams.create;
  t.after(() => {
    wsStreams.create = originalCreate;
  });

  const websocketClosed = deferred<void>();
  let wasClosed = false;
  let enqueueReadable: ((chunk: string) => void) | undefined;

  const readable = new ReadableStream<string>({
    start(controller) {
      enqueueReadable = chunk => controller.enqueue(chunk);
      controller.enqueue(JSON.stringify({ event: "Initialize", data: 123 }));
    },
  });

  const writable = new WritableStream<string>({
    write(chunk) {
      const message = JSON.parse(chunk) as { event?: string };
      if (message.event === "Register") {
        queueMicrotask(() => {
          enqueueReadable?.(JSON.stringify({ event: "RoomJoined", data: { room: "", id: 123 } }));
        });
      }
      return Promise.resolve();
    },
  });

  wsStreams.create = () =>
    ({
      opened: Promise.resolve({ readable, writable }),
      closed: websocketClosed.promise,
      close() {
        wasClosed = true;
        websocketClosed.resolve();
      },
    }) as never;

  const transport = new HDTTransport("ws://127.0.0.1:19783/mdevices/page/android");

  await assert.rejects(
    () => transport.listClients(),
    /Timed out waiting for ClientList from HDT transport/,
  );
  assert.equal(wasClosed, true);
});

test("HDTTransport rejects immediately when ClientList contains an invalid numeric target", async (t) => {
  const originalCreate = wsStreams.create;
  t.after(() => {
    wsStreams.create = originalCreate;
  });

  const websocketClosed = deferred<void>();
  let enqueueReadable: ((chunk: string) => void) | undefined;
  const readable = new ReadableStream<string>({
    start(controller) {
      enqueueReadable = chunk => controller.enqueue(chunk);
      controller.enqueue(JSON.stringify({ event: "Initialize", data: 123 }));
    },
  });
  const writable = new WritableStream<string>({
    write(chunk) {
      const message = JSON.parse(chunk) as { event?: string };
      if (message.event === "Register") {
        queueMicrotask(() => {
          enqueueReadable?.(JSON.stringify({ event: "RoomJoined", data: { room: "", id: 123 } }));
          enqueueReadable?.(JSON.stringify({ event: "ClientList", data: [] }));
        });
      } else if (message.event === "ListClients") {
        queueMicrotask(() => {
          enqueueReadable?.(JSON.stringify({
            event: "ClientList",
            data: [{ id: "invalid", info: { debugRouterId: "router-uuid" } }],
          }));
        });
      }
      return Promise.resolve();
    },
  });

  wsStreams.create = () =>
    ({
      opened: Promise.resolve({ readable, writable }),
      closed: websocketClosed.promise,
      close() {
        websocketClosed.resolve();
      },
    }) as never;

  const transport = new HDTTransport("ws://127.0.0.1:19783/mdevices/page/android");
  const startedAt = Date.now();
  await assert.rejects(
    () =>
      transport.connect({
        deviceId: "19783",
        port: "router-uuid",
        signal: AbortSignal.timeout(5_000),
      }),
    /HDT client router-uuid has an invalid numeric target: invalid/,
  );
  assert.ok(Date.now() - startedAt < 500);
});

test("HDTTransport delivers large CDP event bursts without stalling before reader attaches", async (t) => {
  const server = new WebSocketServer({ port: 0, path: "/mdevices/page/android" });
  t.after(() => {
    for (const socket of server.clients) socket.terminate();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  const chunkCount = 120;
  server.on("connection", (socket) => {
    socket.send(JSON.stringify({ event: "Initialize", data: 123 }));
    socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString()) as {
        event?: string;
        data?: { type?: string; data?: { message?: { id?: number } } };
      };
      if (message.event === "Register") {
        socket.send(JSON.stringify({ event: "RoomJoined", data: { room: "", id: 123 } }));
        socket.send(JSON.stringify({
          event: "ClientList",
          data: [{ id: 2, info: { App: "Aweme", debugRouterId: "router-uuid" } }],
        }));
      } else if (message.event === "ListClients") {
        socket.send(JSON.stringify({
          event: "ClientList",
          data: [{ id: 2, info: { App: "Aweme", debugRouterId: "router-uuid" } }],
        }));
      } else if (message.event === "Customized" && message.data?.type === "CDP") {
        for (let i = 0; i < chunkCount; i++) {
          socket.send(JSON.stringify({
            event: "Customized",
            data: {
              type: "CDP",
              sender: 2,
              data: {
                session_id: 3,
                message: JSON.stringify({
                  method: "HeapProfiler.addHeapSnapshotChunk",
                  params: { chunk: `chunk-${i}` },
                  sessionId: "Main",
                }),
              },
            },
          }));
        }
        socket.send(JSON.stringify({
          event: "Customized",
          data: {
            type: "CDP",
            sender: 2,
            data: {
              session_id: 3,
              message: JSON.stringify({ id: message.data.data?.message?.id ?? 1, result: {} }),
            },
          },
        }));
      }
    });
  });

  const transport = new HDTTransport(`ws://127.0.0.1:${address.port}/mdevices/page/android`);
  t.after(() => transport.close());
  const connector = new Connector([transport]);
  const clientId = ClientId.serialize(transport.id, String(address.port), "router-uuid");

  const stream = await connector.sendCDPStream(
    clientId,
    3,
    ReadableStream.from([{ method: "HeapProfiler.takeHeapSnapshot", params: { reportProgress: true } }]),
  );
  await sleep(30);

  let receivedChunks = 0;
  let sawResult = false;
  await using disposableStream = stream;
  for await (const raw of disposableStream) {
    const msg = raw as { method?: string; id?: number };
    if (msg.method === "HeapProfiler.addHeapSnapshotChunk") receivedChunks += 1;
    if (typeof msg.id === "number") {
      sawResult = true;
      break;
    }
  }

  assert.equal(receivedChunks, chunkCount);
  assert.equal(sawResult, true);
});

test("HDTTransport recovers connect and write routing across a 3.1s USB reconnect gap", async (t) => {
  const server = new WebSocketServer({ port: 0, path: "/mdevices/page/android" });
  t.after(() => {
    for (const socket of server.clients) socket.terminate();
    server.close();
  });

  const address = server.address();
  assert(address && typeof address !== "string");

  let activeNumericId: number | undefined;
  const routedTargets: number[] = [];
  const broadcast = (message: unknown) => {
    for (const socket of server.clients) {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    }
  };

  server.on("connection", (socket) => {
    socket.send(JSON.stringify({ event: "Initialize", data: 123 }));
    socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString()) as { event?: string; to?: number };
      if (message.event === "Register") {
        socket.send(JSON.stringify({ event: "RoomJoined", data: { room: "", id: 123 } }));
      } else if (message.event === "ListClients") {
        socket.send(JSON.stringify({
          event: "ClientList",
          data: activeNumericId === undefined
            ? []
            : [{ id: activeNumericId, info: { App: "TestApp", debugRouterId: "router-uuid" } }],
        }));
      } else if (message.event === "Customized") {
        routedTargets.push(message.to ?? -1);
        socket.send(JSON.stringify({
          event: "Customized",
          data: { type: "SessionList", sender: activeNumericId ?? -1, data: [{ session_id: 1 }] },
        }));
      }
    });
  });

  const transport = new HDTTransport(`ws://127.0.0.1:${address.port}/mdevices/page/android`);
  t.after(() => transport.close());

  const reconnectTimer1 = setTimeout(() => {
    activeNumericId = 7;
    broadcast({
      event: "ClientList",
      data: [{ id: 7, info: { App: "TestApp", debugRouterId: "router-uuid" } }],
    });
  }, 3_100);
  t.after(() => clearTimeout(reconnectTimer1));

  await using conn = await transport.connect({
    deviceId: String(address.port),
    port: "router-uuid",
    signal: AbortSignal.timeout(10_000),
  });

  const reader = conn.readable.getReader();
  const writer = conn.writable.getWriter();
  try {
    activeNumericId = undefined;
    broadcast({ event: "ClientList", data: [] });
    const emptyListChunk = await reader.read();
    assert.deepEqual(emptyListChunk.value, { event: "ClientList", data: [] });

    const reconnectTimer2 = setTimeout(() => {
      activeNumericId = 12;
      broadcast({
        event: "ClientList",
        data: [{ id: 12, info: { App: "TestApp", debugRouterId: "router-uuid" } }],
      });
    }, 3_100);
    t.after(() => clearTimeout(reconnectTimer2));

    await writer.write({ event: "Customized", data: { type: "ListSession", data: {} } });
    const reconnectedListChunk = await reader.read();
    assert.deepEqual(reconnectedListChunk.value, {
      event: "ClientList",
      data: [{ id: 12, info: { App: "TestApp", debugRouterId: "router-uuid" } }],
    });
    const sessionListChunk = await reader.read();
    assert.deepEqual(sessionListChunk.value, {
      event: "Customized",
      data: { type: "SessionList", sender: "router-uuid", data: [{ session_id: 1 }] },
    });
    assert.deepEqual(routedTargets, [12]);
  } finally {
    reader.releaseLock();
    writer.releaseLock();
  }
});

test("HDTTransport probes multiple ports under a single hdt transport id and routes connect by port deviceId", async (t) => {
  const closedServer = new WebSocketServer({ port: 0, path: "/mdevices/page/android" });
  const closedAddr = closedServer.address();
  assert(closedAddr && typeof closedAddr !== "string");
  const unusedPort = closedAddr.port;
  await new Promise<void>(resolve => closedServer.close(() => resolve()));

  const activeServer = new WebSocketServer({ port: 0, path: "/mdevices/page/android" });
  t.after(() => {
    for (const socket of activeServer.clients) socket.terminate();
    activeServer.close();
  });
  const activeAddr = activeServer.address();
  assert(activeAddr && typeof activeAddr !== "string");

  activeServer.on("connection", (socket) => {
    socket.send(JSON.stringify({ event: "Initialize", data: 123 }));
    socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString()) as { event?: string; data?: { id?: number } };
      if (message.event === "Register") {
        socket.send(JSON.stringify({ event: "RoomJoined", data: { room: "", id: 123 } }));
        socket.send(JSON.stringify({ event: "ClientList", data: [] }));
      } else if (message.event === "ListClients") {
        socket.send(JSON.stringify({
          event: "ClientList",
          data: [{ id: 8, info: { App: "MultiPortApp", debugRouterId: "router-multi" } }],
        }));
      } else if (message.event === "Customized") {
        socket.send(JSON.stringify({
          event: "Customized",
          data: {
            type: "SessionList",
            id: message.data?.id,
            sender: 8,
            data: [{ session_id: 99, type: "lynx", url: "https://example.test/multi" }],
          },
        }));
      }
    });
  });

  const transport = new HDTTransport([unusedPort, activeAddr.port]);
  t.after(() => transport.close());
  assert.equal(transport.id, "hdt");

  const connector = new Connector([transport]);
  const clients = await connector.listClients();
  assert.deepEqual(clients.map(c => c.id), [`hdt:${activeAddr.port}:router-multi`]);
  assert.deepEqual(clients.transports, ["hdt"]);

  const clientId = clients[0]!.id;
  const sessions = await connector.sendListSessionMessage(clientId);
  assert.deepEqual(sessions, [{ session_id: 99, type: "lynx", url: "https://example.test/multi" }]);
});

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}
