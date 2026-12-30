// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  type CommandFailure,
  DevtoolErrorCode,
  type DiagnosticContext,
  ErrorOutcome,
  toDevtoolDiagnostic,
} from '@lynx-js/devtool-connector/effect';
import { Schema } from 'effect';

export const CliCommandErrorReason = Schema.Literals([
  'NoClients',
  'CommandFailed',
  'InvalidArgument',
  'StreamEnded',
  'ConnectorFailure',
]);

export type CliCommandErrorReason = typeof CliCommandErrorReason.Type;

const isCliCommandErrorReason = Schema.is(CliCommandErrorReason);

export class CliCommandError extends Schema.TaggedError<
  CliCommandError,
  { readonly brand: unique symbol; }
>()('CliCommandError', {
  command: Schema.String,
  reason: CliCommandErrorReason,
  commandReason: Schema.optionalKey(Schema.String),
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
  code: Schema.optionalKey(DevtoolErrorCode),
  recoverable: Schema.optionalKey(Schema.Boolean),
  retryable: Schema.optionalKey(Schema.Boolean),
  outcome: Schema.optionalKey(ErrorOutcome),
  nextActions: Schema.optionalKey(Schema.Array(Schema.String)),
  remoteCode: Schema.optionalKey(Schema.Union([Schema.Finite, Schema.String])),
}) {}

export interface MakeCliCommandErrorOptions {
  readonly command: string;
  readonly reason: CliCommandErrorReason;
  readonly commandReason?: string;
  readonly message?: string;
  readonly cause?: unknown;
  readonly context?: DiagnosticContext;
  readonly recoverable?: boolean;
  readonly retryable?: boolean;
  readonly outcome?: ErrorOutcome;
  readonly nextActions?: readonly string[];
}

export function makeCliCommandError(
  options: MakeCliCommandErrorOptions,
): CliCommandError {
  const diag = toDevtoolDiagnostic(
    options.cause ?? new Error(options.message ?? `${options.command} failed`),
    {
      action: options.command,
      ...options.context,
    },
  );
  return CliCommandError.make({
    command: options.command,
    reason: options.reason,
    ...(options.commandReason === undefined
      ? {}
      : { commandReason: options.commandReason }),
    message: options.message ?? diag.message,
    ...(options.cause === undefined ? {} : { cause: options.cause }),
    code: diag.code,
    recoverable: options.recoverable ?? diag.recoverable,
    retryable: options.retryable ?? diag.retryable,
    outcome: options.outcome ?? diag.outcome,
    nextActions: options.nextActions !== undefined
      ? [...options.nextActions]
      : [...diag.nextActions],
    ...(diag.remoteCode === undefined ? {} : { remoteCode: diag.remoteCode }),
  });
}

export function fromCommandFailure(
  command: string,
  failure: CommandFailure,
): CliCommandError {
  const reason: CliCommandErrorReason = failure.error.reason === 'no-clients'
    ? 'NoClients'
    : 'CommandFailed';
  const commandReason = failure.error.reason !== undefined
      && !isCliCommandErrorReason(failure.error.reason)
    ? failure.error.reason
    : undefined;
  const diag = toDevtoolDiagnostic(failure.error, { action: command });
  const remoteCode = failure.error.remoteCode ?? diag.remoteCode;
  return CliCommandError.make({
    command,
    reason,
    ...(commandReason === undefined ? {} : { commandReason }),
    message: failure.error.message,
    cause: failure.error,
    code: diag.code,
    recoverable: failure.error.recoverable ?? diag.recoverable,
    retryable: failure.error.retryable ?? diag.retryable,
    outcome: failure.error.outcome ?? diag.outcome,
    nextActions: failure.error.nextActions !== undefined
      ? [...failure.error.nextActions]
      : [...diag.nextActions],
    ...(remoteCode === undefined ? {} : { remoteCode }),
  });
}
