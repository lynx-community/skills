// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import {
  Cause,
  Context,
  Deferred,
  type Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Ref,
  Schema,
  Scope,
  type Stream,
} from "effect";
import { ClientId, type ClientTarget } from "../client-id.ts";
import { DaemonTransport } from "../transport/daemon.ts";
import { HDTTransport } from "../transport/hdt.ts";
import {
  type Client,
  isClientTransport,
  isTargetTransport,
  requireNumericPort,
  type TargetTransport,
  type Transport,
  type TransportTarget,
} from "../transport/transport.ts";
import * as App from "./app.ts";
import { connectLegacyTransport, type LegacyTransportConnectError } from "./bridge.ts";
import * as Cdp from "./cdp.ts";
import { type ConnectionPoolError, type ConnectionPoolService, makeConnectionPool } from "./connection-pool.ts";
import { type ConnectionError, ProtocolConnection } from "./connection.ts";
import * as DebugRouter from "./debug-router.ts";
import * as Screenshot from "./screenshot.ts";

const DEFAULT_REGISTER_TIMEOUT: Duration.Input = "5 seconds";

export class EffectConnectorError extends Schema.TaggedError<EffectConnectorError, { readonly brand: unique symbol }>()(
  "EffectConnectorError",
  {
    reason: Schema.Literals([
      "InvalidClientId",
      "TransportNotFound",
      "ConflictingTransports",
      "DiscoveryFailed",
    ]),
    clientId: Schema.optionalKey(Schema.String),
    transportId: Schema.optionalKey(Schema.String),
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

export interface EffectClientTarget {
  readonly transportId: string;
  readonly deviceId: string;
  readonly port: ClientTarget;
}

export type EffectClientRunError = EffectConnectorError | LegacyTransportConnectError | ConnectionPoolError;

export interface BoundDebugRouter {
  readonly identify: Effect.Effect<
    DebugRouter.AppInfo,
    DebugRouter.DebugRouterError | ConnectionError | EffectClientRunError
  >;
  readonly listSessions: Effect.Effect<
    ReadonlyArray<DebugRouter.Session>,
    DebugRouter.DebugRouterError | ConnectionError | EffectClientRunError
  >;
  readonly openCard: (
    url: string,
  ) => Effect.Effect<
    ReadonlyArray<DebugRouter.Session>,
    DebugRouter.DebugRouterError | ConnectionError | EffectClientRunError
  >;
  readonly openPage: (
    url: string,
  ) => Effect.Effect<
    ReadonlyArray<DebugRouter.Session>,
    DebugRouter.DebugRouterError | ConnectionError | EffectClientRunError
  >;
  readonly getGlobalSwitch: (
    key: DebugRouter.GlobalSwitchKey,
  ) => Effect.Effect<boolean, DebugRouter.DebugRouterError | ConnectionError | EffectClientRunError>;
  readonly getGlobalSwitchOrFalse: (
    key: DebugRouter.GlobalSwitchKey,
  ) => Effect.Effect<boolean, DebugRouter.DebugRouterError | ConnectionError | EffectClientRunError>;
  readonly setGlobalSwitch: (
    key: DebugRouter.GlobalSwitchKey,
    value: boolean,
  ) => Effect.Effect<void, DebugRouter.DebugRouterError | ConnectionError | EffectClientRunError>;
}

export interface BoundCdpRequest {
  <A, R>(
    sessionId: number,
    method: string,
    options: Cdp.CdpRequestOptions & { readonly schema: Schema.ConstraintDecoder<A, R> },
  ): Effect.Effect<
    A,
    Cdp.CdpError | ConnectionError | EffectClientRunError,
    Exclude<Exclude<R, ProtocolConnection>, Scope.Scope>
  >;
  (
    sessionId: number,
    method: string,
    options?: Cdp.CdpRequestOptions,
  ): Effect.Effect<unknown, Cdp.CdpError | ConnectionError | EffectClientRunError>;
}

export interface BoundCdpSubscribe {
  <A, R>(
    method: string,
    schema: Schema.ConstraintDecoder<A, R>,
  ): Effect.Effect<
    Stream.Stream<A, Cdp.CdpEventError | ConnectionError, R>,
    ConnectionError | EffectClientRunError,
    Scope.Scope
  >;
  <A, R>(
    method: string,
    options: { readonly sessionId?: number; readonly schema: Schema.ConstraintDecoder<A, R> },
  ): Effect.Effect<
    Stream.Stream<A, Cdp.CdpEventError | ConnectionError, R>,
    ConnectionError | EffectClientRunError,
    Scope.Scope
  >;
  (
    method: string,
    options?: { readonly sessionId?: number },
  ): Effect.Effect<
    Stream.Stream<unknown, Cdp.CdpEventError | ConnectionError>,
    ConnectionError | EffectClientRunError,
    Scope.Scope
  >;
}

export interface BoundCdpSubscribeForSession {
  <A, R>(
    sessionId: number,
    method: string,
    schema: Schema.ConstraintDecoder<A, R>,
  ): Effect.Effect<
    Stream.Stream<A, Cdp.CdpEventError | ConnectionError, R>,
    ConnectionError | EffectClientRunError,
    Scope.Scope
  >;
  (
    sessionId: number,
    method: string,
  ): Effect.Effect<
    Stream.Stream<unknown, Cdp.CdpEventError | ConnectionError>,
    ConnectionError | EffectClientRunError,
    Scope.Scope
  >;
}

/**
 * Bound CDP convenience helpers.
 *
 * Note: `request` and `send` run in an isolated scoped connection, while `subscribe` /
 * `subscribeForSession` attach a connection to the caller's `Scope`. On direct
 * single-connection DebugRouter transports, combine subscriptions and requests on one
 * physical socket via `client.run(Effect.gen(...))` with unbound `Cdp.*` functions.
 */
export interface BoundCdp {
  readonly request: BoundCdpRequest;
  readonly send: (
    sessionId: number,
    method: string,
    options?: Cdp.CdpRequestOptions,
  ) => Effect.Effect<void, Cdp.CdpError | ConnectionError | EffectClientRunError>;
  readonly subscribe: BoundCdpSubscribe;
  readonly subscribeForSession: BoundCdpSubscribeForSession;
}

export interface BoundAppRequest {
  <A, R>(
    method: string,
    options: App.AppRequestOptions & { readonly schema: Schema.ConstraintDecoder<A, R> },
  ): Effect.Effect<
    A,
    App.AppError | ConnectionError | EffectClientRunError,
    Exclude<Exclude<R, ProtocolConnection>, Scope.Scope>
  >;
  (
    method: string,
    options?: App.AppRequestOptions,
  ): Effect.Effect<unknown, App.AppError | ConnectionError | EffectClientRunError>;
}

export interface BoundApp {
  readonly request: BoundAppRequest;
}

export interface BoundScreenshot {
  readonly capture: (
    sessionId: number,
    options?: Screenshot.CaptureOptions,
  ) => Effect.Effect<
    Screenshot.CapturedScreenshot,
    | Cdp.CdpError
    | Cdp.CdpEventError
    | ConnectionError
    | Cause.NoSuchElementError
    | Cause.TimeoutError
    | EffectClientRunError
  >;
}

export interface EffectClient {
  readonly id: string;
  readonly target: EffectClientTarget;
  readonly connect: Effect.Effect<ProtocolConnection["Service"], EffectClientRunError, Scope.Scope>;
  readonly run: <A, E, R>(
    program: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | EffectClientRunError, Exclude<Exclude<R, ProtocolConnection>, Scope.Scope>>;
  readonly debugRouter: BoundDebugRouter;
  readonly cdp: BoundCdp;
  readonly app: BoundApp;
  readonly screenshot: BoundScreenshot;
}

export interface DiscoveredEffectClient extends EffectClient {
  readonly info: Record<string, string>;
}

export type DiscoveredEffectClientList = ReadonlyArray<DiscoveredEffectClient> & {
  readonly transports?: ReadonlyArray<string>;
};

export interface EffectConnectorService {
  readonly listClients: Effect.Effect<DiscoveredEffectClientList, EffectConnectorError>;
  readonly client: (clientId: string) => Effect.Effect<EffectClient, EffectConnectorError>;
  readonly withClient: <A, E, R>(
    clientId: string,
    program: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | EffectClientRunError, Exclude<Exclude<R, ProtocolConnection>, Scope.Scope>>;
}

export class EffectConnector extends Context.Service<EffectConnector, EffectConnectorService>()(
  "@lynx-js/devtool-connector/effect/connector/EffectConnector",
) {}

export interface EffectConnectorOptions {
  readonly setupTimeout?: Duration.Input;
  readonly registerTimeout?: Duration.Input;
  readonly identifyTimeout?: Duration.Input;
  readonly idleGrace?: Duration.Input;
  readonly pool?: ConnectionPoolService;
  readonly listAvailableTargets?: (
    transport: TargetTransport,
  ) => Effect.Effect<ReadonlyArray<TransportTarget>, EffectConnectorError>;
  readonly connectTarget?: (
    transport: Transport,
    target: EffectClientTarget,
  ) => Effect.Effect<ProtocolConnection["Service"], EffectClientRunError, Scope.Scope>;
}

export interface LayerFromTransportsOptions extends EffectConnectorOptions {
  readonly closeTransportsOnRelease?: boolean;
}

function isSpecScopedTransport(transport: Transport): boolean {
  return typeof transport.id === "string" && ClientId.parseTransportId(transport.id).spec !== undefined;
}

function attachTransports(
  entries: DiscoveredEffectClient[],
  transports: ReadonlyArray<string> | undefined,
): DiscoveredEffectClientList {
  if (transports !== undefined) {
    Object.defineProperty(entries, "transports", {
      value: [...transports],
      enumerable: false,
      configurable: true,
    });
  }
  return entries;
}

function formatCauseMessage(cause: unknown): string {
  if (typeof cause === "object" && cause !== null && "message" in cause && typeof cause.message === "string") {
    return cause.message;
  }
  return String(cause);
}

function isMeaningfulProbeError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("_tag" in error)) {
    return false;
  }
  const tagged = error as { readonly _tag: unknown; readonly reason?: unknown };
  switch (tagged._tag) {
    case "LegacyTransportConnectError":
      return tagged.reason === "ConnectTimeout";
    case "ConnectionPoolError":
      return (
        tagged.reason === "SetupTimeout"
        || tagged.reason === "RegisterTimeout"
        || tagged.reason === "DisposalFailed"
      );
    case "EffectTransportError":
      return tagged.reason === "ConnectTimeout";
    case "TimeoutError":
      return true;
    case "DebugRouterError":
      return tagged.reason === "MalformedResponse";
    default:
      return false;
  }
}

/**
 * Constructs an `EffectConnectorService` backed by the provided `Transport` instances.
 *
 * Preserves `Connector` transport exclusivity and `listClients()` discovery authority rules,
 * coalescing concurrent `listClients` calls into a single in-flight scan.
 */
export const makeEffectConnector: (
  transports: ReadonlyArray<Transport>,
  options?: EffectConnectorOptions,
) => Effect.Effect<EffectConnectorService, EffectConnectorError> = Effect.fn("EffectConnector.make")(
  function*(
    transports: ReadonlyArray<Transport>,
    options: EffectConnectorOptions = {},
  ): Effect.fn.Return<EffectConnectorService, EffectConnectorError> {
    const daemonTransports = transports.filter((t): t is DaemonTransport => t instanceof DaemonTransport);
    if (daemonTransports.length > 0 && transports.length > 1) {
      return yield* EffectConnectorError.make({
        reason: "ConflictingTransports",
        message: "DaemonTransport cannot be combined with other transports in the same EffectConnector.",
      });
    }

    const daemonTransport = daemonTransports[0];
    const hdtTransports = transports.filter((t): t is HDTTransport => t instanceof HDTTransport);
    const registerTimeout = options.registerTimeout ?? options.identifyTimeout ?? DEFAULT_REGISTER_TIMEOUT;

    const pool: ConnectionPoolService | undefined = options.pool
      ?? (daemonTransport === undefined && options.connectTarget === undefined
        ? yield* makeConnectionPool({
          setupTimeout: options.setupTimeout ?? "5 seconds",
          registerTimeout,
          idleGrace: options.idleGrace ?? "100 millis",
        }).pipe(Effect.provideService(Scope.Scope, Scope.makeUnsafe()))
        : undefined);

    const connectTarget = options.connectTarget
      ?? ((
        transport: Transport,
        target: EffectClientTarget,
      ): Effect.Effect<ProtocolConnection["Service"], EffectClientRunError, Scope.Scope> => {
        if (!(transport instanceof DaemonTransport) && pool !== undefined) {
          return pool.lease({
            transport,
            deviceId: target.deviceId,
            port: target.port,
            requireRegister: false,
          }).pipe(Effect.map(lease => lease.connection));
        }
        return connectLegacyTransport(transport, {
          ...(transport instanceof DaemonTransport ? { transportId: target.transportId } : {}),
          deviceId: target.deviceId,
          port: target.port,
          ...(options.setupTimeout === undefined ? {} : { setupTimeout: options.setupTimeout }),
        }).pipe(
          Effect.map(connection => ({
            ...connection,
            protocolClientId: target.port,
          })),
        );
      });

    const resolveTarget = (clientId: string): Effect.Effect<EffectClientTarget, EffectConnectorError> => {
      const parsed = ClientId.deserialize(clientId);
      if (parsed === null) {
        return Effect.fail(
          EffectConnectorError.make({
            reason: "InvalidClientId",
            clientId,
            message: `Invalid clientId: ${clientId}`,
          }),
        );
      }
      return Effect.succeed({
        transportId: parsed.transportId,
        deviceId: parsed.deviceId,
        port: parsed.port,
      });
    };

    const resolveTransport = (transportId: string): Effect.Effect<Transport, EffectConnectorError> => {
      if (daemonTransport !== undefined) {
        return Effect.succeed(daemonTransport);
      }
      const matched = transports.find(t => t.id === transportId);
      if (matched !== undefined) {
        return Effect.succeed(matched);
      }
      return Effect.fail(
        EffectConnectorError.make({
          reason: "TransportNotFound",
          transportId,
          message: `Transport with id "${transportId}" not found`,
        }),
      );
    };

    const identifyViaDaemon = (
      id: string,
      protocolClientId: ClientTarget,
      daemon: DaemonTransport,
    ): Effect.Effect<DebugRouter.AppInfo, DebugRouter.DebugRouterError | EffectConnectorError> =>
      Effect.gen(function*() {
        const rawClients = yield* Effect.tryPromise({
          try: () => daemon.listClients(),
          catch: cause =>
            EffectConnectorError.make({
              reason: "DiscoveryFailed",
              transportId: daemon.id,
              clientId: id,
              message: `DaemonTransport discovery failed while identifying ${id}: ${formatCauseMessage(cause)}`,
              cause,
            }),
        });
        const matched = rawClients.find(entry => entry.id === id);
        if (matched === undefined) {
          return yield* DebugRouter.DebugRouterError.make({
            reason: "RemoteError",
            operation: "identify",
            protocolClientId,
            message: `Client "${id}" was not found in daemon client registry`,
            cause: id,
          });
        }
        return yield* Schema.decodeEffect(DebugRouter.AppInfo)(matched.info).pipe(
          Effect.mapError(cause =>
            DebugRouter.DebugRouterError.make({
              reason: "MalformedResponse",
              operation: "identify",
              protocolClientId,
              message: `Invalid AppInfo returned by daemon for "${id}": ${formatCauseMessage(cause)}`,
              cause,
            })
          ),
        );
      });

    const buildClient = (id: string, target: EffectClientTarget, transport: Transport): EffectClient => {
      const connect: Effect.Effect<ProtocolConnection["Service"], EffectClientRunError, Scope.Scope> = connectTarget(
        transport,
        target,
      );

      const run = <A, E, R>(
        program: Effect.Effect<A, E, R>,
      ): Effect.Effect<A, E | EffectClientRunError, Exclude<Exclude<R, ProtocolConnection>, Scope.Scope>> =>
        Effect.scoped(
          program.pipe(Effect.provideServiceEffect(ProtocolConnection, connect)),
        );

      const debugRouter: BoundDebugRouter = {
        identify: transport instanceof DaemonTransport
          ? identifyViaDaemon(id, target.port, transport)
          : run(DebugRouter.identify()),
        listSessions: run(DebugRouter.listSessions()),
        openCard: url => run(DebugRouter.openCard(url)),
        openPage: url => run(DebugRouter.openPage(url)),
        getGlobalSwitch: key => run(DebugRouter.getGlobalSwitch(key)),
        getGlobalSwitchOrFalse: key => run(DebugRouter.getGlobalSwitchOrFalse(key)),
        setGlobalSwitch: (key, value) => run(DebugRouter.setGlobalSwitch(key, value)),
      };

      const cdpRequest = ((
        sessionId: number,
        method: string,
        requestOptions?: Cdp.CdpRequestOptions & { readonly schema?: Schema.ConstraintDecoder<unknown, never> },
      ) =>
        run(
          requestOptions?.schema !== undefined
            ? Cdp.request(sessionId, method, {
              ...requestOptions,
              schema: requestOptions.schema,
            })
            : Cdp.request(sessionId, method, requestOptions),
        )) as BoundCdpRequest;

      const cdpSubscribe = ((
        method: string,
        schemaOrOptions?:
          | Schema.ConstraintDecoder<unknown, never>
          | Cdp.CdpSubscribeOptions<unknown, never>,
      ) =>
        Cdp.subscribe(
          method,
          schemaOrOptions as Parameters<typeof Cdp.subscribe>[1],
        ).pipe(Effect.provideServiceEffect(ProtocolConnection, connect))) as BoundCdpSubscribe;

      const cdpSubscribeForSession = ((
        sessionId: number,
        method: string,
        schema?: Schema.ConstraintDecoder<unknown, never>,
      ) =>
        (schema === undefined
          ? Cdp.subscribeForSession(sessionId, method)
          : Cdp.subscribeForSession(sessionId, method, schema)).pipe(
            Effect.provideServiceEffect(ProtocolConnection, connect),
          )) as BoundCdpSubscribeForSession;

      const cdp: BoundCdp = {
        request: cdpRequest,
        send: (sessionId, method, sendOptions) => run(Cdp.send(sessionId, method, sendOptions)),
        subscribe: cdpSubscribe,
        subscribeForSession: cdpSubscribeForSession,
      };

      const appRequest = ((
        method: string,
        requestOptions?: App.AppRequestOptions & { readonly schema?: Schema.ConstraintDecoder<unknown, never> },
      ) =>
        run(
          requestOptions?.schema !== undefined
            ? App.request(method, {
              ...requestOptions,
              schema: requestOptions.schema,
            })
            : App.request(method, requestOptions),
        )) as BoundAppRequest;

      const app: BoundApp = {
        request: appRequest,
      };

      const screenshot: BoundScreenshot = {
        capture: (sessionId, captureOptions) => run(Screenshot.capture(sessionId, captureOptions)),
      };

      return {
        id,
        target,
        connect,
        run,
        debugRouter,
        cdp,
        app,
        screenshot,
      };
    };

    const client = Effect.fn("EffectConnector.client")(
      function*(clientId: string): Effect.fn.Return<EffectClient, EffectConnectorError> {
        const target = yield* resolveTarget(clientId);
        const transport = yield* resolveTransport(target.transportId);
        return buildClient(clientId, target, transport);
      },
    );

    const toDiscoveredClient = (
      rawClient: Client,
      fallbackTransport: Transport,
    ): DiscoveredEffectClient | undefined => {
      const parsed = ClientId.deserialize(rawClient.id);
      if (parsed === null) {
        return undefined;
      }
      const target: EffectClientTarget = {
        transportId: parsed.transportId,
        deviceId: parsed.deviceId,
        port: parsed.port,
      };
      const transport = daemonTransport
        ?? transports.find(t => t.id === parsed.transportId)
        ?? fallbackTransport;
      return {
        ...buildClient(rawClient.id, target, transport),
        info: { ...rawClient.info },
      };
    };

    type ProbeOutcome =
      | { readonly _tag: "Found"; readonly client: DiscoveredEffectClient }
      | { readonly _tag: "Refused" }
      | { readonly _tag: "Failed"; readonly cause: unknown };

    const probeSingleTarget = (
      transport: TargetTransport,
      target: TransportTarget,
    ): Effect.Effect<ProbeOutcome> =>
      Effect.gen(function*() {
        const numericPortResult = yield* Effect.try({
          try: () => requireNumericPort(target.port),
          catch: () => ({ _tag: "Refused" as const }),
        }).pipe(Effect.result);

        if (numericPortResult._tag === "Failure") {
          return { _tag: "Refused" as const };
        }
        const numericPort = numericPortResult.success;
        const clientTarget: EffectClientTarget = {
          transportId: transport.id,
          deviceId: target.deviceId,
          port: numericPort,
        };

        const maybeOutcome = yield* Effect.scoped(
          DebugRouter.identify().pipe(
            Effect.provideServiceEffect(
              ProtocolConnection,
              connectTarget(transport, clientTarget),
            ),
          ),
        ).pipe(
          Effect.map(info => ({ _tag: "Found" as const, info })),
          Effect.catch(error =>
            Effect.succeed(
              isMeaningfulProbeError(error)
                ? { _tag: "Failed" as const, cause: error }
                : { _tag: "Refused" as const },
            )
          ),
          Effect.timeoutOption(registerTimeout),
        );

        if (Option.isNone(maybeOutcome)) {
          return {
            _tag: "Failed" as const,
            cause: new Cause.TimeoutError(),
          };
        }
        if (maybeOutcome.value._tag === "Refused") {
          return { _tag: "Refused" as const };
        }
        if (maybeOutcome.value._tag === "Failed") {
          return maybeOutcome.value;
        }

        const id = ClientId.serialize(transport.id, target.deviceId, numericPort);
        return {
          _tag: "Found" as const,
          client: {
            ...buildClient(id, clientTarget, transport),
            info: { ...maybeOutcome.value.info },
          },
        };
      });

    const probeTargetsForTransport = (
      transport: TargetTransport,
      targets: ReadonlyArray<TransportTarget>,
    ): Effect.Effect<{
      readonly found: ReadonlyArray<DiscoveredEffectClient>;
      readonly failures: ReadonlyArray<unknown>;
    }> =>
      Effect.gen(function*() {
        if (targets.length === 0) {
          return { found: [], failures: [] };
        }
        const outcomes = yield* Effect.forEach(
          targets,
          target => probeSingleTarget(transport, target),
          { concurrency: "unbounded" },
        );
        const found: DiscoveredEffectClient[] = [];
        const failures: unknown[] = [];
        for (const outcome of outcomes) {
          if (outcome._tag === "Found") {
            found.push(outcome.client);
          } else if (outcome._tag === "Failed") {
            failures.push(outcome.cause);
          }
        }
        return { found, failures };
      });

    const dedupeDiscovered = (
      candidates: ReadonlyArray<DiscoveredEffectClient>,
    ): DiscoveredEffectClient[] => {
      const seen = new Set<string>();
      const merged: DiscoveredEffectClient[] = [];
      for (const entry of candidates) {
        if (seen.has(entry.id)) continue;
        seen.add(entry.id);
        merged.push(entry);
      }
      return merged;
    };

    const performDiscovery = Effect.fn("EffectConnector.discover")(
      function*(): Effect.fn.Return<DiscoveredEffectClientList, EffectConnectorError> {
        if (daemonTransport !== undefined) {
          const rawClients = yield* Effect.tryPromise({
            try: () => daemonTransport.listClients(),
            catch: cause =>
              EffectConnectorError.make({
                reason: "DiscoveryFailed",
                transportId: daemonTransport.id,
                message: `DaemonTransport discovery failed: ${formatCauseMessage(cause)}`,
                cause,
              }),
          });
          const discovered = dedupeDiscovered(
            rawClients
              .map(raw => toDiscoveredClient(raw, daemonTransport))
              .filter((entry): entry is DiscoveredEffectClient => entry !== undefined),
          );
          return attachTransports(discovered, rawClients.transports ?? [daemonTransport.id]);
        }

        const discoveryFailures: unknown[] = [];

        // 1. Try HDT transports first in direct mode.
        const hdtExits = yield* Effect.forEach(
          hdtTransports,
          transport =>
            Effect.tryPromise({
              try: () => transport.listClients(),
              catch: cause =>
                EffectConnectorError.make({
                  reason: "DiscoveryFailed",
                  transportId: transport.id,
                  message: `HDTTransport discovery failed: ${formatCauseMessage(cause)}`,
                  cause,
                }),
            }).pipe(
              Effect.map(clients => ({ transport, clients })),
              Effect.exit,
            ),
          { concurrency: "unbounded" },
        );

        const fulfilledHdt: Array<{ readonly transport: HDTTransport; readonly clients: ReadonlyArray<Client> }> = [];
        for (const exit of hdtExits) {
          if (Exit.isSuccess(exit)) {
            fulfilledHdt.push(exit.value);
          } else {
            discoveryFailures.push(exit.cause);
          }
        }
        const hdtProviders = fulfilledHdt.filter(entry => entry.clients.length > 0);
        const skipLocal = hdtProviders.length > 0;

        // 2. Query non-HDT ClientTransports and allowed TargetTransports.
        // Skip unscoped TargetTransports only when HDT returned active clients;
        // when HDT is empty or unavailable, fall back to local discovery.
        const clientListTransports = transports
          .filter(t => !(t instanceof HDTTransport))
          .filter(isClientTransport);
        const targetProbeTransports = transports
          .filter(isTargetTransport)
          .filter(t => !skipLocal || isSpecScopedTransport(t));

        const [clientListExits, targetListExits] = yield* Effect.all([
          Effect.forEach(
            clientListTransports,
            transport =>
              Effect.tryPromise({
                try: () => transport.listClients(),
                catch: cause =>
                  EffectConnectorError.make({
                    reason: "DiscoveryFailed",
                    transportId: transport.id,
                    message: `ClientTransport discovery failed: ${formatCauseMessage(cause)}`,
                    cause,
                  }),
              }).pipe(
                Effect.map(clients => ({ transport, clients })),
                Effect.exit,
              ),
            { concurrency: "unbounded" },
          ),
          Effect.forEach(
            targetProbeTransports,
            transport =>
              (options.listAvailableTargets !== undefined
                ? options.listAvailableTargets(transport)
                : Effect.tryPromise({
                  try: signal => transport.listAvailableTargets({ signal }),
                  catch: cause =>
                    EffectConnectorError.make({
                      reason: "DiscoveryFailed",
                      transportId: transport.id,
                      message: `TargetTransport discovery failed: ${formatCauseMessage(cause)}`,
                      cause,
                    }),
                })).pipe(
                  Effect.map(targets => ({ transport, targets })),
                  Effect.exit,
                ),
            { concurrency: "unbounded" },
          ),
        ], { concurrency: "unbounded" });

        const fulfilledClientLists: Array<{ readonly transport: Transport; readonly clients: ReadonlyArray<Client> }> =
          [];
        for (const exit of clientListExits) {
          if (Exit.isSuccess(exit)) {
            fulfilledClientLists.push(exit.value);
          } else {
            discoveryFailures.push(exit.cause);
          }
        }

        const fulfilledTargetLists: Array<{
          readonly transport: TargetTransport;
          readonly targets: ReadonlyArray<TransportTarget>;
        }> = [];
        for (const exit of targetListExits) {
          if (Exit.isSuccess(exit)) {
            fulfilledTargetLists.push(exit.value);
          } else {
            discoveryFailures.push(exit.cause);
          }
        }

        if (
          !skipLocal
          && fulfilledClientLists.length === 0
          && fulfilledTargetLists.length === 0
          && discoveryFailures.length > 0
        ) {
          return yield* EffectConnectorError.make({
            reason: "DiscoveryFailed",
            message:
              `Client discovery failed across all configured transports (${discoveryFailures.length} failure(s))`,
            cause: discoveryFailures[0],
          });
        }

        const nonEmptyTargetGroups = fulfilledTargetLists.filter(({ targets }) => targets.length > 0);
        const probeGroupResults = yield* Effect.forEach(
          nonEmptyTargetGroups,
          ({ transport, targets }) => probeTargetsForTransport(transport, targets),
          { concurrency: "unbounded" },
        );

        const probeFailures: unknown[] = [];
        const candidates: DiscoveredEffectClient[] = [];
        for (const { transport, clients } of hdtProviders) {
          for (const raw of clients) {
            const discovered = toDiscoveredClient(raw, transport);
            if (discovered !== undefined) {
              candidates.push(discovered);
            }
          }
        }
        for (const { transport, clients } of fulfilledClientLists) {
          for (const raw of clients) {
            const discovered = toDiscoveredClient(raw, transport);
            if (discovered !== undefined) {
              candidates.push(discovered);
            }
          }
        }
        for (const result of probeGroupResults) {
          candidates.push(...result.found);
          probeFailures.push(...result.failures);
        }

        if (candidates.length === 0 && probeFailures.length > 0) {
          return yield* EffectConnectorError.make({
            reason: "DiscoveryFailed",
            message: `Client discovery failed probing candidate targets (${probeFailures.length} failure(s)): ${
              formatCauseMessage(probeFailures[0])
            }`,
            cause: probeFailures[0],
          });
        }

        const fulfilledTransportIds = [
          ...hdtProviders.map(({ transport }) => transport.id),
          ...fulfilledClientLists.map(({ transport }) => transport.id),
          ...fulfilledTargetLists.map(({ transport }) => transport.id),
        ];

        return attachTransports(
          dedupeDiscovered(candidates),
          fulfilledTransportIds.length > 0 ? fulfilledTransportIds : undefined,
        );
      },
    );

    interface InFlightDiscovery {
      readonly id: symbol;
      readonly deferred: Deferred.Deferred<DiscoveredEffectClientList, EffectConnectorError>;
      readonly fiber: Deferred.Deferred<Fiber.Fiber<void, never>>;
      readonly waiters: number;
    }

    const inFlight = yield* Ref.make<Option.Option<InFlightDiscovery>>(Option.none());

    const listClients: Effect.Effect<DiscoveredEffectClientList, EffectConnectorError> = Effect.uninterruptibleMask(
      restore =>
        Effect.gen(function*() {
          const candidateDeferred = yield* Deferred.make<DiscoveredEffectClientList, EffectConnectorError>();
          const candidateFiber = yield* Deferred.make<Fiber.Fiber<void, never>>();
          const candidateEntry: InFlightDiscovery = {
            id: Symbol("discovery"),
            deferred: candidateDeferred,
            fiber: candidateFiber,
            waiters: 1,
          };

          const [isLeader, entry] = yield* Ref.modify(
            inFlight,
            (current): readonly [readonly [boolean, InFlightDiscovery], Option.Option<InFlightDiscovery>] => {
              if (Option.isSome(current)) {
                const updated: InFlightDiscovery = {
                  ...current.value,
                  waiters: current.value.waiters + 1,
                };
                return [[false, updated], Option.some(updated)];
              }
              return [[true, candidateEntry], Option.some(candidateEntry)];
            },
          );

          if (isLeader) {
            const forked = yield* Effect.forkDetach(
              performDiscovery().pipe(
                Effect.onExit(exit =>
                  Ref.update(inFlight, current =>
                    Option.isSome(current) && current.value.id === entry.id ? Option.none() : current).pipe(
                      Effect.andThen(Deferred.done(entry.deferred, exit)),
                      Effect.asVoid,
                    )
                ),
                Effect.asVoid,
                Effect.ignoreCause,
              ),
            );
            yield* Deferred.succeed(entry.fiber, forked);
          }

          return yield* restore(Deferred.await(entry.deferred)).pipe(
            Effect.onInterrupt(() =>
              Ref.modify(inFlight, (current): readonly [boolean, Option.Option<InFlightDiscovery>] => {
                if (Option.isNone(current) || current.value.id !== entry.id) {
                  return [false, current];
                }
                const remaining = current.value.waiters - 1;
                if (remaining > 0) {
                  return [false, Option.some({ ...current.value, waiters: remaining })];
                }
                return [true, Option.none()];
              }).pipe(
                Effect.flatMap(shouldInterrupt =>
                  shouldInterrupt
                    ? Deferred.await(entry.fiber).pipe(
                      Effect.flatMap(Fiber.interrupt),
                      Effect.asVoid,
                    )
                    : Effect.void
                ),
              )
            ),
          );
        }),
    );

    const withClient = <A, E, R>(
      clientId: string,
      program: Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E | EffectClientRunError, Exclude<Exclude<R, ProtocolConnection>, Scope.Scope>> =>
      client(clientId).pipe(Effect.flatMap(bound => bound.run(program)));

    return EffectConnector.of({
      listClients,
      client,
      withClient,
    });
  },
);

/**
 * Provides `EffectConnector` from existing `Transport` instances.
 * By default, the caller retains ownership of the transports; pass
 * `{ closeTransportsOnRelease: true }` (or use `layerScopedTransports`) to close
 * them when the layer's `Scope` is released.
 */
export function layerFromTransports(
  transports: ReadonlyArray<Transport>,
  options: LayerFromTransportsOptions = {},
): Layer.Layer<EffectConnector, EffectConnectorError> {
  return Layer.effect(
    EffectConnector,
    Effect.gen(function*() {
      const hasDaemonTransport = transports.some(t => t instanceof DaemonTransport);
      const pool = options.pool
        ?? (!hasDaemonTransport && options.connectTarget === undefined
          ? yield* makeConnectionPool({
            setupTimeout: options.setupTimeout ?? "5 seconds",
            registerTimeout: options.registerTimeout ?? options.identifyTimeout ?? "2500 millis",
            idleGrace: options.idleGrace ?? "30 seconds",
          })
          : undefined);
      const service = yield* makeEffectConnector(transports, {
        ...options,
        ...(pool === undefined ? {} : { pool }),
      });
      if (options.closeTransportsOnRelease === true) {
        yield* Effect.addFinalizer(() =>
          Effect.forEach(
            transports,
            transport => Effect.promise(() => transport.close()).pipe(Effect.ignoreCause),
            { concurrency: "unbounded", discard: true },
          )
        );
      }
      return service;
    }),
  );
}

/**
 * Provides `EffectConnector` and closes all supplied `Transport` instances when
 * the layer's `Scope` is released.
 */
export function layerScopedTransports(
  transports: ReadonlyArray<Transport>,
  options: EffectConnectorOptions = {},
): Layer.Layer<EffectConnector, EffectConnectorError> {
  return layerFromTransports(transports, { ...options, closeTransportsOnRelease: true });
}
