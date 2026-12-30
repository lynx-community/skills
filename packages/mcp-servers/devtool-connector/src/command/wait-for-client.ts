// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Cause, Effect, Exit, Option, Schema, Scope, Stream } from "effect";
import { waitForClientStreamFromDiscovery } from "../effect/command.ts";
import type { Connector } from "../index.ts";
import type { StreamCommandEvent, StreamCommandParams } from "./contract.ts";
import type { CommandResult } from "./result.ts";

class LegacyDiscoveryError
  extends Schema.TaggedError<LegacyDiscoveryError, { readonly brand: unique symbol }>()("LegacyDiscoveryError", {
    cause: Schema.Defect(),
  })
{}

/** The sole production implementation of the wait-for-client command. */
export async function* waitForClientStream(
  connector: Pick<Connector, "listClients">,
  params: StreamCommandParams<"wait-for-client">,
  signal: AbortSignal,
): AsyncGenerator<CommandResult<StreamCommandEvent<"wait-for-client">>> {
  signal.throwIfAborted();
  const discover = Effect.tryPromise({
    try: () => connector.listClients(),
    catch: cause => LegacyDiscoveryError.make({ cause }),
  });
  const stream = waitForClientStreamFromDiscovery(discover, params);
  const scope = Scope.makeUnsafe();
  try {
    let pull: Effect.Effect<
      ReadonlyArray<CommandResult<StreamCommandEvent<"wait-for-client">>>,
      LegacyDiscoveryError | Cause.Done
    >;
    try {
      pull = await Effect.runPromise(
        Stream.toPull(stream).pipe(Effect.provideService(Scope.Scope, scope)),
        { signal },
      );
    } catch (error) {
      signal.throwIfAborted();
      if (Schema.is(LegacyDiscoveryError)(error)) {
        throw error.cause;
      }
      throw error;
    }

    for (;;) {
      signal.throwIfAborted();
      let chunk: Option.Option<ReadonlyArray<CommandResult<StreamCommandEvent<"wait-for-client">>>>;
      try {
        chunk = await Effect.runPromise(
          pull.pipe(
            Effect.asSome,
            Effect.catchIf(Cause.isDone, () => Effect.succeedNone),
          ),
          { signal },
        );
      } catch (error) {
        signal.throwIfAborted();
        if (Schema.is(LegacyDiscoveryError)(error)) {
          throw error.cause;
        }
        throw error;
      }
      if (Option.isNone(chunk)) return;
      for (const item of chunk.value) {
        signal.throwIfAborted();
        yield item;
      }
    }
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
}
