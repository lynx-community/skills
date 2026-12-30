// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type {
  CDPSession,
  Connector,
  Session,
} from '@lynx-js/devtool-connector';
import {
  Cdp,
  type CdpRequestOptions,
  collectParsedScripts,
  type DebugRouter,
  EffectConnector,
  type EffectConnectorService,
  type ParsedScriptInfo,
  ProtocolConnection,
  ProtocolTimeoutError,
} from '@lynx-js/devtool-connector/effect';
import {
  Context,
  Deferred,
  Duration,
  Effect,
  Layer,
  Ref,
  Stream,
} from 'effect';
import { GLOBAL_SWITCH_KEYS } from '../tools/App/globalSwitch.ts';
import type { ImageContentData, Response } from '../tools/defineTool.ts';
import {
  createCdpCallSignal,
  DEFAULT_CDP_CALL_TIMEOUT_MS,
  openCallCdpSession,
} from '../tools/openCallCdpSession.ts';
import {
  type DiagnosticContext,
  type McpToolError,
  toConnectorError,
} from './errors.ts';

const READ_ONLY_CDP_METHODS: ReadonlySet<string> = new Set([
  'DOM.getDocument',
  'DOM.describeNode',
  'DOM.getBoxModel',
  'DOM.getAttributes',
  'DOM.getOuterHTML',
  'DOM.querySelector',
  'DOM.querySelectorAll',
  'DOM.performSearch',
  'DOM.getSearchResults',
  'DOM.getNodeForLocation',
  'DOM.getOriginalNodeIndex',
  'DOM.innerText',
  'DOM.requestChildNodes',
  'DOM.pushNodesByBackendIdsToFrontend',
  'Page.getResourceTree',
  'Page.getResourceContent',
  'Page.getNavigationHistory',
  'Runtime.getProperties',
  'Runtime.getHeapUsage',
  'Debugger.getScriptSource',
  'Lynx.getVersion',
  'UITree.getLynxUITree',
]);

const READ_ONLY_CDP_PREFIXES: ReadonlyArray<string> = [
  'CSS.get',
  'Performance.get',
  'Memory.get',
];

export function isReadOnlyCdpMethod(method: string): boolean {
  if (READ_ONLY_CDP_METHODS.has(method)) {
    return true;
  }
  return READ_ONLY_CDP_PREFIXES.some((prefix) => method.startsWith(prefix));
}

export interface McpClientEntry {
  readonly id: string;
  readonly info: Record<string, string>;
}

export interface McpCdpSession {
  readonly call: (
    method: string,
    params?: Record<string, unknown>,
    options?: {
      readonly isMainThread?: boolean;
      readonly timeout?: Duration.Input;
    },
  ) => Effect.Effect<unknown, McpToolError>;
  readonly send: (
    method: string,
    params?: Record<string, unknown>,
    options?: {
      readonly isMainThread?: boolean;
    },
  ) => Effect.Effect<void, McpToolError>;
}

export interface ListParsedScriptsOptions {
  readonly idleMs?: number;
  readonly maxMs?: number;
}

function toLegacySession(session: DebugRouter.Session): Session {
  return {
    session_id: session.sessionId,
    type: session.type as Session['type'],
    url: session.url,
    ...(session.headless === undefined ? {} : { headless: session.headless }),
  };
}

function preserveTransports(
  entries: McpClientEntry[],
  transports: ReadonlyArray<string> | undefined,
): ReadonlyArray<McpClientEntry> {
  if (transports !== undefined) {
    Object.defineProperty(entries, 'transports', {
      value: [...transports],
      enumerable: false,
      configurable: true,
    });
  }
  return entries;
}

function withDefaultTimeout<A>(
  toolName: string,
  effect: Effect.Effect<A, McpToolError>,
  options?: DiagnosticContext,
): Effect.Effect<A, McpToolError> {
  return effect.pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(DEFAULT_CDP_CALL_TIMEOUT_MS),
      orElse: () =>
        Effect.fail(
          toConnectorError(toolName, options)(
            ProtocolTimeoutError.make({
              operation: toolName,
              ...(options?.clientId === undefined
                ? {}
                : { clientId: options.clientId }),
              timeoutMs: DEFAULT_CDP_CALL_TIMEOUT_MS,
              outcome: options?.mutating === true ? 'sent_unknown' : 'not_sent',
              message:
                `${toolName} timed out after ${DEFAULT_CDP_CALL_TIMEOUT_MS}ms`,
            }),
          ),
        ),
    }),
  );
}

interface CallbackFailure<E> {
  readonly _tag: 'CallbackFailure';
  readonly error: E;
}

function isCallbackFailure<E>(value: unknown): value is CallbackFailure<E> {
  return (
    typeof value === 'object'
    && value !== null
    && (value as { readonly _tag?: unknown; })._tag === 'CallbackFailure'
  );
}

export interface McpConnector {
  readonly listClients: Effect.Effect<
    ReadonlyArray<McpClientEntry>,
    McpToolError
  >;
  readonly listSessions: (
    clientId: string,
  ) => Effect.Effect<ReadonlyArray<Session>, McpToolError>;
  readonly openPage: (
    clientId: string,
    url: string,
  ) => Effect.Effect<void, McpToolError>;
  readonly closePage: (clientId: string) => Effect.Effect<void, McpToolError>;
  readonly getGlobalSwitch: (
    clientId: string,
    key: DebugRouter.GlobalSwitchKey,
  ) => Effect.Effect<boolean, McpToolError>;
  readonly setGlobalSwitch: (
    clientId: string,
    key: DebugRouter.GlobalSwitchKey,
    value: boolean,
  ) => Effect.Effect<void, McpToolError>;
  readonly listGlobalSwitches: (
    clientId: string,
  ) => Effect.Effect<Record<string, boolean>, McpToolError>;
  readonly cdpRequest: (
    clientId: string,
    sessionId: number,
    method: string,
    params?: Record<string, unknown>,
    isMainThread?: boolean,
  ) => Effect.Effect<unknown, McpToolError>;
  readonly withCdpSession: <A, E, R>(
    clientId: string,
    sessionId: number,
    f: (session: McpCdpSession) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | McpToolError, R>;
  readonly listParsedScripts: (
    clientId: string,
    sessionId: number,
    options?: ListParsedScriptsOptions,
  ) => Effect.Effect<ReadonlyArray<ParsedScriptInfo>, McpToolError>;
  readonly effectConnector?: EffectConnectorService;
  readonly rawConnector?: Connector;
}

export class McpConnectorService extends Context.Service<
  McpConnectorService,
  McpConnector
>()('@lynx-js/devtool-mcp-server/effect/services/McpConnectorService') {
  static layerFromConnector(
    connector: Connector,
  ): Layer.Layer<McpConnectorService> {
    return Layer.succeed(
      McpConnectorService,
      McpConnectorService.of({
        listClients: Effect.tryPromise({
          try: () => connector.listClients(),
          catch: toConnectorError('Device_listClients', { mutating: false }),
        }),
        listSessions: (clientId) =>
          Effect.tryPromise({
            try: (signal) =>
              connector.sendListSessionMessage(
                clientId,
                createCdpCallSignal(signal),
              ),
            catch: toConnectorError('Device_listSessions', {
              mutating: false,
              clientId,
            }),
          }),
        openPage: (clientId, url) =>
          Effect.tryPromise({
            try: (signal) =>
              connector.openPage(clientId, url, createCdpCallSignal(signal)),
            catch: toConnectorError('Device_openPage', {
              mutating: true,
              clientId,
            }),
          }).pipe(Effect.asVoid),
        closePage: (clientId) =>
          Effect.tryPromise({
            try: (signal) =>
              connector.sendAppMessage(
                clientId,
                'App.closePage',
                undefined,
                createCdpCallSignal(signal),
              ),
            catch: toConnectorError('Device_closePage', {
              mutating: true,
              clientId,
            }),
          }).pipe(Effect.asVoid),
        getGlobalSwitch: (clientId, key) =>
          Effect.tryPromise({
            try: (signal) =>
              connector.getGlobalSwitch(
                clientId,
                key,
                createCdpCallSignal(signal),
              ),
            catch: toConnectorError('App_getGlobalSwitch', {
              mutating: false,
              clientId,
            }),
          }),
        setGlobalSwitch: (clientId, key, value) =>
          Effect.tryPromise({
            try: (signal) =>
              connector.setGlobalSwitch(
                clientId,
                key,
                value,
                createCdpCallSignal(signal),
              ),
            catch: toConnectorError('App_setGlobalSwitch', {
              mutating: true,
              clientId,
            }),
          }),
        listGlobalSwitches: (clientId) =>
          Effect.forEach(
            GLOBAL_SWITCH_KEYS,
            (key) =>
              Effect.tryPromise({
                try: (signal) =>
                  connector.getGlobalSwitch(
                    clientId,
                    key,
                    createCdpCallSignal(signal),
                  ),
                catch: toConnectorError('App_listGlobalSwitch', {
                  mutating: false,
                  clientId,
                }),
              }).pipe(Effect.map((value) => [key, value] as const)),
          ).pipe(Effect.map((entries) => Object.fromEntries(entries))),
        cdpRequest: (clientId, sessionId, method, params, isMainThread) =>
          Effect.tryPromise({
            try: (signal) =>
              connector.sendCDPMessage(
                clientId,
                sessionId,
                method,
                params as never,
                isMainThread,
                createCdpCallSignal(signal),
              ),
            catch: toConnectorError(method, {
              clientId,
              sessionId,
              method,
              mutating: !isReadOnlyCdpMethod(method),
            }),
          }),
        withCdpSession: (clientId, sessionId, f) =>
          Effect.scoped(
            Effect.gen(function*() {
              let disposed = false;
              let acquiredSession: CDPSession | undefined;
              const scopeSignal = yield* Effect.abortSignal;

              yield* Effect.addFinalizer(() =>
                Effect.promise(async () => {
                  disposed = true;
                  const current = acquiredSession;
                  acquiredSession = undefined;
                  if (current !== undefined) {
                    try {
                      await current[Symbol.asyncDispose]();
                    } catch {
                      // Best-effort session disposal must not mask tool outcome.
                    }
                  }
                })
              );

              const session = yield* Effect.tryPromise({
                try: async (callSignal) => {
                  const combinedSignal = AbortSignal.any([
                    scopeSignal,
                    callSignal,
                  ]);
                  const opened = await openCallCdpSession(
                    connector,
                    clientId,
                    sessionId,
                    combinedSignal,
                  );
                  if (disposed) {
                    try {
                      await opened[Symbol.asyncDispose]();
                    } catch {
                      // Ignore disposal errors after cancellation.
                    }
                    combinedSignal.throwIfAborted();
                  }
                  acquiredSession = opened;
                  return opened;
                },
                catch: toConnectorError('openCDPSession'),
              });

              const mcpSession: McpCdpSession = {
                call: (method, params, options) => {
                  const timeoutMs = options?.timeout !== undefined
                    ? Math.max(
                      1,
                      Math.round(
                        Duration.toMillis(
                          Duration.fromInputUnsafe(options.timeout),
                        ),
                      ),
                    )
                    : DEFAULT_CDP_CALL_TIMEOUT_MS;
                  return Effect.tryPromise({
                    try: (signal) =>
                      session.call(method, params, {
                        ...(options?.isMainThread !== undefined
                          ? { isMainThread: options.isMainThread }
                          : {}),
                        signal: createCdpCallSignal(signal, timeoutMs),
                      }),
                    catch: toConnectorError(method),
                  });
                },
                send: (method, params, options) =>
                  Effect.try({
                    try: () =>
                      session.send(method, params, {
                        ...(options?.isMainThread !== undefined
                          ? { isMainThread: options.isMainThread }
                          : {}),
                      }),
                    catch: toConnectorError(method),
                  }),
              };

              return yield* f(mcpSession);
            }),
          ),
        listParsedScripts: (clientId, sessionId, options) =>
          Effect.tryPromise({
            try: (signal) =>
              collectParsedScripts(connector, clientId, sessionId, {
                idleMs: options?.idleMs ?? 500,
                maxMs: options?.maxMs ?? 5_000,
                signal,
              }),
            catch: toConnectorError('Debugger_listScripts'),
          }),
        rawConnector: connector,
      }),
    );
  }

  static readonly layerFromEffectConnector: Layer.Layer<
    McpConnectorService,
    never,
    EffectConnector
  > = Layer.effect(
    McpConnectorService,
    Effect.gen(function*() {
      const effectConnector = yield* EffectConnector;

      return McpConnectorService.of({
        listClients: effectConnector.listClients.pipe(
          Effect.mapBoth({
            onSuccess: (clients) =>
              preserveTransports(
                clients.map((client) => ({ id: client.id, info: client.info })),
                clients.transports,
              ),
            onFailure: toConnectorError('Device_listClients', {
              mutating: false,
            }),
          }),
        ),
        listSessions: (clientId) =>
          withDefaultTimeout(
            'Device_listSessions',
            effectConnector.client(clientId).pipe(
              Effect.flatMap((client) => client.debugRouter.listSessions),
              Effect.mapBoth({
                onSuccess: (sessions) => sessions.map(toLegacySession),
                onFailure: toConnectorError('Device_listSessions', {
                  mutating: false,
                  clientId,
                }),
              }),
            ),
            { mutating: false, clientId },
          ),
        openPage: (clientId, url) =>
          withDefaultTimeout(
            'Device_openPage',
            effectConnector.client(clientId).pipe(
              Effect.flatMap((client) => client.debugRouter.openPage(url)),
              Effect.asVoid,
              Effect.mapError(
                toConnectorError('Device_openPage', {
                  mutating: true,
                  clientId,
                }),
              ),
            ),
            { mutating: true, clientId },
          ),
        closePage: (clientId) =>
          withDefaultTimeout(
            'Device_closePage',
            effectConnector.client(clientId).pipe(
              Effect.flatMap((client) => client.app.request('App.closePage')),
              Effect.asVoid,
              Effect.mapError(
                toConnectorError('Device_closePage', {
                  mutating: true,
                  clientId,
                }),
              ),
            ),
            { mutating: true, clientId },
          ),
        getGlobalSwitch: (clientId, key) =>
          withDefaultTimeout(
            'App_getGlobalSwitch',
            effectConnector.client(clientId).pipe(
              Effect.flatMap((client) =>
                client.debugRouter.getGlobalSwitch(key)
              ),
              Effect.mapError(
                toConnectorError('App_getGlobalSwitch', {
                  mutating: false,
                  clientId,
                }),
              ),
            ),
            { mutating: false, clientId },
          ),
        setGlobalSwitch: (clientId, key, value) =>
          withDefaultTimeout(
            'App_setGlobalSwitch',
            effectConnector.client(clientId).pipe(
              Effect.flatMap((client) =>
                client.debugRouter.setGlobalSwitch(key, value)
              ),
              Effect.mapError(
                toConnectorError('App_setGlobalSwitch', {
                  mutating: true,
                  clientId,
                }),
              ),
            ),
            { mutating: true, clientId },
          ),
        listGlobalSwitches: (clientId) =>
          withDefaultTimeout(
            'App_listGlobalSwitch',
            effectConnector.client(clientId).pipe(
              Effect.flatMap((client) =>
                Effect.forEach(
                  GLOBAL_SWITCH_KEYS,
                  (key) =>
                    client.debugRouter.getGlobalSwitch(key).pipe(
                      Effect.map((value) => [key, value] as const),
                    ),
                )
              ),
              Effect.mapBoth({
                onSuccess: (entries) => Object.fromEntries(entries),
                onFailure: toConnectorError('App_listGlobalSwitch', {
                  mutating: false,
                  clientId,
                }),
              }),
            ),
            { mutating: false, clientId },
          ),
        cdpRequest: (clientId, sessionId, method, params, isMainThread) => {
          const diagnosticContext: DiagnosticContext = {
            clientId,
            sessionId,
            method,
            mutating: !isReadOnlyCdpMethod(method),
          };
          const options: CdpRequestOptions = {
            ...(params !== undefined ? { params } : {}),
            ...(isMainThread !== undefined
              ? { thread: isMainThread ? 'main' : 'page' }
              : {}),
          };
          return withDefaultTimeout(
            method,
            effectConnector.client(clientId).pipe(
              Effect.flatMap((client) =>
                client.cdp.request(sessionId, method, options)
              ),
              Effect.mapError(toConnectorError(method, diagnosticContext)),
            ),
            diagnosticContext,
          );
        },
        withCdpSession: <A, E, R>(
          clientId: string,
          sessionId: number,
          f: (session: McpCdpSession) => Effect.Effect<A, E, R>,
        ): Effect.Effect<A, E | McpToolError, R> =>
          effectConnector
            .withClient(
              clientId,
              Effect.gen(function*() {
                const conn = yield* ProtocolConnection;
                const mcpSession: McpCdpSession = {
                  call: (method, params, options) => {
                    const cdpOptions: CdpRequestOptions = {
                      ...(params !== undefined ? { params } : {}),
                      ...(options?.isMainThread !== undefined
                        ? { thread: options.isMainThread ? 'main' : 'page' }
                        : {}),
                    };
                    const timeout = options?.timeout
                      ?? Duration.millis(DEFAULT_CDP_CALL_TIMEOUT_MS);
                    return Cdp.request(sessionId, method, cdpOptions).pipe(
                      Effect.provideService(ProtocolConnection, conn),
                      Effect.mapError(toConnectorError(method)),
                      Effect.timeoutOrElse({
                        duration: timeout,
                        orElse: () =>
                          Effect.fail(
                            toConnectorError(method, {
                              clientId,
                              sessionId,
                              mutating: true,
                            })(
                              ProtocolTimeoutError.make({
                                operation: method,
                                clientId,
                                timeoutMs: Duration.toMillis(
                                  Duration.fromInputUnsafe(timeout),
                                ),
                                outcome: 'sent_unknown',
                                message: `CDP request ${method} timed out`,
                              }),
                            ),
                          ),
                      }),
                    );
                  },
                  send: (method, params, options) => {
                    const cdpOptions: CdpRequestOptions = {
                      ...(params !== undefined ? { params } : {}),
                      ...(options?.isMainThread !== undefined
                        ? { thread: options.isMainThread ? 'main' : 'page' }
                        : {}),
                    };
                    return Cdp.send(sessionId, method, cdpOptions).pipe(
                      Effect.provideService(ProtocolConnection, conn),
                      Effect.mapError(toConnectorError(method)),
                    );
                  },
                };
                return yield* Effect.scoped(f(mcpSession)).pipe(
                  Effect.mapError(
                    (error): CallbackFailure<E> => ({
                      _tag: 'CallbackFailure',
                      error,
                    }),
                  ),
                );
              }),
            )
            .pipe(
              Effect.mapError((err): E | McpToolError =>
                isCallbackFailure<E>(err)
                  ? err.error
                  : toConnectorError('withCdpSession')(err)
              ),
            ),
        listParsedScripts: (clientId, sessionId, options) => {
          const idleMs = options?.idleMs ?? 500;
          const maxMs = options?.maxMs ?? 5_000;
          const isIgnorableDebuggerEnableError = (err: unknown): boolean =>
            typeof err === 'object'
            && err !== null
            && '_tag' in err
            && err._tag === 'CdpError'
            && 'reason' in err
            && (err.reason === 'RemoteError'
              || err.reason === 'UnsupportedMainThreadMethod');
          return effectConnector
            .withClient(
              clientId,
              Effect.scoped(
                Effect.gen(function*() {
                  const scriptsRef = yield* Ref.make<ParsedScriptInfo[]>([]);
                  const streamFailed = yield* Deferred.make<never, unknown>();
                  const eventStream = yield* Cdp.subscribeForSession(
                    sessionId,
                    'Debugger.scriptParsed',
                  );

                  yield* Effect.forkScoped(
                    Stream.runForEach(eventStream, (params) => {
                      if (
                        typeof params === 'object'
                        && params !== null
                      ) {
                        return Ref.update(scriptsRef, (list) => [
                          ...list,
                          params as ParsedScriptInfo,
                        ]);
                      }
                      return Effect.void;
                    }).pipe(
                      Effect.catch((err) =>
                        Deferred.fail(streamFailed, err).pipe(Effect.asVoid)
                      ),
                    ),
                  );

                  const collect = Effect.gen(function*() {
                    yield* Cdp.send(sessionId, 'Debugger.disable');
                    yield* Cdp.send(sessionId, 'Debugger.enable');
                    yield* Cdp.request(sessionId, 'Debugger.enable').pipe(
                      Effect.catchIf(
                        isIgnorableDebuggerEnableError,
                        () => Effect.void,
                      ),
                    );
                    for (;;) {
                      const before = (yield* Ref.get(scriptsRef)).length;
                      yield* Effect.sleep(Duration.millis(idleMs));
                      const after = (yield* Ref.get(scriptsRef)).length;
                      if (after === before) {
                        break;
                      }
                    }
                  }).pipe(Effect.timeoutOption(Duration.millis(maxMs)));

                  yield* Effect.raceFirst(
                    collect,
                    Deferred.await(streamFailed),
                  );

                  return yield* Ref.get(scriptsRef);
                }),
              ),
            )
            .pipe(
              Effect.mapError(
                toConnectorError('Debugger_listScripts', {
                  clientId,
                  sessionId,
                  mutating: false,
                }),
              ),
            );
        },
        effectConnector,
      });
    }),
  );
}

export interface McpResponseApi {
  readonly appendLines: (
    ...lines: ReadonlyArray<string>
  ) => Effect.Effect<void>;
  readonly attachImage: (value: ImageContentData) => Effect.Effect<void>;
}

export class McpResponseService extends Context.Service<
  McpResponseService,
  McpResponseApi
>()('@lynx-js/devtool-mcp-server/effect/services/McpResponseService') {
  static layerFromResponse(
    response: Response,
  ): Layer.Layer<McpResponseService> {
    return Layer.succeed(
      McpResponseService,
      McpResponseService.of({
        appendLines: (...lines) =>
          Effect.sync(() => {
            response.appendLines(...lines);
          }),
        attachImage: (value) =>
          Effect.sync(() => {
            response.attachImage(value);
          }),
      }),
    );
  }
}
