// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import * as jpeg from "jpeg-js";
import assert from "node:assert/strict";
import { ReadableStream, WritableStream } from "node:stream/web";
import { describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { CommandData } from "../src/command/contract.ts";
import { ActionCore } from "../src/command/core.ts";
import { NO_CLIENTS_FOUND_MESSAGE } from "../src/command/list-clients.ts";
import { buildRefs, type DomNode, enrichSnapshot } from "../src/command/snapshot.ts";
import { DevtoolDaemon } from "../src/daemon/server.ts";
import { Connector } from "../src/index.ts";
import { withTransports } from "../src/transport/transport.ts";

interface CdpCall {
  method: string;
  params: unknown;
}

function quad(x: number, y: number, width: number, height: number): number[] {
  return [x, y, x + width, y, x + width, y + height, x, y + height];
}

function page(
  options: { text?: string; disabled?: boolean; extra?: boolean; buttonNodeId?: number } = {},
): DomNode {
  const buttonNodeId = options.buttonNodeId ?? 4;
  const children: DomNode[] = [
    {
      nodeId: 2,
      localName: "input",
      attributes: ["placeholder", "Name"],
      box_model: { content: quad(10, 20, 100, 30) },
    },
    {
      nodeId: 3,
      localName: "scroll-view",
      box_model: { content: quad(0, 100, 200, 180) },
    },
    {
      nodeId: buttonNodeId,
      localName: "view",
      attributes: options.disabled ? ["bindtap", "tap", "disabled", "true"] : ["bindtap", "tap"],
      box_model: { content: quad(10, 300, 100, 40) },
      children: [{ nodeId: buttonNodeId + 1, nodeType: 3, nodeValue: options.text ?? "Button" }],
    },
  ];
  if (options.extra) {
    children.push({
      nodeId: 6,
      localName: "text",
      box_model: { content: quad(10, 350, 100, 30) },
      children: [{ nodeId: 7, nodeType: 3, nodeValue: "After" }],
    });
  }
  return {
    nodeId: 1,
    localName: "page",
    box_model: { content: quad(0, 0, 300, 500) },
    children,
  };
}

function fakeConnector(options: {
  roots?: DomNode[];
  calls?: CdpCall[];
  timeline?: string[];
  hitNodeId?: number;
  hitNode?: { nodeId?: number; backendNodeId?: number };
  beforeHitTest?: () => Promise<void>;
  clients?: Array<{ id: string; info: Record<string, unknown> }>;
  sessions?: Array<{ session_id: number; type: string; url: string }>;
  innerTextError?: Error;
  uiValues?: Record<number, string>;
  systemInfo?: { platform?: string; modelName?: string };
} = {}): Connector {
  const calls = options.calls ?? [];
  const roots = [...(options.roots ?? [page()])];
  let latestRoot = roots.at(-1) ?? page();
  return {
    async listClients() {
      return options.clients ?? [];
    },
    async sendListSessionMessage() {
      return options.sessions ?? [];
    },
    async sendCDPMessage(_clientId: string, _sessionId: number, method: string, params?: unknown) {
      calls.push({ method, params });
      options.timeline?.push(method);
      if (method === "DOM.getDocumentWithBoxModel") {
        latestRoot = roots.shift() ?? latestRoot;
        return { root: latestRoot, compress: false };
      }
      if (method === "DOM.getNodeForLocation") {
        await options.beforeHitTest?.();
        if (options.hitNode) return options.hitNode;
        if (options.hitNodeId !== undefined) return { nodeId: options.hitNodeId };
        const point = params as { x: number; y: number };
        if (point.y <= 50) return { nodeId: 2 };
        if (point.y <= 280) return { nodeId: 3 };
        return { nodeId: 4 };
      }
      if (method === "DOM.innerText") {
        if (options.innerTextError) throw options.innerTextError;
        return { rawTextValues: [{ text: "Live value" }] };
      }
      if (method === "UITree.getUIInfoForNode") {
        const nodeId = (params as { UINodeId: number }).UINodeId;
        const value = options.uiValues?.[nodeId];
        return value === undefined ? {} : { view: { readonlyProps: { mText: value } } };
      }
      if (method === "SystemInfo.getInfo") {
        return options.systemInfo ?? {};
      }
      if (method === "Runtime.evaluate") {
        return { result: { type: "boolean", value: true } };
      }
      if (method === "CSS.getComputedStyleForNode") {
        return { computedStyle: [{ name: "color", value: "#fff" }, { name: "width", value: "100px" }] };
      }
      if (method === "DOM.getOriginalNodeSourceInfo") {
        return { nodeId: (params as { nodeId: number }).nodeId, tag: "view" };
      }
      return {};
    },
  } as unknown as Connector;
}

function whiteJpeg(width: number, height: number): Buffer {
  return jpeg.encode({ width, height, data: Buffer.alloc(width * height * 4, 255) }, 95).data;
}

function screenshotConnector(
  base: Connector,
  jpegBase64: string,
  inputMessages: unknown[],
  timeline?: string[],
  metadata?: { deviceWidth: number; deviceHeight: number },
): Connector {
  return Object.assign(base, {
    async openCDPSession() {
      let frameListener: ((params: unknown, event: unknown) => void) | undefined;
      return {
        closed: new Promise<void>(() => {}),
        on(method: string, listener: (params: unknown, event: unknown) => void) {
          if (method === "Page.screencastFrame") frameListener = listener;
          return () => {};
        },
        onAny() {
          return () => {};
        },
        async waitForEvent() {
          return undefined as never;
        },
        events() {
          let resolveNext!: (value: IteratorResult<{ method: string; params?: unknown }>) => void;
          const queue: Array<{ method: string; params?: unknown }> = [];
          frameListener = params => {
            const event = { method: "Page.screencastFrame", params };
            if (resolveNext) {
              const r = resolveNext;
              resolveNext = undefined!;
              r({ value: event, done: false });
            } else {
              queue.push(event);
            }
          };
          const iter: AsyncIterableIterator<{ method: string; params?: unknown }> = {
            [Symbol.asyncIterator]() {
              return iter;
            },
            next() {
              if (queue.length > 0) return Promise.resolve({ value: queue.shift()!, done: false });
              return new Promise(resolve => {
                resolveNext = resolve;
              });
            },
            return() {
              return Promise.resolve({ value: undefined, done: true });
            },
          };
          return iter as never;
        },
        send(method: string, params?: unknown) {
          inputMessages.push({ method, params });
          timeline?.push(method);
          if (method === "Page.startScreencast") {
            queueMicrotask(() => {
              const payload = { data: jpegBase64, ...(metadata ? { metadata } : {}) };
              frameListener?.(payload, { method: "Page.screencastFrame", params: payload });
            });
          }
        },
        async call(method: string, params?: unknown) {
          inputMessages.push({ method, params });
          timeline?.push(method);
          return {} as never;
        },
        async close() {},
        async [Symbol.asyncDispose]() {},
      };
    },
  }) as Connector;
}

describe("ActionCore", () => {
  test("registers every migrated command surface", () => {
    const core = new ActionCore();
    assert.deepEqual(core.actions(), [
      "clear",
      "fill",
      "get-source-info",
      "get-style",
      "get-text",
      "list-clients",
      "list-sessions",
      "long-press",
      "open",
      "reactlynx-component",
      "reactlynx-find",
      "reactlynx-link",
      "reactlynx-tree",
      "reactlynx-update-context",
      "reactlynx-update-prop",
      "reactlynx-update-state",
      "screenshot",
      "scroll",
      "snapshot",
      "tap",
      "wait",
    ]);
    assert.deepEqual(core.streamActions(), ["wait", "wait-for-client"]);
  });

  test("list-clients runs discovery exactly once without resolving a session target", async () => {
    const client = { id: "device:8901", info: { App: "Example" } };
    let listCalls = 0;
    const connector = {
      async listClients() {
        listCalls += 1;
        return [client];
      },
      async sendListSessionMessage() {
        assert.fail("list-clients must not resolve a session");
      },
    } as unknown as Connector;

    const result = await new ActionCore().execute("list-clients", {}, { connector });

    assert.deepEqual(result, { ok: true, action: "list-clients", data: { clients: [client] } });
    assert.equal(listCalls, 1);
  });

  test("list-clients owns the legacy empty-discovery failure in ActionCore", async () => {
    const connector = {
      async listClients() {
        return [];
      },
    } as unknown as Connector;

    const result = await new ActionCore().execute("list-clients", {}, { connector });

    assert.equal(result.ok, false);
    if (result.ok) assert.fail("expected empty discovery to fail");
    assert.equal(result.error.reason, "no-clients");
    assert.equal(result.error.message, NO_CLIENTS_FOUND_MESSAGE);
  });

  test("list-clients includes the responding discovery path when no clients are found", async () => {
    const connector = {
      async listClients() {
        return withTransports([], ["daemon", "aiden", "android"]);
      },
    } as unknown as Connector;

    const result = await new ActionCore().execute("list-clients", {}, { connector });
    assert.equal(result.ok, false);
    if (result.ok) assert.fail("expected empty discovery to fail");
    assert.match(result.error.message, /Discovery path: daemon, aiden, android/u);
    assert.doesNotMatch(result.error.message, /skipped|close HDT/u);
  });

  test("list-sessions auto-resolves the first client and preserves an empty session snapshot", async () => {
    let clientCalls = 0;
    let sessionCalls = 0;
    const connector = {
      async listClients() {
        clientCalls += 1;
        return [
          { id: "device:8901", info: { App: "Example" } },
          { id: "device:8902", info: { App: "AnotherExample" } },
        ];
      },
      async sendListSessionMessage(clientId: string) {
        sessionCalls += 1;
        assert.equal(clientId, "device:8901");
        return [];
      },
    } as unknown as Connector;

    const result = await new ActionCore().execute("list-sessions", {}, { connector });

    assert.deepEqual(result, {
      ok: true,
      action: "list-sessions",
      data: { clientId: "device:8901", sessions: [] },
    });
    assert.equal(clientCalls, 1);
    assert.equal(sessionCalls, 1);
  });

  test("list-sessions uses an explicit client without rediscovering clients", async () => {
    const sessions = [{ session_id: 7, type: "lynx" as const, url: "https://example.test/main.lynx.bundle" }];
    let sessionCalls = 0;
    const connector = {
      async listClients() {
        assert.fail("an explicit list-sessions client must bypass client discovery");
      },
      async sendListSessionMessage(clientId: string) {
        sessionCalls += 1;
        assert.equal(clientId, "device:8902");
        return sessions;
      },
    } as unknown as Connector;

    const result = await new ActionCore().execute(
      "list-sessions",
      { clientId: "device:8902" },
      { connector },
    );

    assert.deepEqual(result, {
      ok: true,
      action: "list-sessions",
      data: { clientId: "device:8902", sessions },
    });
    assert.equal(sessionCalls, 1);
  });

  test("open auto-resolves the first client and returns the raw SessionList response", async () => {
    const response = {
      event: "Customized" as const,
      data: {
        type: "SessionList" as const,
        data: [{ session_id: 7, type: "lynx" as const, url: "lynx://example/page" }],
      },
    };
    const calls: Array<{ clientId: string; url: string }> = [];
    const connector = {
      async listClients() {
        return [
          { id: "device:8901", info: { App: "Example" } },
          { id: "device:8902", info: { App: "AnotherExample" } },
        ];
      },
      async openPage(clientId: string, url: string) {
        calls.push({ clientId, url });
        return response;
      },
    } as unknown as Connector;

    const result = await new ActionCore().execute(
      "open",
      { url: "lynx://example/page" },
      { connector },
    );

    assert.deepEqual(result, {
      ok: true,
      action: "open",
      data: { clientId: "device:8901", response },
    });
    assert.deepEqual(calls, [{ clientId: "device:8901", url: "lynx://example/page" }]);
  });

  test("open uses an explicit client without discovery and forwards cancellation", async () => {
    const timeline: string[] = [];
    const response = {
      event: "Customized" as const,
      data: {
        type: "SessionList" as const,
        data: [{
          session_id: 9,
          type: "lynx" as const,
          url: "lynx://example/page",
        }],
      },
    };
    const controller = new AbortController();
    const connector = {
      async listClients() {
        assert.fail("an explicit client must bypass discovery");
      },
      async openPage(clientId: string, url: string, signal?: AbortSignal) {
        timeline.push("open");
        assert.deepEqual({ clientId, url }, { clientId: "device:8902", url: "lynx://example/page" });
        assert.strictEqual(signal, controller.signal);
        return response;
      },
    } as unknown as Connector;

    const result = await new ActionCore().execute(
      "open",
      { clientId: "device:8902", url: "lynx://example/page" },
      { connector },
      controller.signal,
    );

    assert.equal(result.ok, true, result.error?.message);
    assert.deepEqual(timeline, ["open"]);
  });

  test("open rejects an empty URL before touching the client", async () => {
    const connector = {
      async openPage() {
        assert.fail("invalid open params must not open a page");
      },
    } as unknown as Connector;

    const result = await new ActionCore().execute(
      "open",
      { clientId: "device:8901", url: "  " },
      { connector },
    );

    assert.equal(result.ok, false);
    if (result.ok) assert.fail("expected invalid URL to fail");
    assert.equal(result.error.reason, "bad-params");
  });

  test("the daemon only starts an annotation worker for annotated screenshots", async t => {
    const jpegBase64 = whiteJpeg(300, 500).toString("base64");
    const connector = screenshotConnector(fakeConnector(), jpegBase64, [], [], { deviceWidth: 300, deviceHeight: 500 });
    class FixtureDaemon extends DevtoolDaemon {
      constructor() {
        super([]);
        const execute = this.actionCore.execute.bind(this.actionCore);
        this.actionCore.execute = (action, params, ctx, signal) =>
          execute(action, params, { ...ctx, connector }, signal);
      }
    }

    const daemon = new FixtureDaemon();
    const port = await daemon.start(0);
    t.after(() => daemon.close());
    let workers = 0;
    const started = () => {
      workers++;
    };
    process.on("worker", started);
    t.after(() => {
      process.off("worker", started);
    });
    const capture = async (annotate: boolean) => {
      const res = await fetch(`http://127.0.0.1:${port}/command/screenshot`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientId: "device:8901", sessionId: 3, annotate }),
      });
      const result = await res.json() as { ok: boolean; data: CommandData<"screenshot"> };
      assert.ok(result.ok, JSON.stringify(result));
      return result.data;
    };

    const plain = await capture(false);
    assert.equal(plain.jpegBase64, jpegBase64);
    assert.equal(workers, 0);
    const result = await capture(true);
    assert.deepEqual(result.annotations?.map(item => item.ref), ["@e1", "@e2", "@e3"]);
    assert.notEqual(result.jpegBase64, jpegBase64);
    assert.equal(workers, 1);
  });

  test("annotated screenshot refreshes refs and returns one raster image with matching metadata", async () => {
    const calls: CdpCall[] = [];
    const inputMessages: unknown[] = [];
    const timeline: string[] = [];
    const sourceJpeg = whiteJpeg(300, 500);
    const connector = screenshotConnector(
      fakeConnector({ calls, timeline }),
      sourceJpeg.toString("base64"),
      inputMessages,
      timeline,
      { deviceWidth: 300, deviceHeight: 500 },
    );
    const core = new ActionCore();
    const target = { clientId: "device:8901", sessionId: 3 };

    const result = await core.execute("screenshot", { ...target, annotate: true }, { connector });

    assert.equal(result.ok, true, result.error?.message);
    if (!result.ok) return;
    const data = result.data as CommandData<"screenshot">;
    assert.notEqual(data.jpegBase64, sourceJpeg.toString("base64"));
    assert.equal(data.width, 300);
    assert.equal(data.height, 500);
    assert.deepEqual(data.annotations?.map(annotation => annotation.ref), ["@e1", "@e2", "@e3"]);
    assert.deepEqual(data.snapshot?.refs.map(ref => ref.ref), ["@e1", "@e2", "@e3"]);
    assert.deepEqual(core.getSnapshot(target.clientId, target.sessionId)?.refs, data.snapshot?.refs);

    assert.deepEqual(
      inputMessages.map(message => (message as { method: string }).method),
      ["Page.startScreencast", "Page.screencastFrameAck", "Page.stopScreencast"],
    );
    assert.deepEqual((inputMessages[0] as { params: unknown }).params, {
      format: "jpeg",
      quality: 80,
      mode: "lynxview",
    });
    const modeIndex = timeline.indexOf("Page.startScreencast");
    const snapshotIndex = timeline.indexOf("DOM.getDocumentWithBoxModel");
    assert.ok(modeIndex >= 0);
    assert.ok(snapshotIndex > modeIndex, `snapshot must run after lynxview mode is set: ${timeline.join(" -> ")}`);

    const tap = await core.execute("tap", { ...target, ref: "@e3" }, { connector });
    assert.equal(tap.ok, true, tap.error?.message);
  });

  test("annotated screenshot refuses to guess when screencast coordinate metadata is missing", async () => {
    const calls: CdpCall[] = [];
    const connector = screenshotConnector(
      fakeConnector({ calls }),
      whiteJpeg(20, 30).toString("base64"),
      [],
    );

    const result = await new ActionCore().execute(
      "screenshot",
      { clientId: "device:8901", sessionId: 3, annotate: true },
      { connector },
    );

    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.error.reason, "invalid-screenshot");
    assert.match(result.error.message, /logical-size metadata/u);
    assert.equal(calls.some(call => call.method === "DOM.getDocumentWithBoxModel"), false);
  });

  test("unannotated screenshot preserves the captured JPEG and supports fullscreen", async () => {
    const inputMessages: unknown[] = [];
    const sourceJpeg = whiteJpeg(20, 30);
    const connector = screenshotConnector(fakeConnector(), sourceJpeg.toString("base64"), inputMessages);
    const core = new ActionCore();

    const result = await core.execute(
      "screenshot",
      { clientId: "device:8901", sessionId: 3, fullscreen: true },
      { connector },
    );

    assert.equal(result.ok, true, result.error?.message);
    if (!result.ok) return;
    const data = result.data as CommandData<"screenshot">;
    assert.equal(data.jpegBase64, sourceJpeg.toString("base64"));
    assert.equal(data.annotations, undefined);
    assert.equal(data.snapshot, undefined);
    assert.deepEqual((inputMessages[0] as { params: unknown }).params, {
      format: "jpeg",
      quality: 80,
      mode: "fullscreen",
    });
  });

  test("screenshots refresh cached coordinates without relabeling existing refs", async () => {
    for (const fullscreen of [true, false]) {
      const before = page();
      const after = page({ buttonNodeId: 40 });
      before.children![2]!.backendNodeId = 400;
      after.children![2]!.backendNodeId = 400;
      const offset = fullscreen ? 80 : -80;
      const shift = (node: DomNode): void => {
        const content = node.box_model?.content;
        if (content) {
          for (let index = 1; index < content.length; index += 2) content[index]! += offset;
        }
        for (const child of node.children ?? []) shift(child);
      };
      shift(after);
      // A new node must not steal a cached label when the geometry is refreshed.
      after.children!.unshift({
        nodeId: 99,
        localName: "view",
        attributes: ["bindtap", "tap"],
        box_model: { content: quad(200, 100 + offset, 20, 20) },
      });
      const calls: CdpCall[] = [];
      const connector = screenshotConnector(
        fakeConnector({ roots: [before, after], calls, hitNodeId: 40 }),
        whiteJpeg(300, 500).toString("base64"),
        [],
      );
      const core = new ActionCore();
      const target = { clientId: "device:8901", sessionId: 3 };
      const snapshotResult = await core.execute("snapshot", target, { connector });
      assert.equal(snapshotResult.ok, true);
      const result = await core.execute("screenshot", { ...target, fullscreen }, { connector });
      assert.equal(result.ok, true, result.error?.message);
      const cached = core.getSnapshot(target.clientId, target.sessionId);
      assert.deepEqual(cached?.viewport, { x: 0, y: offset, width: 300, height: 500 });
      assert.deepEqual(cached?.refs.map(ref => [ref.ref, ref.nodeId]), [["@e1", 2], ["@e2", 3], ["@e3", 40]]);
      const tap = await core.execute("tap", { ...target, ref: "@e3" }, { connector });
      assert.equal(tap.ok, true, tap.error?.message);
      const press = calls.find(call => call.method === "Input.emulateTouchFromMouseEvent");
      assert.deepEqual((press?.params as { x: number; y: number }).x, 60);
      assert.deepEqual((press?.params as { x: number; y: number }).y, 320 + offset);
    }
  });

  test("a failed or sibling-session screenshot marks host geometry dirty and lazily refreshes refs", async () => {
    const before = page();
    const shifted = page({ buttonNodeId: 40 });
    before.children![2]!.backendNodeId = 400;
    shifted.children![2]!.backendNodeId = 400;
    for (const child of shifted.children ?? []) {
      const content = child.box_model?.content;
      if (content) {
        for (let index = 1; index < content.length; index += 2) content[index]! += 80;
      }
    }
    const calls: CdpCall[] = [];
    const connector = fakeConnector({
      roots: [before, before, before, shifted, shifted],
      calls,
      hitNodeId: 40,
    });
    connector.openCDPSession = async () => {
      throw new Error("capture failed after changing mode");
    };

    const core = new ActionCore();
    const target = { clientId: "device:8901", sessionId: 3 };
    const sameHost = { ...target, sessionId: 4 };
    const otherHost = { ...target, clientId: "other:8901" };
    for (const params of [target, sameHost, otherHost]) {
      const snapshotResult = await core.execute("snapshot", params, { connector });
      assert.equal(snapshotResult.ok, true);
    }

    const result = await core.execute("screenshot", { ...target, fullscreen: true }, { connector });
    assert.equal(result.ok, false);
    assert.equal(core.getSnapshot(target.clientId, target.sessionId)?.geometryDirty, true);
    assert.equal(core.getSnapshot(sameHost.clientId, sameHost.sessionId)?.geometryDirty, true);
    assert.equal(core.getSnapshot(otherHost.clientId, otherHost.sessionId)?.geometryDirty, undefined);

    calls.length = 0;
    const tap = await core.execute("tap", { ...target, ref: "@e3" }, { connector });
    assert.equal(tap.ok, true, tap.error?.message);
    assert.equal(core.getSnapshot(target.clientId, target.sessionId)?.geometryDirty, undefined);
    const press = calls.find(call => call.method === "Input.emulateTouchFromMouseEvent");
    assert.deepEqual((press?.params as { x: number; y: number }).y, 400);

    const siblingTap = await core.execute("tap", { ...sameHost, ref: "@e3" }, { connector });
    assert.equal(siblingTap.ok, true, siblingTap.error?.message);
    assert.equal(core.getSnapshot(sameHost.clientId, sameHost.sessionId)?.geometryDirty, undefined);
  });

  test("concurrent ref actions during an in-flight screenshot lazily refresh instead of failing with no-snapshot", async () => {
    const captureStarted = Promise.withResolvers<void>();
    const releaseCapture = Promise.withResolvers<void>();
    const base = fakeConnector();
    base.openCDPSession = async () => {
      captureStarted.resolve();
      await releaseCapture.promise;
      throw new Error("screencast aborted");
    };

    const core = new ActionCore();
    const target = { clientId: "device:8901", sessionId: 3 };
    await core.execute("snapshot", target, { connector: base });

    const pendingShot = core.execute("screenshot", target, { connector: base });
    await captureStarted.promise;

    const tapDuringShot = await core.execute("tap", { ...target, ref: "@e3" }, { connector: base });
    assert.equal(tapDuringShot.ok, true, tapDuringShot.error?.message);

    releaseCapture.resolve();
    const shotResult = await pendingShot;
    assert.equal(shotResult.ok, false);
    assert.equal(core.getSnapshot(target.clientId, target.sessionId)?.geometryDirty, true);
  });

  test("screenshot refreshes a concurrent snapshot instead of overwriting it with pre-capture refs", async () => {
    const initialTree = page();
    const expandedTree = page();
    expandedTree.children!.push({
      nodeId: 99,
      localName: "view",
      attributes: ["bindtap", "tap"],
      box_model: { content: quad(20, 420, 80, 40) },
      children: [{ nodeId: 100, localName: "raw-text", attributes: ["text", "New Action"] }],
    });
    const shiftedExpandedTree = structuredClone(expandedTree);
    for (const child of shiftedExpandedTree.children ?? []) {
      const content = child.box_model?.content;
      if (content) {
        for (let index = 1; index < content.length; index += 2) content[index]! += 80;
      }
    }

    const captureStarted = Promise.withResolvers<void>();
    const releaseCapture = Promise.withResolvers<void>();
    const base = fakeConnector({
      roots: [initialTree, expandedTree, shiftedExpandedTree],
      hitNodeId: 99,
    });
    const shotConn = screenshotConnector(base, whiteJpeg(300, 500).toString("base64"), []);
    const rawOpen = shotConn.openCDPSession.bind(shotConn);
    shotConn.openCDPSession = async (...args) => {
      const session = await rawOpen(...args);
      captureStarted.resolve();
      await releaseCapture.promise;
      return session;
    };

    const core = new ActionCore();
    const target = { clientId: "device:8901", sessionId: 3 };

    // 1. Seed initial 3-ref snapshot (@e1..@e3) before screenshot starts.
    const firstSnap = await core.execute("snapshot", target, { connector: shotConn });
    assert.equal(firstSnap.ok, true);
    assert.equal(core.getSnapshot(target.clientId, target.sessionId)?.refs.length, 3);

    // 2. Start screenshot; while captureScreenshotFrame is in flight, run a fresh snapshot (@e1..@e4).
    const pendingShot = core.execute("screenshot", { ...target, fullscreen: true }, { connector: shotConn });
    await captureStarted.promise;

    const concurrentSnap = await core.execute("snapshot", target, { connector: shotConn });
    assert.equal(concurrentSnap.ok, true);
    assert.equal((concurrentSnap.data as CommandData<"snapshot">).refs.length, 4);

    releaseCapture.resolve();
    const shotResult = await pendingShot;
    assert.equal(shotResult.ok, true, shotResult.error?.message);

    // 3. Screenshot must preserve @e4 from the concurrent snapshot and refresh its shifted geometry (+80 -> y=520).
    const after = core.getSnapshot(target.clientId, target.sessionId);
    assert.equal(after?.geometryDirty, undefined);
    assert.deepEqual(after?.refs.map(ref => ref.ref), ["@e1", "@e2", "@e3", "@e4"]);
    assert.equal(after?.refs[3]?.center.y, 520);

    // 4. Also verify cold-start screenshot + concurrent snapshot refreshes the newly created snapshot.
    const coldCore = new ActionCore();
    const coldStarted = Promise.withResolvers<void>();
    const coldRelease = Promise.withResolvers<void>();
    const coldBase = fakeConnector({ roots: [expandedTree, shiftedExpandedTree] });
    const coldConn = screenshotConnector(coldBase, whiteJpeg(300, 500).toString("base64"), []);
    const coldRawOpen = coldConn.openCDPSession.bind(coldConn);
    coldConn.openCDPSession = async (...args) => {
      const session = await coldRawOpen(...args);
      coldStarted.resolve();
      await coldRelease.promise;
      return session;
    };
    const coldShot = coldCore.execute("screenshot", { ...target, fullscreen: true }, { connector: coldConn });
    await coldStarted.promise;
    const coldSnap = await coldCore.execute("snapshot", target, { connector: coldConn });
    assert.equal(coldSnap.ok, true);
    coldRelease.resolve();
    const coldShotResult = await coldShot;
    assert.equal(coldShotResult.ok, true);
    const coldAfter = coldCore.getSnapshot(target.clientId, target.sessionId);
    assert.equal(coldAfter?.geometryDirty, undefined);
    assert.equal(coldAfter?.refs[3]?.center.y, 520);
  });

  test("annotated screenshot rejects fullscreen before capturing a frame", async () => {
    const inputMessages: unknown[] = [];
    const connector = screenshotConnector(fakeConnector(), whiteJpeg(20, 30).toString("base64"), inputMessages);
    const result = await new ActionCore().execute(
      "screenshot",
      { clientId: "device:8901", sessionId: 3, fullscreen: true, annotate: true },
      { connector },
    );

    assert.equal(result.ok, false);
    assert.equal(result.error?.reason, "unsupported-option");
    assert.deepEqual(inputMessages, []);
  });

  test("caches a snapshot and executes every ref action through live validation", async () => {
    const calls: CdpCall[] = [];
    const core = new ActionCore();
    const context = { connector: fakeConnector({ calls }) };
    const target = { clientId: "device:8901", sessionId: 3 };

    const snapshot = await core.execute("snapshot", target, context);
    assert.equal(snapshot.ok, true);
    assert.deepEqual(
      (snapshot.data as { refs: Array<{ ref: string }> }).refs.map(ref => ref.ref),
      ["@e1", "@e2", "@e3"],
    );

    const tapResult = await core.execute("tap", { ...target, ref: "e3" }, context);
    assert.equal(tapResult.ok, true);
    const longPressResult = await core.execute("long-press", { ...target, ref: "@e3", duration: 0 }, context);
    assert.equal(longPressResult.ok, true);
    const fillResult = await core.execute("fill", { ...target, ref: "@e1", text: "Alice" }, context);
    assert.equal(fillResult.ok, true);
    const clearResult = await core.execute("clear", { ...target, ref: "@e1" }, context);
    assert.equal(clearResult.ok, true);
    const scrollResult = await core.execute("scroll", { ...target, ref: "@e2", direction: "down" }, context);
    assert.equal(scrollResult.ok, true);

    const text = await core.execute("get-text", { ...target, ref: "@e1" }, context);
    assert.equal((text.data as { text: string }).text, "Live value");
    const style = await core.execute("get-style", { ...target, ref: "@e1", property: ["color"] }, context);
    assert.deepEqual((style.data as { style: Record<string, string> }).style, { color: "#fff" });

    assert.ok(calls.some(call => call.method === "DOM.getNodeForLocation"));
    assert.ok(calls.some(call => call.method === "DOM.focus"));
    assert.ok(calls.some(call => call.method === "Input.insertText"));
    assert.ok(calls.some(call => call.method === "Input.emulateTouchFromMouseEvent"));
  });

  test("get-source-info resolves a cached ref to its nodeId", async () => {
    const calls: CdpCall[] = [];
    const core = new ActionCore();
    const context = { connector: fakeConnector({ calls }) };
    const target = { clientId: "device:8901", sessionId: 3 };

    const noSnapshot = await core.execute("get-source-info", { ...target, ref: "@e3" }, context);
    assert.equal(noSnapshot.error?.reason, "no-snapshot");

    const snapshotResult = await core.execute("snapshot", target, context);
    assert.equal(snapshotResult.ok, true);
    calls.length = 0;
    const result = await core.execute("get-source-info", { ...target, ref: "@e3" }, context);

    assert.deepEqual(calls, [{ method: "DOM.getOriginalNodeSourceInfo", params: { nodeId: 4 } }]);
    assert.deepEqual(result, {
      ok: true,
      action: "get-source-info",
      data: {
        nodeId: 4,
        tag: "view",
        status: "unsupported",
        reason: "Node has no debugMetadataUrl or nodeIndex; UIWiki source info is unavailable.",
      },
    });
  });

  test("fill focuses the ref and commits text through Input.insertText", async () => {
    const calls: CdpCall[] = [];
    const core = new ActionCore();
    const context = { connector: fakeConnector({ calls }) };
    const target = { clientId: "device:8901", sessionId: 3 };

    const snapshotResult = await core.execute("snapshot", target, context);
    assert.equal(snapshotResult.ok, true);
    const fillResult = await core.execute("fill", { ...target, ref: "@e1", text: "agent-lynx" }, context);
    assert.equal(fillResult.ok, true);

    const focusIndex = calls.findIndex(call => call.method === "DOM.focus");
    const insertIndex = calls.findIndex(call => call.method === "Input.insertText");
    assert.ok(focusIndex >= 0);
    assert.ok(insertIndex > focusIndex);
    assert.deepEqual(calls[insertIndex]?.params, { text: "agent-lynx" });
    assert.equal(calls.some(call => call.method === "DOM.setAttributesAsText"), false);
  });

  test("fill and clear select a cached live value before replacing it through Input.insertText", async () => {
    const calls: CdpCall[] = [];
    const core = new ActionCore();
    const context = { connector: fakeConnector({ calls, uiValues: { 2: "Existing value" } }) };
    const target = { clientId: "device:8901", sessionId: 3 };

    const snapshotResult = await core.execute("snapshot", target, context);
    assert.equal(snapshotResult.ok, true);
    const fillResult = await core.execute("fill", { ...target, ref: "@e1", text: "Replacement" }, context);
    assert.equal(fillResult.ok, true);
    const clearResult = await core.execute("clear", { ...target, ref: "@e1" }, context);
    assert.equal(clearResult.ok, true);

    const evaluateCalls = calls.filter(call => call.method === "Runtime.evaluate");
    assert.equal(evaluateCalls.length, 2);
    for (const call of evaluateCalls) {
      const expression = (call.params as { expression: string }).expression;
      assert.match(expression, /selectUniqueID\(2\)/u);
      assert.match(expression, /selectionEnd:14/u);
    }
    assert.deepEqual(
      calls.filter(call => call.method === "Input.insertText").map(call => call.params),
      [{ text: "Replacement" }, { text: "" }],
    );
    assert.equal(calls.some(call => call.method === "DOM.setAttributesAsText"), false);
  });

  test("fill uses the live frontend node when a stable backend node was remapped", async () => {
    const calls: CdpCall[] = [];
    const root = page();
    root.children![0]!.backendNodeId = 102;
    const core = new ActionCore();
    const context = {
      connector: fakeConnector({
        calls,
        roots: [root],
        hitNode: { nodeId: 202, backendNodeId: 102 },
      }),
    };
    const target = { clientId: "device:8901", sessionId: 3 };

    const snapshotResult = await core.execute("snapshot", target, context);
    assert.equal(snapshotResult.ok, true);
    const fillResult = await core.execute("fill", { ...target, ref: "@e1", text: "agent-lynx" }, context);
    assert.equal(fillResult.ok, true);

    const focus = calls.find(call => call.method === "DOM.focus");
    assert.deepEqual(focus?.params, { nodeId: 202 });
  });

  test("fill rejects a backend match that cannot resolve a live frontend node", async () => {
    const calls: CdpCall[] = [];
    const root = page();
    root.children![0]!.backendNodeId = 102;
    const core = new ActionCore();
    const context = {
      connector: fakeConnector({
        calls,
        roots: [root],
        hitNode: { backendNodeId: 102 },
      }),
    };
    const target = { clientId: "device:8901", sessionId: 3 };

    const snapshotResult = await core.execute("snapshot", target, context);
    assert.equal(snapshotResult.ok, true);
    const result = await core.execute("fill", { ...target, ref: "@e1", text: "agent-lynx" }, context);

    assert.equal(result.error?.reason, "stale-ref");
    assert.equal(calls.some(call => call.method === "DOM.focus"), false);
    assert.equal(calls.some(call => call.method === "Input.insertText"), false);
  });

  test("tap does not dispatch a phantom mouseReleased when mousePressed fails", async () => {
    const touchTypes: string[] = [];
    const base = fakeConnector();
    const connector = {
      ...base,
      async sendCDPMessage(clientId: string, sessionId: number, method: string, params?: unknown) {
        if (method === "Input.emulateTouchFromMouseEvent") {
          const eventType = (params as { type: string }).type;
          touchTypes.push(eventType);
          if (eventType === "mousePressed") throw new Error("touch injection failed");
        }
        return await base.sendCDPMessage(clientId, sessionId, method, params as never);
      },
    } as unknown as Connector;
    const core = new ActionCore();
    const target = { clientId: "device:8901", sessionId: 3 };
    const snapshotResult = await core.execute("snapshot", target, { connector });
    assert.equal(snapshotResult.ok, true);

    const tap = await core.execute("tap", { ...target, ref: "@e3" }, { connector });
    assert.equal(tap.ok, false);
    assert.deepEqual(touchTypes, ["mousePressed"]);
  });

  test("visible-only snapshots reparent visible descendants whose ancestors were filtered out", async () => {
    const root: DomNode = {
      nodeId: 1,
      localName: "page",
      box_model: { content: quad(0, 0, 300, 500) },
      children: [
        {
          nodeId: 2,
          localName: "view",
          box_model: { content: quad(0, 600, 100, 100) },
          children: [
            {
              nodeId: 3,
              localName: "text",
              box_model: { content: quad(10, 10, 80, 20) },
              children: [
                {
                  nodeId: 4,
                  localName: "image",
                  box_model: { content: quad(20, 15, 20, 10) },
                },
              ],
            },
          ],
        },
      ],
    };
    const core = new ActionCore();
    const result = await core.execute(
      "snapshot",
      { clientId: "device:8901", sessionId: 3, visibleOnly: true },
      { connector: fakeConnector({ roots: [root] }) },
    );

    assert.equal(result.ok, true);
    assert.deepEqual(
      (result.data as { refs: Array<{ ref: string; parentRef?: string }> }).refs.map(ref => ({
        ref: ref.ref,
        parentRef: ref.parentRef,
      })),
      [
        { ref: "@e2", parentRef: undefined },
        { ref: "@e3", parentRef: "@e2" },
      ],
    );
  });

  test("uses live hit testing to exclude unpainted descendants of nested scrollers", async () => {
    const root: DomNode = {
      nodeId: 1,
      localName: "page",
      box_model: { content: quad(0, 0, 200, 200) },
      children: [
        {
          nodeId: 2,
          localName: "list",
          box_model: { content: quad(10, 20, 150, 120) },
          children: [
            { nodeId: 3, localName: "view", box_model: { content: quad(20, 30, 120, 40) } },
            { nodeId: 4, localName: "view", box_model: { content: quad(20, 80, 120, 40) } },
          ],
        },
      ],
    };
    const result = await new ActionCore().execute(
      "snapshot",
      { clientId: "device:8901", sessionId: 3 },
      { connector: fakeConnector({ roots: [root], hitNodeId: 4 }) },
    );

    assert.equal(result.ok, true);
    const refs = (result.data as { refs: Array<{ nodeId: number; flags: { visible: boolean; offscreen: boolean } }> })
      .refs;
    assert.deepEqual(
      refs.map(ref => ({ nodeId: ref.nodeId, visible: ref.flags.visible, offscreen: ref.flags.offscreen })),
      [
        { nodeId: 2, visible: true, offscreen: false },
        { nodeId: 3, visible: false, offscreen: false },
        { nodeId: 4, visible: true, offscreen: false },
      ],
    );
  });

  test("uses live hit testing to exclude non-scrollable refs occluded by overlapping siblings or cousins", async () => {
    const root: DomNode = {
      nodeId: 1,
      localName: "page",
      box_model: { content: quad(0, 0, 414, 875) },
      children: [
        {
          nodeId: 20,
          localName: "view",
          attributes: ["class", "title-bar"],
          box_model: { content: quad(0, 37, 414, 49) },
          children: [
            {
              nodeId: 21,
              localName: "view",
              attributes: ["class", "title-bar__background"],
              box_model: { content: quad(0, 0, 414, 86) },
            },
          ],
        },
        {
          nodeId: 29,
          localName: "text",
          attributes: ["class", "refresh-header__tips", "text", "过亿人都在用"],
          box_model: { content: quad(168, 68, 78, 18) },
        },
        {
          nodeId: 30,
          localName: "view",
          box_model: { content: quad(0, 60, 414, 40) },
          children: [
            {
              nodeId: 31,
              localName: "text",
              attributes: ["text", "covered descendant"],
              box_model: { content: quad(20, 68, 80, 18) },
            },
          ],
        },
      ],
    };
    const calls: CdpCall[] = [];
    const result = await new ActionCore().execute(
      "snapshot",
      { clientId: "device:8901", sessionId: 3 },
      { connector: fakeConnector({ calls, roots: [root], hitNodeId: 21 }) },
    );

    assert.equal(result.ok, true);
    const refs = (result.data as { refs: Array<{ nodeId: number; flags: { visible: boolean; offscreen: boolean } }> })
      .refs;
    assert.deepEqual(
      refs.map(ref => ({ nodeId: ref.nodeId, visible: ref.flags.visible, offscreen: ref.flags.offscreen })),
      [
        { nodeId: 20, visible: true, offscreen: false },
        { nodeId: 21, visible: true, offscreen: false },
        { nodeId: 29, visible: false, offscreen: false },
        { nodeId: 30, visible: false, offscreen: false },
        { nodeId: 31, visible: false, offscreen: false },
      ],
    );
    assert.ok(calls.some(call => call.method === "DOM.getNodeForLocation"));
  });

  test("overlap scanning preserves DOM order and distinguishes touching edges from a one-pixel overlap", async () => {
    const root: DomNode = {
      nodeId: 1,
      localName: "page",
      box_model: { content: quad(0, 0, 200, 200) },
      children: [
        { nodeId: 2, localName: "view", box_model: { content: quad(10, 100, 20, 20) } },
        { nodeId: 3, localName: "view", box_model: { content: quad(10, 10, 20, 91) } },
        { nodeId: 4, localName: "view", box_model: { content: quad(30, 10, 20, 80) } },
        { nodeId: 5, localName: "view", box_model: { content: quad(10, 120, 20, 30) } },
      ],
    };
    // Every hit test misses. Only the overlapping pair should become hidden.
    const result = await new ActionCore().execute(
      "snapshot",
      { clientId: "device:8901", sessionId: 3 },
      { connector: fakeConnector({ roots: [root], hitNodeId: 999 }) },
    );
    assert.equal(result.ok, true);
    const { refs } = result.data as CommandData<"snapshot">;
    assert.deepEqual(refs.map(ref => [ref.ref, ref.nodeId, ref.flags.visible]), [
      ["@e1", 2, false],
      ["@e2", 3, false],
      ["@e3", 4, true],
      ["@e4", 5, true],
    ]);
  });

  test("skips live hit testing for non-overlapping siblings outside scrollers", async () => {
    const root: DomNode = {
      nodeId: 1,
      localName: "page",
      box_model: { content: quad(0, 0, 200, 200) },
      children: [
        { nodeId: 2, localName: "text", attributes: ["text", "Header"], box_model: { content: quad(0, 0, 200, 40) } },
        { nodeId: 3, localName: "text", attributes: ["text", "Body"], box_model: { content: quad(0, 60, 200, 40) } },
      ],
    };
    const calls: CdpCall[] = [];
    const result = await new ActionCore().execute(
      "snapshot",
      { clientId: "device:8901", sessionId: 3 },
      { connector: fakeConnector({ calls, roots: [root], hitNodeId: 2 }) },
    );

    assert.equal(result.ok, true);
    assert.equal(calls.some(call => call.method === "DOM.getNodeForLocation"), false);
  });

  test("serializes snapshot hit tests for one client connection target", async () => {
    const root: DomNode = {
      nodeId: 1,
      localName: "page",
      box_model: { content: quad(0, 0, 200, 200) },
      children: [{
        nodeId: 2,
        localName: "list",
        box_model: { content: quad(10, 20, 150, 120) },
        children: Array.from({ length: 8 }, (_, index) => ({
          nodeId: index + 3,
          localName: "view",
          box_model: { content: quad(20, 30 + index * 10, 120, 10) },
        })),
      }],
    };
    let activeHitTests = 0;
    let maxActiveHitTests = 0;
    const connector = fakeConnector({
      roots: [root],
      hitNodeId: 10,
      beforeHitTest: async () => {
        activeHitTests += 1;
        maxActiveHitTests = Math.max(maxActiveHitTests, activeHitTests);
        await delay(0);
        activeHitTests -= 1;
      },
    });

    const result = await new ActionCore().execute(
      "snapshot",
      { clientId: "device:8901", sessionId: 3 },
      { connector },
    );

    assert.equal(result.ok, true, result.error?.message);
    assert.equal(maxActiveHitTests, 1);
  });

  test("deduplicates DOM.getNodeForLocation calls for overlapping or concentric refs in one snapshot", async () => {
    const root: DomNode = {
      nodeId: 1,
      localName: "page",
      box_model: { content: quad(0, 0, 200, 200) },
      children: [
        {
          nodeId: 2,
          localName: "view",
          box_model: { content: quad(20, 30, 120, 40) },
          children: [
            {
              nodeId: 3,
              localName: "view",
              box_model: { content: quad(20, 30, 120, 40) },
              children: [
                {
                  nodeId: 4,
                  localName: "text",
                  attributes: ["text", "Click Me!"],
                  box_model: { content: quad(20, 30, 120, 40) },
                },
              ],
            },
          ],
        },
        {
          nodeId: 5,
          localName: "view",
          box_model: { content: quad(0, 0, 200, 200) },
        },
      ],
    };
    const calls: CdpCall[] = [];
    const result = await new ActionCore().execute(
      "snapshot",
      { clientId: "device:8901", sessionId: 3 },
      { connector: fakeConnector({ calls, roots: [root], hitNodeId: 4 }) },
    );

    assert.equal(result.ok, true, result.error?.message);
    const hitPoints = calls
      .filter(call => call.method === "DOM.getNodeForLocation")
      .map(call => {
        const point = call.params as { x: number; y: number };
        return `${point.x},${point.y}`;
      });
    assert.equal(hitPoints.filter(point => point === "80,50").length, 1);
  });

  test("reuses one CDP session across DOM read, hit testing, and UITree enrichment for a Connector snapshot", async () => {
    const root: DomNode = {
      nodeId: 1,
      localName: "page",
      box_model: { content: quad(0, 0, 200, 200) },
      children: [
        {
          nodeId: 2,
          localName: "input",
          attributes: ["placeholder", "Name"],
          box_model: { content: quad(10, 20, 100, 30) },
        },
        {
          nodeId: 3,
          localName: "view",
          box_model: { content: quad(10, 20, 100, 30) },
        },
      ],
    };
    let connectCount = 0;
    const methods: string[] = [];
    const connector = new Connector([{
      id: "android",
      async close() {},
      async listAvailableTargets() {
        return [{ deviceId: "device", port: 8901 }];
      },
      async connect() {
        connectCount += 1;
        let outputController!: ReadableStreamDefaultController<unknown>;
        const readable = new ReadableStream<unknown>({
          start(controller) {
            outputController = controller;
          },
        });
        const writable = new WritableStream<unknown>({
          write(chunk) {
            const raw = chunk as {
              data?: { data?: { session_id?: number; message?: { id: number; method: string } } };
            };
            const message = raw.data?.data?.message;
            if (!message) return;
            methods.push(message.method);
            const result = message.method === "DOM.getDocumentWithBoxModel"
              ? { root, compress: false }
              : message.method === "DOM.getNodeForLocation"
              ? { nodeId: 2 }
              : message.method === "UITree.getUIInfoForNode"
              ? { view: { readonlyProps: { mText: "Streamed value" } } }
              : {};
            outputController.enqueue({
              event: "Customized",
              data: {
                type: "CDP",
                data: {
                  session_id: raw.data?.data?.session_id ?? 3,
                  message: JSON.stringify({ id: message.id, result }),
                },
              },
            });
          },
        });
        return {
          readable,
          writable,
          async [Symbol.asyncDispose]() {
            try {
              outputController.close();
            } catch {
              // Already closed.
            }
          },
        };
      },
    }]);

    const result = await new ActionCore().execute(
      "snapshot",
      { clientId: "android:device:8901", sessionId: 3 },
      { connector },
    );

    assert.equal(result.ok, true, result.error?.message);
    assert.equal(connectCount, 1);
    assert.ok(methods.includes("DOM.getDocumentWithBoxModel"));
    assert.ok(methods.includes("DOM.getNodeForLocation"));
    assert.ok(methods.includes("UITree.getUIInfoForNode"));
    const input = (result.data as { refs: Array<{ nodeId: number; text: string }> }).refs.find(ref => ref.nodeId === 2);
    assert.equal(input?.text, "Streamed value");
  });

  test("keeps a painted ref visible when hit testing returns only backendNodeId", async () => {
    const root: DomNode = {
      nodeId: 1,
      localName: "page",
      box_model: { content: quad(0, 0, 200, 200) },
      children: [{
        nodeId: 2,
        backendNodeId: 102,
        localName: "list",
        box_model: { content: quad(10, 20, 150, 120) },
        children: [{
          nodeId: 3,
          backendNodeId: 103,
          localName: "view",
          box_model: { content: quad(20, 30, 120, 40) },
        }],
      }],
    };
    const result = await new ActionCore().execute(
      "snapshot",
      { clientId: "device:8901", sessionId: 3 },
      { connector: fakeConnector({ roots: [root], hitNode: { backendNodeId: 103 } }) },
    );

    assert.equal(result.ok, true);
    const child = (result.data as { refs: Array<{ nodeId: number; flags: { visible: boolean } }> }).refs
      .find(ref => ref.nodeId === 3);
    assert.equal(child?.flags.visible, true);
  });

  test("enriches visible editable refs with live non-password UITree values", async () => {
    const core = new ActionCore();
    const result = await core.execute(
      "snapshot",
      { clientId: "device:8901", sessionId: 3 },
      { connector: fakeConnector({ uiValues: { 2: "Alice" } }) },
    );

    assert.equal(result.ok, true);
    const input = (result.data as { refs: Array<{ nodeId: number; text: string; attributes: Record<string, string> }> })
      .refs.find(ref => ref.nodeId === 2);
    assert.equal(input?.text, "Alice");
    assert.deepEqual(input?.attributes, { value: "Alice", placeholder: "Name" });

    const emptyResult = await new ActionCore().execute(
      "snapshot",
      { clientId: "device:8901", sessionId: 3 },
      { connector: fakeConnector({ uiValues: { 2: "" } }) },
    );
    const emptyInput = (emptyResult.data as {
      refs: Array<{ nodeId: number; text: string; attributes: Record<string, string> }>;
    }).refs.find(ref => ref.nodeId === 2);
    assert.equal(emptyInput?.text, "Name");
    assert.deepEqual(emptyInput?.attributes, { value: "", placeholder: "Name" });

    const passwordRoot: DomNode = {
      nodeId: 1,
      localName: "page",
      box_model: { content: quad(0, 0, 100, 100) },
      children: [{
        nodeId: 8,
        localName: "input",
        attributes: ["type", "password", "placeholder", "Password"],
        box_model: { content: quad(0, 0, 100, 30) },
      }],
    };
    const passwordResult = await new ActionCore().execute(
      "snapshot",
      { clientId: "device:8901", sessionId: 3 },
      { connector: fakeConnector({ roots: [passwordRoot], uiValues: { 8: "secret" } }) },
    );
    const password = (passwordResult.data as { refs: Array<{ text: string; attributes: Record<string, string> }> })
      .refs[0];
    assert.equal(password?.text, "");
    assert.deepEqual(password?.attributes, { placeholder: "Password", type: "password" });
  });

  test("keeps partial scroll gestures inside the viewport and sends a low-inertia swipe", async () => {
    const calls: CdpCall[] = [];
    const root: DomNode = {
      nodeId: 1,
      localName: "page",
      box_model: { content: quad(0, 0, 300, 500) },
      children: [
        {
          nodeId: 2,
          localName: "scroll-view",
          box_model: { content: quad(0, 450, 300, 200) },
        },
      ],
    };
    const core = new ActionCore();
    const context = { connector: fakeConnector({ roots: [root], calls, hitNodeId: 2 }) };
    const target = { clientId: "device:8901", sessionId: 3 };
    await core.execute("snapshot", target, context);

    const result = await core.execute("scroll", { ...target, ref: "@e1", direction: "down" }, context);
    assert.equal(result.ok, true);
    const { from, to } = result.data as { from: { x: number; y: number }; to: { x: number; y: number } };
    assert.ok(from.x >= 0 && from.x < 50);
    assert.equal(to.x, from.x);
    assert.ok(from.y >= 450 && from.y < 500);
    assert.ok(to.y >= 450 && to.y < 500);
    assert.ok(from.y > to.y);

    const moved = calls.filter(call =>
      call.method === "Input.emulateTouchFromMouseEvent"
      && (call.params as { type?: string }).type === "mouseMoved"
    );
    assert.equal(moved.length, 30);
  });

  test("returns actionable ref failures before sending unsafe input", async () => {
    const target = { clientId: "device:8901", sessionId: 3, ref: "@e3" };
    const noSnapshot = await new ActionCore().execute("tap", target, {
      connector: fakeConnector(),
    });
    assert.equal(noSnapshot.error?.reason, "no-snapshot");

    const coveredCore = new ActionCore();
    const coveredContext = { connector: fakeConnector({ hitNodeId: 999 }) };
    await coveredCore.execute("snapshot", target, coveredContext);
    const coveredTap = await coveredCore.execute("tap", target, coveredContext);
    assert.equal(coveredTap.error?.reason, "covered");

    const disabledCore = new ActionCore();
    const disabledContext = { connector: fakeConnector({ roots: [page({ disabled: true })] }) };
    await disabledCore.execute("snapshot", target, disabledContext);
    const disabledTap = await disabledCore.execute("tap", target, disabledContext);
    assert.equal(disabledTap.error?.reason, "disabled");
    const disabledFill = await disabledCore.execute("fill", { ...target, ref: "@e2", text: "x" }, disabledContext);
    assert.equal(disabledFill.error?.reason, "not-editable");
  });

  test("accepts a descendant hit target at the center of an interactive parent ref", async () => {
    const core = new ActionCore();
    const context = { connector: fakeConnector({ hitNodeId: 5 }) };
    const target = { clientId: "device:8901", sessionId: 3 };
    await core.execute("snapshot", target, context);

    const tapResult = await core.execute("tap", { ...target, ref: "@e3" }, context);
    assert.equal(tapResult.ok, true);
  });

  test("aborting an input action still releases a pressed pointer", async () => {
    const calls: CdpCall[] = [];
    const core = new ActionCore();
    const context = { connector: fakeConnector({ calls }) };
    const target = { clientId: "device:8901", sessionId: 3 };
    await core.execute("snapshot", target, context);

    const controller = new AbortController();
    const pending = core.execute(
      "long-press",
      { ...target, ref: "@e3", duration: 60_000 },
      context,
      controller.signal,
    );
    while (
      !calls.some(call =>
        call.method === "Input.emulateTouchFromMouseEvent"
        && (call.params as { type?: string }).type === "mousePressed"
      )
    ) {
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    controller.abort(new Error("test abort"));

    const abortedResult = await pending;
    assert.equal(abortedResult.error?.reason, "aborted");
    const touchTypes = calls
      .filter(call => call.method === "Input.emulateTouchFromMouseEvent")
      .map(call => (call.params as { type?: string }).type);
    assert.deepEqual(touchTypes, ["mousePressed", "mouseReleased"]);
  });

  test("--snapshot action semantics return fresh refs and replace the daemon cache", async () => {
    const core = new ActionCore();
    const context = { connector: fakeConnector({ roots: [page(), page({ extra: true })] }) };
    const target = { clientId: "device:8901", sessionId: 3 };
    await core.execute("snapshot", target, context);

    const result = await core.execute("tap", { ...target, ref: "@e3", snapshotAfter: true }, context);
    assert.equal(result.ok, true);
    assert.equal((result.data as { snapshot?: { refs: unknown[] } }).snapshot?.refs.length, 4);
    assert.equal(core.getSnapshot(target.clientId, target.sessionId)?.refs.length, 4);
  });

  test("wait SSE emits progress, then a final match and caches the fresh snapshot", async () => {
    const core = new ActionCore();
    const context = { connector: fakeConnector({ roots: [page(), page({ text: "Ready" })] }) };
    const events = [];
    for await (
      const event of core.stream(
        "wait",
        { clientId: "device:8901", sessionId: 3, text: "Ready", timeout: 100, interval: 1 },
        context,
        new AbortController().signal,
      )
    ) {
      events.push(event);
    }

    assert.deepEqual(events.map(event => event.action), ["wait.progress", "wait"]);
    assert.equal(events[1]?.ok, true);
    assert.ok(core.getSnapshot("device:8901", 3));
  });

  test("wait SSE emits only the final match when its first snapshot already matches", async () => {
    const core = new ActionCore();
    const calls: CdpCall[] = [];
    const context = { connector: fakeConnector({ calls, roots: [page({ text: "Ready" })] }) };
    const events = [];
    for await (
      const event of core.stream(
        "wait",
        { clientId: "device:8901", sessionId: 3, text: "Ready", timeout: 100, interval: 1 },
        context,
        new AbortController().signal,
      )
    ) {
      events.push(event);
    }

    assert.deepEqual(events.map(event => event.action), ["wait"]);
    assert.equal(events[0]?.ok, true);
    assert.equal(events[0]?.data.matched, true);
    assert.deepEqual(
      calls.map(call => call.method),
      ["DOM.enable", "DOM.getDocumentWithBoxModel"],
      "text wait must not spend its deadline enriching a snapshot after the structural text already matches",
    );
  });

  test("wait reports timeout and stops promptly when its SSE request is aborted", async () => {
    const core = new ActionCore();
    const context = { connector: fakeConnector() };
    const timeout = await core.execute(
      "wait",
      { clientId: "device:8901", sessionId: 3, text: "Never", timeout: 0, interval: 1 },
      context,
    );
    assert.equal(timeout.error?.reason, "timeout");

    const controller = new AbortController();
    const iterator = core.stream(
      "wait",
      { clientId: "device:8901", sessionId: 3, text: "Never", timeout: 10_000, interval: 10_000 },
      context,
      controller.signal,
    )[Symbol.asyncIterator]();
    const firstStep = await iterator.next();
    assert.equal(firstStep.value?.action, "wait.progress");
    const pending = iterator.next();
    controller.abort();
    const finalStep = await pending;
    assert.equal(finalStep.done, true);
  });

  test("wait treats timeout as an upper bound even when the polling interval is longer", async () => {
    const core = new ActionCore();
    const startedAt = Date.now();
    const result = await core.execute(
      "wait",
      { clientId: "device:8901", sessionId: 3, text: "Never", timeout: 30, interval: 60_000 },
      { connector: fakeConnector() },
    );

    assert.equal(result.error?.reason, "timeout");
    assert.ok(Date.now() - startedAt < 1_000, "wait must sleep only until its remaining deadline");
  });

  test("wait(ref) follows the cached node identity instead of a reused ordinal label", async () => {
    const core = new ActionCore();
    const context = {
      connector: fakeConnector({ roots: [page(), page({ buttonNodeId: 40 })] }),
    };
    const target = { clientId: "device:8901", sessionId: 3 };
    await core.execute("snapshot", target, context);

    const result = await core.execute(
      "wait",
      { ...target, ref: "@e3", timeout: 20, interval: 1 },
      context,
    );
    assert.equal(result.error?.reason, "timeout");
    assert.equal(core.getSnapshot(target.clientId, target.sessionId)?.geometryDirty, true);

    const tap = await core.execute("tap", { ...target, ref: "@e3" }, context);
    assert.equal(tap.error?.reason, "stale-ref");

    const survivingTap = await core.execute("tap", { ...target, ref: "@e1" }, context);
    assert.equal(survivingTap.ok, true, survivingTap.error?.message);
  });

  test("wait(ref) does not exceed its deadline after structural identity matches", { timeout: 1_000 }, async () => {
    const refinementStarted = Promise.withResolvers<void>();
    const releaseRefinement = Promise.withResolvers<void>();
    const hitNode = { nodeId: 2, backendNodeId: 200 };
    let blockRefinement = false;
    const cachedPage = page();
    const freshPage = page();
    cachedPage.children![1]!.box_model = { content: quad(10, 20, 100, 30) };
    freshPage.children![1]!.box_model = { content: quad(10, 20, 100, 30) };
    cachedPage.children![0]!.backendNodeId = 200;
    freshPage.children![0]!.backendNodeId = 200;
    const core = new ActionCore();
    const target = { clientId: "device:8901", sessionId: 3 };
    const context = {
      connector: fakeConnector({
        roots: [cachedPage, freshPage],
        hitNode,
        async beforeHitTest() {
          if (!blockRefinement) return;
          refinementStarted.resolve();
          await releaseRefinement.promise;
        },
      }),
    };

    try {
      await core.execute("snapshot", target, context);
      blockRefinement = true;
      hitNode.nodeId = 999;
      hitNode.backendNodeId = 999;

      const pending = core.execute(
        "wait",
        { ...target, ref: "@e1", timeout: 100, interval: 100 },
        context,
      );
      const enrichmentStartedBeforeResult = await Promise.race([
        refinementStarted.promise.then(() => true),
        pending.then(() => false),
      ]);
      assert.equal(enrichmentStartedBeforeResult, true, "the structural match must leave time to start enrichment");

      const result = await pending;
      assert.equal(result.ok, true, result.error?.message);
      assert.equal(
        core.getSnapshot(target.clientId, target.sessionId)?.geometryDirty,
        true,
        "an enrichment that missed the original deadline must keep cached geometry marked dirty",
      );
    } finally {
      releaseRefinement.resolve();
    }
  });

  test("wait(ref) caches a fully enriched match within its remaining deadline", async () => {
    const hitNode = { nodeId: 2, backendNodeId: 200 };
    const cachedPage = page();
    const freshPage = page();
    cachedPage.children![0]!.backendNodeId = 200;
    freshPage.children![0]!.backendNodeId = 200;
    const core = new ActionCore();
    const target = { clientId: "device:8901", sessionId: 3 };
    const context = {
      connector: fakeConnector({ roots: [cachedPage, freshPage], hitNode, uiValues: { 2: "Live value" } }),
    };

    await core.execute("snapshot", target, context);
    const result = await core.execute(
      "wait",
      { ...target, ref: "@e1", timeout: 100, interval: 1 },
      context,
    );

    assert.equal(result.ok, true, result.error?.message);
    const cachedRef = core.getSnapshot(target.clientId, target.sessionId)?.refs[0];
    assert.equal(cachedRef?.backendNodeId, 200);
    assert.equal(cachedRef?.flags.visible, true);
    assert.equal(cachedRef?.text, "Live value");
    assert.equal(cachedRef?.attributes.value, "Live value");
  });

  test("get-text falls back only for the canonical unsupported-method CDP error", async () => {
    const target = { clientId: "device:8901", sessionId: 3, ref: "@e3" };
    const unsupportedCore = new ActionCore();
    const unsupported = new Error("method missing", {
      cause: { error: { code: -32601, message: "Method not found" } },
    });
    const unsupportedContext = { connector: fakeConnector({ innerTextError: unsupported }) };
    await unsupportedCore.execute("snapshot", target, unsupportedContext);
    const fallback = await unsupportedCore.execute("get-text", target, unsupportedContext);
    assert.equal(fallback.ok, true);
    assert.equal((fallback.data as { text: string }).text, "Button");

    const brokenCore = new ActionCore();
    const brokenContext = { connector: fakeConnector({ innerTextError: new Error("transport disconnected") }) };
    await brokenCore.execute("snapshot", target, brokenContext);
    const broken = await brokenCore.execute("get-text", target, brokenContext);
    assert.equal(broken.ok, false);
    assert.match(broken.error?.message ?? "", /transport disconnected/);
  });

  test("rejects malformed optional numbers and booleans instead of applying defaults", async () => {
    const core = new ActionCore();
    const context = { connector: fakeConnector() };
    const target = { clientId: "device:8901", sessionId: 3 };
    await core.execute("snapshot", target, context);

    const invalidLongPress = await core.execute("long-press", { ...target, ref: "@e3", duration: null }, context);
    assert.equal(invalidLongPress.error?.reason, "bad-params");
    const invalidTap = await core.execute("tap", { ...target, ref: "@e3", snapshotAfter: "yes" }, context);
    assert.equal(invalidTap.error?.reason, "bad-params");
    const invalidWait = await core.execute("wait", { ...target, text: "Ready", timeout: null }, context);
    assert.equal(invalidWait.error?.reason, "bad-params");
  });

  test("resolves an omitted target to the first client and latest session inside ActionCore", async () => {
    const core = new ActionCore();
    const connector = fakeConnector({
      clients: [
        { id: "device:8901", info: {} },
        { id: "device:8902", info: {} },
      ],
      sessions: [
        { session_id: 2, type: "lynx", url: "two" },
        { session_id: 9, type: "lynx", url: "nine" },
      ],
    });

    const result = await core.execute("snapshot", {}, { connector });
    assert.equal(result.ok, true);
    assert.equal((result.data as { clientId: string; sessionId: number }).clientId, "device:8901");
    assert.equal((result.data as { clientId: string; sessionId: number }).sessionId, 9);

    const noClients = await core.execute("snapshot", {}, { connector: fakeConnector() });
    assert.equal(noClients.error?.reason, "target-not-found");
    assert.equal(noClients.error?.message, "No available clients found.");
    assert.ok(noClients.error?.nextActions.some(action => action.includes("wait-for-client")));
  });

  test("marks scroll-clipped 2-3px text line-height slivers as offscreen while keeping readable partial and unclipped text visible", async () => {
    const root: DomNode = {
      nodeId: 1,
      localName: "page",
      box_model: { content: quad(0, 0, 414, 800) },
      children: [
        {
          nodeId: 2,
          localName: "scroll-view",
          box_model: { content: quad(0, 86, 414, 700) },
          children: [
            {
              // 2px descender sliver protruding below scroll-view top y=86 (11% of 18px)
              nodeId: 3,
              localName: "text",
              box_model: { content: quad(49, 70, 94, 18) },
              children: [{ nodeId: 4, nodeType: 3, nodeValue: "Sliver2px" }],
            },
            {
              // 3px descender sliver protruding below scroll-view top y=86 (14% of 21px)
              nodeId: 5,
              localName: "text",
              box_model: { content: quad(49, 68, 94, 21) },
              children: [{ nodeId: 6, nodeType: 3, nodeValue: "Sliver3px" }],
            },
            {
              // 7px visible below y=86 (37% of 19px): genuinely partially visible
              nodeId: 7,
              localName: "text",
              box_model: { content: quad(49, 74, 94, 19) },
              children: [{ nodeId: 8, nodeType: 3, nodeValue: "PartialVisible" }],
            },
            {
              // Unclipped tiny 3px text inside viewport stays visible
              nodeId: 9,
              localName: "text",
              box_model: { content: quad(49, 150, 40, 3) },
              children: [{ nodeId: 10, nodeType: 3, nodeValue: "TinyUnclipped" }],
            },
            {
              // 18px visible top line of an 80px multi-line title (22.5% < 25%, but >= 10px readable)
              nodeId: 11,
              localName: "text",
              box_model: { content: quad(49, 768, 200, 80) },
              children: [{ nodeId: 12, nodeType: 3, nodeValue: "MultiLineTitle" }],
            },
            {
              // 4px top border sliver of an input at bottom edge (placeholder glyphs 0% visible)
              nodeId: 13,
              localName: "input",
              attributes: ["placeholder", "Type here..."],
              box_model: { content: quad(260, 782, 140, 44) },
            },
          ],
        },
      ],
    };

    const baseConnector = fakeConnector({ roots: [root] });
    const connector = {
      ...baseConnector,
      async sendCDPMessage(clientId: string, sessionId: number, method: string, params?: unknown) {
        if (method === "DOM.getNodeForLocation") {
          const point = params as { x: number; y: number };
          return { nodeId: point.y >= 760 ? 11 : point.y >= 120 ? 9 : 7 };
        }
        return baseConnector.sendCDPMessage(clientId, sessionId, method, params);
      },
    } as unknown as Connector;
    const core = new ActionCore();
    const result = await core.execute(
      "snapshot",
      { clientId: "device:8901", sessionId: 3 },
      { connector },
    );
    assert.equal(result.ok, true);
    const refs =
      (result.data as { refs: Array<{ tag: string; text: string; flags: { visible: boolean; offscreen: boolean } }> })
        .refs;
    const byText = new Map(refs.map(ref => [ref.text, ref.flags]));

    assert.equal(byText.get("Sliver2px")?.visible, false);
    assert.equal(byText.get("Sliver2px")?.offscreen, true);
    assert.equal(byText.get("Sliver3px")?.visible, false);
    assert.equal(byText.get("Sliver3px")?.offscreen, true);
    assert.equal(byText.get("PartialVisible")?.visible, true);
    assert.equal(byText.get("PartialVisible")?.offscreen, false);
    assert.equal(byText.get("TinyUnclipped")?.visible, true);
    assert.equal(byText.get("TinyUnclipped")?.offscreen, false);
    assert.equal(byText.get("MultiLineTitle")?.visible, true);
    assert.equal(byText.get("MultiLineTitle")?.offscreen, false);
    const inputRef = refs.find(ref => ref.tag === "input");
    assert.equal(inputRef?.flags.visible, false);
    assert.equal(inputRef?.flags.offscreen, true);
  });

  test("reuses one CDP session per ref action (including snapshotAfter) and across wait polls", async () => {
    const roots = [
      page({ text: "Initial" }),
      page({ text: "Initial" }),
      page({ text: "Ready" }),
      page({ text: "Ready" }),
    ];
    let connectCount = 0;
    const connector = new Connector([{
      id: "android",
      async close() {},
      async listAvailableTargets() {
        return [{ deviceId: "device", port: 8901 }];
      },
      async connect() {
        connectCount += 1;
        let outputController!: ReadableStreamDefaultController<unknown>;
        const readable = new ReadableStream<unknown>({
          start(controller) {
            outputController = controller;
          },
        });
        const writable = new WritableStream<unknown>({
          write(chunk) {
            const raw = chunk as {
              data?: { data?: { session_id?: number; message?: { id: number; method: string; params?: unknown } } };
            };
            const message = raw.data?.data?.message;
            if (!message) return;
            const result = message.method === "DOM.getDocumentWithBoxModel"
              ? { root: roots.shift() ?? page({ text: "Ready" }), compress: false }
              : message.method === "DOM.getNodeForLocation"
              ? {
                nodeId: (message.params as { y: number }).y <= 50
                  ? 2
                  : (message.params as { y: number }).y <= 280
                  ? 3
                  : 4,
              }
              : message.method === "UITree.getUIInfoForNode"
              ? { view: { readonlyProps: { mText: "Old" } } }
              : message.method === "Runtime.evaluate"
              ? { result: { type: "boolean", value: true } }
              : {};
            outputController.enqueue({
              event: "Customized",
              data: {
                type: "CDP",
                data: {
                  session_id: raw.data?.data?.session_id ?? 3,
                  message: JSON.stringify({ id: message.id, result }),
                },
              },
            });
          },
        });
        return {
          readable,
          writable,
          async [Symbol.asyncDispose]() {
            try {
              outputController.close();
            } catch {
              // Already closed.
            }
          },
        };
      },
    }]);

    const core = new ActionCore();
    const target = { clientId: "android:device:8901", sessionId: 3 };

    const firstSnapshot = await core.execute("snapshot", target, { connector });
    assert.equal(firstSnapshot.ok, true);
    assert.equal(connectCount, 1);

    const waitResult = await core.execute(
      "wait",
      { ...target, text: "Ready", timeout: 500, interval: 5 },
      { connector },
    );
    assert.equal(waitResult.ok, true, waitResult.error?.message);
    assert.equal(connectCount, 2, "multiple wait polls should reuse one openCDPSession");

    const secondSnapshot = await core.execute("snapshot", target, { connector });
    assert.equal(secondSnapshot.ok, true);
    assert.equal(connectCount, 3);

    const fillResult = await core.execute(
      "fill",
      { ...target, ref: "@e1", text: "Updated", snapshotAfter: true },
      { connector },
    );
    assert.equal(fillResult.ok, true, fillResult.error?.message);
    assert.equal(
      connectCount,
      4,
      "fill + validateRef + touchTap + setValue + snapshotAfter should share one openCDPSession",
    );
  });

  test("skips UITree.getUIInfoForNode on iOS transports and preserves DOM editable values", async () => {
    const inputTree: DomNode = {
      nodeId: 1,
      localName: "page",
      box_model: { content: quad(0, 0, 300, 500) },
      children: [
        {
          nodeId: 2,
          localName: "x-input",
          attributes: ["value", "1", "placeholder", "0"],
          box_model: { content: quad(10, 20, 120, 30) },
        },
        {
          nodeId: 3,
          localName: "input",
          attributes: ["value", "", "placeholder", "Enter Template URL"],
          box_model: { content: quad(10, 60, 120, 30) },
        },
      ],
    };

    for (
      const clientId of [
        "ios:00008140-0012493E020A801C:8901",
        "ios-bdc%3A127.0.0.1%3A25777:00008140-0012493E020A801C:8902",
        "ios-hubble%3Ahttp%3A%2F%2F127.0.0.1%3A8100:00008140-0012493E020A801C:8903",
      ]
    ) {
      const calls: CdpCall[] = [];
      const core = new ActionCore();
      const connector = fakeConnector({
        roots: [inputTree],
        calls,
        uiValues: { 2: "\uFFFC", 3: "\uFFFC" },
      });

      const result = await core.execute("snapshot", { clientId, sessionId: 1 }, { connector });
      assert.equal(result.ok, true, result.error?.message);
      const methods = calls.map(call => call.method);
      assert.equal(methods.includes("SystemInfo.getInfo"), false);
      assert.equal(methods.includes("UITree.enable"), false);
      assert.equal(methods.includes("UITree.getUIInfoForNode"), false);
      const refs = (result.data as CommandData<"snapshot">).refs;
      const editable = refs.find(ref => ref.nodeId === 2);
      assert.equal(editable?.attributes["value"], "1");
      assert.equal(editable?.text, "1");
      const emptyEditable = refs.find(ref => ref.nodeId === 3);
      assert.equal(emptyEditable?.attributes["value"], "");
      assert.equal(emptyEditable?.text, "Enter Template URL");

      const enrichCalls: CdpCall[] = [];
      const snapshot = {
        viewport: { x: 0, y: 0, width: 300, height: 500 },
        refs: buildRefs(inputTree, { x: 0, y: 0, width: 300, height: 500 }),
      };
      await enrichSnapshot(fakeConnector({ calls: enrichCalls }), clientId, 1, snapshot);
      assert.deepEqual(enrichCalls, []);
      assert.equal(snapshot.refs.find(ref => ref.nodeId === 3)?.text, "Enter Template URL");
    }
  });

  test("uses SystemInfo.getInfo on brokered transports to skip UITree only on Darwin iOS", async () => {
    const inputTree: DomNode = {
      nodeId: 1,
      localName: "page",
      box_model: { content: quad(0, 0, 300, 500) },
      children: [{
        nodeId: 2,
        localName: "input",
        attributes: ["value", "initial", "placeholder", "Search"],
        box_model: { content: quad(10, 20, 120, 30) },
      }],
    };

    const iosCalls: CdpCall[] = [];
    const iosResult = await new ActionCore().execute(
      "snapshot",
      { clientId: "hdt:19783:322", sessionId: 1 },
      {
        connector: fakeConnector({
          roots: [inputTree],
          calls: iosCalls,
          systemInfo: { platform: "iOS", modelName: "iPhone17,3" },
          uiValues: { 2: "\uFFFC" },
        }),
      },
    );
    assert.equal(iosResult.ok, true, iosResult.error?.message);
    assert.deepEqual(iosCalls.map(call => call.method), [
      "DOM.enable",
      "DOM.getDocumentWithBoxModel",
      "SystemInfo.getInfo",
    ]);
    const iosInput = (iosResult.data as CommandData<"snapshot">).refs.find(ref => ref.nodeId === 2);
    assert.equal(iosInput?.attributes["value"], "initial");
    assert.equal(iosInput?.text, "initial");

    for (
      const systemInfo of [
        { platform: "Android", modelName: "Pixel 8" },
        { platform: "iOS", modelName: "" },
      ]
    ) {
      const calls: CdpCall[] = [];
      const result = await new ActionCore().execute(
        "snapshot",
        { clientId: "hdt:19783:322", sessionId: 1 },
        {
          connector: fakeConnector({
            roots: [inputTree],
            calls,
            systemInfo,
            uiValues: { 2: "Live native value" },
          }),
        },
      );
      assert.equal(result.ok, true, result.error?.message);
      assert.ok(calls.some(call => call.method === "SystemInfo.getInfo"));
      assert.ok(calls.some(call => call.method === "UITree.getUIInfoForNode"));
      const input = (result.data as CommandData<"snapshot">).refs.find(ref => ref.nodeId === 2);
      assert.equal(input?.attributes["value"], "Live native value");
      assert.equal(input?.text, "Live native value");
    }
  });

  test("cold-start no-snapshot refuses blind action while attaching and caching a fresh snapshot", async () => {
    const calls: CdpCall[] = [];
    const core = new ActionCore();
    const context = { connector: fakeConnector({ calls }) };
    const target = { clientId: "device:8901", sessionId: 3 };

    const coldTap = await core.execute("tap", { ...target, ref: "@e3" }, context);
    assert.equal(coldTap.ok, false);
    assert.equal(coldTap.error?.reason, "no-snapshot");
    assert.equal(
      calls.some(call => call.method === "Input.emulateTouchFromMouseEvent"),
      false,
      "blind tap must not dispatch touch events",
    );
    assert.equal(coldTap.error?.snapshot?.clientId, target.clientId);
    assert.equal(coldTap.error?.snapshot?.sessionId, target.sessionId);
    assert.equal(coldTap.error?.snapshot?.refs.length, 3);

    calls.length = 0;
    const retryTap = await core.execute("tap", { ...target, ref: "@e3" }, context);
    assert.equal(retryTap.ok, true, retryTap.error?.message);
    assert.ok(calls.some(call => call.method === "Input.emulateTouchFromMouseEvent"));
  });

  test("cold-start no-snapshot degrades cleanly when automatic snapshot capture fails", async () => {
    const connector = fakeConnector();
    connector.sendCDPMessage = async () => {
      throw new Error("DOM unavailable");
    };
    const result = await new ActionCore().execute(
      "tap",
      { clientId: "device:8901", sessionId: 3, ref: "@e1" },
      { connector },
    );
    assert.equal(result.ok, false);
    assert.equal(result.error?.reason, "no-snapshot");
    assert.equal(result.error?.snapshot, undefined);
    assert.match(result.error?.snapshotError?.message ?? "", /DOM unavailable/);
  });
});
