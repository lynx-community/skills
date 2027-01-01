// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Command, InvalidArgumentError } from 'commander';
import {
  clearManagedViewConfig,
  clearManagedViewportLocks,
  encodeAndroidMeasureSpec,
  getManagedViewConfig,
  getManagedViewLifecycle,
  listManagedViewportLocks,
  type ManagedViewConfigState,
  type ManagedViewportMode,
  readJsonObjectOrAtFile,
  reloadManagedView,
  setManagedViewConfig,
  updateManagedViewport,
  VIA_HSR_OPTION,
} from '../hsr/index.ts';
import { logMonitor, MonitorCode } from '../telemetry.ts';
import {
  CLIENT_OPTION,
  type Context,
  parseOnOff,
  resolveClient,
  SESSION_OPTION,
} from './utils.ts';

function parsePositiveNumber(value: string, flag: string): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    throw new InvalidArgumentError(
      `Invalid ${flag} value: ${value}. Expected a positive number.`,
    );
  }
  return num;
}

function parsePositiveInt(value: string, flag: string): number {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new InvalidArgumentError(
      `Invalid ${flag} value: ${value}. Expected a positive integer.`,
    );
  }
  return num;
}

function parseSizePair(
  value: string,
  flag: string,
): { width: number; height: number; } {
  const match = /^(\d+)x(\d+)$/iu.exec(value.trim());
  if (!match) {
    throw new InvalidArgumentError(
      `Invalid ${flag} value: ${value}. Expected <width>x<height> (e.g. 1080x2400).`,
    );
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (
    !Number.isSafeInteger(width)
    || !Number.isSafeInteger(height)
    || width <= 0
    || height <= 0
  ) {
    throw new InvalidArgumentError(
      `Invalid ${flag} dimensions: ${value}. Expected positive integers.`,
    );
  }
  return { width, height };
}

function parseThreadStrategy(value: string): number {
  const normalized = value.trim().toLowerCase();
  if (normalized === '0' || normalized === 'all-on-ui') return 0;
  if (normalized === '1' || normalized === 'most-on-tasm') return 1;
  if (normalized === '2' || normalized === 'part-on-layout') return 2;
  if (normalized === '3' || normalized === 'multi-threads') return 3;
  throw new InvalidArgumentError(
    `Invalid --thread-strategy value: ${value}. Expected all-on-ui (0), most-on-tasm (1), part-on-layout (2), or multi-threads (3).`,
  );
}

function parseViewportMode(value: string): ManagedViewportMode {
  const normalized = value.trim().toLowerCase();
  if (
    normalized === 'exact'
    || normalized === 'at-most'
    || normalized === 'unspecified'
  ) {
    return normalized;
  }
  throw new InvalidArgumentError(
    `Invalid viewport mode: ${value}. Expected exact, at-most, or unspecified.`,
  );
}

function collectList(value: string, previous: string[] = []): string[] {
  previous.push(value);
  return previous;
}

export function registerViewCommand(program: Command, context: Context): void {
  const view = program
    .command('view')
    .description(
      'Inspect LynxView lifecycle or control builder config, live viewport, and template reload via HSR',
    );

  view
    .command('lifecycle')
    .description(
      'Read a single-shot LynxView lifecycle and error snapshot from HSR (including destroyed Views)',
    )
    .option(...CLIENT_OPTION)
    .option(...SESSION_OPTION)
    .option(
      '--view-id <viewId>',
      'Target HSR viewId directly (useful for crashed or destroyed Views)',
    )
    .option(
      '--include-destroyed',
      'Allow matching recently destroyed Views when neither --session nor --view-id is given',
      false,
    )
    .option(
      '--limit <count>',
      'Return only the last <count> lifecycle entries',
      v => parsePositiveInt(v, '--limit'),
    )
    .option(...VIA_HSR_OPTION)
    .action(
      async (options: {
        client?: string;
        session?: string;
        viewId?: string;
        includeDestroyed?: boolean;
        limit?: number;
        viaHsr?: boolean;
      }) => {
        if (options.viaHsr !== true) {
          throw new Error(
            "'view lifecycle' operates through Host Script Runtime; pass --via-hsr.",
          );
        }
        const { connector, clientId } = await resolveClient(context, options);
        logMonitor(MonitorCode.COMMAND_CDP, { d1: 'HSR.view.lifecycle' });
        const snapshot = await getManagedViewLifecycle(connector, clientId, {
          ...(options.session === undefined
            ? {}
            : { sessionId: Number(options.session) }),
          ...(options.viewId === undefined ? {} : { viewId: options.viewId }),
          ...(options.includeDestroyed === undefined
            ? {}
            : { includeDestroyed: options.includeDestroyed }),
          ...(options.limit === undefined ? {} : { limit: options.limit }),
        });
        logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, {});
        console.log(JSON.stringify(snapshot, null, 2));
      },
    );

  view
    .command('config')
    .description(
      'Override LynxViewBuilder parameters for future LynxViews created on this client via HSR',
    )
    .option(
      '--thread-strategy <strategy>',
      'Thread strategy: all-on-ui (0), most-on-tasm (1), part-on-layout (2), or multi-threads (3)',
      parseThreadStrategy,
    )
    .option(
      '--font-scale <scale>',
      'Override fontScale (> 0)',
      v => parsePositiveNumber(v, '--font-scale'),
    )
    .option(
      '--density <density>',
      'Override screen density (> 0)',
      v => parsePositiveNumber(v, '--density'),
    )
    .option(
      '--screen-size <WxH>',
      'Override screenSize as <width>x<height>',
      v => parseSizePair(v, '--screen-size'),
    )
    .option(
      '--preset-spec <WxH>',
      'Override presetMeasuredSpec as EXACTLY <width>x<height>',
      v => parseSizePair(v, '--preset-spec'),
    )
    .option('--force-dark <state>', 'Set forceDarkAllowed: on or off')
    .option('--js-runtime <state>', 'Set enableJSRuntime: on or off')
    .option('--air-strict <state>', 'Set enableAirStrictMode: on or off')
    .option('--mts-module <state>', 'Set enableMTSModule: on or off')
    .option(
      '--lynx-config <entry>',
      'Set lynxViewConfig key=value entry (repeatable)',
      collectList,
    )
    .option(
      '--list',
      'Inspect currently active HSR view config overrides',
      false,
    )
    .option('--clear', 'Clear HSR view config overrides', false)
    .option(...CLIENT_OPTION)
    .option(...VIA_HSR_OPTION)
    .action(
      async (options: {
        threadStrategy?: number;
        fontScale?: number;
        density?: number;
        screenSize?: { width: number; height: number; };
        presetSpec?: { width: number; height: number; };
        forceDark?: string;
        jsRuntime?: string;
        airStrict?: string;
        mtsModule?: string;
        lynxConfig?: string[];
        list?: boolean;
        clear?: boolean;
        client?: string;
        viaHsr?: boolean;
      }) => {
        if (options.viaHsr !== true) {
          throw new Error(
            "'view config' operates through Host Script Runtime; pass --via-hsr.",
          );
        }
        const { connector, clientId } = await resolveClient(context, options);
        logMonitor(MonitorCode.COMMAND_CDP, { d1: 'HSR.view.config' });

        if (options.clear === true) {
          const cleared = await clearManagedViewConfig(connector, clientId);
          logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, {});
          console.log(JSON.stringify(cleared, null, 2));
          return;
        }
        if (options.list === true) {
          const cfg = await getManagedViewConfig(connector, clientId);
          logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, {});
          console.log(JSON.stringify(cfg, null, 2));
          return;
        }

        const patch: ManagedViewConfigState = {};
        if (options.threadStrategy !== undefined) {
          patch.threadStrategy = options.threadStrategy;
        }
        if (options.fontScale !== undefined) {
          patch.fontScale = options.fontScale;
        }
        if (options.density !== undefined) patch.density = options.density;
        if (options.screenSize !== undefined) {
          patch.screenSize = options.screenSize;
        }
        if (options.presetSpec !== undefined) {
          patch.presetMeasuredSpec = {
            width: encodeAndroidMeasureSpec(options.presetSpec.width, 'exact'),
            height: encodeAndroidMeasureSpec(
              options.presetSpec.height,
              'exact',
            ),
          };
        }
        if (options.forceDark !== undefined) {
          patch.forceDarkAllowed = parseOnOff(
            options.forceDark,
            '--force-dark',
          );
        }
        if (options.jsRuntime !== undefined) {
          patch.enableJSRuntime = parseOnOff(options.jsRuntime, '--js-runtime');
        }
        if (options.airStrict !== undefined) {
          patch.enableAirStrictMode = parseOnOff(
            options.airStrict,
            '--air-strict',
          );
        }
        if (options.mtsModule !== undefined) {
          patch.enableMTSModule = parseOnOff(options.mtsModule, '--mts-module');
        }
        if (options.lynxConfig && options.lynxConfig.length > 0) {
          const map: Record<string, string> = {};
          for (const item of options.lynxConfig) {
            const eq = item.indexOf('=');
            if (eq <= 0) {
              throw new Error(
                `Invalid --lynx-config entry '${item}'. Expected key=value.`,
              );
            }
            map[item.slice(0, eq)] = item.slice(eq + 1);
          }
          patch.lynxViewConfig = map;
        }

        if (Object.keys(patch).length === 0) {
          throw new Error(
            "Provide at least one builder option to configure, or use '--list' / '--clear'.",
          );
        }

        const updated = await setManagedViewConfig(connector, clientId, patch);
        logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, {});
        console.log(JSON.stringify(updated, null, 2));
      },
    );

  view
    .command('viewport')
    .description(
      'Resize a live LynxView viewport and optionally lock it against subsequent host measure passes',
    )
    .argument('[width]', 'Viewport width in pixels')
    .argument('[height]', 'Viewport height in pixels')
    .option(
      '--mode <mode>',
      'MeasureSpec mode for both axes: exact, at-most, or unspecified',
      parseViewportMode,
      'exact',
    )
    .option(
      '--width-mode <mode>',
      'Override width MeasureSpec mode',
      parseViewportMode,
    )
    .option(
      '--height-mode <mode>',
      'Override height MeasureSpec mode',
      parseViewportMode,
    )
    .option('--no-layout', 'Pass needLayout: false to updateViewport')
    .option(
      '--lock',
      'Pin viewport via view.updateViewport interceptor so host onMeasure cannot overwrite it',
      false,
    )
    .option('--list', 'List active viewport locks', false)
    .option('--clear', 'Clear viewport lock for --session or all Views', false)
    .option(...CLIENT_OPTION)
    .option(...SESSION_OPTION)
    .option(...VIA_HSR_OPTION)
    .action(
      async (
        widthArg: string | undefined,
        heightArg: string | undefined,
        options: {
          mode: ManagedViewportMode;
          widthMode?: ManagedViewportMode;
          heightMode?: ManagedViewportMode;
          layout?: boolean;
          lock?: boolean;
          list?: boolean;
          clear?: boolean;
          client?: string;
          session?: string;
          viaHsr?: boolean;
        },
      ) => {
        if (options.viaHsr !== true) {
          throw new Error(
            "'view viewport' operates through Host Script Runtime; pass --via-hsr.",
          );
        }
        const { connector, clientId } = await resolveClient(context, options);
        logMonitor(MonitorCode.COMMAND_CDP, { d1: 'HSR.view.viewport' });

        if (options.clear === true) {
          const cleared = await clearManagedViewportLocks(
            connector,
            clientId,
            options.session === undefined ? undefined : Number(options.session),
          );
          logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, {});
          console.log(JSON.stringify(cleared, null, 2));
          return;
        }
        if (options.list === true) {
          const locks = await listManagedViewportLocks(connector, clientId);
          logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, { m1: locks.length });
          console.log(JSON.stringify(locks, null, 2));
          return;
        }

        if (widthArg === undefined || heightArg === undefined) {
          throw new Error(
            "Provide <width> and <height> in pixels, or use '--list' / '--clear'.",
          );
        }
        const width = Number(widthArg);
        const height = Number(heightArg);
        if (
          !Number.isInteger(width)
          || !Number.isInteger(height)
          || width < 0
          || height < 0
        ) {
          throw new Error(
            'Expected non-negative integer <width> and <height> dimensions.',
          );
        }

        const result = await updateManagedViewport(connector, clientId, {
          ...(options.session === undefined
            ? {}
            : { sessionId: Number(options.session) }),
          width,
          height,
          widthMode: options.widthMode ?? options.mode,
          heightMode: options.heightMode ?? options.mode,
          needLayout: options.layout !== false,
          ...(options.lock === undefined ? {} : { lock: options.lock }),
        });
        logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, {});
        console.log(JSON.stringify(result, null, 2));
      },
    );

  view
    .command('reload')
    .description(
      'Reload the active template on a live LynxView via HSR with optional data/globalProps overrides',
    )
    .option(
      '--data <jsonOrAtFile>',
      'Override template data JSON object or @file on reload',
    )
    .option(
      '--global-props <jsonOrAtFile>',
      'Override globalProps JSON object or @file on reload',
    )
    .option(...CLIENT_OPTION)
    .option(...SESSION_OPTION)
    .option(...VIA_HSR_OPTION)
    .action(
      async (options: {
        data?: string;
        globalProps?: string;
        client?: string;
        session?: string;
        viaHsr?: boolean;
      }) => {
        if (options.viaHsr !== true) {
          throw new Error(
            "'view reload' operates through Host Script Runtime; pass --via-hsr.",
          );
        }
        const { connector, clientId } = await resolveClient(context, options);
        const data = options.data !== undefined
          ? await readJsonObjectOrAtFile(options.data, '--data')
          : undefined;
        const globalProps = options.globalProps !== undefined
          ? await readJsonObjectOrAtFile(options.globalProps, '--global-props')
          : undefined;

        logMonitor(MonitorCode.COMMAND_CDP, { d1: 'HSR.view.reload' });
        const receipt = await reloadManagedView(connector, clientId, {
          ...(options.session === undefined
            ? {}
            : { sessionId: Number(options.session) }),
          ...(data === undefined ? {} : { data }),
          ...(globalProps === undefined ? {} : { globalProps }),
        });
        logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, {});
        console.log(JSON.stringify(receipt, null, 2));
      },
    );
}
