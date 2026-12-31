// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import {
  type DevtoolErrorCode,
  ERROR_CATALOG,
  type ErrorOutcome,
  inferErrorCodeFromReason,
} from "../effect/diagnostics.ts";

export interface CommandError {
  code?: DevtoolErrorCode;
  message: string;
  cause?: string;
  reason?: string;
  recoverable: boolean;
  retryable?: boolean;
  outcome?: ErrorOutcome;
  remoteCode?: number | string;
  nextActions: string[];
}

export interface CommandSuccess<T> {
  ok: true;
  action: string;
  data: T;
  error?: never;
}

export interface CommandFailure {
  ok: false;
  action: string;
  data?: never;
  error: CommandError;
}

export type CommandResult<T = unknown> = CommandSuccess<T> | CommandFailure;

export function ok<T>(action: string, data: T): CommandResult<T> {
  return { ok: true, action, data };
}

export interface FailOptions {
  code?: DevtoolErrorCode;
  cause?: unknown;
  reason?: string;
  recoverable?: boolean;
  retryable?: boolean;
  outcome?: ErrorOutcome;
  remoteCode?: number | string;
  nextActions?: string[];
}

const MAX_CAUSE_DEPTH = 8;

function formatErrorCause(
  cause: unknown,
  visited: WeakSet<object> = new WeakSet<object>(),
  depth = 0,
): string | undefined {
  if (typeof cause === "string") return cause;
  if (cause instanceof Error) {
    if (depth >= MAX_CAUSE_DEPTH || visited.has(cause)) {
      return cause.message.length > 0 ? cause.message : undefined;
    }
    visited.add(cause);
    if (cause.cause !== undefined) {
      const inner = formatErrorCause(cause.cause, visited, depth + 1);
      if (inner !== undefined) return inner;
    }
    return cause.message.length > 0 ? cause.message : undefined;
  }
  return undefined;
}

export function fail(action: string, message: string, options: FailOptions = {}): CommandFailure {
  const inferredCode = options.code ?? inferErrorCodeFromReason(options.reason, message);
  const spec = inferredCode !== undefined ? ERROR_CATALOG[inferredCode] : undefined;
  const nextActions = options.nextActions !== undefined
    ? [...options.nextActions]
    : spec !== undefined
    ? [...spec.defaultNextActions]
    : [];
  const error: CommandError = {
    ...(inferredCode === undefined ? {} : { code: inferredCode }),
    message,
    recoverable: options.recoverable ?? spec?.recoverable ?? false,
    ...(options.retryable !== undefined
      ? { retryable: options.retryable }
      : spec !== undefined
      ? { retryable: spec.retryable }
      : {}),
    ...(options.outcome !== undefined
      ? { outcome: options.outcome }
      : spec !== undefined
      ? { outcome: spec.defaultOutcome }
      : {}),
    ...(options.remoteCode === undefined ? {} : { remoteCode: options.remoteCode }),
    nextActions,
  };
  if (options.cause !== undefined) {
    const formattedCause = formatErrorCause(options.cause);
    if (formattedCause !== undefined) {
      error.cause = formattedCause;
    }
  }
  if (options.reason !== undefined) {
    error.reason = options.reason;
  }
  return { ok: false, action, error };
}
