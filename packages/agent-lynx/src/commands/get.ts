// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { CommandData } from '@lynx-js/devtool-connector/_internal/command';
import { Command } from 'commander';
import { cliPlaceholder } from '../cli-invocation.ts';
import {
  CliCommandClient,
  getCommandEffect,
  runCliEffect,
} from '../effect/index.ts';
import { ok, runSnapshotCommand } from './result.ts';
import {
  CLIENT_OPTION,
  type Context,
  getCommandClient,
  JSON_OPTION,
  SESSION_OPTION,
} from './utils.ts';

type GetTextResult = CommandData<'get-text'>;
type GetStyleResult = CommandData<'get-style'>;

export function registerGetCommand(program: Command, context: Context): void {
  const get = program.command('get').description(
    'Read element properties by snapshot ref.',
  );

  const text = get
    .command('text')
    .description('Get the visible text of an element by its snapshot ref.')
    .argument(
      '<ref>',
      `A ref produced by \`${cliPlaceholder(context)} snapshot\`.`,
    )
    .option(...CLIENT_OPTION)
    .option(...SESSION_OPTION)
    .option(...JSON_OPTION);
  text.action(
    async (
      ref: string,
      options: { client?: string; session?: string; json?: boolean; },
    ) => {
      await runSnapshotCommand<GetTextResult>(
        'get-text',
        text,
        options,
        async () =>
          ok(
            'get-text',
            (await runCliEffect(
              getCommandEffect({
                kind: 'text',
                params: {
                  ...(options.client ? { clientId: options.client } : {}),
                  ...(options.session
                    ? { sessionId: Number(options.session) }
                    : {}),
                  ref,
                },
              }),
              {
                layer: CliCommandClient.layerFromCommandClient(
                  getCommandClient(context),
                ),
              },
            )) as GetTextResult,
          ),
        data => data.text,
      );
    },
  );

  const style = get
    .command('style')
    .description('Get the computed style of an element by its snapshot ref.')
    .argument(
      '<ref>',
      `A ref produced by \`${cliPlaceholder(context)} snapshot\`.`,
    )
    .option(
      '--property <names>',
      'Comma-separated style property names to include.',
      value =>
        value.split(',').map((name: string) => name.trim()).filter(Boolean),
    )
    .option(...CLIENT_OPTION)
    .option(...SESSION_OPTION)
    .option(...JSON_OPTION);
  style.action(
    async (
      ref: string,
      options: {
        property?: string[];
        client?: string;
        session?: string;
        json?: boolean;
      },
    ) => {
      await runSnapshotCommand<GetStyleResult>(
        'get-style',
        style,
        options,
        async () =>
          ok(
            'get-style',
            (await runCliEffect(
              getCommandEffect({
                kind: 'style',
                params: {
                  ...(options.client ? { clientId: options.client } : {}),
                  ...(options.session
                    ? { sessionId: Number(options.session) }
                    : {}),
                  ref,
                  ...(options.property ? { property: options.property } : {}),
                },
              }),
              {
                layer: CliCommandClient.layerFromCommandClient(
                  getCommandClient(context),
                ),
              },
            )) as GetStyleResult,
          ),
        (data) =>
          Object.entries(data.style).map(([name, value]) => `${name}: ${value}`)
            .join('\n')
          || '(no computed style)',
      );
    },
  );
}
