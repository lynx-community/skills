// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Clock, Duration, Effect, Option, Stream } from "effect";
import type { CommandData, CommandParams, StreamCommandEvent, StreamCommandParams } from "../command/contract.ts";
import { type CommandFailure, type CommandResult, fail, ok } from "../command/result.ts";
import { type Client, withTransports } from "../transport/transport.ts";
import type { ListSessionResponse, Session } from "../types.ts";
import type { ConnectionError } from "./connection.ts";
import {
  type DiscoveredEffectClient,
  type EffectClientRunError,
  EffectConnector,
  type EffectConnectorError,
} from "./connector.ts";
import type * as DebugRouter from "./debug-router.ts";
import { ProtocolTimeoutError } from "./diagnostics.ts";

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_INTERVAL_MS = 1_000;
const DEFAULT_COMMAND_PROTOCOL_TIMEOUT: Duration.Input = "10 seconds";

const noClientsSummary = "No Lynx DevTool clients were found.";
const noClientsHelp = [
  "Try these steps:",
  "1. Make sure the target device/simulator and app are running.",
  "2. If the app is still launching, run `agent-lynx wait-for-client` instead of polling `list-clients`.",
  "3. If this is unexpected, rerun with `DEBUG='devtool-mcp-server:connector*'` or try `--no-daemon`.",
  "",
  "Run `agent-lynx skills get lynx-devtool`, then read `references/troubleshooting/symptoms.md#list-clients-returns-` relative to the reported Skill directory.",
].join("\n");

function toLegacyClient(client: DiscoveredEffectClient): Client {
  return {
    id: client.id,
    info: client.info as Client["info"],
  };
}

function toLegacySession(session: DebugRouter.Session): Session {
  const legacy: Session & { headless?: DebugRouter.Session["headless"] } = {
    session_id: session.sessionId,
    type: session.type as Session["type"],
    url: session.url,
  };
  if (session.headless !== undefined) {
    legacy.headless = session.headless;
  }
  return legacy;
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function uniqueNonEmptyStrings(values: ReadonlyArray<unknown>): string[] {
  return Array.from(
    new Set(
      values
        .filter((value): value is string => typeof value === "string")
        .map(value => value.trim())
        .filter(Boolean),
    ),
  );
}

function getClientNames(client: Client): string[] {
  return uniqueNonEmptyStrings([
    client.info.AppProcessName,
    client.info.bundleId,
    client.info.bundleName,
    client.info.App,
  ]);
}

function formatClientForError(client: Client): string {
  const names = getClientNames(client);
  const suffix = names.length > 0 ? ` (${names.join(", ")})` : "";
  return `  ${client.id}${suffix}`;
}

function selectClients(clients: Client[], clientName: string | undefined): Client[] {
  if (clientName === undefined) return clients.slice(0, 1);
  return clients.filter(client => getClientNames(client).includes(clientName));
}

function timeoutMessage(clientName: string | undefined, clients: Client[]): string {
  if (clientName !== undefined) {
    const availableClients = clients
      .map(formatClientForError)
      .join("\n");
    return `No client found matching --client-name "${clientName}".`
      + (availableClients ? `\nAvailable clients:\n${availableClients}` : "\nNo clients are available.");
  }
  return "No Lynx DevTool clients were found before timeout.";
}

function makeTimeoutFailure(clientName: string | undefined, lastClients: Client[]): CommandFailure {
  return fail("wait-for-client", timeoutMessage(clientName, lastClients), {
    reason: "timeout",
    recoverable: true,
    nextActions: ["Run `agent-lynx list-clients` to inspect currently available clients."],
  });
}

export const listClientsCommand: Effect.Effect<
  CommandResult<CommandData<"list-clients">>,
  EffectConnectorError,
  EffectConnector
> = Effect.gen(function*() {
  const connector = yield* EffectConnector;
  const discovered = yield* connector.listClients;
  if (discovered.length === 0) {
    const transports = discovered.transports ?? [];
    const message = [
      noClientsSummary,
      ...(transports.length > 0 ? [`Discovery path: ${transports.join(", ")}`] : []),
      noClientsHelp,
    ].join("\n\n");
    return fail("list-clients", message, {
      reason: "no-clients",
      recoverable: true,
      nextActions: [
        "Make sure the target device/simulator and app are running, or run `agent-lynx wait-for-client` while launching.",
        "Retry with `--no-daemon` to run discovery in-process.",
      ],
    });
  }

  return ok("list-clients", {
    clients: withTransports(
      discovered.map(toLegacyClient),
      discovered.transports ? [...discovered.transports] : undefined,
    ),
  });
});

export interface CommandTimeoutOptions {
  readonly timeout?: Duration.Input;
}

export type CommandWorkflowError =
  | DebugRouter.DebugRouterError
  | ConnectionError
  | EffectClientRunError
  | ProtocolTimeoutError;

export const listSessionsCommand: (
  params: CommandParams<"list-sessions">,
  options?: CommandTimeoutOptions,
) => Effect.Effect<
  CommandResult<CommandData<"list-sessions">>,
  CommandWorkflowError,
  EffectConnector
> = Effect.fn("Command.listSessions")(
  function*(
    params: CommandParams<"list-sessions">,
    options?: CommandTimeoutOptions,
  ): Effect.fn.Return<
    CommandResult<CommandData<"list-sessions">>,
    CommandWorkflowError,
    EffectConnector
  > {
    const clientId = params.clientId;
    if (!clientId) {
      return fail("list-sessions", "clientId is required after target resolution.", { reason: "bad-params" });
    }

    const timeout = options?.timeout ?? DEFAULT_COMMAND_PROTOCOL_TIMEOUT;
    const connector = yield* EffectConnector;
    const client = yield* connector.client(clientId);
    const timeoutMs = Math.round(Duration.toMillis(Duration.fromInputUnsafe(timeout)));
    const sessions = yield* client.debugRouter.listSessions.pipe(
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () => {
          const message = `Timed out waiting for ListSession response after ${timeoutMs}ms`;
          return Effect.fail(
            ProtocolTimeoutError.make({
              operation: "listSessions",
              clientId,
              timeoutMs,
              outcome: "not_sent",
              message,
            }),
          );
        },
      }),
    );
    return ok("list-sessions", {
      clientId,
      sessions: sessions.map(toLegacySession),
    });
  },
);

export const openCommand: (
  params: CommandParams<"open">,
  options?: CommandTimeoutOptions,
) => Effect.Effect<
  CommandResult<CommandData<"open">>,
  CommandWorkflowError,
  EffectConnector
> = Effect.fn("Command.open")(
  function*(
    params: CommandParams<"open">,
    options?: CommandTimeoutOptions,
  ): Effect.fn.Return<
    CommandResult<CommandData<"open">>,
    CommandWorkflowError,
    EffectConnector
  > {
    const clientId = params.clientId;
    if (!clientId) {
      return fail("open", "clientId is required after target resolution.", { reason: "bad-params" });
    }
    if (typeof params.url !== "string" || params.url.trim() === "") {
      return fail("open", "url must be a non-empty string.", { reason: "bad-params" });
    }

    const timeout = options?.timeout ?? DEFAULT_COMMAND_PROTOCOL_TIMEOUT;
    const connector = yield* EffectConnector;
    const client = yield* connector.client(clientId);
    const timeoutMs = Math.round(Duration.toMillis(Duration.fromInputUnsafe(timeout)));
    const sessions = yield* client.debugRouter.openPage(params.url).pipe(
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () => {
          const message = `Timed out waiting for OpenCard SessionList after ${timeoutMs}ms`;
          return Effect.fail(
            ProtocolTimeoutError.make({
              operation: "openPage",
              clientId,
              timeoutMs,
              outcome: "sent_unknown",
              message,
            }),
          );
        },
      }),
    );
    const response: ListSessionResponse = {
      event: "Customized",
      data: {
        type: "SessionList",
        data: sessions.map(toLegacySession),
      },
    };
    return ok("open", { clientId, response });
  },
);

type WaitState =
  | { readonly phase: "discover"; readonly attempts: number; readonly lastClients: Client[] }
  | { readonly phase: "after-progress"; readonly attempts: number; readonly lastClients: Client[] }
  | { readonly phase: "done" };

export function waitForClientStreamFromDiscovery<E, R>(
  discover: Effect.Effect<ReadonlyArray<Client>, E, R>,
  params: StreamCommandParams<"wait-for-client">,
): Stream.Stream<CommandResult<StreamCommandEvent<"wait-for-client">>, E, R> {
  const rawClientName: unknown = params.clientName;
  if (rawClientName !== undefined && typeof rawClientName !== "string") {
    return Stream.make(
      fail("wait-for-client", "clientName must be a string when provided.", { reason: "bad-params" }),
    );
  }
  const clientName = rawClientName === "" ? undefined : rawClientName;
  const rawTimeoutMs: unknown = params.timeoutMs;
  const rawIntervalMs: unknown = params.intervalMs;
  const timeoutMs = rawTimeoutMs === undefined ? DEFAULT_TIMEOUT_MS : finiteNumber(rawTimeoutMs);
  const intervalMs = rawIntervalMs === undefined ? DEFAULT_INTERVAL_MS : finiteNumber(rawIntervalMs);
  if (timeoutMs === undefined || intervalMs === undefined || timeoutMs < 0 || intervalMs < 0) {
    return Stream.make(
      fail(
        "wait-for-client",
        "timeoutMs and intervalMs must be non-negative finite numbers when provided.",
        { reason: "bad-params" },
      ),
    );
  }

  return Stream.unwrap(
    Effect.gen(function*() {
      const startedAt = yield* Clock.currentTimeMillis;
      const deadline = startedAt + timeoutMs;

      const runDiscover = (
        attempts: number,
        lastClients: Client[],
      ): Effect.Effect<
        readonly [CommandResult<StreamCommandEvent<"wait-for-client">>, WaitState],
        E,
        R
      > =>
        Effect.gen(function*() {
          const now = yield* Clock.currentTimeMillis;
          const remainingMs = Math.max(0, deadline - now);
          const discovery = yield* discover.pipe(
            Effect.timeoutOption(Duration.millis(remainingMs)),
          );
          if (Option.isNone(discovery)) {
            return [makeTimeoutFailure(clientName, lastClients), { phase: "done" }] as const;
          }

          const nextClients = Array.isArray(discovery.value) ? discovery.value : [...discovery.value];
          const nextAttempts = attempts + 1;
          const matchedClients = selectClients(nextClients, clientName);
          const afterDiscovery = yield* Clock.currentTimeMillis;
          const elapsedMs = afterDiscovery - startedAt;

          if (matchedClients.length > 0) {
            const matchedEvent: CommandResult<StreamCommandEvent<"wait-for-client">> = ok("wait-for-client", {
              matched: true,
              clients: matchedClients,
              availableClients: nextClients,
              attempts: nextAttempts,
              elapsedMs,
            });
            return [matchedEvent, { phase: "done" }] as const;
          }

          const progressEvent: CommandResult<StreamCommandEvent<"wait-for-client">> = ok("wait-for-client.progress", {
            matched: false,
            availableClients: nextClients,
            attempts: nextAttempts,
            elapsedMs,
          });
          return [
            progressEvent,
            { phase: "after-progress", attempts: nextAttempts, lastClients: nextClients },
          ] as const;
        });

      const initialState: WaitState = { phase: "discover", attempts: 0, lastClients: [] };

      return Stream.unfold<
        WaitState,
        CommandResult<StreamCommandEvent<"wait-for-client">>,
        E,
        R
      >(initialState, state => {
        if (state.phase === "done") {
          return Effect.undefined;
        }
        if (state.phase === "discover") {
          return runDiscover(state.attempts, state.lastClients);
        }
        return Effect.gen(function*() {
          const now = yield* Clock.currentTimeMillis;
          if (now >= deadline) {
            return [makeTimeoutFailure(clientName, state.lastClients), { phase: "done" }] as const;
          }
          const sleepMs = Math.min(intervalMs, Math.max(0, deadline - now));
          yield* Effect.sleep(Duration.millis(sleepMs));
          return yield* runDiscover(state.attempts, state.lastClients);
        });
      });
    }),
  );
}

export function waitForClientCommandStream(
  params: StreamCommandParams<"wait-for-client">,
): Stream.Stream<
  CommandResult<StreamCommandEvent<"wait-for-client">>,
  EffectConnectorError,
  EffectConnector
> {
  const discover = Effect.gen(function*() {
    const connector = yield* EffectConnector;
    const clients = yield* connector.listClients;
    return withTransports(
      clients.map(toLegacyClient),
      clients.transports ? [...clients.transports] : undefined,
    );
  });
  return waitForClientStreamFromDiscovery(discover, params);
}
