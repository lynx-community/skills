// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import {
  type CDPSession,
  type ClientSession,
  type Connector,
  createCorrelatedFilter,
  GLOBAL_SWITCH_KEYS,
  type GlobalKeys,
  isGetGlobalSwitchResponse,
  nextRequestId,
} from "../index.ts";

function combineSignalWithTimeout(signal?: AbortSignal, timeoutMs?: number): AbortSignal | undefined {
  const timeoutSignal = timeoutMs !== undefined ? AbortSignal.timeout(timeoutMs) : undefined;
  if (signal && timeoutSignal) return AbortSignal.any([signal, timeoutSignal]);
  return signal ?? timeoutSignal;
}

export interface CaptureHeapSnapshotOptions {
  thread?: "background" | "main" | undefined;
  output?: string | undefined;
  signal?: AbortSignal | undefined;
}

export async function captureHeapSnapshotToFile(
  connector: Connector,
  clientId: string,
  sessionId: number,
  options: CaptureHeapSnapshotOptions = {},
): Promise<string> {
  const thread = options.thread ?? "background";
  const isMainThread = thread === "main";
  const expectedSessionId = isMainThread ? "Main" : undefined;

  const signal = combineSignalWithTimeout(options.signal, 180_000)!;

  const fileName = options.output ?? path.join(tmpdir(), `heap-${thread}-${Date.now()}.heapsnapshot`);
  await fs.mkdir(path.dirname(fileName), { recursive: true });
  const temporaryFileName = path.join(path.dirname(fileName), `.${path.basename(fileName)}.${randomUUID()}.tmp`);
  const temporaryFile = await fs.open(temporaryFileName, "wx");

  try {
    await using session = await connector.openCDPSession(clientId, sessionId, {
      signal: combineSignalWithTimeout(signal, 10_000),
    });

    let didReceiveSnapshotResponse = false;
    let didWriteSnapshotChunk = false;
    let snapshotError: unknown;

    const events = session.events<{ chunk?: string }>("HeapProfiler.addHeapSnapshotChunk", {
      idleMs: 15_000,
      maxMs: 180_000,
      signal,
    });

    session.send("HeapProfiler.enable", {}, { isMainThread, signal });
    void session
      .call(
        "HeapProfiler.takeHeapSnapshot",
        { reportProgress: true, treatGlobalObjectsAsRoots: true, captureNumericValue: false },
        { isMainThread, signal },
      )
      .then(
        () => {
          didReceiveSnapshotResponse = true;
          events.close();
        },
        (error) => {
          if (!(error instanceof Error && error.message.includes("ended cleanly (EOF)"))) {
            snapshotError = error;
          }
          events.close();
        },
      );

    async function* snapshotChunks() {
      for await (const event of events) {
        if (snapshotError !== undefined) throw snapshotError;
        if (event.sessionId !== expectedSessionId || !event.params?.chunk) continue;
        didWriteSnapshotChunk = true;
        yield event.params.chunk;
      }
      if (snapshotError !== undefined) throw snapshotError;
    }

    await pipeline(snapshotChunks(), temporaryFile.createWriteStream({ encoding: "utf8" }), { signal });
    if (!didWriteSnapshotChunk || !didReceiveSnapshotResponse) {
      throw new Error("Failed to capture heap snapshot, no chunks received or timed out.");
    }

    await temporaryFile.close().catch(() => {});
    await fs.rename(temporaryFileName, fileName);
    return fileName;
  } finally {
    await temporaryFile.close().catch(() => {});
    await fs.unlink(temporaryFileName).catch(() => {});
  }
}

export interface ParsedScriptInfo {
  scriptId: string;
  url: string;
  [key: string]: unknown;
}

export interface CollectParsedScriptsOptions {
  idleMs?: number | undefined;
  maxMs?: number | undefined;
  signal?: AbortSignal | undefined;
}

export async function collectParsedScripts(
  connector: Connector,
  clientId: string,
  sessionId: number,
  options: CollectParsedScriptsOptions = {},
): Promise<ParsedScriptInfo[]> {
  await using session = await connector.openCDPSession(clientId, sessionId, { signal: options.signal });

  const scripts: ParsedScriptInfo[] = [];
  let receivedScripts = 0;
  let scriptsAtLastResponse = 0;
  let barrierPending = true;

  session.onAny((message) => {
    if (message.method === "Debugger.scriptParsed") receivedScripts++;
    else if (typeof message.id === "number") scriptsAtLastResponse = receivedScripts;
  });

  const stream = session.events<ParsedScriptInfo>("Debugger.scriptParsed", {
    idleMs: options.idleMs ?? 2_000,
    maxMs: options.maxMs ?? 15_000,
    signal: options.signal,
    onIdle: () => barrierPending,
  });

  session.send("Debugger.disable");
  session.send("Debugger.enable");
  void session.call("Debugger.enable", undefined, { signal: options.signal }).then(
    () => {
      barrierPending = false;
      if (scriptsAtLastResponse > 0) stream.close();
    },
    () => {
      barrierPending = false;
    },
  );

  for await (const { params } of stream) {
    if (params) scripts.push(params);
  }
  return scripts;
}

export interface ConsoleCallFrame {
  url: string;
  lineNumber: number;
  columnNumber: number;
}

export interface ConsoleStackTrace {
  callFrames: ConsoleCallFrame[];
}

export interface ConsoleArg {
  type?: string;
  value?: unknown;
  className?: string;
  description?: string;
  objectId?: string;
  subtype?: string;
}

export interface ConsoleMessage {
  type: string;
  args: ConsoleArg[];
  timestamp?: number;
  stackTrace?: ConsoleStackTrace;
  url?: string;
  consoleTag?: string;
}

export function formatConsoleTimestamp(timestamp?: number): string {
  if (typeof timestamp !== "number") return "";
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? "" : `[${date.toISOString().slice(-13)}] `;
}

export function formatConsoleMessage({ type, args, timestamp, stackTrace, consoleTag }: ConsoleMessage): string {
  const body = args
    .map(arg =>
      arg.objectId ? `<${arg.description || arg.className || "Object"} (objectId:${arg.objectId})>` : String(arg.value)
    )
    .join(" ");
  const trace = stackTrace
    ? `\n${
      stackTrace.callFrames.map(({ url, lineNumber, columnNumber }) => `    at ${url}:${lineNumber}:${columnNumber}`)
        .join("\n")
    }`
    : "";
  return `${formatConsoleTimestamp(timestamp)}[${type}/${
    consoleTag === "Lepus" ? "main-thread" : "background"
  }] ${body}${trace}`;
}

export interface ConsoleCaptureSetupOptions {
  threads?: ReadonlyArray<"background" | "main"> | undefined;
  sendResourceTree?: boolean | undefined;
  trackPageEnable?: boolean | undefined;
  signal?: AbortSignal | undefined;
}

export function startConsoleCaptureSetup(
  session: CDPSession,
  options: ConsoleCaptureSetupOptions = {},
): () => boolean {
  const threads = options.threads ?? ["background", "main"];
  let pendingCount = 0;
  const track = (promise: Promise<unknown>) => {
    pendingCount++;
    void promise.finally(() => {
      pendingCount--;
    }).catch(() => {});
  };

  if (options.trackPageEnable) track(session.call("Page.enable", undefined, { signal: options.signal }));
  else session.send("Page.enable", undefined, { signal: options.signal });
  if (options.sendResourceTree) session.send("Page.getResourceTree", undefined, { signal: options.signal });
  for (const t of threads) {
    const isMainThread = t === "main";
    session.send("Runtime.disable", undefined, { isMainThread, signal: options.signal });
    track(session.call("Runtime.enable", undefined, { isMainThread, signal: options.signal }));
  }
  return () => pendingCount > 0;
}

export interface CollectConsoleMessagesOptions extends ConsoleCaptureSetupOptions {
  offset?: number | undefined;
  limit?: number | undefined;
  includeStackTraces?: boolean | undefined;
  preserveStackTraces?: boolean | undefined;
  levels?: ReadonlyArray<string> | undefined;
  idleMs?: number | undefined;
  maxMs?: number | undefined;
}

export const DEFAULT_CONSOLE_LEVELS = ["info", "log", "warning", "error"] as const;

export function filterConsoleMessage(
  message: ConsoleMessage | undefined,
  allowedLevels: ReadonlyArray<string>,
  preserveStackTraces: boolean,
): message is ConsoleMessage {
  if (!message || !allowedLevels.includes(message.type)) return false;
  if (!preserveStackTraces && message.type !== "error") delete message.stackTrace;
  return true;
}

export async function collectConsoleMessages(
  connector: Connector,
  clientId: string,
  sessionId: number,
  options: CollectConsoleMessagesOptions = {},
): Promise<ConsoleMessage[]> {
  const offset = options.offset ?? 0;
  const allowedLevels = options.levels ?? DEFAULT_CONSOLE_LEVELS;
  const preserveStackTraces = Boolean(options.preserveStackTraces || options.includeStackTraces);

  await using session = await connector.openCDPSession(clientId, sessionId, { signal: options.signal });
  let isSetupPending = () => false;
  const events = session.events<ConsoleMessage>("Runtime.consoleAPICalled", {
    idleMs: options.idleMs ?? 500,
    maxMs: options.maxMs ?? 5_000,
    signal: options.signal,
    onIdle: () => isSetupPending(),
  });
  isSetupPending = startConsoleCaptureSetup(session, options);

  const messages: ConsoleMessage[] = [];
  let skipped = 0;
  for await (const { params } of events) {
    if (!filterConsoleMessage(params, allowedLevels, preserveStackTraces)) continue;
    if (skipped < offset) {
      skipped++;
      continue;
    }
    messages.push(params);
    if (options.limit && messages.length >= options.limit) break;
  }
  return messages;
}

export interface GlobalSwitchEntry {
  key: GlobalKeys;
  value?: boolean;
  error?: string;
}

export interface ListGlobalSwitchesOptions {
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
  failFast?: boolean | undefined;
}

function parseGlobalSwitchMessage(message: unknown): boolean {
  if (typeof message === "object" && message !== null) {
    const value = (message as { global_value?: unknown }).global_value;
    return value === "true" || value === true;
  }
  return message === "true" || message === true;
}

export async function listGlobalSwitches(
  connector: Connector,
  clientId: string,
  options: ListGlobalSwitchesOptions = {},
): Promise<GlobalSwitchEntry[]> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const switches: GlobalSwitchEntry[] = [];
  let session: ClientSession | undefined;

  try {
    for (const key of GLOBAL_SWITCH_KEYS) {
      options.signal?.throwIfAborted();
      try {
        const connectSignal = combineSignalWithTimeout(options.signal, timeoutMs);
        session ??= await connector.openClientSession(clientId, { signal: connectSignal });
        const activeSession = session;
        const id = nextRequestId();
        const responsePromise = activeSession.waitForMessage(
          createCorrelatedFilter(isGetGlobalSwitchResponse, id),
          {
            description: "Customized GetGlobalSwitch",
            signal: options.signal,
            timeoutMs,
          },
        );
        void responsePromise.catch(() => {});
        const writesSettled = activeSession.writesSettled;
        void writesSettled.catch(() => {});
        activeSession.sendCustomized("GetGlobalSwitch", { global_key: key }, -1, id);
        const [{ data: { data: { message } } }] = await Promise.all([responsePromise, writesSettled]);
        switches.push({ key, value: parseGlobalSwitchMessage(message) });
      } catch (error) {
        if (session) {
          await session.close().catch(() => {});
          session = undefined;
        }
        options.signal?.throwIfAborted();
        if (options.failFast) throw error;
        switches.push({
          key,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return switches;
  } finally {
    await session?.close().catch(() => {});
  }
}
