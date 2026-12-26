// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { Connector, Session } from '@lynx-js/devtool-connector';
import {
  type CdpRequestOptions,
  type DebugRouter,
  EffectConnector,
  type EffectConnectorService,
  ProtocolTimeoutError,
} from '@lynx-js/devtool-connector/effect';
import { Context, Duration, Effect, Layer } from 'effect';
import { GLOBAL_SWITCH_KEYS } from '../tools/App/globalSwitch.ts';
import type { ImageContentData, Response } from '../tools/defineTool.ts';
import {
  createCdpCallSignal,
  DEFAULT_CDP_CALL_TIMEOUT_MS,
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
