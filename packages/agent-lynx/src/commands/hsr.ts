// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Command, InvalidArgumentError } from 'commander';
import fs from 'node:fs/promises';
import {
  evaluateHsrControl,
  getManagedHsrStatus,
  type HsrResetTarget,
  listManagedHsrRules,
  loadHsrControlScript,
  resetManagedHsr,
  streamHsrMessages,
} from '../managed-hsr.ts';
import { logMonitor, MonitorCode } from '../telemetry.ts';
import {
  buildWatchSignal,
  CLIENT_OPTION,
  type Context,
  isAbortError,
  resolveClient,
} from './utils.ts';

function parseResetTarget(value: string): HsrResetTarget {
  const normalized = value.trim().toLowerCase();
  if (normalized === 'ui' || normalized === 'bts' || normalized === 'all') {
    return normalized;
  }
  throw new InvalidArgumentError(
    'Invalid --thread target: ' + value + ". Expected 'ui', 'bts', or 'all'.",
  );
}

function parsePositiveSeconds(value: string): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    throw new InvalidArgumentError(
      'Invalid --timeout value: ' + value
        + '. Expected a positive number of seconds.',
    );
  }
  return n;
}

function parsePositiveInt(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new InvalidArgumentError(
      'Invalid --limit value: ' + value + '. Expected a positive integer.',
    );
  }
  return n;
}

export function registerHsrCommand(program: Command, context: Context): void {
  const hsr = program
    .command('hsr')
    .description(
      'Operate Host Script Runtime (HSR) control contexts, asynchronous messages, and managed rules',
    );

  hsr
    .command('eval')
    .description(
      'Evaluate JavaScript in the active HSR control context without replacing subscriptions (HSR.evaluate)',
    )
    .argument('[expression]', 'JavaScript expression to evaluate')
    .option(
      '-f, --file <path>',
      'Read JavaScript expression from a local UTF-8 file',
    )
    .option(
      '--thread <thread>',
      "HSR control context: 'bts' (default), 'ui', or 'mts'",
      'bts',
    )
    .option(
      '--namespace <namespace>',
      "Optional HSR Tool Realm namespace (defaults to 'default'; managed --via-hsr commands use 'agent-lynx')",
    )
    .option(...CLIENT_OPTION)
    .action(
      async (
        expressionArg: string | undefined,
        options: {
          file?: string;
          thread?: string;
          namespace?: string;
          client?: string;
        },
      ) => {
        if (options.file !== undefined && expressionArg !== undefined) {
          throw new Error(
            'Provide either an [expression] argument or --file <path>, not both.',
          );
        }
        if (options.file === undefined && expressionArg === undefined) {
          throw new Error(
            'Provide an [expression] argument or --file <path>.',
          );
        }
        const expression = options.file !== undefined
          ? await fs.readFile(options.file, 'utf8')
          : expressionArg!;
        const { connector, clientId } = await resolveClient(context, options);
        logMonitor(MonitorCode.COMMAND_CDP, { d1: 'HSR.evaluate' });
        const result = await evaluateHsrControl(
          connector,
          clientId,
          expression,
          options.thread,
          options.namespace,
        );
        logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, {});
        console.log(JSON.stringify(result, null, 2));
      },
    );

  hsr
    .command('load')
    .description(
      'Load or replace the control script of one HSR context while preserving other threads and live Views (HSR.loadScript)',
    )
    .option('-f, --file <path>', 'Load inline script from a local UTF-8 file')
    .option(
      '--script <source>',
      'Inline script source (pass "" to unload and reset the target context)',
    )
    .option(
      '--url <url>',
      'Script URL fetched on device via the host ResourceFetcher',
    )
    .option(
      '--thread <thread>',
      "HSR control context: 'bts' (default), 'ui', or 'mts'",
      'bts',
    )
    .option(
      '--namespace <namespace>',
      "Optional HSR Tool Realm namespace (defaults to 'default'; managed --via-hsr commands use 'agent-lynx')",
    )
    .option(...CLIENT_OPTION)
    .action(
      async (options: {
        file?: string;
        script?: string;
        url?: string;
        thread?: string;
        namespace?: string;
        client?: string;
      }) => {
        const providedCount = Number(options.file !== undefined)
          + Number(options.script !== undefined)
          + Number(options.url !== undefined);
        if (providedCount !== 1) {
          throw new Error(
            'Specify exactly one script source: --file <path>, --script <source>, or --url <url>.',
          );
        }
        const source = options.url !== undefined
          ? ({ type: 'url', url: options.url } as const)
          : ({
            type: 'inline',
            script: options.file !== undefined
              ? await fs.readFile(options.file, 'utf8')
              : options.script!,
          } as const);

        const { connector, clientId } = await resolveClient(context, options);
        logMonitor(MonitorCode.COMMAND_CDP, { d1: 'HSR.loadScript' });
        const receipt = await loadHsrControlScript(
          connector,
          clientId,
          source,
          options.thread,
          options.namespace,
        );
        logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, {});
        console.log(JSON.stringify(receipt, null, 2));
      },
    );

  hsr
    .command('messages')
    .description(
      'Listen for asynchronous HSR.messageReceived events published by sendMessage() on session -1',
    )
    .option(
      '-w, --watch',
      'Stream messages continuously until interrupted with Ctrl+C',
      false,
    )
    .option(
      '--timeout <seconds>',
      'Maximum capture window in seconds (default: 5 when --watch is omitted)',
      parsePositiveSeconds,
    )
    .option(
      '--limit <count>',
      'Stop after receiving <count> message(s)',
      parsePositiveInt,
    )
    .option(
      '--channel <channel>',
      'Only print JSON messages whose channel property equals <channel>',
    )
    .option(
      '--parse-json',
      'Include parsed JSON under data when message is valid JSON',
      false,
    )
    .option(...CLIENT_OPTION)
    .action(
      async (options: {
        watch?: boolean;
        timeout?: number;
        limit?: number;
        channel?: string;
        parseJson?: boolean;
        client?: string;
      }) => {
        const { connector, clientId } = await resolveClient(context, options);
        const watch = Boolean(options.watch);
        const timeoutSeconds = options.timeout ?? (watch ? undefined : 5);
        const { signal: watchSignal, cleanup } = buildWatchSignal(true, 0);
        const signal = timeoutSeconds !== undefined
          ? AbortSignal.any([
            watchSignal,
            AbortSignal.timeout(Math.round(timeoutSeconds * 1_000)),
          ])
          : watchSignal;

        logMonitor(MonitorCode.COMMAND_CDP, { d1: 'HSR.messageReceived' });
        let count = 0;
        try {
          count = await streamHsrMessages(connector, clientId, {
            signal,
            ...(options.limit === undefined ? {} : { limit: options.limit }),
            ...(options.channel === undefined
              ? {}
              : { channel: options.channel }),
            ...(options.parseJson === undefined
              ? {}
              : { parseJson: options.parseJson }),
            onMessage(payload) {
              console.log(JSON.stringify(payload));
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

  hsr
    .command('status')
    .description(
      'Inspect HSR bts/ui/mts readiness, sendMessage push capability, View counts, and managed rule counts',
    )
    .option(...CLIENT_OPTION)
    .action(async (options: { client?: string; }) => {
      const { connector, clientId } = await resolveClient(context, options);
      logMonitor(MonitorCode.COMMAND_CDP, { d1: 'HSR.status' });
      const status = await getManagedHsrStatus(connector, clientId);
      logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, {});
      console.log(JSON.stringify(status, null, 2));
    });

  hsr
    .command('rules')
    .description('List active managed rules installed via --via-hsr commands')
    .option(
      '--thread <target>',
      "Filter by 'ui', 'bts', or 'all'",
      parseResetTarget,
      'all',
    )
    .option(...CLIENT_OPTION)
    .action(async (options: { thread: HsrResetTarget; client?: string; }) => {
      const { connector, clientId } = await resolveClient(context, options);
      logMonitor(MonitorCode.COMMAND_CDP, { d1: 'HSR.rules' });
      const rules = await listManagedHsrRules(
        connector,
        clientId,
        options.thread,
      );
      logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, { m1: rules.length });
      console.log(JSON.stringify(rules, null, 2));
    });

  hsr
    .command('reset')
    .description(
      'Soft-dispose managed --via-hsr rules and buffers while keeping custom user HSR scripts intact',
    )
    .option(
      '--thread <target>',
      "Target 'ui', 'bts', or 'all'",
      parseResetTarget,
      'all',
    )
    .option(...CLIENT_OPTION)
    .action(async (options: { thread: HsrResetTarget; client?: string; }) => {
      const { connector, clientId } = await resolveClient(context, options);
      logMonitor(MonitorCode.COMMAND_CDP, { d1: 'HSR.reset' });
      const receipt = await resetManagedHsr(
        connector,
        clientId,
        options.thread,
      );
      logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, {});
      console.log(JSON.stringify(receipt, null, 2));
    });
}
