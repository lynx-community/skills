// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Command, InvalidArgumentError } from 'commander';
import {
  addManagedResourceMock,
  clearManagedResourceLogs,
  clearManagedResourceMocks,
  listManagedResourceMocks,
  type ManagedResourceType,
  streamManagedResourceLogs,
  VIA_HSR_OPTION,
} from '../hsr/index.ts';
import { logMonitor, MonitorCode } from '../telemetry.ts';
import {
  buildWatchSignal,
  CLIENT_OPTION,
  type Context,
  isAbortError,
  resolveClient,
  SESSION_OPTION,
} from './utils.ts';

function parseResourceType(value: string): ManagedResourceType {
  const normalized = value.trim();
  if (
    normalized === 'template'
    || normalized === 'lazyBundle'
    || normalized === 'frame'
    || normalized === 'externalJs'
    || normalized === 'any'
  ) {
    return normalized;
  }
  throw new InvalidArgumentError(
    `Invalid --type value: ${value}. Expected template, lazyBundle, frame, externalJs, or any.`,
  );
}

function parsePositiveInt(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new InvalidArgumentError(
      `Invalid --limit value: ${value}. Expected a positive integer.`,
    );
  }
  return parsed;
}

function parseListResourceType(
  value: string,
): Exclude<ManagedResourceType, 'any'> {
  const parsed = parseResourceType(value);
  if (parsed === 'any') {
    throw new InvalidArgumentError(
      'Expected template, lazyBundle, frame, or externalJs (omit --type to match all).',
    );
  }
  return parsed;
}

export function registerResourceCommand(
  program: Command,
  context: Context,
): void {
  const resource = program
    .command('resource')
    .description(
      'Mock, redirect, or inspect Lynx main template and sub-resource loads via HSR',
    );

  resource
    .command('mock')
    .description(
      'Replace template/sub-resource bytes from a local file or redirect matching URLs via HSR',
    )
    .option(
      '--url <pattern>',
      'Template or resource URL/substring to match (required unless --list or --clear)',
    )
    .option(
      '-f, --file <path>',
      'Local compiled bundle or script file to serve',
    )
    .option('--redirect <url>', 'Redirect matching loads to <url>')
    .option(
      '--type <type>',
      'Resource kind: template, lazyBundle, frame, externalJs, or any',
      parseResourceType,
      'any',
    )
    .option(
      '--once',
      'Automatically remove the rule after its first hit',
      false,
    )
    .option('--list', 'List active HSR resource mock rules', false)
    .option(
      '--clear',
      'Clear HSR resource mock rules for --url or all URLs',
      false,
    )
    .option(...CLIENT_OPTION)
    .option(...VIA_HSR_OPTION)
    .action(
      async (options: {
        url?: string;
        file?: string;
        redirect?: string;
        type: ManagedResourceType;
        once?: boolean;
        list?: boolean;
        clear?: boolean;
        client?: string;
        viaHsr?: boolean;
      }) => {
        if (options.viaHsr !== true) {
          throw new Error(
            "'resource mock' operates through Host Script Runtime; pass --via-hsr.",
          );
        }
        const { connector, clientId } = await resolveClient(context, options);
        logMonitor(MonitorCode.COMMAND_CDP, { d1: 'HSR.resource.mock' });

        if (options.clear === true) {
          if (options.list === true) {
            throw new Error(
              'Invalid usage: --clear cannot be combined with --list.',
            );
          }
          const res = await clearManagedResourceMocks(
            connector,
            clientId,
            options.url?.trim(),
          );
          logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, {});
          console.log(JSON.stringify(res, null, 2));
          return;
        }

        if (options.list === true) {
          const items = await listManagedResourceMocks(connector, clientId);
          logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, { m1: items.length });
          console.log(JSON.stringify(items, null, 2));
          return;
        }

        if (!options.url?.trim()) {
          throw new Error(
            "Missing required option: --url <pattern>. Provide --url, or use '--list' / '--clear'.",
          );
        }
        if (options.file !== undefined && options.redirect !== undefined) {
          throw new Error(
            'Specify either --file <path> or --redirect <url>, not both.',
          );
        }
        if (options.file === undefined && options.redirect === undefined) {
          throw new Error(
            'Provide either --file <path> or --redirect <url>.',
          );
        }

        const summary = await addManagedResourceMock(connector, clientId, {
          url: options.url,
          ...(options.file === undefined ? {} : { filePath: options.file }),
          ...(options.redirect === undefined
            ? {}
            : { redirectUrl: options.redirect }),
          resourceType: options.type,
          ...(options.once === undefined ? {} : { once: options.once }),
        });
        logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, {});
        console.log(JSON.stringify(summary, null, 2));
      },
    );

  resource
    .command('list')
    .description('List observed template and sub-resource loads via HSR')
    .option(...CLIENT_OPTION)
    .option(...SESSION_OPTION)
    .option(
      '--type <type>',
      'Filter by resource type: template, lazyBundle, frame, or externalJs',
      parseListResourceType,
    )
    .option(
      '--limit <n>',
      'Stop after emitting at most <n> resource loads',
      parsePositiveInt,
    )
    .option(
      '-w, --watch',
      'Stream new resource loads continuously until interrupted (Ctrl+C)',
      false,
    )
    .option('--clear', 'Clear buffered HSR resource logs', false)
    .option(...VIA_HSR_OPTION)
    .action(
      async (options: {
        client?: string;
        session?: string;
        type?: Exclude<ManagedResourceType, 'any'>;
        limit?: number;
        watch?: boolean;
        clear?: boolean;
        viaHsr?: boolean;
      }) => {
        if (options.viaHsr !== true) {
          throw new Error(
            "'resource list' operates through Host Script Runtime; pass --via-hsr.",
          );
        }
        const { connector, clientId } = await resolveClient(context, options);
        logMonitor(MonitorCode.COMMAND_CDP, { d1: 'HSR.resource.list' });

        if (options.clear === true) {
          const cleared = await clearManagedResourceLogs(connector, clientId);
          logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, {});
          console.log(JSON.stringify(cleared, null, 2));
          return;
        }

        const watch = Boolean(options.watch);
        const { signal, cleanup } = buildWatchSignal(watch, 1_000);
        let count = 0;
        try {
          count = await streamManagedResourceLogs(connector, clientId, {
            ...(options.session === undefined
              ? {}
              : { sessionId: Number(options.session) }),
            ...(options.type === undefined
              ? {}
              : { resourceType: options.type }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
            watch,
            signal,
            onLog(log) {
              console.log(JSON.stringify(log, null, 2));
            },
          });
        } catch (error) {
          if (!isAbortError(error)) throw error;
        } finally {
          cleanup();
        }
        logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, { m1: count });
      },
    );
}
