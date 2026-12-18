// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Command } from 'commander';
import { Effect, Layer } from 'effect';
import {
  appCommandEffect,
  CliOutput,
  CliTelemetry,
  layerFromTransports,
  makeCliCommandError,
  runCliEffect,
} from '../effect/index.ts';
import { MonitorCode } from '../telemetry.ts';
import { CLIENT_OPTION, type Context, resolveClient } from './utils.ts';

function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export function registerAppCommand(program: Command, context: Context) {
  program
    .command('app')
    .description('Send an App request')
    .requiredOption('-m, --method <method>', 'App method (e.g., App.openPage)')
    .option(...CLIENT_OPTION)
    .argument('[params]', 'JSON string of parameters')
    .action(async (paramsStr, options) => {
      const { connector, clientId } = await resolveClient(context, options);
      const { method } = options;
      const params = paramsStr ? JSON.parse(paramsStr) : {};

      if (context.transports.length === 0) {
        await runCliEffect(
          Effect.gen(function*() {
            const output = yield* CliOutput;
            const telemetry = yield* CliTelemetry;
            yield* telemetry.record(MonitorCode.COMMAND_APP, { d1: method });
            const result = yield* Effect.tryPromise({
              try: (signal) =>
                connector.sendAppMessage(
                  clientId,
                  method,
                  params,
                  AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
                ),
              catch: (cause) =>
                makeCliCommandError({
                  command: 'app',
                  reason: 'ConnectorFailure',
                  cause,
                  context: { method },
                }),
            });
            yield* telemetry.record(MonitorCode.COMMAND_APP_SUCCESS, {});
            yield* output.print(formatJson(result));
          }),
          {
            layer: Layer.mergeAll(CliOutput.live, CliTelemetry.live),
          },
        );
        return;
      }

      await runCliEffect(
        appCommandEffect({
          clientId,
          method,
          params,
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
