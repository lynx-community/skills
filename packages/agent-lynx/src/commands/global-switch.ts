// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  GLOBAL_SWITCH_KEYS,
  type GlobalKeys,
} from '@lynx-js/devtool-connector';
import { listGlobalSwitches } from '@lynx-js/devtool-connector/_internal/command';
import { Command } from 'commander';
import { Effect, Layer } from 'effect';
import {
  CliCommandError,
  CliOutput,
  CliTelemetry,
  globalSwitchGetEffect,
  globalSwitchListEffect,
  globalSwitchSetEffect,
  layerFromTransports,
  makeCliCommandError,
  runCliEffect,
} from '../effect/index.ts';
import { MonitorCode } from '../telemetry.ts';
import {
  CLIENT_OPTION,
  type Context,
  parseOnOff,
  resolveClient,
} from './utils.ts';

const GLOBAL_SWITCH_KEYS_HELP = GLOBAL_SWITCH_KEYS.join(' | ');

function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function parseKey(input: string): GlobalKeys {
  if ((GLOBAL_SWITCH_KEYS as readonly string[]).includes(input)) {
    return input as GlobalKeys;
  }

  throw new Error(
    `Invalid --key value: ${input}. Use global-switch list to inspect supported keys.`,
  );
}

export function registerGlobalSwitchCommand(
  program: Command,
  context: Context,
) {
  const globalSwitch = program
    .command('global-switch')
    .description('Manage DevTool global switches');

  globalSwitch
    .command('list')
    .description('List all global switch states')
    .option(...CLIENT_OPTION)
    .option('--fail-fast', 'Abort on first key-read failure')
    .action(async (options) => {
      const { connector, clientId } = await resolveClient(context, options);
      const failFast = Boolean(options.failFast);

      if (context.transports.length === 0) {
        await runCliEffect(
          Effect.gen(function*() {
            const output = yield* CliOutput;
            const telemetry = yield* CliTelemetry;
            yield* telemetry.record(MonitorCode.COMMAND_GLOBAL_SWITCH_LIST, {});
            const switches = yield* Effect.tryPromise({
              try: () => listGlobalSwitches(connector, clientId, { failFast }),
              catch: (cause) =>
                CliCommandError.make({
                  command: 'global-switch list',
                  reason: 'ConnectorFailure',
                  message: cause instanceof Error
                    ? cause.message
                    : String(cause),
                  cause,
                }),
            });
            yield* telemetry.record(
              MonitorCode.COMMAND_GLOBAL_SWITCH_LIST_SUCCESS,
              {
                m1: switches.length,
              },
            );
            yield* output.print(formatJson({ switches }));
          }),
          {
            layer: Layer.mergeAll(CliOutput.live, CliTelemetry.live),
          },
        );
        return;
      }

      await runCliEffect(globalSwitchListEffect({ clientId, failFast }), {
        layer: Layer.mergeAll(
          layerFromTransports(context.transports),
          CliOutput.live,
          CliTelemetry.live,
        ),
      });
    });

  globalSwitch
    .command('get')
    .description('Get one global switch state')
    .requiredOption(
      '--key <key>',
      `Global switch key. Supported: ${GLOBAL_SWITCH_KEYS_HELP}`,
    )
    .option(...CLIENT_OPTION)
    .action(async (options) => {
      const { connector, clientId } = await resolveClient(context, options);
      const key = parseKey(options.key);

      if (context.transports.length === 0) {
        await runCliEffect(
          Effect.gen(function*() {
            const output = yield* CliOutput;
            const telemetry = yield* CliTelemetry;
            yield* telemetry.record(MonitorCode.COMMAND_GLOBAL_SWITCH_GET, {
              d1: key,
            });
            const value = yield* Effect.tryPromise({
              try: (signal) =>
                connector.getGlobalSwitch(
                  clientId,
                  key,
                  AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
                ),
              catch: (cause) =>
                makeCliCommandError({
                  command: 'global-switch get',
                  reason: 'ConnectorFailure',
                  cause,
                }),
            });
            yield* telemetry.record(
              MonitorCode.COMMAND_GLOBAL_SWITCH_GET_SUCCESS,
              { d1: key, d2: value },
            );
            yield* output.print(formatJson({ key, value }));
          }),
          {
            layer: Layer.mergeAll(CliOutput.live, CliTelemetry.live),
          },
        );
        return;
      }

      await runCliEffect(globalSwitchGetEffect({ clientId, key }), {
        layer: Layer.mergeAll(
          layerFromTransports(context.transports),
          CliOutput.live,
          CliTelemetry.live,
        ),
      });
    });

  globalSwitch
    .command('set')
    .description('Set one global switch state')
    .requiredOption(
      '--key <key>',
      `Global switch key. Supported: ${GLOBAL_SWITCH_KEYS_HELP}`,
    )
    .requiredOption('--status <status>', 'Switch status: on/off')
    .option(...CLIENT_OPTION)
    .action(async (options) => {
      const { connector, clientId } = await resolveClient(context, options);
      const key = parseKey(options.key);
      const value = parseOnOff(options.status);

      if (context.transports.length === 0) {
        await runCliEffect(
          Effect.gen(function*() {
            const output = yield* CliOutput;
            const telemetry = yield* CliTelemetry;
            yield* telemetry.record(MonitorCode.COMMAND_GLOBAL_SWITCH_SET, {
              d1: key,
              d2: value,
            });
            yield* Effect.tryPromise({
              try: (signal) =>
                connector.setGlobalSwitch(
                  clientId,
                  key,
                  value,
                  AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
                ),
              catch: (cause) =>
                makeCliCommandError({
                  command: 'global-switch set',
                  reason: 'ConnectorFailure',
                  cause,
                }),
            });
            yield* telemetry.record(
              MonitorCode.COMMAND_GLOBAL_SWITCH_SET_SUCCESS,
              { d1: key, d2: value },
            );
            yield* output.print(formatJson({ key, value }));
          }),
          {
            layer: Layer.mergeAll(CliOutput.live, CliTelemetry.live),
          },
        );
        return;
      }

      await runCliEffect(globalSwitchSetEffect({ clientId, key, value }), {
        layer: Layer.mergeAll(
          layerFromTransports(context.transports),
          CliOutput.live,
          CliTelemetry.live,
        ),
      });
    });
}
