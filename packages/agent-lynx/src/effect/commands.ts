// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  GLOBAL_SWITCH_KEYS,
  type GlobalKeys,
} from '@lynx-js/devtool-connector';
import {
  type CommandData,
  type CommandMap,
  type CommandParams,
  type CommandResult,
  fail,
  type StreamCommandParams,
} from '@lynx-js/devtool-connector/effect';
import {
  App,
  Cdp,
  type CdpThread,
  DebugRouter,
  EffectConnector,
  ProtocolConnection,
  ProtocolTimeoutError,
} from '@lynx-js/devtool-connector/effect';
import type { Client } from '@lynx-js/devtool-connector/transport';
import { Duration, Effect, Exit, Scope, Stream } from 'effect';
import { wrapExpression } from '../evaluate-expression.ts';
import { MonitorCode } from '../telemetry.ts';
import {
  type CliCommandError,
  fromCommandFailure,
  makeCliCommandError,
} from './errors.ts';
import {
  CliCommandClient,
  type CliExecuteArgs,
  CliOutput,
  CliTelemetry,
} from './index.ts';

function toJsonString(value: unknown, pretty = false): string {
  return pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value);
}

function summarizeClients(clients: readonly Client[]): string {
  return toJsonString(
    clients.map((client) => ({
      App: client.info.App,
      deviceModel: client.info.deviceModel,
      osType: client.info.osType,
      osVersion: client.info.osVersion,
      sdkVersion: client.info.sdkVersion,
    })),
  );
}

function makeTimeoutSignal(timeoutMs: number): AbortSignal {
  return AbortSignal.timeout(Math.min(timeoutMs + 15_000, 2_147_483_647));
}

export const listClientsCommandEffect = Effect.fn('listClientsCommandEffect')(
  function*() {
    const commandClient = yield* CliCommandClient;
    const output = yield* CliOutput;
    const telemetry = yield* CliTelemetry;

    yield* telemetry.record(MonitorCode.COMMAND_LIST_CLIENTS, {});
    const result = yield* commandClient.execute('list-clients', {});
    if (!result.ok) {
      if (result.error.reason === 'no-clients') {
        yield* telemetry.record(MonitorCode.COMMAND_LIST_CLIENTS_SUCCESS, {
          m1: 0,
          d1: '[]',
        });
      }
      return yield* fromCommandFailure('list-clients', result);
    }

    const { clients } = result.data;
    yield* telemetry.record(MonitorCode.COMMAND_LIST_CLIENTS_SUCCESS, {
      m1: clients.length,
      d1: summarizeClients(clients),
    });
    yield* output.print(toJsonString(clients, true));
  },
);

export const listSessionsCommandEffect = Effect.fn(
  'listSessionsCommandEffect',
)(function*(clientId?: string) {
  const commandClient = yield* CliCommandClient;
  const output = yield* CliOutput;
  const telemetry = yield* CliTelemetry;

  yield* telemetry.record(MonitorCode.COMMAND_LIST_SESSIONS, {});
  const result = yield* commandClient.execute(
    'list-sessions',
    clientId === undefined ? {} : { clientId },
  );
  if (!result.ok) {
    return yield* fromCommandFailure('list-sessions', result);
  }

  const { sessions } = result.data;
  yield* telemetry.record(MonitorCode.COMMAND_LIST_SESSIONS_SUCCESS, {
    m1: sessions.length,
    d1: toJsonString(sessions.map((session) => ({ type: session.type }))),
  });
  yield* output.print(toJsonString(sessions, true));
});

export interface WaitForClientEffectOptions {
  readonly clientName?: string;
  readonly timeoutMs?: number;
  readonly intervalMs?: number;
}

export interface WaitForClientEffectResult {
  readonly clients: Client[];
  readonly attempts: number;
  readonly durationMs: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_INTERVAL_MS = 1_000;
const DEFAULT_PROTOCOL_TIMEOUT: Duration.Input = '10 seconds';

export const waitForClientCommandEffect = Effect.fn(
  'waitForClientCommandEffect',
)(function*(options: WaitForClientEffectOptions = {}) {
  const commandClient = yield* CliCommandClient;
  const output = yield* CliOutput;
  const telemetry = yield* CliTelemetry;

  const clientName = options.clientName;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;

  yield* telemetry.record(MonitorCode.COMMAND_WAIT_FOR_CLIENT, {
    d1: clientName ?? '',
    m1: timeoutMs,
    m2: intervalMs,
  });

  const params: StreamCommandParams<'wait-for-client'> = {
    ...(clientName === undefined ? {} : { clientName }),
    timeoutMs,
    intervalMs,
  };
  let matchedResult: WaitForClientEffectResult | undefined;

  yield* Effect.scoped(
    Effect.gen(function*() {
      const fiberSignal = yield* Effect.abortSignal;
      const signal = AbortSignal.any([
        makeTimeoutSignal(timeoutMs),
        fiberSignal,
      ]);
      yield* commandClient
        .stream('wait-for-client', params, { signal, method: 'POST' })
        .pipe(
          Stream.mapEffect(
            Effect.fnUntraced(function*(event) {
              if (!event.ok) {
                return yield* fromCommandFailure('wait-for-client', event);
              }
              const availableClients = event.data.availableClients;
              yield* telemetry.record(
                MonitorCode.COMMAND_WAIT_FOR_CLIENT_LIST_CLIENTS_SUCCESS,
                {
                  m1: availableClients.length,
                  m2: event.data.attempts,
                  d1: summarizeClients(availableClients),
                },
              );
              if (event.data.matched) {
                yield* telemetry.record(
                  MonitorCode.COMMAND_WAIT_FOR_CLIENT_SUCCESS,
                  {
                    m1: availableClients.length,
                    m2: event.data.attempts,
                    m3: event.data.elapsedMs,
                    d1: summarizeClients(availableClients),
                  },
                );
                yield* output.print(toJsonString(event.data.clients, true));
                matchedResult = {
                  clients: availableClients,
                  attempts: event.data.attempts,
                  durationMs: event.data.elapsedMs,
                };
              }
              return event.data.matched;
            }),
          ),
          Stream.takeUntil((matched) => matched),
          Stream.runDrain,
        );
    }),
  );

  if (!matchedResult) {
    return yield* makeCliCommandError({
      command: 'wait-for-client',
      reason: 'StreamEnded',
      message: 'Wait-for-client stream ended before producing a final result.',
    });
  }

  return matchedResult;
});

export interface CdpCommandEffectOptions {
  readonly clientId: string;
  readonly sessionId: number;
  readonly method: string;
  readonly params?: Record<string, unknown>;
  readonly thread?: CdpThread;
  readonly timeout?: Duration.Input;
}

export const cdpCommandEffect = Effect.fn('cdpCommandEffect')(function*(
  options: CdpCommandEffectOptions,
) {
  const connector = yield* EffectConnector;
  const output = yield* CliOutput;
  const telemetry = yield* CliTelemetry;
  const timeout = options.timeout ?? DEFAULT_PROTOCOL_TIMEOUT;
  const timeoutMs = Math.round(
    Duration.toMillis(Duration.fromInputUnsafe(timeout)),
  );

  yield* telemetry.record(MonitorCode.COMMAND_CDP, { d1: options.method });
  const result = yield* connector
    .withClient(
      options.clientId,
      Cdp.request(
        options.sessionId,
        options.method,
        {
          params: options.params ?? {},
          ...(options.thread === undefined ? {} : { thread: options.thread }),
        },
      ),
    )
    .pipe(
      Effect.mapError((cause) =>
        makeCliCommandError({
          command: 'cdp',
          reason: 'ConnectorFailure',
          cause,
          context: { method: options.method },
        })
      ),
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () =>
          Effect.fail(
            makeCliCommandError({
              command: 'cdp',
              reason: 'ConnectorFailure',
              message:
                `CDP request ${options.method} timed out after ${timeoutMs}ms`,
              cause: ProtocolTimeoutError.make({
                operation: options.method,
                timeoutMs,
                outcome: 'sent_unknown',
                message:
                  `Request ${options.method} timed out after ${timeoutMs}ms`,
              }),
              context: { method: options.method },
            }),
          ),
      }),
    );

  yield* telemetry.record(MonitorCode.COMMAND_CDP_SUCCESS, {});
  yield* output.print(toJsonString(result, true));
  return result;
});

export interface AppCommandEffectOptions {
  readonly clientId: string;
  readonly method: string;
  readonly params?: Record<string, unknown>;
  readonly timeout?: Duration.Input;
}

export const appCommandEffect = Effect.fn('appCommandEffect')(function*(
  options: AppCommandEffectOptions,
) {
  const connector = yield* EffectConnector;
  const output = yield* CliOutput;
  const telemetry = yield* CliTelemetry;
  const timeout = options.timeout ?? DEFAULT_PROTOCOL_TIMEOUT;
  const timeoutMs = Math.round(
    Duration.toMillis(Duration.fromInputUnsafe(timeout)),
  );

  yield* telemetry.record(MonitorCode.COMMAND_APP, { d1: options.method });
  const result = yield* connector
    .withClient(
      options.clientId,
      App.request(options.method, { params: options.params ?? {} }),
    )
    .pipe(
      Effect.mapError((cause) =>
        makeCliCommandError({
          command: 'app',
          reason: 'ConnectorFailure',
          cause,
          context: { method: options.method },
        })
      ),
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () =>
          Effect.fail(
            makeCliCommandError({
              command: 'app',
              reason: 'ConnectorFailure',
              message:
                `App request ${options.method} timed out after ${timeoutMs}ms`,
              cause: ProtocolTimeoutError.make({
                operation: options.method,
                timeoutMs,
                outcome: 'sent_unknown',
                message:
                  `Request ${options.method} timed out after ${timeoutMs}ms`,
              }),
              context: { method: options.method },
            }),
          ),
      }),
    );

  yield* telemetry.record(MonitorCode.COMMAND_APP_SUCCESS, {});
  yield* output.print(toJsonString(result, true));
  return result;
});

export interface GlobalSwitchListItem {
  readonly key: GlobalKeys;
  readonly value?: boolean;
  readonly error?: string;
}

export interface GlobalSwitchListEffectOptions {
  readonly clientId: string;
  readonly failFast?: boolean;
  readonly timeout?: Duration.Input;
}

export const globalSwitchListEffect = Effect.fn('globalSwitchListEffect')(
  function*(options: GlobalSwitchListEffectOptions) {
    const connector = yield* EffectConnector;
    const output = yield* CliOutput;
    const telemetry = yield* CliTelemetry;
    const timeout = options.timeout ?? DEFAULT_PROTOCOL_TIMEOUT;
    const timeoutMs = Math.round(
      Duration.toMillis(Duration.fromInputUnsafe(timeout)),
    );
    const failFast = options.failFast ?? false;

    yield* telemetry.record(MonitorCode.COMMAND_GLOBAL_SWITCH_LIST, {});

    const switches: GlobalSwitchListItem[] = [];
    let sessionScope: Scope.Closeable | undefined;
    let sessionConn: ProtocolConnection['Service'] | undefined;
    const resetSession = Effect.suspend(() => {
      const currentScope = sessionScope;
      sessionScope = undefined;
      sessionConn = undefined;
      return currentScope === undefined
        ? Effect.void
        : Scope.close(currentScope, Exit.void);
    });

    yield* Effect.addFinalizer(() => resetSession);

    for (const key of GLOBAL_SWITCH_KEYS) {
      const queryKey = Effect.gen(function*() {
        if (
          sessionConn === undefined
          || (yield* sessionConn.isClosed)
        ) {
          yield* resetSession;
          const nextScope = yield* Scope.make();
          sessionScope = nextScope;
          const client = yield* connector.client(options.clientId);
          sessionConn = yield* client.connect.pipe(
            Effect.provideService(Scope.Scope, nextScope),
          );
        }
        return yield* DebugRouter.getGlobalSwitchOrFalse(key).pipe(
          Effect.provideService(ProtocolConnection, sessionConn),
        );
      }).pipe(
        Effect.mapBoth({
          onSuccess: (value): GlobalSwitchListItem => ({ key, value }),
          onFailure: (cause) =>
            makeCliCommandError({
              command: 'global-switch list',
              reason: 'ConnectorFailure',
              cause,
            }),
        }),
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () =>
            Effect.fail(
              makeCliCommandError({
                command: 'global-switch list',
                reason: 'ConnectorFailure',
                message:
                  `Global switch get (${key}) timed out after ${timeoutMs}ms`,
                cause: ProtocolTimeoutError.make({
                  operation: `global-switch get (${key})`,
                  timeoutMs,
                  outcome: 'sent_unknown',
                  message:
                    `Global switch get (${key}) timed out after ${timeoutMs}ms`,
                }),
              }),
            ),
        }),
      );

      const item = yield* queryKey.pipe(
        Effect.tapError(() => resetSession),
        Effect.catch((error) =>
          failFast
            ? Effect.fail(error)
            : Effect.succeed<GlobalSwitchListItem>({
              key,
              error: error.message,
            })
        ),
      );
      switches.push(item);
    }

    yield* resetSession;

    yield* telemetry.record(MonitorCode.COMMAND_GLOBAL_SWITCH_LIST_SUCCESS, {
      m1: switches.length,
    });
    const payload = { switches };
    yield* output.print(toJsonString(payload, true));
    return payload;
  },
);

export interface GlobalSwitchGetEffectOptions {
  readonly clientId: string;
  readonly key: GlobalKeys;
  readonly timeout?: Duration.Input;
}

export const globalSwitchGetEffect = Effect.fn('globalSwitchGetEffect')(
  function*(options: GlobalSwitchGetEffectOptions) {
    const connector = yield* EffectConnector;
    const output = yield* CliOutput;
    const telemetry = yield* CliTelemetry;
    const timeout = options.timeout ?? DEFAULT_PROTOCOL_TIMEOUT;
    const timeoutMs = Math.round(
      Duration.toMillis(Duration.fromInputUnsafe(timeout)),
    );

    yield* telemetry.record(MonitorCode.COMMAND_GLOBAL_SWITCH_GET, {
      d1: options.key,
    });
    const value = yield* connector
      .withClient(options.clientId, DebugRouter.getGlobalSwitch(options.key))
      .pipe(
        Effect.mapError((cause) =>
          makeCliCommandError({
            command: 'global-switch get',
            reason: 'ConnectorFailure',
            cause,
          })
        ),
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () =>
            Effect.fail(
              makeCliCommandError({
                command: 'global-switch get',
                reason: 'ConnectorFailure',
                message:
                  `Global switch get (${options.key}) timed out after ${timeoutMs}ms`,
                cause: ProtocolTimeoutError.make({
                  operation: `global-switch get (${options.key})`,
                  timeoutMs,
                  outcome: 'sent_unknown',
                  message:
                    `Global switch get (${options.key}) timed out after ${timeoutMs}ms`,
                }),
              }),
            ),
        }),
      );

    yield* telemetry.record(MonitorCode.COMMAND_GLOBAL_SWITCH_GET_SUCCESS, {
      d1: options.key,
      d2: value,
    });
    const payload = { key: options.key, value };
    yield* output.print(toJsonString(payload, true));
    return payload;
  },
);

export interface GlobalSwitchSetEffectOptions {
  readonly clientId: string;
  readonly key: GlobalKeys;
  readonly value: boolean;
  readonly timeout?: Duration.Input;
}

export const globalSwitchSetEffect = Effect.fn('globalSwitchSetEffect')(
  function*(options: GlobalSwitchSetEffectOptions) {
    const connector = yield* EffectConnector;
    const output = yield* CliOutput;
    const telemetry = yield* CliTelemetry;
    const timeout = options.timeout ?? DEFAULT_PROTOCOL_TIMEOUT;
    const timeoutMs = Math.round(
      Duration.toMillis(Duration.fromInputUnsafe(timeout)),
    );

    yield* telemetry.record(MonitorCode.COMMAND_GLOBAL_SWITCH_SET, {
      d1: options.key,
      d2: options.value,
    });
    yield* connector
      .withClient(
        options.clientId,
        DebugRouter.setGlobalSwitch(options.key, options.value),
      )
      .pipe(
        Effect.mapError((cause) =>
          makeCliCommandError({
            command: 'global-switch set',
            reason: 'ConnectorFailure',
            cause,
          })
        ),
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () =>
            Effect.fail(
              makeCliCommandError({
                command: 'global-switch set',
                reason: 'ConnectorFailure',
                message:
                  `Global switch set (${options.key}) timed out after ${timeoutMs}ms`,
                cause: ProtocolTimeoutError.make({
                  operation: `global-switch set (${options.key})`,
                  timeoutMs,
                  outcome: 'sent_unknown',
                  message:
                    `Global switch set (${options.key}) timed out after ${timeoutMs}ms`,
                }),
              }),
            ),
        }),
      );

    yield* telemetry.record(MonitorCode.COMMAND_GLOBAL_SWITCH_SET_SUCCESS, {
      d1: options.key,
      d2: options.value,
    });
    const payload = { key: options.key, value: options.value };
    yield* output.print(toJsonString(payload, true));
    return payload;
  },
);

export interface OpenCommandEffectOptions {
  readonly url: string;
  readonly clientId?: string;
}

export const openCommandEffect = Effect.fn('openCommandEffect')(function*(
  options: OpenCommandEffectOptions,
) {
  const commandClient = yield* CliCommandClient;
  const output = yield* CliOutput;
  const telemetry = yield* CliTelemetry;

  yield* telemetry.record(MonitorCode.COMMAND_OPEN, {});
  const result = yield* commandClient.execute('open', {
    url: options.url,
    ...(options.clientId === undefined ? {} : { clientId: options.clientId }),
  });
  if (!result.ok) {
    return yield* fromCommandFailure('open', result);
  }

  yield* telemetry.record(MonitorCode.COMMAND_OPEN_SUCCESS, {
    d1: options.url,
  });
  yield* output.print(toJsonString(result.data.response, true));
  return result.data.response;
});

export interface EvaluateExpressionEffectOptions {
  readonly clientId: string;
  readonly sessionId: number;
  readonly expression: string;
  readonly thread?: string;
  readonly silent?: boolean;
  readonly contextId?: number;
  readonly throwOnSideEffect?: boolean;
  readonly generatePreview?: boolean;
  readonly objectGroup?: string;
  readonly returnByValue?: boolean;
  readonly awaitPromise?: boolean;
  readonly includeCommandLineAPI?: boolean;
  readonly timeout?: Duration.Input;
}

export const evaluateExpressionEffect = Effect.fn('evaluateExpressionEffect')(
  function*(options: EvaluateExpressionEffectOptions) {
    const connector = yield* EffectConnector;
    const thread = options.thread ?? 'background';
    if (thread !== 'background' && thread !== 'main') {
      return yield* makeCliCommandError({
        command: 'evaluate',
        reason: 'InvalidArgument',
        message: `Invalid thread: ${thread}. Expected 'background' or 'main'.`,
      });
    }
    if (
      options.contextId !== undefined && !Number.isInteger(options.contextId)
    ) {
      return yield* makeCliCommandError({
        command: 'evaluate',
        reason: 'InvalidArgument',
        message:
          `Invalid context ID: ${options.contextId}. Expected an integer.`,
      });
    }

    const evaluateParams: Record<string, unknown> = Object.fromEntries(
      [
        [
          'expression',
          thread === 'background'
            ? wrapExpression(options.expression)
            : options.expression,
        ],
        ['silent', options.silent],
        ['contextId', options.contextId],
        ['throwOnSideEffect', options.throwOnSideEffect],
        ['generatePreview', options.generatePreview],
        ['objectGroup', options.objectGroup],
        ['returnByValue', options.returnByValue ?? true],
        ['awaitPromise', options.awaitPromise],
        ['includeCommandLineAPI', options.includeCommandLineAPI],
      ].filter(([, value]) => value !== undefined),
    );

    const timeout = options.timeout ?? '30 seconds';
    const timeoutMs = Math.round(
      Duration.toMillis(Duration.fromInputUnsafe(timeout)),
    );
    const protocolEffect = thread === 'main'
      ? Cdp.request(options.sessionId, 'Runtime.evaluate', {
        thread: 'main',
        params: evaluateParams,
      })
      : Effect.gen(function*() {
        yield* Cdp.request(options.sessionId, 'Debugger.enable', {
          params: {},
        });
        return yield* Cdp.request(options.sessionId, 'Runtime.evaluate', {
          params: evaluateParams,
        });
      });

    return yield* connector
      .withClient(options.clientId, protocolEffect)
      .pipe(
        Effect.mapError((cause) =>
          makeCliCommandError({
            command: 'evaluate',
            reason: 'ConnectorFailure',
            cause,
            context: { method: 'Runtime.evaluate' },
          })
        ),
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () =>
            Effect.fail(
              makeCliCommandError({
                command: 'evaluate',
                reason: 'ConnectorFailure',
                message: `Evaluate request timed out after ${timeoutMs}ms`,
                cause: ProtocolTimeoutError.make({
                  operation: 'Runtime.evaluate',
                  timeoutMs,
                  outcome: 'sent_unknown',
                  message:
                    `Request Runtime.evaluate timed out after ${timeoutMs}ms`,
                }),
                context: { method: 'Runtime.evaluate' },
              }),
            ),
        }),
      );
  },
);

export const evaluateCommandEffect = Effect.fn('evaluateCommandEffect')(
  function*(options: EvaluateExpressionEffectOptions) {
    const output = yield* CliOutput;
    const telemetry = yield* CliTelemetry;

    yield* telemetry.record(MonitorCode.COMMAND_CDP, {
      d1: 'Runtime.evaluate',
    });
    const result = yield* evaluateExpressionEffect(options);
    yield* telemetry.record(MonitorCode.COMMAND_CDP_SUCCESS, {});
    yield* output.print(toJsonString(result, true));
    return result;
  },
);

export type ActionCommandName = keyof CommandMap;

export function executeActionCommandEffect<Name extends ActionCommandName>(
  action: Name,
  params: CommandParams<Name>,
): Effect.Effect<CommandData<Name>, CliCommandError, CliCommandClient> {
  return Effect.gen(function*() {
    const commandClient = yield* CliCommandClient;
    const result = (yield* commandClient.execute(
      ...([action, params] as unknown as CliExecuteArgs<Name>),
    )) as CommandResult<CommandData<Name>>;
    if (!result.ok) {
      return yield* fromCommandFailure(String(action), result);
    }
    return result.data;
  });
}

export const snapshotCommandEffect = Effect.fn('snapshotCommandEffect')(
  function*(params: CommandParams<'snapshot'>) {
    return yield* executeActionCommandEffect('snapshot', params);
  },
);

export const tapCommandEffect = Effect.fn('tapCommandEffect')(function*(
  params: CommandParams<'tap'>,
) {
  return yield* executeActionCommandEffect('tap', params);
});

export const longPressCommandEffect = Effect.fn('longPressCommandEffect')(
  function*(params: CommandParams<'long-press'>) {
    return yield* executeActionCommandEffect('long-press', params);
  },
);

export const fillCommandEffect = Effect.fn('fillCommandEffect')(function*(
  params: CommandParams<'fill'>,
) {
  return yield* executeActionCommandEffect('fill', params);
});

export const clearCommandEffect = Effect.fn('clearCommandEffect')(function*(
  params: CommandParams<'clear'>,
) {
  return yield* executeActionCommandEffect('clear', params);
});

export const scrollCommandEffect = Effect.fn('scrollCommandEffect')(function*(
  params: CommandParams<'scroll'>,
) {
  return yield* executeActionCommandEffect('scroll', params);
});

export const waitCommandEffect = Effect.fn('waitCommandEffect')(function*(
  params: CommandParams<'wait'>,
) {
  const commandClient = yield* CliCommandClient;
  const timeout = params.timeout ?? 10_000;
  let finalResult: CommandResult<CommandData<'wait'>> | undefined;

  yield* Effect.scoped(
    Effect.gen(function*() {
      const fiberSignal = yield* Effect.abortSignal;
      const signal = AbortSignal.any([
        makeTimeoutSignal(timeout),
        fiberSignal,
      ]);
      yield* commandClient
        .stream('wait', params, { signal, method: 'POST' })
        .pipe(
          Stream.map((rawEvent) => {
            const event = rawEvent as CommandResult<CommandData<'wait'>>;
            if (!event.ok || event.action === 'wait') {
              finalResult = event;
              return true;
            }
            return false;
          }),
          Stream.takeUntil((done) => done),
          Stream.runDrain,
        );
    }),
  );

  const terminal = finalResult
    ?? fail('wait', 'Wait stream ended before producing a final result.', {
      reason: 'empty-stream',
      recoverable: true,
    });
  if (!terminal.ok) {
    return yield* fromCommandFailure('wait', terminal);
  }
  return terminal.data;
});

export type GetCommandEffectOptions =
  | {
    readonly kind: 'text';
    readonly params: CommandParams<'get-text'>;
  }
  | {
    readonly kind: 'style';
    readonly params: CommandParams<'get-style'>;
  };

export const getCommandEffect = Effect.fn('getCommandEffect')(function*(
  options: GetCommandEffectOptions,
) {
  if (options.kind === 'text') {
    return yield* executeActionCommandEffect('get-text', options.params);
  }
  return yield* executeActionCommandEffect('get-style', options.params);
});

export interface InspectCommandEffectOptions {
  readonly clientId: string;
  readonly sessionId: string | number;
  readonly port?: number;
}

const DEFAULT_INSPECT_PORT = 21783;

export const inspectCommandEffect = Effect.fn('inspectCommandEffect')(
  function*(options: InspectCommandEffectOptions) {
    const output = yield* CliOutput;
    const telemetry = yield* CliTelemetry;

    yield* telemetry.record(MonitorCode.COMMAND_OPEN, {});
    const port = options.port ?? DEFAULT_INSPECT_PORT;
    const inspectorUrl =
      `http://127.0.0.1:${port}/devtool/connector/inspector?clientId=${
        encodeURIComponent(options.clientId)
      }&sessionId=${encodeURIComponent(String(options.sessionId))}`;
    yield* output.print(inspectorUrl);
    return inspectorUrl;
  },
);

export const getSourceInfoCommandEffect = Effect.fn(
  'getSourceInfoCommandEffect',
)(function*(params: CommandParams<'get-source-info'>) {
  return yield* executeActionCommandEffect('get-source-info', params);
});
