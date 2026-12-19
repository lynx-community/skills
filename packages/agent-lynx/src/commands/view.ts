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
  streamManagedViewLifecycle,
  updateManagedViewport,
  VIA_HSR_OPTION,
} from '../managed-hsr.ts';
import { logMonitor, MonitorCode } from '../telemetry.ts';
import {
  buildWatchSignal,
  CLIENT_OPTION,
  type Context,
  isAbortError,
  parseOnOff,
  resolveClient,
  SESSION_OPTION,
} from './utils.ts';

function parseThreadStrategy(value: string): number {
  const normalized = value.trim().toLowerCase();
  const map: Record<string, number> = {
    '0': 0,
    'all-on-ui': 0,
    'all_on_ui': 0,
    '1': 1,
    'most-on-tasm': 1,
    'most_on_tasm': 1,
    '2': 2,
    'part-on-layout': 2,
    'part_on_layout': 2,
    '3': 3,
    'multi-threads': 3,
    'multi_threads': 3,
  };
  if (normalized in map) {
    return map[normalized]!;
  }
  throw new InvalidArgumentError(
    'Invalid --thread-strategy: ' + value
      + '. Expected all-on-ui (0), most-on-tasm (1), part-on-layout (2), or multi-threads (3).',
  );
}

function parsePositiveFloat(value: string, flag: string): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    throw new InvalidArgumentError(
      'Invalid ' + flag + ': ' + value + '. Expected a positive finite number.',
    );
  }
  return n;
}

function parseDimensions(
  value: string,
  flag: string,
): { width: number; height: number; } {
  const match = /^(\d+)x(\d+)$/iu.exec(value.trim());
  if (!match) {
    throw new InvalidArgumentError(
      'Invalid ' + flag + ': ' + value
        + '. Expected <width>x<height> positive integers (e.g. 1080x2400).',
    );
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width <= 0 || height <= 0) {
    throw new InvalidArgumentError(
      'Invalid ' + flag + ': ' + value + '. Width and height must be > 0.',
    );
  }
  return { width, height };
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
    'Invalid viewport mode: ' + value
      + '. Expected exact, at-most, or unspecified.',
  );
}

function parsePositiveInt(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new InvalidArgumentError(
      'Invalid --limit: ' + value + '. Expected a positive integer.',
    );
  }
  return n;
}

export function registerViewCommand(program: Command, context: Context): void {
  const view = program
    .command('view')
    .description(
      'Configure LynxView builders, lock or resize viewports, reload templates, and inspect View lifecycles via HSR',
    );

  view
    .command('config')
    .description(
      'Override LynxViewBuilder settings on future View creations via HSR view.create',
    )
    .option(
      '--thread-strategy <mode>',
      'Thread strategy: all-on-ui (0), most-on-tasm (1), part-on-layout (2), multi-threads (3)',
      parseThreadStrategy,
    )
    .option(
      '--font-scale <scale>',
      'Builder fontScale (> 0)',
      (v) => parsePositiveFloat(v, '--font-scale'),
    )
    .option(
      '--density <density>',
      'Builder density (> 0)',
      (v) => parsePositiveFloat(v, '--density'),
    )
    .option(
      '--screen-size <WxH>',
      'Override builder screenSize in pixels (e.g. 1080x2400)',
      (v) => parseDimensions(v, '--screen-size'),
    )
    .option(
      '--preset-spec <WxH>',
      'Override builder presetMeasuredSpec as EXACTLY <W>x<H>',
      (v) => parseDimensions(v, '--preset-spec'),
    )
    .option('--force-dark <on|off>', 'Set forceDarkAllowed (on/off)')
    .option('--js-runtime <on|off>', 'Set enableJSRuntime (on/off)')
    .option('--air-strict <on|off>', 'Set enableAirStrictMode (on/off)')
    .option('--mts-module <on|off>', 'Set enableMTSModule (on/off)')
    .option(
      '--lynx-config <entry...>',
      'Merge key=value string entries into builder lynxViewConfig',
    )
    .option('--list', 'Inspect the active HSR view.create configuration', false)
    .option('--clear', 'Clear the active HSR view.create configuration', false)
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
        if (options.density !== undefined) {
          patch.density = options.density;
        }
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
                "Invalid --lynx-config entry '" + item
                  + "'. Expected key=value.",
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
            "Provide <width> and <height>, or use '--list' / '--clear'.",
          );
        }
        const width = Number(widthArg);
        const height = Number(heightArg);
        if (
          !Number.isInteger(width) || !Number.isInteger(height) || width < 0
          || height < 0
        ) {
          throw new Error(
            'Viewport <width> and <height> must be non-negative integers.',
          );
        }

        const res = await updateManagedViewport(connector, clientId, {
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
        console.log(JSON.stringify(res, null, 2));
      },
    );

  view
    .command('reload')
    .description('Reload a live LynxView via HSR reloadTemplate')
    .option(
      '--data <jsonOrAtFile>',
      'Optional reload data JSON object or @file',
    )
    .option(
      '--global-props <jsonOrAtFile>',
      'Optional globalProps JSON object or @file',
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
        const { connector, clientId } = await resolveClient(context, options);
        logMonitor(MonitorCode.COMMAND_CDP, { d1: 'HSR.view.reload' });
        const data = options.data === undefined
          ? undefined
          : await readJsonObjectOrAtFile(options.data, '--data');
        const globalProps = options.globalProps === undefined
          ? undefined
          : await readJsonObjectOrAtFile(options.globalProps, '--global-props');
        const res = await reloadManagedView(connector, clientId, {
          ...(options.session === undefined
            ? {}
            : { sessionId: Number(options.session) }),
          ...(data === undefined ? {} : { data }),
          ...(globalProps === undefined ? {} : { globalProps }),
        });
        logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, {});
        console.log(JSON.stringify(res, null, 2));
      },
    );

  view
    .command('lifecycle')
    .description(
      'Inspect or stream View lifecycle timeline and lastError (including destroyed Views) via HSR',
    )
    .option(
      '--view-id <viewId>',
      'Decimal HSR viewId (supports destroyed Views)',
    )
    .option(
      '--include-destroyed',
      'Include destroyed Views when selecting the latest View',
      false,
    )
    .option(
      '--limit <count>',
      'Return only the latest <count> lifecycle entries',
      parsePositiveInt,
    )
    .option(
      '-w, --watch',
      'Stream live View lifecycle events until interrupted (Ctrl+C)',
      false,
    )
    .option(...CLIENT_OPTION)
    .option(...SESSION_OPTION)
    .option(...VIA_HSR_OPTION)
    .action(
      async (options: {
        viewId?: string;
        includeDestroyed?: boolean;
        limit?: number;
        watch?: boolean;
        client?: string;
        session?: string;
        viaHsr?: boolean;
      }) => {
        const { connector, clientId } = await resolveClient(context, options);
        logMonitor(MonitorCode.COMMAND_CDP, { d1: 'HSR.view.lifecycle' });

        if (options.watch === true) {
          const { signal, cleanup } = buildWatchSignal(true, 0);
          let count = 0;
          try {
            count = await streamManagedViewLifecycle(connector, clientId, {
              ...(options.session === undefined
                ? {}
                : { sessionId: Number(options.session) }),
              ...(options.viewId === undefined
                ? {}
                : { viewId: options.viewId }),
              ...(options.limit === undefined ? {} : { limit: options.limit }),
              signal,
              onEvent(ev) {
                console.log(JSON.stringify(ev, null, 2));
              },
            });
          } catch (error) {
            if (!isAbortError(error)) throw error;
          } finally {
            cleanup();
          }
          logMonitor(MonitorCode.COMMAND_CDP_SUCCESS, { m1: count });
          return;
        }

        const record = await getManagedViewLifecycle(connector, clientId, {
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
        console.log(JSON.stringify(record, null, 2));
      },
    );
}
