// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  App,
  Cdp,
  type CommandAction,
  type CommandClient,
  type CommandData,
  type CommandFailure,
  type CommandParams,
  type CommandSuccess,
  DebugRouter,
  type DevtoolDiagnostic,
  type DevtoolErrorCode,
  EffectConnector,
  EffectConnectorError,
  type EffectConnectorOptions,
  type EffectConnectorService,
  ERROR_CATALOG,
  type ErrorOutcome,
  formatDiagnosticText,
  layerFromTransports,
  type LayerFromTransportsOptions,
  layerScopedTransports,
  makeEffectConnector,
  ProtocolConnection,
  Screenshot,
  type StreamCommandAction,
  type StreamCommandEvent,
  type StreamCommandParams,
  toDevtoolDiagnostic,
} from '@lynx-js/devtool-connector/effect';
import type { Transport } from '@lynx-js/devtool-connector/transport';
import { Context, Effect, Layer, Stream } from 'effect';
import { createDefaultTransports } from '../connector.ts';
import {
  type CliTelemetry as CliTelemetryFn,
  logMonitor,
  type TelemetryData,
} from '../telemetry.ts';
import { CliCommandError, makeCliCommandError } from './errors.ts';

function writeStdout(line: string): void {
  console.log(line);
}

export interface CliOutputCapture {
  readonly lines: string[];
  readonly layer: Layer.Layer<CliOutput>;
}

export class CliOutput extends Context.Service<
  CliOutput,
  {
    readonly print: (line: string) => Effect.Effect<void>;
  }
>()('agent-lynx/effect/CliOutput') {
  static readonly live: Layer.Layer<CliOutput> = Layer.succeed(
    CliOutput,
    CliOutput.of({
      print: (line: string) => Effect.sync(() => writeStdout(line)),
    }),
  );

  static fromFn(print: (line: string) => void): Layer.Layer<CliOutput> {
    return Layer.succeed(
      CliOutput,
      CliOutput.of({
        print: (line: string) => Effect.sync(() => print(line)),
      }),
    );
  }

  static makeCapture(): CliOutputCapture {
    const lines: string[] = [];
    const layer = Layer.succeed(
      CliOutput,
      CliOutput.of({
        print: (line: string) =>
          Effect.sync(() => {
            lines.push(line);
          }),
      }),
    );
    return { lines, layer };
  }
}

export interface CliTelemetryEvent {
  readonly code: number;
  readonly data: Record<string, unknown>;
}

export interface CliTelemetryCapture {
  readonly events: CliTelemetryEvent[];
  readonly layer: Layer.Layer<CliTelemetry>;
}

export class CliTelemetry extends Context.Service<
  CliTelemetry,
  {
    readonly record: (
      code: number,
      data: Record<string, unknown>,
    ) => Effect.Effect<void>;
  }
>()('agent-lynx/effect/CliTelemetry') {
  static readonly live: Layer.Layer<CliTelemetry> = CliTelemetry.fromFn(
    logMonitor,
  );

  static fromFn(
    report: CliTelemetryFn = logMonitor,
  ): Layer.Layer<CliTelemetry> {
    return Layer.succeed(
      CliTelemetry,
      CliTelemetry.of({
        record: (code: number, data: Record<string, unknown>) =>
          Effect.sync(() => {
            report(code, data as TelemetryData);
          }),
      }),
    );
  }

  static makeCapture(): CliTelemetryCapture {
    const events: CliTelemetryEvent[] = [];
    const layer = Layer.succeed(
      CliTelemetry,
      CliTelemetry.of({
        record: (code: number, data: Record<string, unknown>) =>
          Effect.sync(() => {
            events.push({ code, data });
          }),
      }),
    );
    return { events, layer };
  }
}

export type CorrelatedCommandResult<Name extends CommandAction> = Name extends
  CommandAction ?
    | (Omit<CommandSuccess<CommandData<Name>>, 'action'> & {
      readonly action: Name;
    })
    | (Omit<CommandFailure, 'action'> & { readonly action: Name; })
  : never;

export type CliExecuteArgs<Name extends CommandAction> = Name extends
  CommandAction ? [
    action: Name,
    params: CommandParams<Name>,
    options?: { readonly timeoutMs?: number; readonly signal?: AbortSignal; },
  ]
  : never;

export type CorrelatedStreamCommandResult<Name extends StreamCommandAction> =
  Name extends StreamCommandAction ?
      | (Omit<CommandSuccess<StreamCommandEvent<Name>>, 'action'> & {
        readonly action: Name;
      })
      | (Omit<CommandFailure, 'action'> & { readonly action: Name; })
    : never;

export type CliStreamArgs<Name extends StreamCommandAction> = Name extends
  StreamCommandAction ? [
    action: Name,
    params: StreamCommandParams<Name>,
    options?: {
      readonly signal?: AbortSignal;
      readonly method?: 'GET' | 'POST';
    },
  ]
  : never;

export class CliCommandClient extends Context.Service<
  CliCommandClient,
  {
    readonly execute: <Name extends CommandAction>(
      ...args: CliExecuteArgs<Name>
    ) => Effect.Effect<CorrelatedCommandResult<Name>, CliCommandError>;
    readonly stream: <Name extends StreamCommandAction>(
      ...args: CliStreamArgs<Name>
    ) => Stream.Stream<CorrelatedStreamCommandResult<Name>, CliCommandError>;
  }
>()('agent-lynx/effect/CliCommandClient') {
  static layerFromCommandClient(
    commandClient: CommandClient,
  ): Layer.Layer<CliCommandClient> {
    return Layer.succeed(
      CliCommandClient,
      CliCommandClient.of({
        execute: <Name extends CommandAction>(
          ...[command, params, options]: CliExecuteArgs<Name>
        ) =>
          Effect.tryPromise({
            try: (signal) =>
              commandClient.execute(command, params, {
                ...options,
                signal: options?.signal
                  ? AbortSignal.any([options.signal, signal])
                  : signal,
              }) as Promise<CorrelatedCommandResult<Name>>,
            catch: (cause) =>
              makeCliCommandError({
                command: String(command),
                reason: 'CommandFailed',
                cause,
              }),
          }),
        stream: <Name extends StreamCommandAction>(
          ...[command, params, options]: CliStreamArgs<Name>
        ) =>
          Stream.unwrap(
            Effect.gen(function*() {
              const fiberSignal = yield* Effect.abortSignal;
              const effectiveSignal = options?.signal
                ? AbortSignal.any([options.signal, fiberSignal])
                : fiberSignal;
              return Stream.fromAsyncIterable(
                commandClient.stream(command, params, {
                  ...options,
                  signal: effectiveSignal,
                }) as AsyncIterable<CorrelatedStreamCommandResult<Name>>,
                (cause) =>
                  makeCliCommandError({
                    command: String(command),
                    reason: 'CommandFailed',
                    cause,
                  }),
              );
            }),
          ),
      }),
    );
  }
}

export {
  App,
  Cdp,
  DebugRouter,
  type DevtoolDiagnostic,
  type DevtoolErrorCode,
  EffectConnector,
  EffectConnectorError,
  type EffectConnectorOptions,
  type EffectConnectorService,
  ERROR_CATALOG,
  type ErrorOutcome,
  formatDiagnosticText,
  layerFromTransports,
  type LayerFromTransportsOptions,
  layerScopedTransports,
  makeEffectConnector,
  ProtocolConnection,
  Screenshot,
  toDevtoolDiagnostic,
};
export {
  type ActionCommandName,
  appCommandEffect,
  type AppCommandEffectOptions,
  cdpCommandEffect,
  type CdpCommandEffectOptions,
  clearCommandEffect,
  evaluateCommandEffect,
  evaluateExpressionEffect,
  type EvaluateExpressionEffectOptions,
  executeActionCommandEffect,
  fillCommandEffect,
  getCommandEffect,
  type GetCommandEffectOptions,
  getSourceInfoCommandEffect,
  globalSwitchGetEffect,
  type GlobalSwitchGetEffectOptions,
  globalSwitchListEffect,
  type GlobalSwitchListEffectOptions,
  type GlobalSwitchListItem,
  globalSwitchSetEffect,
  type GlobalSwitchSetEffectOptions,
  inspectCommandEffect,
  type InspectCommandEffectOptions,
  listClientsCommandEffect,
  listSessionsCommandEffect,
  longPressCommandEffect,
  openCommandEffect,
  type OpenCommandEffectOptions,
  scrollCommandEffect,
  snapshotCommandEffect,
  tapCommandEffect,
  waitCommandEffect,
  waitForClientCommandEffect,
  type WaitForClientEffectOptions,
  type WaitForClientEffectResult,
} from './commands.ts';
export {
  CliCommandError,
  CliCommandErrorReason,
  fromCommandFailure,
  makeCliCommandError,
  type MakeCliCommandErrorOptions,
} from './errors.ts';
export { runCliEffect, type RunCliEffectOptions } from './runtime.ts';

export function createDefaultEffectConnector(
  transports: readonly Transport[] = createDefaultTransports(),
  options?: EffectConnectorOptions,
): Effect.Effect<EffectConnectorService, EffectConnectorError> {
  return makeEffectConnector(transports, options);
}

export function layerDefaultEffectConnector(
  transports: readonly Transport[] = createDefaultTransports(),
  options?: LayerFromTransportsOptions,
): Layer.Layer<EffectConnector, EffectConnectorError> {
  return layerFromTransports(transports, options);
}
