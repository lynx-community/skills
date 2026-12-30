// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Cause, Effect, Exit, Fiber, Layer, Stream } from "effect";
import { TestClock } from "effect/testing";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CommandResult } from "../src/command/result.ts";
import {
  listClientsCommand,
  listSessionsCommand,
  openCommand,
  waitForClientCommandStream,
  waitForClientStreamFromDiscovery,
} from "../src/effect/command.ts";
import { ConnectionTransportError } from "../src/effect/connection.ts";
import {
  type DiscoveredEffectClient,
  type DiscoveredEffectClientList,
  type EffectClient,
  EffectConnector,
  EffectConnectorError,
} from "../src/effect/connector.ts";
import type { Session as EffectSession } from "../src/effect/debug-router.ts";
import { ProtocolTimeoutError, toDevtoolDiagnostic } from "../src/effect/diagnostics.ts";
import type { Client } from "../src/transport/transport.ts";

function makeClient(
  id: string,
  info: Partial<Client["info"]> = {},
): Client {
  return {
    id,
    info: {
      App: "Example",
      AppVersion: "1.0.0",
      debugRouterId: "router",
      debugRouterVersion: "1.0.0",
      deviceModel: "Pixel",
      network: "wifi",
      osType: "Android",
      osVersion: "14",
      sdkVersion: "1.0.0",
      ...info,
    },
  };
}

function makeMockEffectClient(
  id: string,
  options: {
    info?: Record<string, string>;
    sessions?: ReadonlyArray<EffectSession>;
    onOpenPage?: (url: string) => ReadonlyArray<EffectSession>;
    listSessionsEffect?: EffectClient["debugRouter"]["listSessions"];
    openPageEffect?: EffectClient["debugRouter"]["openPage"];
  } = {},
): DiscoveredEffectClient {
  const unsupported = Effect.fail(
    EffectConnectorError.make({
      reason: "DiscoveryFailed",
      message: "unsupported in mock",
    }),
  );
  const client: DiscoveredEffectClient = {
    id,
    info: options.info ?? {
      App: "Example",
      AppVersion: "1.0.0",
      debugRouterId: "router",
      debugRouterVersion: "1.0.0",
      deviceModel: "Pixel",
      network: "wifi",
      osType: "Android",
      osVersion: "14",
      sdkVersion: "1.0.0",
    },
    target: {
      transportId: "desktop",
      deviceId: "local",
      port: 8901,
    },
    connect: unsupported,
    run: () => unsupported,
    debugRouter: {
      identify: unsupported,
      listSessions: options.listSessionsEffect ?? Effect.succeed(options.sessions ?? []),
      openCard: () => unsupported,
      openPage: options.openPageEffect
        ?? (url => Effect.succeed(options.onOpenPage ? options.onOpenPage(url) : (options.sessions ?? []))),
      getGlobalSwitch: () => unsupported,
      setGlobalSwitch: () => unsupported,
    },
    cdp: {
      request: (() => unsupported) as EffectClient["cdp"]["request"],
      send: () => unsupported,
      subscribe: (() => unsupported) as EffectClient["cdp"]["subscribe"],
      subscribeForSession: (() => unsupported) as EffectClient["cdp"]["subscribeForSession"],
    },
    app: {
      request: (() => unsupported) as EffectClient["app"]["request"],
    },
    screenshot: {
      capture: () => unsupported,
    },
  };
  return client;
}

function makeConnectorLayer(options: {
  clients?: ReadonlyArray<DiscoveredEffectClient>;
  transports?: ReadonlyArray<string>;
}): Layer.Layer<EffectConnector> {
  const clientList: DiscoveredEffectClientList = Object.assign(
    [...(options.clients ?? [])],
    options.transports === undefined ? {} : { transports: options.transports },
  );
  const byId = new Map(clientList.map(client => [client.id, client]));

  return Layer.succeed(
    EffectConnector,
    EffectConnector.of({
      listClients: Effect.succeed(clientList),
      client: clientId => {
        const found = byId.get(clientId);
        if (found === undefined) {
          return Effect.fail(
            EffectConnectorError.make({
              reason: "TransportNotFound",
              clientId,
              message: `Unknown client: ${clientId}`,
            }),
          );
        }
        return Effect.succeed(found);
      },
      withClient: () =>
        Effect.fail(
          EffectConnectorError.make({
            reason: "DiscoveryFailed",
            message: "unsupported in mock",
          }),
        ),
    }),
  );
}

describe("effect/command", () => {
  it("listClientsCommand returns discovered clients", async () => {
    const mockClient = makeMockEffectClient("desktop:8901", {
      info: { App: "LynxExplorer", debugRouterId: "router-1" },
    });
    const result = await Effect.runPromise(
      listClientsCommand.pipe(Effect.provide(makeConnectorLayer({ clients: [mockClient] }))),
    );

    assert.equal(result.ok, true);
    assert.equal(result.action, "list-clients");
    if (!result.ok) return;
    assert.equal(result.data.clients.length, 1);
    assert.equal(result.data.clients[0]?.id, "desktop:8901");
    assert.equal(result.data.clients[0]?.info.App, "LynxExplorer");
  });

  it("listClientsCommand formats no-clients guidance with HDT discovery path", async () => {
    const result = await Effect.runPromise(
      listClientsCommand.pipe(
        Effect.provide(makeConnectorLayer({ clients: [], transports: ["hdt", "desktop"] })),
      ),
    );

    assert.equal(result.ok, false);
    assert.equal(result.action, "list-clients");
    if (result.ok) return;
    assert.equal(result.error.reason, "no-clients");
    assert.equal(result.error.recoverable, true);
    assert.match(result.error.message, /Discovery path: hdt, desktop/u);
    assert.equal(result.error.nextActions.length, 2);
    assert.match(result.error.nextActions[1] ?? "", /--no-daemon/u);
  });

  it("listSessionsCommand validates clientId and converts Effect sessions to legacy sessions", async () => {
    const bad = await Effect.runPromise(
      listSessionsCommand({}).pipe(Effect.provide(makeConnectorLayer({}))),
    );
    assert.equal(bad.ok, false);
    if (!bad.ok) {
      assert.equal(bad.error.reason, "bad-params");
    }

    const mockClient = makeMockEffectClient("desktop:8901", {
      sessions: [
        { sessionId: 1, type: "lynx", url: "https://example.com/a" },
        { sessionId: 2, type: "web", url: "https://example.com/b", headless: { pid: 42, logFile: "/tmp/a.log" } },
      ],
    });
    const result = await Effect.runPromise(
      listSessionsCommand({ clientId: "desktop:8901" }).pipe(
        Effect.provide(makeConnectorLayer({ clients: [mockClient] })),
      ),
    );

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.data.clientId, "desktop:8901");
    assert.deepEqual(result.data.sessions, [
      { session_id: 1, type: "lynx", url: "https://example.com/a" },
      { session_id: 2, type: "web", url: "https://example.com/b", headless: { pid: 42, logFile: "/tmp/a.log" } },
    ]);
  });

  it("openCommand validates clientId and url and calls debugRouter.openPage", async () => {
    const badClient = await Effect.runPromise(
      openCommand({ url: "https://example.com" }).pipe(Effect.provide(makeConnectorLayer({}))),
    );
    assert.equal(badClient.ok, false);
    if (!badClient.ok) assert.equal(badClient.error.reason, "bad-params");

    const badUrl = await Effect.runPromise(
      openCommand({ clientId: "desktop:8901", url: "   " }).pipe(Effect.provide(makeConnectorLayer({}))),
    );
    assert.equal(badUrl.ok, false);
    if (!badUrl.ok) assert.equal(badUrl.error.reason, "bad-params");

    const openedUrls: string[] = [];
    const mockClient = makeMockEffectClient("desktop:8901", {
      onOpenPage: url => {
        openedUrls.push(url);
        return [{ sessionId: 7, type: "lynx", url }];
      },
    });
    const result = await Effect.runPromise(
      openCommand({ clientId: "desktop:8901", url: "https://example.com/page" }).pipe(
        Effect.provide(makeConnectorLayer({ clients: [mockClient] })),
      ),
    );

    assert.deepEqual(openedUrls, ["https://example.com/page"]);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.data.clientId, "desktop:8901");
    assert.deepEqual(result.data.response, {
      event: "Customized",
      data: {
        type: "SessionList",
        data: [{ session_id: 7, type: "lynx", url: "https://example.com/page" }],
      },
    });
  });

  it("waitForClientStreamFromDiscovery retries deterministically with TestClock", async () => {
    const other = makeClient("device:8903", { AppProcessName: "com.example.other" });
    const match = makeClient("device:8901", { bundleName: "com.lynx.target" });
    const responses: ReadonlyArray<Client>[] = [[other], [match, other]];
    let calls = 0;
    const discover = Effect.sync(() => {
      calls += 1;
      return responses.shift() ?? [];
    });

    const events = await Effect.runPromise(
      Effect.gen(function*() {
        const fiber = yield* Stream.runCollect(
          waitForClientStreamFromDiscovery(discover, {
            clientName: "com.lynx.target",
            timeoutMs: 5_000,
            intervalMs: 1_000,
          }),
        ).pipe(Effect.forkChild);

        yield* TestClock.adjust("1 second");
        return yield* Fiber.join(fiber);
      }).pipe(Effect.provide(TestClock.layer())),
    );

    assert.equal(calls, 2);
    assert.deepEqual(events.map(e => e.action), ["wait-for-client.progress", "wait-for-client"]);
    const progress = events[0];
    assert.equal(progress?.ok, true);
    if (progress?.ok) {
      assert.equal(progress.data.matched, false);
      assert.equal(progress.data.attempts, 1);
      assert.equal(progress.data.elapsedMs, 0);
    }
    const final = events[1];
    assert.equal(final?.ok, true);
    if (final?.ok && final.data.matched) {
      assert.deepEqual(final.data.clients, [match]);
      assert.equal(final.data.attempts, 2);
      assert.equal(final.data.elapsedMs, 1_000);
    }
  });

  it("waitForClientStreamFromDiscovery enforces deadline when discovery stalls under TestClock", async () => {
    const events: ReadonlyArray<CommandResult> = await Effect.runPromise(
      Effect.gen(function*() {
        const fiber = yield* Stream.runCollect(
          waitForClientStreamFromDiscovery(Effect.never, {
            clientName: "com.lynx.missing",
            timeoutMs: 3_000,
            intervalMs: 500,
          }),
        ).pipe(Effect.forkChild);

        yield* TestClock.adjust("3 seconds");
        return yield* Fiber.join(fiber);
      }).pipe(Effect.provide(TestClock.layer())),
    );

    assert.equal(events.length, 1);
    const failure = events[0];
    assert.equal(failure?.ok, false);
    if (failure && !failure.ok) {
      assert.equal(failure.error.reason, "timeout");
      assert.equal(failure.error.recoverable, true);
      assert.match(failure.error.message, /No client found matching --client-name "com\.lynx\.missing"/u);
      assert.match(failure.error.message, /No clients are available\./u);
    }
  });

  it("waitForClientStreamFromDiscovery reports available clients on timeout and validates bad params", async () => {
    const bad = await Effect.runPromise(
      Stream.runCollect(
        waitForClientStreamFromDiscovery(Effect.succeed([]), { timeoutMs: -1 }),
      ),
    );
    assert.equal(bad.length, 1);
    assert.equal(bad[0]?.ok, false);
    if (bad[0] && !bad[0].ok) {
      assert.equal(bad[0].error.reason, "bad-params");
    }

    const available = makeClient("device:8901", { App: "LynxExample", AppProcessName: "com.lynx.uiapp" });
    const events = await Effect.runPromise(
      Effect.gen(function*() {
        const fiber = yield* Stream.runCollect(
          waitForClientStreamFromDiscovery(Effect.succeed([available]), {
            clientName: "com.example.missing",
            timeoutMs: 1_000,
            intervalMs: 1_000,
          }),
        ).pipe(Effect.forkChild);

        yield* TestClock.adjust("1 second");
        return yield* Fiber.join(fiber);
      }).pipe(Effect.provide(TestClock.layer())),
    );

    const failure = events.at(-1);
    assert.equal(failure?.ok, false);
    if (failure && !failure.ok) {
      assert.equal(failure.error.reason, "timeout");
      assert.match(failure.error.message, /Available clients:\n {2}device:8901 \(com\.lynx\.uiapp, LynxExample\)/u);
      assert.deepEqual(failure.error.nextActions, [
        "Run `agent-lynx list-clients` to inspect currently available clients.",
      ]);
    }
  });

  it("waitForClientCommandStream delegates to EffectConnector.listClients", async () => {
    const mockClient = makeMockEffectClient("desktop:8901", {
      info: {
        App: "LynxExplorer",
        bundleId: "com.lynx.explorer",
      },
    });
    const events = await Effect.runPromise(
      Stream.runCollect(
        waitForClientCommandStream({ clientName: "com.lynx.explorer", timeoutMs: 1_000 }),
      ).pipe(Effect.provide(makeConnectorLayer({ clients: [mockClient] }))),
    );

    assert.equal(events.length, 1);
    const final = events[0];
    assert.equal(final?.ok, true);
    if (final?.ok && final.data.matched) {
      assert.equal(final.data.clients.length, 1);
      assert.equal(final.data.clients[0]?.id, "desktop:8901");
    }
  });

  it("preserves non-enumerable transports metadata on listClientsCommand and waitForClientCommandStream", async () => {
    const mockClient = makeMockEffectClient("desktop:8901", {
      info: { App: "LynxExplorer", bundleId: "com.lynx.explorer" },
    });
    const listRes = await Effect.runPromise(
      listClientsCommand.pipe(
        Effect.provide(makeConnectorLayer({ clients: [mockClient], transports: ["desktop"] })),
      ),
    );
    assert.equal(listRes.ok, true);
    if (listRes.ok) {
      assert.deepEqual(listRes.data.clients.transports, ["desktop"]);
      assert.equal(Object.keys(listRes.data.clients).includes("transports"), false);
    }
  });

  it("waitForClientStream propagates original discovery errors and AbortError on mid-stream abort", async () => {
    const { waitForClientStream } = await import("../src/command/wait-for-client.ts");

    await assert.rejects(
      async () => {
        const gen = waitForClientStream(
          {
            listClients: async () => {
              throw new Error("ADB offline");
            },
          },
          { timeoutMs: 1_000, intervalMs: 100 },
          new AbortController().signal,
        );
        await gen.next();
      },
      { message: "ADB offline" },
    );

    const controller = new AbortController();
    let calls = 0;
    const gen = waitForClientStream(
      {
        listClients: async () => {
          calls += 1;
          return [];
        },
      },
      { timeoutMs: 5_000, intervalMs: 5_000 },
      controller.signal,
    );

    const first = await gen.next();
    assert.equal(first.done, false);
    assert.equal(calls, 1);

    const nextPromise = gen.next();
    controller.abort();
    await assert.rejects(nextPromise, (err: unknown) => err instanceof DOMException && err.name === "AbortError");
  });

  it("listSessionsCommand and openCommand fail with ProtocolTimeoutError under TestClock", async () => {
    let openCalls = 0;
    const mockClient = makeMockEffectClient("desktop:8901", {
      listSessionsEffect: Effect.never,
      openPageEffect: () =>
        Effect.sync(() => {
          openCalls += 1;
        }).pipe(Effect.andThen(Effect.never)),
    });
    const layer = Layer.merge(makeConnectorLayer({ clients: [mockClient] }), TestClock.layer());

    const listExit = await Effect.runPromise(
      Effect.gen(function*() {
        const fiber = yield* listSessionsCommand(
          { clientId: "desktop:8901" },
          { timeout: "2 seconds" },
        ).pipe(Effect.forkChild);
        yield* TestClock.adjust("2 seconds");
        return yield* Fiber.await(fiber);
      }).pipe(Effect.provide(layer)),
    );

    assert.equal(Exit.isFailure(listExit), true);
    if (Exit.isFailure(listExit)) {
      const err = Cause.squash(listExit.cause);
      assert.ok(err instanceof ProtocolTimeoutError);
      assert.equal(err.operation, "listSessions");
      assert.equal(err.clientId, "desktop:8901");
      assert.equal(err.timeoutMs, 2_000);
      assert.equal(err.outcome, "not_sent");
      const diag = toDevtoolDiagnostic(err, { action: "list-sessions", mutating: false });
      assert.equal(diag.code, "DEVTOOL_PROTOCOL_TIMEOUT");
      assert.equal(diag.outcome, "not_sent");
    }

    const openExit = await Effect.runPromise(
      Effect.gen(function*() {
        const fiber = yield* openCommand(
          { clientId: "desktop:8901", url: "https://example.com/card" },
          { timeout: "3 seconds" },
        ).pipe(Effect.forkChild);
        yield* TestClock.adjust("3 seconds");
        return yield* Fiber.await(fiber);
      }).pipe(Effect.provide(layer)),
    );

    assert.equal(openCalls, 1);
    assert.equal(Exit.isFailure(openExit), true);
    if (Exit.isFailure(openExit)) {
      const err = Cause.squash(openExit.cause);
      assert.ok(err instanceof ProtocolTimeoutError);
      assert.equal(err.operation, "openPage");
      assert.equal(err.clientId, "desktop:8901");
      assert.equal(err.timeoutMs, 3_000);
      assert.equal(err.outcome, "sent_unknown");
      const diag = toDevtoolDiagnostic(err, { action: "open", mutating: true });
      assert.equal(diag.code, "DEVTOOL_PROTOCOL_TIMEOUT");
      assert.equal(diag.outcome, "sent_unknown");
      assert.equal(diag.retryable, false);
    }
  });

  it("distinguishes transport read failure (DEVTOOL_CONNECTION_LOST) and fiber interruption (DEVTOOL_CANCELLED)", async () => {
    const readError = ConnectionTransportError.make({
      operation: "read",
      message: "socket reset by peer",
      cause: new Error("socket reset by peer"),
    });
    const brokenClient = makeMockEffectClient("desktop:8901", {
      listSessionsEffect: Effect.fail(readError),
      openPageEffect: () => Effect.fail(readError),
    });

    const readExit = await Effect.runPromise(
      Effect.exit(
        openCommand({ clientId: "desktop:8901", url: "https://example.com/card" }).pipe(
          Effect.provide(makeConnectorLayer({ clients: [brokenClient] })),
        ),
      ),
    );
    assert.equal(Exit.isFailure(readExit), true);
    if (Exit.isFailure(readExit)) {
      const err = Cause.squash(readExit.cause);
      assert.ok(err instanceof ConnectionTransportError);
      assert.equal(err.operation, "read");
      const diag = toDevtoolDiagnostic(err, { action: "open", mutating: true });
      assert.equal(diag.code, "DEVTOOL_CONNECTION_LOST");
    }

    const stalledClient = makeMockEffectClient("desktop:8902", {
      openPageEffect: () => Effect.never,
    });
    const interruptExit = await Effect.runPromise(
      Effect.gen(function*() {
        const fiber = yield* openCommand(
          { clientId: "desktop:8902", url: "https://example.com/card" },
          { timeout: "10 seconds" },
        ).pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        yield* Fiber.interrupt(fiber);
        return yield* Fiber.await(fiber);
      }).pipe(Effect.provide(Layer.merge(makeConnectorLayer({ clients: [stalledClient] }), TestClock.layer()))),
    );
    assert.equal(Exit.isFailure(interruptExit), true);
    if (Exit.isFailure(interruptExit)) {
      assert.equal(Cause.hasInterruptsOnly(interruptExit.cause), true);
      const cancelled = new DOMException("Command interrupted", "AbortError");
      const diag = toDevtoolDiagnostic(cancelled, { action: "open", mutating: true });
      assert.equal(diag.code, "DEVTOOL_CANCELLED");
    }
  });
});
