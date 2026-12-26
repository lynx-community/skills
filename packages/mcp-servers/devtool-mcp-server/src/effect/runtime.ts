// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Cause, Effect, Exit, Layer, type Scope } from 'effect';
import type * as z from 'zod';
import type {
  Context,
  Request,
  Response,
  ToolDefinition,
} from '../tools/defineTool.ts';
import { makeMcpToolError, type McpToolError } from './errors.ts';
import { McpConnectorService, McpResponseService } from './services.ts';

export interface RunMcpEffectOptions {
  readonly toolName: string;
  readonly signal?: AbortSignal | undefined;
}

/**
 * Executes an Effect program within a fresh `Scope`, wiring `AbortSignal` so
 * aborting the signal immediately interrupts the running Effect fiber and runs
 * all `Scope` finalizers.
 */
export async function runMcpEffect<A, E>(
  program: Effect.Effect<A, E, Scope.Scope>,
  options: RunMcpEffectOptions,
): Promise<A> {
  const { toolName, signal } = options;

  if (signal?.aborted) {
    throw makeMcpToolError({
      toolName,
      reason: 'Cancelled',
      message: `Tool ${toolName} was cancelled`,
      cause: signal.reason,
    });
  }

  const exit = await Effect.runPromiseExit(
    Effect.scoped(program),
    signal ? { signal } : undefined,
  );
  if (Exit.isSuccess(exit)) {
    return exit.value;
  }
  if (Cause.hasInterruptsOnly(exit.cause)) {
    throw makeMcpToolError({
      toolName,
      reason: 'Cancelled',
      message: `Tool ${toolName} was cancelled`,
      cause: signal?.reason,
    });
  }
  throw Cause.squash(exit.cause);
}

export interface EffectToolConfig<
  Schema extends z.ZodRawShape = z.ZodRawShape,
  E = McpToolError,
> {
  readonly name: string;
  readonly description: string;
  readonly annotations: {
    readonly title?: string;
    readonly readOnlyHint: boolean;
  };
  readonly schema: Schema;
  readonly execute: (
    params: z.infer<z.ZodObject<Schema>>,
    request: Request<Schema>,
  ) => Effect.Effect<
    void,
    E,
    McpConnectorService | McpResponseService | Scope.Scope
  >;
}

export interface EffectToolDefinition<
  Schema extends z.ZodRawShape = z.ZodRawShape,
  ToolContext extends Context = Context,
  E = McpToolError,
> extends ToolDefinition<Schema, ToolContext> {
  readonly execute: (
    params: z.infer<z.ZodObject<Schema>>,
    request: Request<Schema>,
  ) => Effect.Effect<
    void,
    E,
    McpConnectorService | McpResponseService | Scope.Scope
  >;
}

interface EffectCapableContext extends Context {
  effectConnectorLayer?: () => Layer.Layer<McpConnectorService> | undefined;
}

export function defineEffectTool<
  Schema extends z.ZodRawShape,
  ToolContext extends Context = Context,
  E = McpToolError,
>(
  config: EffectToolConfig<Schema, E>,
): EffectToolDefinition<Schema, ToolContext, E> {
  return {
    name: config.name,
    description: config.description,
    annotations: config.annotations,
    schema: config.schema,
    execute: config.execute,
    async handler(
      request: Request<Schema>,
      response: Response,
      context: ToolContext,
    ): Promise<void> {
      await runMcpEffect(
        Effect.suspend(() => {
          const effectCtx = context as EffectCapableContext;
          const connectorLayer = effectCtx.effectConnectorLayer?.()
            ?? McpConnectorService.layerFromConnector(context.connector());
          const responseLayer = McpResponseService.layerFromResponse(response);
          const envLayer = Layer.merge(connectorLayer, responseLayer);
          return config.execute(request.params, request).pipe(
            // @effect-diagnostics-next-line strictEffectProvide:off
            Effect.provide(envLayer),
          );
        }),
        {
          toolName: config.name,
          signal: request.extra?.signal,
        },
      );
    },
  };
}
