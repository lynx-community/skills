// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  type DevtoolDiagnostic,
  DevtoolErrorCode,
  type DiagnosticContext,
  ErrorOutcome,
  formatDiagnosticText,
  toDevtoolDiagnostic,
} from '@lynx-js/devtool-connector/effect';
import { Schema } from 'effect';

export type McpToolErrorReason =
  | 'ConnectorFailure'
  | 'Cancelled'
  | 'InvalidParams';

export class McpToolError extends Schema.TaggedError<
  McpToolError,
  { readonly brand: unique symbol; }
>()('McpToolError', {
  toolName: Schema.String,
  reason: Schema.Literals(['ConnectorFailure', 'Cancelled', 'InvalidParams']),
  message: Schema.String,
  code: DevtoolErrorCode,
  recoverable: Schema.Boolean,
  retryable: Schema.Boolean,
  outcome: ErrorOutcome,
  nextActions: Schema.Array(Schema.String),
  remoteCode: Schema.optionalKey(Schema.Union([Schema.Finite, Schema.String])),
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

export function formatJson(value: unknown, space?: number): string {
  return JSON.stringify(value, null, space);
}

export function formatErrorMessage(cause: unknown): string {
  if (
    typeof cause === 'object' && cause !== null && 'message' in cause
    && typeof cause.message === 'string'
  ) {
    return cause.message;
  }
  return String(cause);
}

export interface MakeMcpToolErrorOptions {
  readonly toolName: string;
  readonly reason: McpToolErrorReason;
  readonly message: string;
  readonly cause?: unknown;
  readonly context?: DiagnosticContext | undefined;
}

export function makeMcpToolError(
  options: MakeMcpToolErrorOptions,
): McpToolError {
  const diagnostic = options.reason === 'Cancelled'
    ? toDevtoolDiagnostic(
      {
        _tag: 'McpToolError',
        reason: 'Cancelled',
        message: options.message,
        ...(options.cause === undefined ? {} : { cause: options.cause }),
      },
      options.context,
    )
    : toDevtoolDiagnostic(
      options.cause ?? {
        _tag: 'McpToolError',
        reason: options.reason,
        message: options.message,
      },
      options.context,
    );

  return McpToolError.make({
    toolName: options.toolName,
    reason: options.reason,
    message: options.message,
    code: diagnostic.code,
    recoverable: diagnostic.recoverable,
    retryable: diagnostic.retryable,
    outcome: diagnostic.outcome,
    nextActions: [...diagnostic.nextActions],
    ...(diagnostic.remoteCode === undefined
      ? {}
      : { remoteCode: diagnostic.remoteCode }),
    ...(options.cause === undefined ? {} : { cause: options.cause }),
  });
}

export function toConnectorError(
  toolName: string,
  context?: DiagnosticContext,
) {
  return (cause: unknown): McpToolError => {
    const diagnostic = toDevtoolDiagnostic(cause, context);
    return McpToolError.make({
      toolName,
      reason: diagnostic.code === 'DEVTOOL_CANCELLED'
        ? 'Cancelled'
        : 'ConnectorFailure',
      message: formatErrorMessage(cause),
      code: diagnostic.code,
      recoverable: diagnostic.recoverable,
      retryable: diagnostic.retryable,
      outcome: diagnostic.outcome,
      nextActions: [...diagnostic.nextActions],
      ...(diagnostic.remoteCode === undefined
        ? {}
        : { remoteCode: diagnostic.remoteCode }),
      cause,
    });
  };
}

export {
  type DevtoolDiagnostic,
  DevtoolErrorCode,
  type DiagnosticContext,
  ErrorOutcome,
  formatDiagnosticText,
  toDevtoolDiagnostic,
};
