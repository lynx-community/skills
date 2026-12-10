// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  type ClientSession,
  Connector,
  createCorrelatedFilter,
  isGetGlobalSwitchResponse,
  isSetGlobalSwitchResponse,
  nextRequestId,
} from '@lynx-js/devtool-connector';
import { Command } from 'commander';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cliPlaceholder, DEFAULT_CLI_PLACEHOLDER } from '../cli-invocation.ts';
import { logMonitor, MonitorCode } from '../telemetry.ts';
import { registerTraceQueryCommands } from './trace-query.ts';
import {
  CLIENT_OPTION,
  type Context,
  isAbortError,
  resolveClient,
  waitForStreamIO,
} from './utils.ts';

const DEBUG_MODE_KEY = 'enable_debug_mode';
const DEFAULT_TIMEOUT_SECONDS = 30;
const IO_CLOSE_TIMEOUT_MS = 5_000;
const IO_READ_CHUNK_SIZE = 5 * 1024 * 1024;
const TRACE_DOCUMENTATION_URL =
  'https://lynxjs.org/guide/devtool/trace/record-trace.html#setup';

type JSProfileType = '' | 'quickjs' | 'v8';

interface TraceStartOptions {
  enableSystrace: boolean;
  includedCategories: string[];
  excludedCategories: string[];
  enableMemoryTrace: boolean;
  forceGC: boolean;
  enableAutoHeapSnapshot: boolean;
  sharedGroupId: string;
  jsProfileInterval: number;
  jsProfileType: JSProfileType;
}

interface TraceStartCommandOptions {
  client?: string;
  systrace: boolean;
  includeCategories: string;
  excludeCategories: string;
  enableMemoryTrace: boolean;
  forceGc: boolean;
  enableAutoHeapSnapshot: boolean;
  sharedGroupId: string;
  jsProfileInterval: number;
  jsProfileType: JSProfileType;
}

interface TraceTimeoutCommandOptions {
  client?: string;
  timeout: number;
}

interface TraceReadDataCommandOptions extends TraceTimeoutCommandOptions {
  output?: string;
}

export type TraceStartResult =
  | { started: true; restartRequired: false; message: string; }
  | { started: false; restartRequired: true; message: string; };

export interface TraceEndResult {
  stream: string;
  dataLossOccurred: boolean;
}

export interface TraceReadDataResult {
  filePath: string;
  bytesWritten: number;
}

type TraceConnector =
  & Pick<
    Connector,
    | 'getGlobalSwitch'
    | 'listClients'
    | 'openCDPSession'
    | 'sendCDPMessage'
    | 'setGlobalSwitch'
  >
  & Partial<Pick<Connector, 'openClientSession'>>;

interface TraceIOReadResult {
  data?: string;
  base64Encoded?: boolean;
  eof?: boolean;
}

interface TraceCompleteParams {
  stream?: string | number;
  dataLossOccurred?: boolean;
}

function parsePositiveSeconds(value: string): number {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(
      `Invalid --timeout value: ${value}. Use a positive number of seconds.`,
    );
  }
  return seconds;
}

function parseJSProfileInterval(value: string): number {
  const interval = Number(value);
  if (!Number.isInteger(interval) || interval < -1) {
    throw new Error(
      `Invalid --js-profile-interval value: ${value}. Use -1 or a non-negative integer.`,
    );
  }
  return interval;
}

function parseJSProfileType(value: string): JSProfileType {
  if (value === 'quickjs' || value === 'v8') return value;
  throw new Error(
    `Invalid --js-profile-type value: ${value}. Use quickjs or v8.`,
  );
}

function parseCategories(
  categories: string | undefined,
  defaultCategories: string[],
): string[] {
  const parsedCategories = categories
    ?.split(',')
    .map(category => category.trim())
    .filter(Boolean) ?? [];

  return parsedCategories.length > 0 ? parsedCategories : defaultCategories;
}

function traceUnsupportedError(cause: unknown): Error {
  return new Error(
    'Tracing is not supported by this app or Lynx runtime. Use an Android local_test build '
      + `or an iOS Lynx Profile build. See ${TRACE_DOCUMENTATION_URL}`,
    { cause },
  );
}

function normalizeTraceStartError(error: unknown): Error {
  if (!(error instanceof Error)) {
    return new Error(`Trace start failed: ${String(error)}`);
  }
  if (
    error.message.includes('Failed to get trace controller')
    || error.message.includes('Not implemented:')
    || error.message.includes('Tracing not enabled')
    || error.message.includes('Failed to start tracing')
  ) {
    return traceUnsupportedError(error);
  }
  return error;
}

function parseTraceSwitchValue(message: unknown): boolean {
  if (typeof message === 'object' && message !== null) {
    const globalValue = (message as { global_value?: unknown; }).global_value;
    return globalValue === 'true' || globalValue === true;
  }
  return message === 'true' || message === true;
}

async function getTraceSwitchOnSession(
  session: ClientSession,
  key: typeof DEBUG_MODE_KEY,
): Promise<boolean> {
  const id = nextRequestId();
  const signal = AbortSignal.timeout(10_000);
  const responsePromise = session.waitForMessage(
    createCorrelatedFilter(isGetGlobalSwitchResponse, id),
    {
      description: 'Customized GetGlobalSwitch',
      signal,
    },
  );
  session.sendCustomized('GetGlobalSwitch', { global_key: key }, -1, id);
  const [{ data: { data: { message } } }] = await Promise.all([
    responsePromise,
    session.writesSettled,
  ]);
  return parseTraceSwitchValue(message);
}

async function setTraceSwitchOnSession(
  session: ClientSession,
  key: typeof DEBUG_MODE_KEY,
  value: boolean,
): Promise<void> {
  const id = nextRequestId();
  const signal = AbortSignal.timeout(10_000);
  const responsePromise = session.waitForMessage(
    createCorrelatedFilter(isSetGlobalSwitchResponse, id),
    {
      description: 'Customized SetGlobalSwitch',
      signal,
    },
  );
  session.sendCustomized(
    'SetGlobalSwitch',
    { global_key: key, global_value: value },
    -1,
    id,
  );
  await Promise.all([responsePromise, session.writesSettled]);
}

async function callTraceSessionlessCdp(
  session: ClientSession,
  method: string,
  params: Record<string, unknown>,
): Promise<void> {
  const id = nextRequestId();
  const signal = AbortSignal.timeout(10_000);
  const responsePromise = session.waitForCustomized<{
    error?: { message?: string; };
  }>('CDP', {
    id,
    sessionId: -1,
    signal,
  });
  session.sendCustomized('CDP', { id, method, params }, -1);
  const [parsed] = await Promise.all([responsePromise, session.writesSettled]);
  if (parsed.error) {
    throw new Error(
      `CDP request error: ${
        parsed.error.message ?? JSON.stringify(parsed.error)
      }`,
      { cause: parsed },
    );
  }
}

export async function runTraceStart(
  connector: TraceConnector,
  clientId: string,
  options: TraceStartOptions,
  commandName = DEFAULT_CLI_PLACEHOLDER,
): Promise<TraceStartResult> {
  let session: ClientSession | undefined;
  try {
    const clients = await connector.listClients();
    const client = clients.find(candidate => candidate.id === clientId);

    // The original trace recorder only toggles this app-level switch for
    // Android-style clients. iOS/Profile clients do not expose AppProcessName.
    if (client?.info.AppProcessName) {
      session = typeof connector.openClientSession === 'function'
        ? await connector.openClientSession(clientId)
        : undefined;
      const enabled = session
        ? await getTraceSwitchOnSession(session, DEBUG_MODE_KEY)
        : await connector.getGlobalSwitch(clientId, DEBUG_MODE_KEY);
      if (!enabled) {
        logMonitor(MonitorCode.COMMAND_TRACE_ENABLE_DEBUG_MODE, {
          d1: clientId,
        });
        if (session) {
          await setTraceSwitchOnSession(session, DEBUG_MODE_KEY, true);
        } else {
          await connector.setGlobalSwitch(clientId, DEBUG_MODE_KEY, true);
        }
        logMonitor(MonitorCode.COMMAND_TRACE_ENABLE_DEBUG_MODE_SUCCESS, {
          d1: clientId,
        });
        return {
          started: false,
          restartRequired: true,
          message:
            `\`enable_debug_mode\` has been enabled. Restart the app and run \`${commandName} trace start\` again.`,
        };
      }
    }

    const startParams = {
      traceConfig: {
        recordMode: 'recordContinuously',
        includedCategories: options.includedCategories,
        excludedCategories: options.excludedCategories,
        enableSystrace: options.enableSystrace,
        enableMemoryTrace: options.enableMemoryTrace,
        forceGC: options.forceGC,
        enableAutoHeapSnapshot: options.enableAutoHeapSnapshot,
        sharedGroupId: options.sharedGroupId,
        bufferSize: 200 * 1024,
        JSProfileInterval: options.jsProfileInterval,
        JSProfileType: options.jsProfileType,
        enableCompress: true,
      },
    };
    if (session) {
      await callTraceSessionlessCdp(session, 'Tracing.start', startParams);
    } else {
      await connector.sendCDPMessage(
        clientId,
        -1,
        'Tracing.start',
        startParams,
      );
    }

    return {
      started: true,
      restartRequired: false,
      message:
        'Tracing started successfully. Open the target page and perform the actions to capture.',
    };
  } catch (error) {
    throw normalizeTraceStartError(error);
  } finally {
    await session?.close();
  }
}

export async function runTraceEnd(
  connector: TraceConnector,
  clientId: string,
  timeoutMs: number,
  commandName = DEFAULT_CLI_PLACEHOLDER,
): Promise<TraceEndResult> {
  // eslint-disable-next-line n/no-unsupported-features/node-builtins -- Node 18+ exposes AbortSignal.timeout.
  const signal = AbortSignal.timeout(timeoutMs);

  try {
    await using session = await connector.openCDPSession(clientId, -1, {
      signal,
    });
    const completePromise = session.waitForEvent<
      TraceCompleteParams | undefined
    >(
      'Tracing.tracingComplete',
      { signal },
    );
    void completePromise.catch(() => {});

    await session.call('Tracing.end', {}, { signal }).catch((err: unknown) => {
      const raw = (err as { cause?: { error?: { message?: string; }; }; })
        ?.cause?.error;
      if (raw) {
        throw new Error(
          raw.message || 'Tracing.end returned an unknown CDP error.',
          { cause: err },
        );
      }
      throw err;
    });

    const params = (await completePromise) ?? {};
    const rawHandle = params.stream;
    const streamHandle = rawHandle === undefined ? '' : String(rawHandle);
    if (!/^\d+$/.test(streamHandle)) {
      throw new Error(
        params.dataLossOccurred
          ? 'Tracing completed with data loss and did not return a readable stream handle.'
          : 'Tracing.tracingComplete did not return a readable stream handle.',
      );
    }

    return {
      stream: streamHandle,
      dataLossOccurred: params.dataLossOccurred === true,
    };
  } catch (error) {
    if (
      isAbortError(error)
      || (error instanceof Error && error.name === 'TimeoutError')
    ) {
      throw new Error(
        `Trace end timed out after ${
          timeoutMs / 1_000
        } seconds before Tracing.tracingComplete was received.`,
        { cause: error },
      );
    }
    if (
      error instanceof Error
      && error.message.includes('ended cleanly (EOF)')
    ) {
      throw new Error(
        'Trace stream closed before Tracing.tracingComplete was received. '
          + 'Make sure tracing was started and the device is still connected.',
        { cause: error },
      );
    }
    if (
      error instanceof Error
      && error.message.includes('Failed to get trace controller')
    ) {
      throw traceUnsupportedError(error);
    }
    if (
      error instanceof Error && error.message.includes('Tracing is not started')
    ) {
      throw new Error(
        `Tracing is not started. Run \`${commandName} trace start\` first.`,
        { cause: error },
      );
    }
    throw error;
  }
}

function validateStreamHandle(
  streamHandle: string,
  commandName: string,
): string {
  if (!/^\d+$/.test(streamHandle)) {
    throw new Error(
      `Invalid --stream value: ${streamHandle}. Use the numeric handle returned by \`${commandName} trace end\`.`,
    );
  }
  return streamHandle;
}

export async function runTraceReadData(
  connector: TraceConnector,
  clientId: string,
  streamHandleInput: string,
  output: string | undefined,
  timeoutMs: number,
  commandName = DEFAULT_CLI_PLACEHOLDER,
): Promise<TraceReadDataResult> {
  const streamHandle = validateStreamHandle(streamHandleInput, commandName);
  const outputPath = path.resolve(
    output ?? path.join(os.tmpdir(), `trace-${Date.now()}.pftrace`),
  );
  const temporaryPath = path.join(
    path.dirname(outputPath),
    `.${path.basename(outputPath)}.${randomUUID()}.tmp`,
  );
  // eslint-disable-next-line n/no-unsupported-features/node-builtins -- Node 18+ exposes AbortSignal.timeout.
  const signal = AbortSignal.timeout(timeoutMs);
  let temporaryFile: fs.FileHandle | undefined;
  let published = false;
  let bytesWritten = 0;

  try {
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    temporaryFile = await fs.open(temporaryPath, 'wx');
    let session:
      | Awaited<ReturnType<TraceConnector['openCDPSession']>>
      | undefined;
    try {
      session = await waitForStreamIO(
        connector.openCDPSession(clientId, -1, { signal }),
        signal,
        `Trace download timed out after ${
          timeoutMs / 1_000
        } seconds while reading stream ${streamHandle}.`,
      );

      for (;;) {
        const chunk = await waitForStreamIO(
          session.call<
            TraceIOReadResult,
            { handle: string; size: number; }
          >(
            'IO.read',
            { handle: streamHandle, size: IO_READ_CHUNK_SIZE },
            { signal },
          ),
          signal,
          `Trace download timed out after ${
            timeoutMs / 1_000
          } seconds while reading stream ${streamHandle}.`,
        );

        if (chunk.data) {
          const data = Buffer.from(
            chunk.data,
            chunk.base64Encoded === false ? 'utf8' : 'base64',
          );
          await temporaryFile.write(data);
          bytesWritten += data.byteLength;
        }
        if (chunk.eof) break;
      }

      await temporaryFile.close();
      temporaryFile = undefined;
      await fs.rename(temporaryPath, outputPath);
      published = true;
      return { filePath: outputPath, bytesWritten };
    } finally {
      // eslint-disable-next-line n/no-unsupported-features/node-builtins -- Node 18+ exposes AbortSignal.timeout.
      const closeSignal = AbortSignal.timeout(IO_CLOSE_TIMEOUT_MS);
      await waitForStreamIO(
        session
          ? session.call(
            'IO.close',
            { handle: streamHandle },
            { signal: closeSignal },
          )
          : connector.sendCDPMessage(clientId, -1, 'IO.close', {
            handle: streamHandle,
          }),
        closeSignal,
        `IO.close timed out for trace stream ${streamHandle}.`,
      ).catch(() => {});
      await session?.close().catch(() => {});
    }
  } finally {
    await temporaryFile?.close().catch(() => {});
    if (!published) await fs.unlink(temporaryPath).catch(() => {});
  }
}

export function registerTraceCommand(program: Command, context: Context): void {
  const trace = program.command('trace')
    .description('Record, download, and inspect Lynx performance traces');

  trace.command('start')
    .description('Start trace event collection before opening the target page')
    .option(...CLIENT_OPTION)
    .option('--no-systrace', 'Disable systrace')
    .option(
      '--include-categories <categories>',
      'Comma-separated trace categories to include: lynx, vitals, javascript, jsb, devtool',
      '*',
    )
    .option(
      '--exclude-categories <categories>',
      'Comma-separated trace categories to exclude: lynx, vitals, javascript, jsb, devtool',
      '*',
    )
    .option('--enable-memory-trace', 'Enable memory data collection', false)
    .option('--force-gc', 'Enable automatic Garbage Collection', true)
    .option('--no-force-gc', 'Disable automatic Garbage Collection')
    .option(
      '--enable-auto-heap-snapshot',
      'Enable automatic heap snapshots for "shared-group" VMs',
      false,
    )
    .option(
      '--shared-group-id <id>',
      'Only capture automatic heap snapshots for the specified "shared-group" VM',
      '',
    )
    .option(
      '--js-profile-interval <interval>',
      'JS profile interval; defaults to 100 when profiling is enabled, otherwise -1',
      parseJSProfileInterval,
      -1,
    )
    .option(
      '--js-profile-type <type>',
      'JS profile type: quickjs or v8',
      parseJSProfileType,
      '',
    )
    .action(async (options: TraceStartCommandOptions) => {
      const { connector, clientId } = await resolveClient(context, options);
      const includedCategories = parseCategories(options.includeCategories, [
        '*',
      ]);
      const excludedCategories = parseCategories(options.excludeCategories, [
        '*',
      ]);
      const jsProfileInterval =
        options.jsProfileType && options.jsProfileInterval <= 0
          ? 100
          : options.jsProfileInterval;
      logMonitor(MonitorCode.COMMAND_TRACE_START, {
        d1: options.jsProfileType,
        m1: jsProfileInterval,
        m2: options.systrace ? 1 : 0,
      });

      const result = await runTraceStart(
        connector,
        clientId,
        {
          enableSystrace: options.systrace,
          includedCategories,
          excludedCategories,
          enableMemoryTrace: options.enableMemoryTrace,
          forceGC: options.forceGc,
          enableAutoHeapSnapshot: options.enableAutoHeapSnapshot,
          sharedGroupId: options.sharedGroupId,
          jsProfileInterval,
          jsProfileType: options.jsProfileType,
        },
        cliPlaceholder(context),
      );
      if (result.started) {
        logMonitor(MonitorCode.COMMAND_TRACE_START_SUCCESS);
      } else {
        process.exitCode = 1;
      }
      console.log(JSON.stringify({ success: result.started, ...result }));
    });

  trace.command('end')
    .description('Stop trace collection and return its stream handle')
    .option(...CLIENT_OPTION)
    .option(
      '--timeout <seconds>',
      'Seconds to wait for Tracing.tracingComplete',
      parsePositiveSeconds,
      DEFAULT_TIMEOUT_SECONDS,
    )
    .action(async (options: TraceTimeoutCommandOptions) => {
      const { connector, clientId } = await resolveClient(context, options);
      logMonitor(MonitorCode.COMMAND_TRACE_END);
      const result = await runTraceEnd(
        connector,
        clientId,
        options.timeout * 1_000,
        cliPlaceholder(context),
      );
      logMonitor(MonitorCode.COMMAND_TRACE_END_SUCCESS, { d1: result.stream });
      console.log(JSON.stringify({
        success: true,
        message: `Tracing completed successfully. Download the stream with \`${
          cliPlaceholder(context)
        } trace read-data\`.`,
        ...result,
      }));
    });

  trace.command('read-data')
    .description('Download a trace stream to a .pftrace file')
    .requiredOption(
      '-s, --stream <stream>',
      'Stream handle returned by trace end',
    )
    .option(...CLIENT_OPTION)
    .option(
      '-o, --output <path>',
      'Output path (default: <tmpdir>/trace-<timestamp>.pftrace)',
    )
    .option(
      '--timeout <seconds>',
      'Total trace download timeout in seconds',
      parsePositiveSeconds,
      DEFAULT_TIMEOUT_SECONDS,
    )
    .action(
      async (options: TraceReadDataCommandOptions & { stream: string; }) => {
        const { connector, clientId } = await resolveClient(context, options);
        logMonitor(MonitorCode.COMMAND_TRACE_READ_DATA, { d1: options.stream });
        const result = await runTraceReadData(
          connector,
          clientId,
          options.stream,
          options.output,
          options.timeout * 1_000,
          cliPlaceholder(context),
        );
        logMonitor(MonitorCode.COMMAND_TRACE_READ_DATA_SUCCESS, {
          d1: result.filePath,
          m1: result.bytesWritten,
        });
        console.log(JSON.stringify({
          success: true,
          message: 'Trace data saved successfully.',
          ...result,
        }));
      },
    );

  registerTraceQueryCommands(trace);
}
