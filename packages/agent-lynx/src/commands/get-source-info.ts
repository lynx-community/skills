// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  type CommandData,
  getOriginalNodeSourceInfo,
} from '@lynx-js/devtool-connector/_internal/command';
import { Command } from 'commander';
import { Effect } from 'effect';
import { cliPlaceholder } from '../cli-invocation.ts';
import {
  CliCommandClient,
  CliCommandError,
  CliOutput,
  getSourceInfoCommandEffect,
  runCliEffect,
} from '../effect/index.ts';
import { ok, runCommand, runSnapshotCommand } from './result.ts';
import {
  CLIENT_OPTION,
  type Context,
  getCommandClient,
  JSON_OPTION,
  resolveClientAndSession,
  SESSION_OPTION,
} from './utils.ts';

function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function parseNodeId(value: string): number {
  const nodeId = Number(value);
  if (!Number.isInteger(nodeId) || nodeId < 0) {
    throw new Error(`nodeId must be a non-negative integer (got ${value})`);
  }
  return nodeId;
}

function parseTarget(value: string): number | string {
  const target = value.trim();
  if (!target.startsWith('@')) {
    return parseNodeId(target);
  }
  if (!/^@e[1-9]\d*$/u.test(target)) {
    throw new Error(`ref must be @e1, @e2, ... (got ${value})`);
  }
  return target;
}

export function registerGetSourceInfoCommand(
  program: Command,
  context: Context,
): void {
  const command = program
    .command('get-source-info')
    .description('Get the source location for a Lynx element node.')
    .argument('<target>', 'Element node ID or Snapshot ref (@eN)', parseTarget)
    .option(...CLIENT_OPTION)
    .option(...SESSION_OPTION)
    .option(...JSON_OPTION);

  command.action(
    async (
      target: number | string,
      options: { client?: string; session?: string; json?: boolean; },
    ) => {
      if (typeof target === 'string') {
        await runSnapshotCommand<CommandData<'get-source-info'>>(
          'get-source-info',
          command,
          { json: Boolean(options.json) },
          async () =>
            ok(
              'get-source-info',
              await runCliEffect(
                getSourceInfoCommandEffect({
                  ...(options.client ? { clientId: options.client } : {}),
                  ...(options.session
                    ? { sessionId: Number(options.session) }
                    : {}),
                  ref: target,
                }),
                {
                  layer: CliCommandClient.layerFromCommandClient(
                    getCommandClient(context),
                  ),
                },
              ),
            ),
          data => JSON.stringify(data, null, 2),
        );
      } else if (options.json) {
        await runCommand<CommandData<'get-source-info'>>(
          'get-source-info',
          { json: true },
          () =>
            runCliEffect(
              Effect.tryPromise({
                try: async () => {
                  const { connector, clientId, sessionId } =
                    await resolveClientAndSession(context, options);
                  const result =
                    await (context.getSourceInfo ?? getOriginalNodeSourceInfo)(
                      connector,
                      clientId,
                      Number(sessionId),
                      target,
                    );
                  return ok('get-source-info', result);
                },
                catch: (cause) =>
                  CliCommandError.make({
                    command: 'get-source-info',
                    reason: 'CommandFailed',
                    message: cause instanceof Error
                      ? cause.message
                      : String(cause),
                    cause,
                  }),
              }),
            ),
          data => JSON.stringify(data, null, 2),
          undefined,
          cliPlaceholder(context),
        );
      } else {
        await runCliEffect(
          Effect.gen(function*() {
            const output = yield* CliOutput;
            const result = yield* Effect.tryPromise({
              try: async () => {
                const { connector, clientId, sessionId } =
                  await resolveClientAndSession(context, options);
                return await (context.getSourceInfo
                  ?? getOriginalNodeSourceInfo)(
                    connector,
                    clientId,
                    Number(sessionId),
                    target,
                  );
              },
              catch: (cause) =>
                CliCommandError.make({
                  command: 'get-source-info',
                  reason: 'CommandFailed',
                  message: cause instanceof Error
                    ? cause.message
                    : String(cause),
                  cause,
                }),
            });
            yield* output.print(formatJson(result));
          }),
          { layer: CliOutput.live },
        );
      }
    },
  );
}
