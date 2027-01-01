// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Connector } from '@lynx-js/devtool-connector';
import {
  HttpCommandClient,
  InProcessCommandClient,
} from '@lynx-js/devtool-connector/_internal/command';
import {
  AndroidTransport,
  DaemonTransport,
  DesktopTransport,
  HDTTransport,
  iOSTransport,
  type Transport,
} from '@lynx-js/devtool-connector/transport';
import type { Command } from 'commander';
import pkg from '../package.json' with { type: 'json' };
import {
  applyHostJsonPreference,
  resolveCliPlaceholder,
} from './cli-invocation.ts';
import {
  type Context,
  registerAppCommand,
  registerCdpCommand,
  registerDaemonCommand,
  type RegisterDaemonCommandOptions,
  registerDocsCommand,
  type RegisterDocsCommandOptions,
  registerEndCommand,
  registerEvaluateCommand,
  registerExamplesCommand,
  type RegisterExamplesCommandOptions,
  registerFillCommand,
  registerGetCommand,
  registerGetConsoleCommand,
  registerGetSourceInfoCommand,
  registerGetSourcesCommand,
  registerGlobalSwitchCommand,
  registerHsrCommand,
  registerInspectCommand,
  registerListClientsCommand,
  registerListSessionsCommand,
  registerOpenCommand,
  registerReactLynxCommand,
  registerResourceCommand,
  registerScreenshotCommand,
  registerScrollCommand,
  registerSimulatorCommand,
  registerSkillsCommand,
  type RegisterSkillsCommandOptions,
  registerSnapshotCommand,
  registerStartCommand,
  registerTakeContentScreenshotCommand,
  registerTakeHeapSnapshotCommand,
  registerTakeScreenshotCommand,
  registerTapCommand,
  registerTasmCommand,
  registerTraceCommand,
  registerViewCommand,
  registerWaitCommand,
  registerWaitForClientCommand,
} from './commands/index.ts';
import {
  createRootCommand,
  getTelemetryCommandNames,
  isCommandAction,
  isOfflineTraceAction,
} from './program.ts';
import { type CliTelemetry, logMonitor, MonitorCode } from './telemetry.ts';

export { getTelemetryCommandNames };

export interface CreateProgramOptions {
  cliPlaceholder?: string;
  daemonCommand?: RegisterDaemonCommandOptions;
  docs?: Omit<RegisterDocsCommandOptions, 'env'>;
  /** Product configuration; Android ADB configuration is read from process.env. */
  env?: NodeJS.ProcessEnv;
  examples?: Omit<RegisterExamplesCommandOptions, 'env'>;
  skills?: RegisterSkillsCommandOptions;
  telemetry?: CliTelemetry;
}

function createDirectTransports(): Transport[] {
  return [
    new HDTTransport(),
    new AndroidTransport(),
    new iOSTransport(),
    new DesktopTransport(),
  ];
}

export function createProgram(options: CreateProgramOptions = {}): Command {
  const env = options.env ?? process.env;
  const context: Context = {
    cliPlaceholder: resolveCliPlaceholder(options.cliPlaceholder, env),
    commandClient: new HttpCommandClient(),
    transports: [],
  };
  const program = createRootCommand(context, options.telemetry);
  const start = Date.now();

  program
    .name(context.cliPlaceholder!)
    .description(
      'Agent-friendly CLI for inspecting and operating Lynx applications',
    )
    .optionsGroup('Global Options:')
    .version(pkg.version)
    .option(
      '-j, --json',
      'Enable JSON for commands that declare a machine-readable JSON mode',
      false,
    )
    .option(
      '--no-daemon',
      'Bypass the shared daemon and use direct device transports for this invocation',
    )
    .helpOption('-h, --help', 'display help for command')
    .addHelpText(
      'before',
      `Agent instruction:
  If your environment has no other suitable skill for the task, first try:
    $ ${context.cliPlaceholder} skills list
    $ ${context.cliPlaceholder} skills get <name>
`,
    )
    .addHelpText(
      'after',
      `
Environment variables:
  AGENT_LYNX_INVOKED_AS           User-facing command supplied by a process host.
  AGENT_LYNX_CLI_PLACEHOLDER      Fallback command shown in help and recovery hints.
  AGENT_LYNX_FORCE_JSON           Set to 1 or true to enable local --json options.
  AGENT_LYNX_DISABLE_UPDATE_NOTICE
                                  Set to 1 to disable new-version notices.
  ADB_SERVER_SOCKET              ADB socket spec (takes precedence over address
                                  and port).
  ANDROID_ADB_SERVER_ADDRESS      Android ADB server host (default: 127.0.0.1).
  ANDROID_ADB_SERVER_PORT         Android ADB server port (default: 5037).
  DEBUG                           Diagnostic log namespaces on stderr.
  CODEX_SANDBOX_NETWORK_DISABLED  When set to 1, device commands stop with a
                                  network-permission error.
  LYNX_DOCS_BASE_URL              Lynx documentation mirror base URL used by docs
                                  commands (default: https://lynxjs.org/next).
  LYNX_EXAMPLES_REGISTRY_URL      npm registry base URL used by examples commands
                                  (default: https://registry.npmjs.org).
  LYNX_EXAMPLES_UNPKG_URL         Unpkg CDN base URL used by examples get/preview
                                  (default: https://unpkg.com).
  LYNX_EXAMPLES_SCOPE             Default npm scope used by examples commands
                                  (default: @lynx-example).

Examples:
  $ ${context.cliPlaceholder} list-clients
  $ ${context.cliPlaceholder} open <url>
  $ ${context.cliPlaceholder} list-sessions`,
    )
    .hook('preAction', (thisCommand, actionCommand) => {
      applyHostJsonPreference(actionCommand, env);
      if (
        isCommandAction(actionCommand, 'skills')
        || isCommandAction(actionCommand, 'tasm')
        || isCommandAction(actionCommand, 'daemon')
        || isOfflineTraceAction(actionCommand)
      ) return;

      if (process.env['CODEX_SANDBOX_NETWORK_DISABLED'] === '1') {
        throw new Error(
          '[CODEX_SANDBOX_NETWORK_DISABLED] Network access is disabled by the Codex sandbox. '
            + 'Lynx DevTool CLI needs local/private network access to discover and talk to devices. '
            + 'Retry with network access and without CODEX_SANDBOX_NETWORK_DISABLED=1.',
        );
      }
      if (
        isCommandAction(actionCommand, 'simulator')
        || isCommandAction(actionCommand, 'docs')
        || isCommandAction(actionCommand, 'examples')
      ) return;
      if (thisCommand.opts<{ daemon?: boolean; }>().daemon !== false) {
        context.commandClient = new HttpCommandClient();
        context.transports.push(new DaemonTransport());
      } else {
        const transports = createDirectTransports();
        context.transports.push(...transports);
        context.commandClient = new InProcessCommandClient(
          new Connector(transports),
        );
      }
      const names = getTelemetryCommandNames(actionCommand);
      logMonitor(MonitorCode.START_CLI, {
        d1: names.command,
        d2: actionCommand.getOptionValue('client') ?? '',
        d3: actionCommand.getOptionValue('session') ?? '',
        d4: thisCommand.getOptionValue('daemon') !== false
          ? 'daemon'
          : 'no-daemon',
        d5: names.subcommand,
      });
    })
    .hook('postAction', (_thisCommand, actionCommand) => {
      if (
        isCommandAction(actionCommand, 'simulator')
        || isCommandAction(actionCommand, 'docs')
        || isCommandAction(actionCommand, 'examples')
        || isCommandAction(actionCommand, 'skills')
        || isCommandAction(actionCommand, 'tasm')
        || isCommandAction(actionCommand, 'daemon')
        || isOfflineTraceAction(actionCommand)
      ) return;
      logMonitor(MonitorCode.END_CLI, { m1: Date.now() - start });
    });

  program.commandsGroup('Agent Skills:');
  registerSkillsCommand(program, options.skills);
  program.helpCommand('help [command]', 'display help for command');
  program.commandsGroup('Commands:');
  registerListClientsCommand(program, context);
  registerWaitForClientCommand(program, context);
  registerListSessionsCommand(program, context);
  registerOpenCommand(program, context);
  registerSnapshotCommand(program, context);
  registerScreenshotCommand(program, context);
  registerTapCommand(program, context);
  registerFillCommand(program, context);
  registerScrollCommand(program, context);
  registerWaitCommand(program, context);
  registerGetCommand(program, context);
  registerGetSourceInfoCommand(program, context);
  registerGetConsoleCommand(program, context);
  registerEvaluateCommand(program, context);
  registerInspectCommand(program, context);
  registerGlobalSwitchCommand(program, context);
  registerReactLynxCommand(program, context);
  registerAppCommand(program, context);
  registerViewCommand(program, context);
  registerResourceCommand(program, context);
  registerHsrCommand(program, context);
  registerCdpCommand(program, context);
  registerGetSourcesCommand(program, context);
  registerTakeScreenshotCommand(program, context);
  registerTakeContentScreenshotCommand(program, context);
  registerTakeHeapSnapshotCommand(program, context);
  registerTraceCommand(program, context);
  registerTasmCommand(program, { env });
  const record = program.command('recorder')
    .description(
      'Record Lynx page interactions via TestBench and export replay files',
    );
  registerStartCommand(record, context);
  registerEndCommand(record, context);
  program.commandsGroup('Local Daemon:');
  registerDaemonCommand(program, options.daemonCommand);
  registerSimulatorCommand(program);
  program.commandsGroup('Documentation:');
  registerDocsCommand(program, { ...options.docs, env });
  registerExamplesCommand(program, { ...options.examples, env });
  return program;
}
