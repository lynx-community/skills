// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Command } from 'commander';
import { Effect, Layer } from 'effect';
import {
  cdpCommandEffect,
  CliCommandError,
  CliOutput,
  CliTelemetry,
  layerFromTransports,
  runCliEffect,
} from '../effect/index.ts';
import { MonitorCode } from '../telemetry.ts';
import {
  CLIENT_OPTION,
  type Context,
  resolveClientAndSession,
  SESSION_OPTION,
} from './utils.ts';

function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export function registerCdpCommand(program: Command, context: Context) {
  program
    .command('cdp')
    .description('Send a CDP request')
    .requiredOption(
      '-m, --method <method>',
      'CDP method (e.g., DOM.getDocument)',
    )
    .option(...CLIENT_OPTION)
    .option(...SESSION_OPTION)
    .option(
      '--thread <thread>',
      "Thread to target (e.g., 'main' or 'background'). Defaults to 'background'",
    )
    .argument('[params]', 'JSON string of parameters')
    .action(async (paramsStr, options) => {
      const { connector, clientId, sessionId } = await resolveClientAndSession(
        context,
        options,
      );
      const { method } = options;
      const thread = options.thread === 'main' ? 'main' : undefined;
      const params = paramsStr ? JSON.parse(paramsStr) : {};

      if (context.transports.length === 0) {
        await runCliEffect(
          Effect.gen(function*() {
            const output = yield* CliOutput;
            const telemetry = yield* CliTelemetry;
            yield* telemetry.record(MonitorCode.COMMAND_CDP, { d1: method });
            const result = yield* Effect.tryPromise({
              try: (signal) =>
                connector.sendCDPMessage(
                  clientId,
                  Number(sessionId),
                  method,
                  params,
                  thread === 'main',
                  AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
                ),
              catch: (cause) =>
                CliCommandError.make({
                  command: 'cdp',
                  reason: 'ConnectorFailure',
                  message: cause instanceof Error
                    ? cause.message
                    : String(cause),
                  cause,
                }),
            });
            yield* telemetry.record(MonitorCode.COMMAND_CDP_SUCCESS, {});
            yield* output.print(formatJson(result));
          }),
          {
            layer: Layer.mergeAll(CliOutput.live, CliTelemetry.live),
          },
        );
        return;
      }

      await runCliEffect(
        cdpCommandEffect({
          clientId,
          sessionId: Number(sessionId),
          method,
          params,
          ...(thread === undefined ? {} : { thread }),
        }),
        {
          layer: Layer.mergeAll(
            layerFromTransports(context.transports),
            CliOutput.live,
            CliTelemetry.live,
          ),
        },
      );
    });
}
