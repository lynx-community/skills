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
  CdpError,
  type CdpRequestOptions,
  collectParsedScripts,
  ConnectionClosed,
  type DebugRouter,
  EffectConnector,
  type EffectConnectorService,
  makeCustomizedEnvelope,
  type ParsedScriptInfo,
  ProtocolConnection,
  ProtocolTimeoutError,
} from '@lynx-js/devtool-connector/effect';
import {
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Layer,
  Option,
  Random,
  Ref,
  Stream,
} from 'effect';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GLOBAL_SWITCH_KEYS } from '../tools/App/globalSwitch.ts';
import type { ImageContentData, Response } from '../tools/defineTool.ts';
import {
  runLegacyCaptureHeapSnapshotToFile,
  runLegacyCaptureScreenshotFrame,
  runLegacyCollectConsoleMessages,
  runLegacyListGlobalSwitches,
} from '../tools/legacyConnectorCommands.ts';
import {
  createCdpCallSignal,
  DEFAULT_CDP_CALL_TIMEOUT_MS,
  openCallCdpSession,
} from '../tools/openCallCdpSession.ts';
import {
  type DiagnosticContext,
  formatErrorMessage,
  makeMcpToolError,
  type McpToolError,
  toConnectorError,
} from './errors.ts';

export interface GlobalSwitchEntry {
  readonly key: string;
  readonly value?: boolean | null | undefined;
  readonly error?: string | undefined;
}

export type ConsoleLevel = 'log' | 'info' | 'warning' | 'error';

export interface ConsoleMessage {
  type: string;
  args: Array<{
    type?: string;
    value?: unknown;
    description?: string;
    unserializableValue?: string;
  }>;
  executionContextId?: number;
  timestamp?: number;
  consoleTag?: string;
  stackTrace?: {
    callFrames: Array<{
      functionName: string;
      url: string;
      lineNumber: number;
      columnNumber: number;
    }>;
  };
  [key: string]: unknown;
}

export interface CollectConsoleMessagesOptions {
  readonly idleMs?: number | undefined;
  readonly maxMs?: number | undefined;
  readonly offset?: number | undefined;
  readonly limit?: number | undefined;
  readonly levels?: ReadonlyArray<ConsoleLevel> | undefined;
  readonly includeStackTraces?: boolean | undefined;
  readonly preserveStackTraces?: boolean | undefined;
  readonly threads?: ReadonlyArray<'background' | 'main'> | undefined;
  readonly trackPageEnable?: boolean | undefined;
  readonly sendResourceTree?: boolean | undefined;
}

const DEFAULT_CONSOLE_LEVELS: ReadonlyArray<ConsoleLevel> = [
  'info',
  'log',
  'warning',
  'error',
];

function filterConsoleMessage(
  msg: ConsoleMessage | undefined,
  allowedLevels: ReadonlyArray<ConsoleLevel>,
  preserveStackTraces: boolean,
): msg is ConsoleMessage {
  if (!msg || typeof msg !== 'object') {
    return false;
  }
  if (!allowedLevels.includes(msg.type as ConsoleLevel)) {
    return false;
  }
  if (!preserveStackTraces && msg.type !== 'error' && 'stackTrace' in msg) {
    delete (msg as { stackTrace?: unknown; }).stackTrace;
  }
  return true;
}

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

function isReadOnlyAppMethod(method: string): boolean {
  return /^App\.(get|list)/u.test(method);
}

function serializeJsonPayload(value: unknown): string {
  return JSON.stringify(value);
}

type HeapSnapshotEnvelopeEvent =
  | { readonly _tag: 'Ignore'; }
  | { readonly _tag: 'SessionClosed'; }
  | { readonly _tag: 'Chunk'; readonly chunk: string; }
  | {
    readonly _tag: 'RemoteError';
    readonly remoteCode?: number;
    readonly message: string;
  }
  | { readonly _tag: 'Done'; };

function classifyHeapSnapshotEnvelope(
  envelope: unknown,
  sessionId: number,
  expectedInnerSessionId: string | undefined,
  takeSnapshotId: number,
): HeapSnapshotEnvelopeEvent {
  if (typeof envelope !== 'object' || envelope === null) {
    return { _tag: 'Ignore' };
  }
  const e = envelope as {
    readonly event?: unknown;
    readonly data?: {
      readonly type?: unknown;
      readonly data?: unknown;
    };
  };
  if (e.event !== 'Customized') {
    return { _tag: 'Ignore' };
  }
  if (e.data?.type === 'SessionList') {
    const sessions = e.data.data;
    if (
      Array.isArray(sessions)
      && !sessions.some((s) => {
        if (typeof s !== 'object' || s === null) {
          return false;
        }
        const rec = s as {
          readonly session_id?: unknown;
          readonly sessionId?: unknown;
        };
        return rec.session_id === sessionId || rec.sessionId === sessionId;
      })
    ) {
      return { _tag: 'SessionClosed' };
    }
    return { _tag: 'Ignore' };
  }
  if (e.data?.type !== 'CDP') {
    return { _tag: 'Ignore' };
  }
  const cdpData = e.data.data as
    | {
      readonly session_id?: unknown;
      readonly message?: unknown;
    }
    | undefined;
  if (cdpData?.session_id !== sessionId) {
    return { _tag: 'Ignore' };
  }
  const rawMsg = cdpData.message;
  let parsed: unknown = rawMsg;
  if (typeof rawMsg === 'string') {
    try {
      parsed = JSON.parse(rawMsg);
    } catch {
      return { _tag: 'Ignore' };
    }
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return { _tag: 'Ignore' };
  }
  const msgObj = parsed as {
    readonly id?: unknown;
    readonly method?: unknown;
    readonly sessionId?: unknown;
    readonly params?: { readonly chunk?: unknown; };
    readonly error?: {
      readonly code?: unknown;
      readonly message?: unknown;
    };
  };
  if (
    msgObj.method === 'HeapProfiler.addHeapSnapshotChunk'
    && msgObj.sessionId === expectedInnerSessionId
    && typeof msgObj.params?.chunk === 'string'
  ) {
    return { _tag: 'Chunk', chunk: msgObj.params.chunk };
  }
  if (msgObj.id === takeSnapshotId) {
    if (msgObj.error !== undefined) {
      const remoteCode = typeof msgObj.error.code === 'number'
        ? msgObj.error.code
        : undefined;
      const message = typeof msgObj.error.message === 'string'
        ? msgObj.error.message
        : 'HeapProfiler.takeHeapSnapshot failed';
      return {
        _tag: 'RemoteError',
        ...(remoteCode === undefined ? {} : { remoteCode }),
        message,
      };
    }
    return { _tag: 'Done' };
  }
  return { _tag: 'Ignore' };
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
  ) => Effect.Effect<ReadonlyArray<GlobalSwitchEntry>, McpToolError>;
  readonly appRequest: (
    clientId: string,
    method: string,
    params?: Record<string, unknown>,
  ) => Effect.Effect<unknown, McpToolError>;
  readonly captureScreenshot: (
    clientId: string,
    sessionId: number,
    options?: {
      readonly fullscreen?: boolean;
    },
  ) => Effect.Effect<{ readonly data: string; }, McpToolError>;
  readonly collectConsoleMessages: (
    clientId: string,
    sessionId: number,
    options?: CollectConsoleMessagesOptions,
  ) => Effect.Effect<ReadonlyArray<ConsoleMessage>, McpToolError>;
  readonly captureHeapSnapshotToFile: (
    clientId: string,
    sessionId: number,
    options?: {
      readonly thread?: 'background' | 'main';
      readonly output?: string;
    },
  ) => Effect.Effect<string, McpToolError>;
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
          Effect.tryPromise({
            try: (signal) =>
              runLegacyListGlobalSwitches(connector, clientId, { signal }),
            catch: toConnectorError('App_listGlobalSwitch', {
              mutating: false,
              clientId,
            }),
          }),
        appRequest: (clientId, method, params) =>
          Effect.tryPromise({
            try: (signal) =>
              connector.sendAppMessage(
                clientId,
                method,
                params,
                createCdpCallSignal(signal),
              ),
            catch: toConnectorError(method, {
              clientId,
              method,
              mutating: !isReadOnlyAppMethod(method),
            }),
          }),
        captureScreenshot: (clientId, sessionId, options) =>
          Effect.tryPromise({
            try: (signal) =>
              runLegacyCaptureScreenshotFrame(connector, clientId, sessionId, {
                fullscreen: options?.fullscreen ?? false,
                signal,
              }),
            catch: toConnectorError('Page_takeScreenshot', { clientId }),
          }),
        collectConsoleMessages: (clientId, sessionId, options) =>
          Effect.tryPromise({
            try: (signal) =>
              runLegacyCollectConsoleMessages(connector, clientId, sessionId, {
                ...(options?.idleMs === undefined
                  ? {}
                  : { idleMs: options.idleMs }),
                ...(options?.maxMs === undefined
                  ? {}
                  : { maxMs: options.maxMs }),
                ...(options?.offset === undefined
                  ? {}
                  : { offset: options.offset }),
                ...(options?.limit === undefined
                  ? {}
                  : { limit: options.limit }),
                ...(options?.levels === undefined
                  ? {}
                  : { levels: options.levels }),
                ...(options?.includeStackTraces === undefined
                  ? {}
                  : { includeStackTraces: options.includeStackTraces }),
                ...(options?.preserveStackTraces === undefined
                  ? {}
                  : { preserveStackTraces: options.preserveStackTraces }),
                ...(options?.threads === undefined
                  ? {}
                  : { threads: options.threads }),
                ...(options?.trackPageEnable === undefined
                  ? {}
                  : { trackPageEnable: options.trackPageEnable }),
                ...(options?.sendResourceTree === undefined
                  ? {}
                  : { sendResourceTree: options.sendResourceTree }),
                signal,
              }) as unknown as Promise<ReadonlyArray<ConsoleMessage>>,
            catch: toConnectorError('Runtime_listConsole', { clientId }),
          }),
        captureHeapSnapshotToFile: (clientId, sessionId, options) =>
          Effect.tryPromise({
            try: (signal) =>
              runLegacyCaptureHeapSnapshotToFile(
                connector,
                clientId,
                sessionId,
                {
                  ...options,
                  signal,
                },
              ),
            catch: toConnectorError('HeapProfiler_takeHeapSnapshot', {
              clientId,
            }),
          }),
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
          Effect.gen(function*() {
            const client = yield* effectConnector.client(clientId).pipe(
              Effect.mapError(
                toConnectorError('App_listGlobalSwitch', {
                  mutating: false,
                  clientId,
                }),
              ),
            );

            const results: GlobalSwitchEntry[] = [];
            for (const key of GLOBAL_SWITCH_KEYS) {
              const entry = yield* client.debugRouter
                .getGlobalSwitchOrFalse(key)
                .pipe(
                  Effect.map((value): GlobalSwitchEntry => ({ key, value })),
                  Effect.timeoutOrElse({
                    duration: Duration.millis(DEFAULT_CDP_CALL_TIMEOUT_MS),
                    orElse: () =>
                      Effect.fail(
                        makeMcpToolError({
                          toolName: 'App_listGlobalSwitch',
                          reason: 'ConnectorFailure',
                          message:
                            `Global switch ${key} timed out after ${DEFAULT_CDP_CALL_TIMEOUT_MS}ms`,
                          context: { mutating: false, clientId },
                        }),
                      ),
                  }),
                  Effect.catch((cause) =>
                    Effect.succeed<GlobalSwitchEntry>({
                      key,
                      error: formatErrorMessage(cause),
                    })
                  ),
                );
              results.push(entry);
            }
            return results;
          }),
        appRequest: (clientId, method, params) => {
          const diagnosticContext: DiagnosticContext = {
            clientId,
            method,
            mutating: !isReadOnlyAppMethod(method),
          };
          return withDefaultTimeout(
            method,
            effectConnector.client(clientId).pipe(
              Effect.flatMap((client) =>
                client.app.request(
                  method,
                  params !== undefined ? { params } : undefined,
                )
              ),
              Effect.mapError(toConnectorError(method, diagnosticContext)),
            ),
            diagnosticContext,
          );
        },
        captureScreenshot: (clientId, sessionId, options) =>
          withDefaultTimeout(
            'Page_takeScreenshot',
            effectConnector.client(clientId).pipe(
              Effect.flatMap((client) =>
                client.screenshot.capture(sessionId, {
                  mode: options?.fullscreen ? 'fullscreen' : 'lynxview',
                })
              ),
              Effect.mapError(toConnectorError('Page_takeScreenshot')),
            ),
          ),
        collectConsoleMessages: (clientId, sessionId, options) => {
          const idleMs = options?.idleMs ?? 500;
          const maxMs = options?.maxMs ?? 5_000;
          const offset = options?.offset ?? 0;
          const limit = options?.limit;
          const allowedLevels = options?.levels ?? DEFAULT_CONSOLE_LEVELS;
          const preserveStackTraces = Boolean(
            options?.preserveStackTraces || options?.includeStackTraces,
          );
          const threads = options?.threads ?? ['background', 'main'];
          return effectConnector
            .withClient(
              clientId,
              Effect.scoped(
                Effect.gen(function*() {
                  const messages: ConsoleMessage[] = [];
                  let skipped = 0;
                  let count = 0;
                  const limitReached = yield* Deferred.make<void>();
                  const streamFailed = yield* Deferred.make<
                    never,
                    McpToolError
                  >();
                  const eventStream = yield* Cdp.subscribeForSession(
                    sessionId,
                    'Runtime.consoleAPICalled',
                  );

                  yield* Effect.forkScoped(
                    Stream.runForEach(eventStream, (params) => {
                      const msg = params as ConsoleMessage | undefined;
                      if (
                        !filterConsoleMessage(
                          msg,
                          allowedLevels,
                          preserveStackTraces,
                        )
                      ) {
                        return Effect.void;
                      }
                      if (skipped < offset) {
                        skipped += 1;
                        return Effect.void;
                      }
                      count += 1;
                      messages.push(msg);
                      if (
                        limit !== undefined && limit > 0
                        && messages.length >= limit
                      ) {
                        return Deferred.succeed(limitReached, undefined).pipe(
                          Effect.asVoid,
                        );
                      }
                      return Effect.void;
                    }).pipe(
                      Effect.catch((err) =>
                        Deferred.fail(
                          streamFailed,
                          toConnectorError('Runtime_listConsole')(err),
                        )
                      ),
                    ),
                  );

                  const runSetupAndIdle = Effect.gen(function*() {
                    const barriers: Array<
                      Effect.Effect<void, never, ProtocolConnection>
                    > = [];
                    if (options?.trackPageEnable) {
                      barriers.push(
                        Cdp.request(sessionId, 'Page.enable').pipe(
                          Effect.ignore,
                        ),
                      );
                    } else {
                      yield* Cdp.send(sessionId, 'Page.enable');
                    }
                    if (options?.sendResourceTree) {
                      yield* Cdp.send(sessionId, 'Page.getResourceTree');
                    }
                    for (const t of threads) {
                      const threadOpt: CdpRequestOptions = t === 'main'
                        ? { thread: 'main' }
                        : {};
                      yield* Cdp.send(sessionId, 'Runtime.disable', threadOpt);
                      barriers.push(
                        Cdp.request(sessionId, 'Runtime.enable', threadOpt)
                          .pipe(
                            Effect.ignore,
                          ),
                      );
                    }

                    if (barriers.length > 0) {
                      yield* Effect.all(barriers, { concurrency: 'unbounded' });
                    }

                    for (;;) {
                      if (
                        limit !== undefined && limit > 0
                        && messages.length >= limit
                      ) {
                        break;
                      }
                      const before = count;
                      yield* Effect.sleep(Duration.millis(idleMs));
                      if (count === before) {
                        break;
                      }
                    }
                  });

                  yield* Effect.raceFirst(
                    Deferred.await(streamFailed),
                    Effect.raceFirst(
                      Deferred.await(limitReached),
                      runSetupAndIdle.pipe(
                        Effect.timeoutOption(Duration.millis(maxMs)),
                        Effect.asVoid,
                      ),
                    ),
                  );

                  return limit !== undefined && limit > 0
                    ? messages.slice(0, limit)
                    : messages;
                }),
              ),
            )
            .pipe(Effect.mapError(toConnectorError('Runtime_listConsole')));
        },
        captureHeapSnapshotToFile: (clientId, sessionId, options) => {
          const targetThread = options?.thread === 'main'
            ? 'main'
            : 'background';
          const isMainThread = targetThread === 'main';
          const expectedInnerSessionId = isMainThread ? 'Main' : undefined;
          const cdpThread = isMainThread ? 'main' : 'page';
          return effectConnector
            .withClient(
              clientId,
              Effect.scoped(
                Effect.gen(function*() {
                  const conn = yield* ProtocolConnection;
                  const now = yield* Clock.currentTimeMillis;
                  const fileName = options?.output
                    ?? path.join(
                      tmpdir(),
                      `heap-${targetThread}-${now}.heapsnapshot`,
                    );
                  yield* Effect.tryPromise({
                    try: () =>
                      fs.mkdir(path.dirname(fileName), { recursive: true }),
                    catch: toConnectorError('HeapProfiler_takeHeapSnapshot', {
                      clientId,
                      sessionId,
                    }),
                  });
                  const tempFileName = path.join(
                    path.dirname(fileName),
                    `.${path.basename(fileName)}.${randomUUID()}.tmp`,
                  );

                  const fileState = yield* Effect.acquireRelease(
                    Effect.tryPromise({
                      try: async () => ({
                        handle: await fs.open(tempFileName, 'wx'),
                        closed: false,
                        renamed: false,
                      }),
                      catch: toConnectorError('HeapProfiler_takeHeapSnapshot', {
                        clientId,
                        sessionId,
                      }),
                    }),
                    (state) =>
                      Effect.promise(async () => {
                        if (!state.closed) {
                          state.closed = true;
                          await state.handle.close().catch(() => {});
                        }
                        if (!state.renamed) {
                          await fs.rm(tempFileName, { force: true }).catch(
                            () => {},
                          );
                        }
                      }),
                  );

                  const wireStream = yield* conn.subscribe({ lossless: true });

                  yield* Cdp.request(sessionId, 'HeapProfiler.enable', {
                    thread: cdpThread,
                    params: {},
                  }).pipe(Effect.timeout(Duration.seconds(10)));

                  const takeSnapshotId = yield* Random.nextIntBetween(
                    100_000,
                    1_100_000,
                  );
                  const takeSnapshotMessage = serializeJsonPayload(
                    isMainThread
                      ? {
                        id: takeSnapshotId,
                        method: 'HeapProfiler.takeHeapSnapshot',
                        sessionId: 'Main',
                        params: { reportProgress: false },
                      }
                      : {
                        id: takeSnapshotId,
                        method: 'HeapProfiler.takeHeapSnapshot',
                        params: { reportProgress: false },
                      },
                  );

                  yield* conn.send(
                    makeCustomizedEnvelope(conn.protocolClientId, 'CDP', {
                      client_id: conn.protocolClientId,
                      session_id: sessionId,
                      message: takeSnapshotMessage,
                    }),
                  );

                  let chunkCount = 0;
                  let completed = false;

                  const streamResult = yield* wireStream.pipe(
                    Stream.mapEffect((envelope) => {
                      const event = classifyHeapSnapshotEnvelope(
                        envelope,
                        sessionId,
                        expectedInnerSessionId,
                        takeSnapshotId,
                      );
                      switch (event._tag) {
                        case 'Ignore':
                          return Effect.succeed(false);
                        case 'SessionClosed':
                          return Effect.fail(
                            toConnectorError(
                              'HeapProfiler_takeHeapSnapshot',
                              { clientId, sessionId },
                            )(
                              CdpError.make({
                                reason: 'SessionClosed',
                                method: 'HeapProfiler.takeHeapSnapshot',
                                sessionId,
                                requestId: takeSnapshotId,
                                protocolClientId: conn.protocolClientId,
                                thread: cdpThread,
                                message:
                                  `Session ${sessionId} closed while capturing heap snapshot.`,
                              }),
                            ),
                          );
                        case 'Chunk':
                          return Effect.tryPromise({
                            try: () =>
                              fileState.handle.write(
                                event.chunk,
                                undefined,
                                'utf8',
                              ),
                            catch: toConnectorError(
                              'HeapProfiler_takeHeapSnapshot',
                              { clientId, sessionId },
                            ),
                          }).pipe(
                            Effect.map(() => {
                              chunkCount += 1;
                              return false;
                            }),
                          );
                        case 'RemoteError':
                          return Effect.fail(
                            toConnectorError(
                              'HeapProfiler_takeHeapSnapshot',
                              {
                                clientId,
                                sessionId,
                                method: 'HeapProfiler.takeHeapSnapshot',
                              },
                            )(
                              CdpError.make({
                                reason: 'RemoteError',
                                method: 'HeapProfiler.takeHeapSnapshot',
                                sessionId,
                                requestId: takeSnapshotId,
                                protocolClientId: conn.protocolClientId,
                                thread: cdpThread,
                                ...(event.remoteCode === undefined
                                  ? {}
                                  : { remoteCode: event.remoteCode }),
                                message: event.message,
                              }),
                            ),
                          );
                        case 'Done':
                          completed = true;
                          return Effect.succeed(true);
                      }
                    }),
                    Stream.takeUntil((done) => done),
                    Stream.runDrain,
                    Effect.timeoutOption(Duration.seconds(180)),
                  );

                  if (Option.isNone(streamResult)) {
                    return yield* makeMcpToolError({
                      toolName: 'HeapProfiler_takeHeapSnapshot',
                      reason: 'ConnectorFailure',
                      message:
                        'Failed to capture heap snapshot, no chunks received or timed out.',
                      context: { clientId, sessionId },
                    });
                  }

                  if (!completed) {
                    return yield* toConnectorError(
                      'HeapProfiler_takeHeapSnapshot',
                      { clientId, sessionId },
                    )(
                      ConnectionClosed.make({
                        message:
                          'Connection closed before HeapProfiler.takeHeapSnapshot completed.',
                      }),
                    );
                  }

                  if (chunkCount === 0) {
                    return yield* makeMcpToolError({
                      toolName: 'HeapProfiler_takeHeapSnapshot',
                      reason: 'ConnectorFailure',
                      message:
                        'Failed to capture heap snapshot, no chunks received or timed out.',
                      context: { clientId, sessionId },
                    });
                  }

                  yield* Effect.tryPromise({
                    try: async () => {
                      await fileState.handle.close();
                      fileState.closed = true;
                      await fs.rename(tempFileName, fileName);
                      fileState.renamed = true;
                    },
                    catch: toConnectorError('HeapProfiler_takeHeapSnapshot', {
                      clientId,
                      sessionId,
                    }),
                  });
                  return fileName;
                }),
              ),
            )
            .pipe(
              Effect.mapError(
                toConnectorError('HeapProfiler_takeHeapSnapshot', {
                  clientId,
                  sessionId,
                }),
              ),
            );
        },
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
