// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Command, InvalidArgumentError } from 'commander';
import fs from 'node:fs/promises';
import {
  evaluateHsrControl,
  getManagedHsrStatus,
  type HsrDebugScriptOp,
  type HsrDebugScriptStatus,
  type HsrRuleThreadTarget,
  inspectHsrScripts,
  listManagedHsrRules,
  loadHsrControlScript,
  resetManagedHsr,
} from '../hsr/index.ts';
import { logMonitor, MonitorCode } from '../telemetry.ts';
import { CLIENT_OPTION, type Context, resolveClient } from './utils.ts';

function parseRuleThreadTarget(value: string): HsrRuleThreadTarget {
  const normalized = value.trim().toLowerCase();
  if (normalized === 'ui' || normalized === 'bts' || normalized === 'all') {
    return normalized;
  }
  throw new InvalidArgumentError(
    `Invalid --thread value: ${value}. Expected 'ui', 'bts', or 'all'.`,
  );
}

function parsePositiveInt(value: string, flag: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new InvalidArgumentError(
      `Invalid ${flag} value: ${value}. Expected a positive integer.`,
    );
  }
  return n;
}

function parseScriptOp(value: string): HsrDebugScriptOp {
  const trimmed = value.trim();
  if (
    trimmed === 'loadScript'
    || trimmed === 'evaluate'
    || trimmed === 'runOnThread'
    || trimmed === 'bootstrap'
  ) {
    return trimmed;
  }
  throw new InvalidArgumentError(
    `Invalid --op value: ${value}. Expected loadScript, evaluate, runOnThread, or bootstrap.`,
  );
}

function parseScriptStatus(value: string): HsrDebugScriptStatus {
  const trimmed = value.trim();
  if (trimmed === 'running' || trimmed === 'ok' || trimmed === 'failed') {
    return trimmed;
  }
  throw new InvalidArgumentError(
    `Invalid --status value: ${value}. Expected running, ok, or failed.`,
  );
}

export function registerHsrCommand(program: Command, context: Context): void {
  const hsr = program
    .command('hsr')
    .description(
      'Operate Host Script Runtime (HSR) control contexts, diagnostic ledgers, and managed rules',
    );

  hsr
    .command('eval')
    .description(
      'Evaluate JavaScript in an HSR execution domain without replacing subscriptions (HSR.evaluate)',
    )
    .argument('[expression]', 'JavaScript expression to evaluate')
    .option(
      '-f, --file <path>',
      'Read JavaScript expression from a local UTF-8 file',
    )
    .option(
      '--thread <thread>',
      "HSR execution domain: 'bts' (default), 'ui', or 'mts'",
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
      'Load or replace the control script of one HSR namespace while preserving sibling namespaces and live Views (HSR.loadScript)',
    )
    .option('-f, --file <path>', 'Load inline script from a local UTF-8 file')
    .option(
      '--script <source>',
      'Inline script source (pass "" to unload and reset the target namespace)',
    )
    .option(
      '--url <url>',
      'Script URL fetched on device via the host ResourceFetcher',
    )
    .option(
      '--thread <thread>',
      "HSR execution domain: 'bts' (default), 'ui', or 'mts'",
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
    .command('status')
    .description(
      'Inspect HSR bts/ui/mts readiness, diagnostic ledger counts, and live/destroyed View counts',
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
    .command('scripts')
    .description(
      'Inspect HSR script execution history or retrieve full script source by entryId',
    )
    .option(
      '--thread <thread>',
      "HSR execution domain: 'bts' (default), 'ui', or 'mts'",
      'bts',
    )
    .option(
      '--op <op>',
      'Filter by operation: loadScript, evaluate, runOnThread, or bootstrap',
      parseScriptOp,
    )
    .option(
      '--status <status>',
      'Filter by execution status: running, ok, or failed',
      parseScriptStatus,
    )
    .option(
      '--namespace <namespace>',
      'Filter script history by HSR Tool Realm namespace',
    )
    .option(
      '--limit <count>',
      'Return at most <count> most recent script entries',
      v => parsePositiveInt(v, '--limit'),
    )
    .option(
      '--source <entryId>',
      'Retrieve full script source for the given entryId',
      v => parsePositiveInt(v, '--source'),
    )
    .option(...CLIENT_OPTION)
    .action(
      async (options: {
        thread?: string;
        op?: HsrDebugScriptOp;
        status?: HsrDebugScriptStatus;
        namespace?: string;
        limit?: number;
        source?: number;
        client?: string;
      }) => {
        const { connector, clientId } = await resolveClient(context, options);
        logMonitor(MonitorCode.COMMAND_CDP, { d1: 'HSR.scripts' });
        const result = await inspectHsrScripts(connector, clientId, {
          ...(options.thread === undefined ? {} : { thread: options.thread }),
          ...(options.op === undefined ? {} : { op: options.op }),
          ...(options.status === undefined ? {} : { status: options.status }),
          ...(options.namespace === undefined
            ? {}
            : { namespace: options.namespace }),
          ...(options.limit === undefined ? {} : { limit: options.limit }),
          ...(options.source === undefined
            ? {}
            : { sourceEntryId: options.source }),
        });
        logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, {});
        console.log(JSON.stringify(result, null, 2));
      },
    );

  hsr
    .command('rules')
    .description(
      'List active managed --via-hsr rules (or raw interceptors in a given --namespace)',
    )
    .option(
      '--thread <target>',
      "Filter by 'ui', 'bts', or 'all'",
      parseRuleThreadTarget,
      'all',
    )
    .option(
      '--namespace <namespace>',
      "Inspect interceptors in <namespace> (defaults to 'agent-lynx')",
    )
    .option(...CLIENT_OPTION)
    .action(
      async (options: {
        thread: HsrRuleThreadTarget;
        namespace?: string;
        client?: string;
      }) => {
        const { connector, clientId } = await resolveClient(context, options);
        logMonitor(MonitorCode.COMMAND_CDP, { d1: 'HSR.rules' });
        const rules = await listManagedHsrRules(
          connector,
          clientId,
          options.thread,
          options.namespace,
        );
        logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, { m1: rules.length });
        console.log(JSON.stringify(rules, null, 2));
      },
    );

  hsr
    .command('reset')
    .description(
      'Reset the managed agent-lynx HSR namespace while preserving user scripts and framework ledgers',
    )
    .option(
      '--thread <target>',
      "Target 'ui', 'bts', or 'all'",
      parseRuleThreadTarget,
      'all',
    )
    .option(...CLIENT_OPTION)
    .action(
      async (options: { thread: HsrRuleThreadTarget; client?: string; }) => {
        const { connector, clientId } = await resolveClient(context, options);
        logMonitor(MonitorCode.COMMAND_CDP, { d1: 'HSR.reset' });
        const receipt = await resetManagedHsr(
          connector,
          clientId,
          options.thread,
        );
        logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, {});
        console.log(JSON.stringify(receipt, null, 2));
      },
    );
}
