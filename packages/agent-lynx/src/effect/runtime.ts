// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Cause, Effect, Exit, Layer, Schema, type Scope } from 'effect';
import { CliCommandError } from './errors.ts';

export interface RunCliEffectOptions<R = never, LE = never> {
  readonly signal?: AbortSignal;
  readonly layer?: Layer.Layer<R, LE>;
}

export const CLI_EFFECT_BRIDGE_ERROR: unique symbol = Symbol.for(
  'agent-lynx/effect/CLI_EFFECT_BRIDGE_ERROR',
);

const isCliCommandError = Schema.is(CliCommandError);

function unwrapFailure(cause: Cause.Cause<unknown>): Error {
  const failure = Cause.findErrorOption(cause);
  if (failure._tag === 'Some') {
    const err = failure.value;
    if (isCliCommandError(err)) {
      const bridge = new Error(err.message, { cause: err });
      Object.defineProperty(bridge, CLI_EFFECT_BRIDGE_ERROR, {
        value: true,
        enumerable: false,
      });
      return bridge;
    }
    if (err instanceof Error) {
      return err;
    }
    return new Error(String(err));
  }
  const squashed = Cause.squash(cause);
  if (squashed instanceof Error) {
    return squashed;
  }
  return new Error(String(squashed));
}

export async function runCliEffect<A, E>(
  effect: Effect.Effect<A, E, Scope.Scope>,
  options?: { readonly signal?: AbortSignal; },
): Promise<A>;
export async function runCliEffect<A, E, R, LE = never>(
  effect: Effect.Effect<A, E, R | Scope.Scope>,
  options: {
    readonly signal?: AbortSignal;
    readonly layer: Layer.Layer<R, LE>;
  },
): Promise<A>;
export async function runCliEffect<A, E, R = never, LE = never>(
  effect: Effect.Effect<A, E, R | Scope.Scope>,
  options?: RunCliEffectOptions<R, LE>,
): Promise<A> {
  const signal = options?.signal;
  if (signal?.aborted) {
    const reason = signal.reason;
    throw reason instanceof Error
      ? reason
      : new Error(
        reason === undefined ? 'The operation was aborted' : String(reason),
      );
  }

  const layer = options?.layer
    ?? (Layer.empty as unknown as Layer.Layer<R, LE>);
  // @effect-diagnostics strictEffectProvide:off
  const provided = effect.pipe(Effect.provide(layer));
  const exit = await Effect.runPromiseExit(
    Effect.scoped(provided),
    signal ? { signal } : undefined,
  );
  if (Exit.isSuccess(exit)) {
    return exit.value;
  }
  if (signal?.aborted) {
    const reason = signal.reason;
    throw reason instanceof Error
      ? reason
      : new Error(
        reason === undefined ? 'The operation was aborted' : String(reason),
      );
  }
  throw unwrapFailure(exit.cause);
}
