// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { CDPSession, Connector } from '@lynx-js/devtool-connector';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import {
  buildBinChunkAppendSnippet,
  buildBinChunkDiscardSnippet,
  buildHsrLegacySoftResetSnippet,
  buildHsrManagedRulesQuerySnippet,
  buildHsrNamespaceInterceptorsSnippet,
  buildHsrScriptsListSnippet,
  buildHsrScriptSourceSnippet,
  buildHsrStatusSnippet,
  buildJsbListClearSnippet,
  buildJsbListInitSnippet,
  buildJsbListPollSnippet,
  buildJsbMockClearSnippet,
  buildJsbMockListSnippet,
  buildJsbMockSnippet,
  buildJsbRewriteClearSnippet,
  buildJsbRewriteListSnippet,
  buildJsbRewriteSnippet,
  buildJsbTriggerEventSnippet,
  buildListSessionsSnippet,
  buildMetaDataTracesQuerySnippet,
  buildMetaDataUpdateSnippet,
  buildOpenBundleSnippet,
  buildOpenUrlSnippet,
  buildPreviewDataMockClearSnippet,
  buildPreviewDataMockListSnippet,
  buildPreviewDataMockSetSnippet,
  buildResolveSessionViewSnippet,
  buildResourceListClearSnippet,
  buildResourceListInitSnippet,
  buildResourceListPollSnippet,
  buildResourceMockClearSnippet,
  buildResourceMockListSnippet,
  buildResourceMockSnippet,
  buildViewConfigClearSnippet,
  buildViewConfigListSnippet,
  buildViewConfigSetSnippet,
  buildViewLifecycleSnippet,
  buildViewportClearSnippet,
  buildViewportListSnippet,
  buildViewportUpdateSnippet,
  buildViewReloadSnippet,
} from './snippets.ts';
import {
  DEFAULT_HSR_NAMESPACE,
  type HsrDebugScriptOp,
  type HsrDebugScriptStatus,
  type HsrEvaluateParams,
  type HsrEvaluateResponse,
  type HsrLoadScriptParams,
  type HsrNamespace,
  type HsrRuleThreadTarget,
  type HsrThread,
  MANAGED_HSR_NAMESPACE,
  type ManagedHsrRuleItem,
  type ManagedHsrStatusReport,
  type ManagedHsrThreadStatus,
  type ManagedJsbMockRuleSummary,
  type ManagedJsbPublicLog,
  type ManagedJsbRewriteRuleSummary,
  type ManagedPreviewDataKind,
  type ManagedPreviewMockListItem,
  type ManagedPreviewMockMode,
  type ManagedResourceLogRecord,
  type ManagedResourceMockSummary,
  type ManagedResourceType,
  type ManagedSessionRecord,
  type ManagedViewConfigState,
  type ManagedViewError,
  type ManagedViewLifecycleEntry,
  type ManagedViewLifecycleSnapshot,
  type ManagedViewportLockSummary,
  type ManagedViewportMode,
  MAX_HSR_SOURCE_BYTES,
  type RawHsrInterceptorItem,
} from './types.ts';

const BINARY_CHUNK_BYTES = 128 * 1024;
const WATCH_POLL_INTERVAL_MS = 100;
const ONESHOT_CALLBACK_SETTLE_BUDGET_MS = 750;

interface RawHsrViewRecord {
  viewId: string;
  available: boolean;
  url: string;
  debugRouterSessionId: number | null;
  createdAt: number;
  destroyedAt: number | null;
  lifecycleCount: number;
  lastError: ManagedViewError | null;
  lifecycle?: ManagedViewLifecycleEntry[];
}

interface RawHsrTraceEntry {
  traceId: number;
  timestamp: number;
  durationMs: number;
  event: string;
  viewId: string;
  viewURL: string;
  invocationId: string | null;
  module: string | null;
  method: string | null;
  inputPreview: unknown;
  finalOutcome:
    | 'original'
    | 'patched'
    | 'proceeded'
    | 'mocked'
    | 'fallback_on_error'
    | 'cancelled';
  finalOutputPreview?: unknown;
  error: string | null;
}

interface RawHsrTraceBatch {
  tracing?: boolean;
  total: number;
  dropped: number;
  cursor: number;
  hasMore: boolean;
  missed: boolean;
  items: RawHsrTraceEntry[];
}

export function assertHsrSourceSize(
  source: string,
  label = 'HSR source',
): void {
  const bytes = Buffer.byteLength(source, 'utf8');
  if (bytes > MAX_HSR_SOURCE_BYTES) {
    throw new Error(
      `${label} exceeds the 16 MiB HSR source limit (${String(bytes)} bytes).`,
    );
  }
}

export function assertHsrBinaryPayload(
  bytes: Uint8Array,
  label = 'HSR binary payload',
): void {
  if (bytes.byteLength === 0) {
    throw new Error(`Expected a non-empty binary file for ${label}.`);
  }
  if (bytes.byteLength > MAX_HSR_SOURCE_BYTES) {
    throw new Error(
      `${label} exceeds the 16 MiB HSR binary limit (${
        String(bytes.byteLength)
      } bytes).`,
    );
  }
}

export async function readJsonValueOrAtFile(
  raw: string,
  flag: string,
): Promise<unknown> {
  const trimmed = raw.trim();
  const content = trimmed.startsWith('@')
    ? await fs.readFile(trimmed.slice(1), 'utf8')
    : raw;
  try {
    return JSON.parse(content);
  } catch (error) {
    throw new Error(`Invalid JSON passed to ${flag}.`, { cause: error });
  }
}

export async function readJsonObjectOrAtFile(
  raw: string,
  flag: string,
): Promise<Record<string, unknown>> {
  const parsed = await readJsonValueOrAtFile(raw, flag);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Expected a non-null JSON object for ${flag}.`);
  }
  return parsed as Record<string, unknown>;
}

export function enrichHsrCdpError(error: unknown): Error {
  const rawMessage = error instanceof Error ? error.message : String(error);
  if (rawMessage.includes('HSR_DEBUG_LIBRARY_REQUIRED')) {
    return new Error(
      `${rawMessage}. Ensure the debug HSR native library (liblynx_debug.so / liblynx_hsr.so) is packaged and DevTool debugging is enabled.`,
      { cause: error },
    );
  }
  if (rawMessage.includes('HSR_DEBUG_DISABLED')) {
    return new Error(
      `${rawMessage}: Host Script debugging is disabled on the target app. Enable DevTool debugging first (e.g. \`agent-lynx global-switch set enable_devtool true\`).`,
      { cause: error },
    );
  }
  if (rawMessage.includes('ASYNC_RESULT_UNSUPPORTED')) {
    return new Error(
      `${rawMessage}: HSR.evaluate requires a synchronous JSON-serializable return value (Promises are not awaited). Store asynchronous results on globalThis and read them via a subsequent \`agent-lynx hsr eval\`.`,
      { cause: error },
    );
  }
  if (rawMessage.includes('HSR runtime is not connected')) {
    return new Error(
      `${rawMessage}. Verify the target app includes Host Script Runtime support.`,
      { cause: error },
    );
  }
  return error instanceof Error ? error : new Error(rawMessage);
}

export function extractTemplateTargetUrl(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (!/^https?:|^file:/iu.test(parsed.protocol)) {
      const inner = parsed.searchParams.get('url')
        ?? parsed.searchParams.get('surl');
      if (inner && inner.trim().length > 0) return inner.trim();
    }
  } catch {
    // Keep raw string when input is not an absolute URL.
  }
  return trimmed;
}

export function normalizeManagedTemplateUrl(rawInput: string): string {
  return extractTemplateTargetUrl(rawInput).split('#')[0]!.trim();
}

export function resolveHsrThread(threadOption?: string): HsrThread {
  const normalized = (threadOption ?? 'bts').trim().toLowerCase();
  if (normalized === 'bts' || normalized === 'background') return 'bts';
  if (normalized === 'mts' || normalized === 'main') return 'mts';
  if (normalized === 'ui') return 'ui';
  throw new Error(
    `Invalid HSR thread: ${
      String(threadOption)
    }. Expected 'bts', 'mts', or 'ui'.`,
  );
}

export function resolveHsrNamespace(
  namespaceOption?: string,
): HsrNamespace | undefined {
  if (namespaceOption === undefined) return undefined;
  const trimmed = namespaceOption.trim();
  if (
    trimmed === DEFAULT_HSR_NAMESPACE || trimmed === MANAGED_HSR_NAMESPACE
  ) {
    return trimmed;
  }
  throw new Error(
    `Invalid HSR namespace: ${
      JSON.stringify(namespaceOption)
    }. Expected 'default' or 'agent-lynx'.`,
  );
}

export function encodeAndroidMeasureSpec(
  size: number,
  mode: ManagedViewportMode = 'exact',
): number {
  if (!Number.isInteger(size) || size < 0 || size > 0x3fffffff) {
    throw new Error(
      `Invalid viewport dimension: ${
        String(size)
      }. Expected integer 0..1073741823.`,
    );
  }
  const modeBits = mode === 'exact'
    ? (1 << 30)
    : mode === 'at-most'
    ? (2 << 30)
    : 0;
  return (modeBits | (size & 0x3fffffff)) | 0;
}

function isInvalidCdpParamError(error: unknown, field?: string): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: unknown; } | null)?.code
    ?? (error as { cause?: { error?: { code?: unknown; }; }; } | null)?.cause
      ?.error?.code;
  const isInvalidParams = code === -32602
    || /invalid\s*params|unknown\s*param|-32602/iu.test(msg);
  if (!isInvalidParams) return false;
  return field === undefined ? true : new RegExp(field, 'iu').test(msg);
}

async function runHsrEval<Result>(
  send: (params: HsrEvaluateParams) => Promise<HsrEvaluateResponse<Result>>,
  thread: HsrThread,
  expression: string,
  options: { namespace?: string | null; debug?: boolean; } = {},
): Promise<{ value: Result; namespaceAccepted: boolean; }> {
  assertHsrSourceSize(expression);
  const requestedNs = options.namespace === undefined
    ? MANAGED_HSR_NAMESPACE
    : options.namespace;
  let curNs: string | undefined = requestedNs === null
    ? undefined
    : requestedNs;
  let curDebug: boolean | undefined = options.debug === true ? true : undefined;
  let namespaceAccepted = curNs !== undefined;

  try {
    let response: HsrEvaluateResponse<Result> | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        response = await send({
          thread,
          expression,
          ...(curNs === undefined ? {} : { namespace: curNs }),
          ...(curDebug === undefined ? {} : { debug: curDebug }),
        });
        break;
      } catch (innerError) {
        if (
          curNs !== undefined && isInvalidCdpParamError(innerError, 'namespace')
        ) {
          curNs = undefined;
          namespaceAccepted = false;
          continue;
        }
        if (
          curDebug !== undefined && isInvalidCdpParamError(innerError, 'debug')
        ) {
          curDebug = undefined;
          continue;
        }
        if (
          (curNs !== undefined || curDebug !== undefined)
          && isInvalidCdpParamError(innerError)
        ) {
          if (curNs !== undefined) {
            curNs = undefined;
            namespaceAccepted = false;
            continue;
          }
          curDebug = undefined;
          continue;
        }
        throw innerError;
      }
    }
    return {
      value: (response?.valueType === 'json'
        ? response.value
        : undefined) as Result,
      namespaceAccepted,
    };
  } catch (error) {
    throw enrichHsrCdpError(error);
  }
}

async function evalManaged<Result>(
  connector: Connector,
  clientId: string,
  thread: HsrThread,
  expression: string,
  options: { namespace?: string | null; debug?: boolean; } = {},
): Promise<Result> {
  const { value } = await runHsrEval<Result>(
    params => connector.sendCDPMessage(clientId, -1, 'HSR.evaluate', params),
    thread,
    expression,
    options,
  );
  return value;
}

async function evalManagedOnSession<Result>(
  session: CDPSession,
  thread: HsrThread,
  expression: string,
  options: {
    namespace?: string | null;
    debug?: boolean;
    signal?: AbortSignal;
  } = {},
): Promise<Result> {
  const callOpts = options.signal ? { signal: options.signal } : {};
  const { value } = await runHsrEval<Result>(
    params => session.call('HSR.evaluate', params, callOpts),
    thread,
    expression,
    options,
  );
  return value;
}

function isTransientTransportEof(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return /ended cleanly \(EOF\)|socket hang up|connection closed/iu.test(msg);
}

async function stageBinaryBuffer(
  connector: Connector,
  clientId: string,
  thread: HsrThread,
  bytes: Buffer,
): Promise<string> {
  const token = `bin_${randomUUID().replace(/-/gu, '').slice(0, 8)}`;
  const latin1 = bytes.toString('latin1');
  const signal = AbortSignal.timeout(60_000);
  await using session = await connector.openCDPSession(clientId, -1, {
    signal,
  });
  try {
    if (latin1.length === 0) {
      await evalManagedOnSession(
        session,
        thread,
        buildBinChunkAppendSnippet(token, ''),
        { debug: true, signal },
      );
      return token;
    }
    for (let offset = 0; offset < latin1.length; offset += BINARY_CHUNK_BYTES) {
      await evalManagedOnSession(
        session,
        thread,
        buildBinChunkAppendSnippet(
          token,
          latin1.slice(offset, offset + BINARY_CHUNK_BYTES),
        ),
        { debug: true, signal },
      );
    }
    return token;
  } catch (error) {
    await evalManagedOnSession(
      session,
      thread,
      buildBinChunkDiscardSnippet(token),
      { debug: true, signal },
    ).catch(() => {});
    throw error;
  }
}

export async function evaluateHsrControl(
  connector: Connector,
  clientId: string,
  expression: string,
  threadOption?: string,
  namespaceOption?: string,
): Promise<HsrEvaluateResponse> {
  const thread = resolveHsrThread(threadOption);
  const namespace = resolveHsrNamespace(namespaceOption);
  assertHsrSourceSize(expression, 'HSR evaluate expression');
  try {
    return await connector.sendCDPMessage(
      clientId,
      -1,
      'HSR.evaluate',
      namespace === undefined
        ? { thread, expression }
        : { thread, expression, namespace },
    );
  } catch (error) {
    throw enrichHsrCdpError(error);
  }
}

export async function loadHsrControlScript(
  connector: Connector,
  clientId: string,
  source: HsrLoadScriptParams['source'],
  threadOption?: string,
  namespaceOption?: string,
): Promise<Record<string, unknown>> {
  const thread = resolveHsrThread(threadOption);
  const namespace = resolveHsrNamespace(namespaceOption);
  if (source.type === 'inline') {
    assertHsrSourceSize(source.script, 'HSR inline script');
  } else if (!source.url.trim()) {
    throw new Error('Expected a non-empty URL for HSR.loadScript.');
  }
  try {
    await connector.sendCDPMessage<Record<string, never>, HsrLoadScriptParams>(
      clientId,
      -1,
      'HSR.loadScript',
      namespace === undefined
        ? { thread, source }
        : { thread, namespace, source },
      false,
      AbortSignal.timeout(35_000),
    );
  } catch (error) {
    throw enrichHsrCdpError(error);
  }
  return {
    status: source.type === 'inline' && source.script === ''
      ? 'unloaded'
      : 'loaded',
    thread,
    ...(namespace === undefined ? {} : { namespace }),
    sourceType: source.type,
    ...(source.type === 'url'
      ? { url: source.url }
      : { byteLength: Buffer.byteLength(source.script, 'utf8') }),
  };
}

export async function getManagedHsrStatus(
  connector: Connector,
  clientId: string,
): Promise<ManagedHsrStatusReport> {
  const threads: HsrThread[] = ['bts', 'ui', 'mts'];
  let views: { live: number; destroyed: number; } | null = null;
  const snippet = buildHsrStatusSnippet();
  const entries: Array<[HsrThread, ManagedHsrThreadStatus]> = [];
  const signal = AbortSignal.timeout(35_000);

  let session: CDPSession | undefined;
  try {
    session = await connector.openCDPSession(clientId, -1, { signal });
  } catch (openError) {
    const errMsg = openError instanceof Error
      ? openError.message
      : String(openError);
    for (const thread of threads) {
      entries.push([
        thread,
        {
          thread,
          ready: false,
          namespaceIsolationSupported: false,
          error: errMsg,
        },
      ]);
    }
    return {
      threads: Object.fromEntries(entries) as Record<
        HsrThread,
        ManagedHsrThreadStatus
      >,
      views: null,
    };
  }

  try {
    for (const thread of threads) {
      try {
        const { value, namespaceAccepted } = await runHsrEval<{
          domain: string;
          activeToolId: number;
          activeInterceptorCount: number;
          scriptCount: number;
          scriptsDropped: number;
          latestScript: unknown;
          tracing: boolean;
          traceCount: number;
          tracesDropped: number;
          errorTraceCount: number;
          lastErrorTrace: unknown;
          views: { live: number; destroyed: number; } | null;
        }>(
          params => session.call('HSR.evaluate', params, { signal }),
          thread,
          snippet,
          { namespace: MANAGED_HSR_NAMESPACE, debug: true },
        );
        if (thread === 'ui' && value?.views) {
          views = value.views;
        }
        entries.push([
          thread,
          {
            thread,
            ready: true,
            domain: value.domain,
            namespaceIsolationSupported: namespaceAccepted,
            activeToolId: value.activeToolId,
            activeInterceptorCount: value.activeInterceptorCount,
            scriptCount: value.scriptCount,
            scriptsDropped: value.scriptsDropped,
            ...(value.latestScript !== null
              ? { latestScript: value.latestScript }
              : {}),
            tracing: value.tracing,
            traceCount: value.traceCount,
            tracesDropped: value.tracesDropped,
            errorTraceCount: value.errorTraceCount,
            ...(value.lastErrorTrace !== null
              ? { lastErrorTrace: value.lastErrorTrace }
              : {}),
          },
        ]);
      } catch (error) {
        entries.push([
          thread,
          {
            thread,
            ready: false,
            namespaceIsolationSupported: false,
            error: error instanceof Error ? error.message : String(error),
          },
        ]);
      }
    }
  } finally {
    try {
      await session[Symbol.asyncDispose]();
    } catch { /* ignore */ }
  }

  return {
    threads: Object.fromEntries(entries) as Record<
      HsrThread,
      ManagedHsrThreadStatus
    >,
    views,
  };
}

export async function inspectHsrScripts(
  connector: Connector,
  clientId: string,
  options: {
    thread?: string;
    op?: HsrDebugScriptOp;
    status?: HsrDebugScriptStatus;
    namespace?: string;
    limit?: number;
    sourceEntryId?: number;
  },
): Promise<unknown> {
  const thread = resolveHsrThread(options.thread);
  const namespace = resolveHsrNamespace(options.namespace);
  if (options.sourceEntryId !== undefined) {
    return await evalManaged(
      connector,
      clientId,
      thread,
      buildHsrScriptSourceSnippet(options.sourceEntryId),
      { namespace: MANAGED_HSR_NAMESPACE, debug: true },
    );
  }
  return await evalManaged(
    connector,
    clientId,
    thread,
    buildHsrScriptsListSnippet({
      ...(options.op === undefined ? {} : { op: options.op }),
      ...(options.status === undefined ? {} : { status: options.status }),
      ...(namespace === undefined ? {} : { namespace }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }),
    { namespace: MANAGED_HSR_NAMESPACE, debug: true },
  );
}

export async function listManagedHsrRules(
  connector: Connector,
  clientId: string,
  target: HsrRuleThreadTarget = 'all',
  namespaceOption?: string,
): Promise<(ManagedHsrRuleItem | RawHsrInterceptorItem)[]> {
  const threads: ('ui' | 'bts')[] = target === 'all' ? ['ui', 'bts'] : [target];
  const ns = resolveHsrNamespace(namespaceOption) ?? MANAGED_HSR_NAMESPACE;

  const signal = AbortSignal.timeout(35_000);
  await using session = await connector.openCDPSession(clientId, -1, {
    signal,
  });

  if (ns !== MANAGED_HSR_NAMESPACE) {
    const rawItems: RawHsrInterceptorItem[] = [];
    for (const thread of threads) {
      const res = await evalManagedOnSession<{
        items?: Array<{
          handlerId: number;
          event: string;
          priority: number;
          orderIndex: number;
          namespace?: string;
          toolId: number;
          sourceEntryId: number | null;
          name: string;
          registeredAt: number;
        }>;
      }>(session, thread, buildHsrNamespaceInterceptorsSnippet(), {
        namespace: ns,
        debug: true,
        signal,
      });
      for (const item of res?.items ?? []) {
        if (item.namespace !== undefined && item.namespace !== ns) continue;
        rawItems.push({
          handlerId: item.handlerId,
          thread,
          event: item.event,
          priority: item.priority,
          orderIndex: item.orderIndex,
          ...(item.namespace === undefined
            ? {}
            : { namespace: item.namespace }),
          toolId: item.toolId,
          sourceEntryId: item.sourceEntryId,
          name: item.name,
          registeredAt: item.registeredAt,
        });
      }
    }
    return rawItems;
  }

  const managedItems: ManagedHsrRuleItem[] = [];
  for (const thread of threads) {
    const snapshot = await evalManagedOnSession<{
      interceptors?: Array<{
        event: string;
        priority: number;
        namespace?: string;
        name: string;
      }>;
      rules?: Array<{
        id: string;
        fnName: string;
        kind: ManagedHsrRuleItem['kind'];
        target: string;
        hits: number;
        detail: Record<string, unknown>;
      }>;
    }>(session, thread, buildHsrManagedRulesQuerySnippet(), {
      namespace: MANAGED_HSR_NAMESPACE,
      debug: true,
      signal,
    });
    const interceptors = (snapshot?.interceptors ?? []).filter(
      item =>
        item.namespace === undefined
        || item.namespace === MANAGED_HSR_NAMESPACE,
    );
    for (const rule of snapshot?.rules ?? []) {
      const matched = interceptors.filter(
        item =>
          item.name === rule.fnName
          || item.name === `jsbRewriteRes_${rule.id}`
          || item.name === `jsbRewriteCb_${rule.id}`,
      );
      const events = [...new Set(matched.map(item => item.event))];
      const primary = matched.find(item => item.name === rule.fnName)
        ?? matched[0];
      managedItems.push({
        id: rule.id,
        thread,
        events,
        priority: primary?.priority ?? 0,
        name: rule.fnName,
        kind: rule.kind,
        target: rule.target,
        hits: rule.hits ?? 0,
        detail: rule.detail ?? {},
      });
    }
  }

  return managedItems.sort(
    (a, b) => a.priority - b.priority || a.id.localeCompare(b.id),
  );
}

export async function resetManagedHsr(
  connector: Connector,
  clientId: string,
  target: HsrRuleThreadTarget = 'all',
): Promise<Record<string, unknown>> {
  const threads: ('ui' | 'bts')[] = target === 'all' ? ['ui', 'bts'] : [target];
  let namespaceIsolationSupported = true;
  const signal = AbortSignal.timeout(35_000);
  await using session = await connector.openCDPSession(clientId, -1, {
    signal,
  });

  for (const thread of threads) {
    try {
      await session.call<Record<string, never>, HsrLoadScriptParams>(
        'HSR.loadScript',
        {
          thread,
          namespace: MANAGED_HSR_NAMESPACE,
          source: { type: 'inline', script: '' },
        },
        { signal },
      );
    } catch (error) {
      if (
        isInvalidCdpParamError(error, 'namespace')
        || isInvalidCdpParamError(error)
      ) {
        namespaceIsolationSupported = false;
        await evalManagedOnSession(
          session,
          thread,
          buildHsrLegacySoftResetSnippet(),
          { namespace: null, signal },
        );
        continue;
      }
      throw enrichHsrCdpError(error);
    }
  }
  return {
    status: 'reset',
    via: 'hsr',
    namespace: MANAGED_HSR_NAMESPACE,
    threads,
    ...(namespaceIsolationSupported
      ? {}
      : { namespaceIsolationSupported: false }),
  };
}

export async function listManagedSessions(
  connector: Connector,
  clientId: string,
  options: {
    includeDestroyed?: boolean;
    includeLifecycle?: boolean;
    limit?: number;
  } = {},
): Promise<ManagedSessionRecord[]> {
  const includeDestroyed = Boolean(options.includeDestroyed);
  const includeLifecycle = Boolean(options.includeLifecycle);
  const extended = includeDestroyed || includeLifecycle;
  const records = await evalManaged<RawHsrViewRecord[]>(
    connector,
    clientId,
    'ui',
    buildListSessionsSnippet({
      includeDestroyed,
      includeLifecycle,
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }),
    { debug: true },
  );
  return (records ?? []).map((rec): ManagedSessionRecord => ({
    session_id: rec.debugRouterSessionId ?? -1,
    type: 'lynx',
    url: rec.url ?? '',
    view_id: rec.viewId,
    ...(extended
      ? {
        available: rec.available,
        created_at: rec.createdAt,
        destroyed_at: rec.destroyedAt,
        lifecycle_count: rec.lifecycleCount,
        last_error: rec.lastError,
        ...(includeLifecycle && rec.lifecycle !== undefined
          ? { lifecycle: rec.lifecycle }
          : {}),
      }
      : {}),
  }));
}

export async function getManagedViewLifecycle(
  connector: Connector,
  clientId: string,
  options: {
    sessionId?: number;
    viewId?: string;
    includeDestroyed?: boolean;
    limit?: number;
  } = {},
): Promise<ManagedViewLifecycleSnapshot> {
  const rec = await evalManaged<RawHsrViewRecord | null>(
    connector,
    clientId,
    'ui',
    buildViewLifecycleSnippet(options),
    { debug: true },
  );
  if (!rec) {
    const label = options.viewId !== undefined
      ? `viewId ${options.viewId}`
      : options.sessionId !== undefined
      ? `session ${String(options.sessionId)}`
      : 'any active LynxView';
    throw new Error(
      `No LynxView found for ${label}. Run 'agent-lynx list-sessions --via-hsr --include-destroyed' to inspect available views.`,
    );
  }
  return {
    viewId: rec.viewId,
    session_id: rec.debugRouterSessionId ?? -1,
    available: rec.available,
    url: rec.url ?? '',
    createdAt: rec.createdAt,
    destroyedAt: rec.destroyedAt,
    lifecycleCount: rec.lifecycleCount,
    lastError: rec.lastError,
    lifecycle: rec.lifecycle ?? [],
  };
}

export async function setManagedViewConfig(
  connector: Connector,
  clientId: string,
  patch: ManagedViewConfigState,
): Promise<Record<string, unknown>> {
  const config = await evalManaged<ManagedViewConfigState>(
    connector,
    clientId,
    'ui',
    buildViewConfigSetSnippet(patch as Record<string, unknown>),
  );
  return {
    status: 'configured',
    via: 'hsr',
    config,
  };
}

export async function getManagedViewConfig(
  connector: Connector,
  clientId: string,
): Promise<{
  active: boolean;
  hits: number;
  config: ManagedViewConfigState | null;
}> {
  return await evalManaged(
    connector,
    clientId,
    'ui',
    buildViewConfigListSnippet(),
    { debug: true },
  );
}

export async function clearManagedViewConfig(
  connector: Connector,
  clientId: string,
): Promise<Record<string, unknown>> {
  return await evalManaged(
    connector,
    clientId,
    'ui',
    buildViewConfigClearSnippet(),
  );
}

export async function updateManagedViewport(
  connector: Connector,
  clientId: string,
  options: {
    sessionId?: number;
    width: number;
    height: number;
    widthMode: ManagedViewportMode;
    heightMode: ManagedViewportMode;
    needLayout: boolean;
    lock?: boolean;
  },
): Promise<Record<string, unknown>> {
  const widthSpec = encodeAndroidMeasureSpec(options.width, options.widthMode);
  const heightSpec = encodeAndroidMeasureSpec(
    options.height,
    options.heightMode,
  );
  const res = await evalManaged<{
    accepted: boolean;
    viewId?: string;
    sessionId?: number | null;
  }>(
    connector,
    clientId,
    'ui',
    buildViewportUpdateSnippet({
      ...(options.sessionId === undefined
        ? {}
        : { sessionId: options.sessionId }),
      width: options.width,
      height: options.height,
      widthSpec,
      heightSpec,
      widthMode: options.widthMode,
      heightMode: options.heightMode,
      needLayout: options.needLayout,
      lock: Boolean(options.lock),
    }),
  );
  if (!res?.accepted || !res.viewId) {
    throw new Error(
      options.sessionId !== undefined
        ? `No live LynxView found for session ${String(options.sessionId)}.`
        : 'No live LynxView is available to update viewport.',
    );
  }
  return {
    status: 'updated',
    via: 'hsr',
    viewId: res.viewId,
    ...(res.sessionId !== null && res.sessionId !== undefined
      ? { session_id: res.sessionId }
      : {}),
    width: options.width,
    height: options.height,
    widthMode: options.widthMode,
    heightMode: options.heightMode,
    needLayout: options.needLayout,
    locked: Boolean(options.lock),
  };
}

export async function listManagedViewportLocks(
  connector: Connector,
  clientId: string,
): Promise<ManagedViewportLockSummary[]> {
  const items = await evalManaged<ManagedViewportLockSummary[]>(
    connector,
    clientId,
    'ui',
    buildViewportListSnippet(),
    { debug: true },
  );
  return items ?? [];
}

export async function clearManagedViewportLocks(
  connector: Connector,
  clientId: string,
  sessionId?: number,
): Promise<Record<string, unknown>> {
  return await evalManaged(
    connector,
    clientId,
    'ui',
    buildViewportClearSnippet(sessionId),
  );
}

export async function reloadManagedView(
  connector: Connector,
  clientId: string,
  options: {
    sessionId?: number;
    data?: Record<string, unknown>;
    globalProps?: Record<string, unknown>;
  } = {},
): Promise<Record<string, unknown>> {
  const res = await evalManaged<{
    accepted: boolean;
    viewId?: string;
    sessionId?: number | null;
    url?: string;
  }>(
    connector,
    clientId,
    'ui',
    buildViewReloadSnippet(options),
  );
  if (!res?.accepted || !res.viewId) {
    throw new Error(
      options.sessionId !== undefined
        ? `No live LynxView found for session ${String(options.sessionId)}.`
        : 'No live LynxView is available to reload.',
    );
  }
  return {
    status: 'reloaded',
    via: 'hsr',
    viewId: res.viewId,
    ...(res.sessionId !== null && res.sessionId !== undefined
      ? { session_id: res.sessionId }
      : {}),
    url: res.url ?? '',
  };
}

export async function openManagedUrl(
  connector: Connector,
  clientId: string,
  url: string,
  sessionId?: number,
  options: {
    bundlePath?: string;
    initialData?: Record<string, unknown>;
    globalProps?: Record<string, unknown>;
  } = {},
): Promise<Record<string, unknown>> {
  const resolvedUrl = normalizeManagedTemplateUrl(url);
  if (options.bundlePath !== undefined) {
    const bytes = await fs.readFile(options.bundlePath);
    assertHsrBinaryPayload(bytes, '--bundle');
    const token = await stageBinaryBuffer(connector, clientId, 'ui', bytes);
    const res = await evalManaged<{
      accepted: boolean;
      viewId?: string;
      sessionId?: number | null;
    }>(
      connector,
      clientId,
      'ui',
      buildOpenBundleSnippet({
        token,
        url: resolvedUrl,
        ...(sessionId === undefined ? {} : { sessionId }),
        ...(options.initialData === undefined
          ? {}
          : { initialData: options.initialData }),
        ...(options.globalProps === undefined
          ? {}
          : { globalProps: options.globalProps }),
      }),
    );
    if (!res?.accepted || !res.viewId) {
      throw new Error(
        'No live LynxView is available to host `open --via-hsr`. Open an initial container first with `agent-lynx open <url>` (you can pre-install `view config`, `resource mock`, or `init-data mock --via-hsr` before calling `open`).',
      );
    }
    return {
      status: 'accepted',
      via: 'hsr',
      mode: 'loadTemplate',
      viewId: res.viewId,
      ...(res.sessionId !== null && res.sessionId !== undefined
        ? { session_id: res.sessionId }
        : {}),
      url: resolvedUrl,
      byteLength: bytes.byteLength,
    };
  }

  const res = await evalManaged<{
    accepted: boolean;
    viewId?: string;
    sessionId?: number | null;
  }>(
    connector,
    clientId,
    'ui',
    buildOpenUrlSnippet({
      url: resolvedUrl,
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(options.initialData === undefined
        ? {}
        : { initialData: options.initialData }),
      ...(options.globalProps === undefined
        ? {}
        : { globalProps: options.globalProps }),
    }),
  );
  if (!res?.accepted || !res.viewId) {
    throw new Error(
      'No live LynxView is available to host `open --via-hsr`. Open an initial container first with `agent-lynx open <url>` (you can pre-install `view config`, `resource mock`, or `init-data mock --via-hsr` before calling `open`).',
    );
  }
  return {
    status: 'accepted',
    via: 'hsr',
    mode: 'loadURL',
    viewId: res.viewId,
    ...(res.sessionId !== null && res.sessionId !== undefined
      ? { session_id: res.sessionId }
      : {}),
    url: resolvedUrl,
  };
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

function isFunctionPlaceholder(val: unknown): boolean {
  return val === '[function]' || val === '[Function]';
}

function sanitizePreviewValue(val: unknown): unknown {
  if (val === '[undefined]') return undefined;
  if (Array.isArray(val)) {
    return val.map((item) => {
      const cleaned = sanitizePreviewValue(item);
      return cleaned === undefined ? null : cleaned;
    });
  }
  if (isPlainRecord(val)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      if (v === '[undefined]') continue;
      const cleaned = sanitizePreviewValue(v);
      if (cleaned !== undefined) out[k] = cleaned;
    }
    return out;
  }
  return val;
}

function resolveEffectiveMetaRequest(
  trace: RawHsrTraceEntry,
): Record<string, unknown> {
  const rawInput = isPlainRecord(trace.inputPreview)
    ? (isPlainRecord(trace.inputPreview['request'])
      ? trace.inputPreview['request']
      : trace.inputPreview)
    : {};
  const merged: Record<string, unknown> = { ...rawInput };
  if (
    (trace.finalOutcome === 'patched' || trace.finalOutcome === 'proceeded')
    && isPlainRecord(trace.finalOutputPreview)
  ) {
    for (const [k, v] of Object.entries(trace.finalOutputPreview)) {
      if (v !== '[undefined]') merged[k] = v;
    }
  }
  return merged;
}

async function foldManagedMetaData(
  connector: Connector,
  clientId: string,
  sessionId: number,
): Promise<{
  initData: Record<string, unknown>;
  globalProps: Record<string, unknown>;
}> {
  const payload = await evalManaged<
    {
      viewId: string;
      traces: RawHsrTraceEntry[];
    } | null
  >(
    connector,
    clientId,
    'ui',
    buildMetaDataTracesQuerySnippet(sessionId),
    { debug: true },
  );
  if (!payload) {
    throw new Error(
      `No LynxView found for session ${
        String(sessionId)
      }. Run 'agent-lynx list-sessions --via-hsr --include-destroyed' to inspect available views.`,
    );
  }

  let initData: Record<string, unknown> = {};
  let globalProps: Record<string, unknown> = {};
  const sorted = [...(payload.traces ?? [])].sort(
    (a, b) => a.traceId - b.traceId,
  );

  for (const trace of sorted) {
    if (
      trace.event !== 'view.loadTemplate'
      && trace.event !== 'view.updateMetaData'
    ) {
      continue;
    }
    const req = resolveEffectiveMetaRequest(trace);
    if (trace.event === 'view.loadTemplate') {
      const cleanedInit = sanitizePreviewValue(req['initialData']);
      initData = isPlainRecord(cleanedInit) ? { ...cleanedInit } : {};
      if ('globalProps' in req && req['globalProps'] !== '[undefined]') {
        if (req['globalProps'] === null) {
          globalProps = {};
        } else {
          const cleanedGp = sanitizePreviewValue(req['globalProps']);
          if (isPlainRecord(cleanedGp)) {
            globalProps = { ...globalProps, ...cleanedGp };
          }
        }
      }
      continue;
    }
    if ('updateData' in req && req['updateData'] !== '[undefined]') {
      if (req['updateData'] === null) {
        initData = {};
      } else {
        const cleanedUpdate = sanitizePreviewValue(req['updateData']);
        if (isPlainRecord(cleanedUpdate)) {
          initData = { ...initData, ...cleanedUpdate };
        }
      }
    }
    if ('globalProps' in req && req['globalProps'] !== '[undefined]') {
      if (req['globalProps'] === null) {
        globalProps = {};
      } else {
        const cleanedGp = sanitizePreviewValue(req['globalProps']);
        if (isPlainRecord(cleanedGp)) {
          globalProps = { ...globalProps, ...cleanedGp };
        }
      }
    }
  }

  return { initData, globalProps };
}

export async function getManagedInitData(
  connector: Connector,
  clientId: string,
  sessionId: number,
): Promise<Record<string, unknown>> {
  const folded = await foldManagedMetaData(connector, clientId, sessionId);
  return folded.initData;
}

export async function getManagedGlobalProps(
  connector: Connector,
  clientId: string,
  sessionId: number,
): Promise<Record<string, unknown>> {
  const folded = await foldManagedMetaData(connector, clientId, sessionId);
  return folded.globalProps;
}

export async function setManagedPreviewDataMock(
  connector: Connector,
  clientId: string,
  kind: ManagedPreviewDataKind,
  data: Record<string, unknown> | null,
  url: string,
  modeOption?: ManagedPreviewMockMode,
): Promise<Record<string, unknown>> {
  const key = normalizeManagedTemplateUrl(url);
  const mode: ManagedPreviewMockMode = modeOption
    ?? (kind === 'init-data' ? 'replace' : 'merge');
  return await evalManaged<Record<string, unknown>>(
    connector,
    clientId,
    'ui',
    buildPreviewDataMockSetSnippet({ kind, key, mode, data }),
  );
}

export async function listManagedPreviewDataMocks(
  connector: Connector,
  clientId: string,
  kind: ManagedPreviewDataKind,
): Promise<ManagedPreviewMockListItem[]> {
  const items = await evalManaged<ManagedPreviewMockListItem[]>(
    connector,
    clientId,
    'ui',
    buildPreviewDataMockListSnippet(kind),
    { debug: true },
  );
  return items ?? [];
}

export async function clearManagedPreviewDataMocks(
  connector: Connector,
  clientId: string,
  url?: string,
  kind?: ManagedPreviewDataKind,
): Promise<Record<string, unknown>> {
  const key = url === undefined ? undefined : normalizeManagedTemplateUrl(url);
  return await evalManaged(
    connector,
    clientId,
    'ui',
    buildPreviewDataMockClearSnippet(key, kind),
  );
}

export async function updateManagedMetaData(
  connector: Connector,
  clientId: string,
  sessionId: number,
  kind: ManagedPreviewDataKind,
  data: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = await evalManaged<{
    accepted: boolean;
    viewId?: string;
  }>(
    connector,
    clientId,
    'ui',
    buildMetaDataUpdateSnippet(sessionId, kind, data),
  );
  if (!res?.accepted || !res.viewId) {
    throw new Error(
      `No live LynxView found for session ${String(sessionId)}.`,
    );
  }
  return {
    status: 'updated',
    via: 'hsr',
    kind,
    viewId: res.viewId,
    session_id: sessionId,
  };
}

export async function addManagedResourceMock(
  connector: Connector,
  clientId: string,
  options: {
    url: string;
    filePath?: string;
    redirectUrl?: string;
    resourceType: ManagedResourceType;
    once?: boolean;
  },
): Promise<Record<string, unknown>> {
  const key = normalizeManagedTemplateUrl(options.url);
  let token: string | undefined;
  if (options.filePath !== undefined) {
    const bytes = await fs.readFile(options.filePath);
    assertHsrBinaryPayload(bytes, '--file');
    token = await stageBinaryBuffer(connector, clientId, 'ui', bytes);
  }
  const created = await evalManaged<Record<string, unknown>>(
    connector,
    clientId,
    'ui',
    buildResourceMockSnippet({
      url: key,
      resourceType: options.resourceType,
      once: Boolean(options.once),
      ...(token === undefined ? {} : { token }),
      ...(options.redirectUrl === undefined
        ? {}
        : { redirectUrl: options.redirectUrl }),
    }),
  );
  return {
    status: 'mocked',
    via: 'hsr',
    ...created,
  };
}

export async function listManagedResourceMocks(
  connector: Connector,
  clientId: string,
): Promise<ManagedResourceMockSummary[]> {
  const items = await evalManaged<ManagedResourceMockSummary[]>(
    connector,
    clientId,
    'ui',
    buildResourceMockListSnippet(),
    { debug: true },
  );
  return items ?? [];
}

export async function clearManagedResourceMocks(
  connector: Connector,
  clientId: string,
  urlFilter?: string,
): Promise<Record<string, unknown>> {
  const key = urlFilter === undefined
    ? undefined
    : normalizeManagedTemplateUrl(urlFilter);
  return await evalManaged(
    connector,
    clientId,
    'ui',
    buildResourceMockClearSnippet(key),
  );
}

export async function clearManagedResourceLogs(
  connector: Connector,
  clientId: string,
): Promise<Record<string, unknown>> {
  return await evalManaged(
    connector,
    clientId,
    'ui',
    buildResourceListClearSnippet(),
    { debug: true },
  );
}

function traceToResourceLog(
  trace: RawHsrTraceEntry,
): ManagedResourceLogRecord | null {
  if (trace.event === 'view.loadTemplate') {
    const input = isPlainRecord(trace.inputPreview) ? trace.inputPreview : {};
    const req = isPlainRecord(input['request']) ? input['request'] : input;
    const origUrl = typeof req['url'] === 'string'
      ? req['url']
      : trace.viewURL ?? '';
    const out = isPlainRecord(trace.finalOutputPreview)
      ? trace.finalOutputPreview
      : undefined;
    let action: 'proceed' | 'redirect' | 'mock' = 'proceed';
    let resolvedUrl: string | undefined;
    let byteLength: number | undefined;

    if (
      (trace.finalOutcome === 'patched' || trace.finalOutcome === 'proceeded')
      && out
    ) {
      const outSource = isPlainRecord(out['source'])
        ? out['source']
        : undefined;
      if (outSource && outSource['kind'] === 'bytes') {
        action = 'mock';
        const bytesMeta = isPlainRecord(outSource['bytes'])
          ? outSource['bytes']
          : undefined;
        if (typeof bytesMeta?.['byteLength'] === 'number') {
          byteLength = bytesMeta['byteLength'];
        }
      } else if (typeof out['url'] === 'string' && out['url'] !== origUrl) {
        action = 'redirect';
        resolvedUrl = out['url'];
      }
    }
    if (byteLength === undefined) {
      const inSource = isPlainRecord(req['source']) ? req['source'] : undefined;
      if (typeof inSource?.['size'] === 'number') {
        byteLength = inSource['size'];
      } else if (
        isPlainRecord(inSource?.['bytes'])
        && typeof inSource['bytes']['byteLength'] === 'number'
      ) {
        byteLength = inSource['bytes']['byteLength'];
      }
    }
    return {
      traceId: trace.traceId,
      timestamp: trace.timestamp,
      viewId: trace.viewId,
      resourceType: 'template',
      url: origUrl,
      resolvedUrl: resolvedUrl ?? origUrl,
      action,
      byteLength: byteLength ?? null,
    };
  }

  if (trace.event === 'resource.fetch') {
    const input = isPlainRecord(trace.inputPreview) ? trace.inputPreview : {};
    const resTypeRaw = input['resourceType'];
    const resourceType: 'lazyBundle' | 'frame' | 'externalJs' =
      resTypeRaw === 'frame' || resTypeRaw === 'externalJs'
        ? resTypeRaw
        : 'lazyBundle';
    const req = isPlainRecord(input['request']) ? input['request'] : input;
    const origUrl = typeof req['url'] === 'string' ? req['url'] : '';
    const out = isPlainRecord(trace.finalOutputPreview)
      ? trace.finalOutputPreview
      : undefined;
    let action: 'proceed' | 'redirect' | 'mock' = 'proceed';
    let resolvedUrl: string | undefined;
    let byteLength: number | undefined;

    if (trace.finalOutcome === 'mocked') {
      action = 'mock';
      const bytesMeta = isPlainRecord(out?.['bytes'])
        ? out['bytes']
        : undefined;
      if (typeof bytesMeta?.['byteLength'] === 'number') {
        byteLength = bytesMeta['byteLength'];
      }
    } else if (
      (trace.finalOutcome === 'patched' || trace.finalOutcome === 'proceeded')
      && typeof out?.['url'] === 'string'
      && out['url'] !== origUrl
    ) {
      action = 'redirect';
      resolvedUrl = out['url'];
    }
    return {
      traceId: trace.traceId,
      timestamp: trace.timestamp,
      viewId: trace.viewId,
      resourceType,
      url: origUrl,
      resolvedUrl: resolvedUrl ?? origUrl,
      action,
      byteLength: byteLength ?? null,
    };
  }

  return null;
}

export async function streamManagedResourceLogs(
  connector: Connector,
  clientId: string,
  options: {
    sessionId?: number;
    resourceType?: Exclude<ManagedResourceType, 'any'>;
    watch?: boolean;
    limit?: number;
    signal: AbortSignal;
    onLog: (log: ManagedResourceLogRecord) => void;
  },
): Promise<number> {
  let viewId: string | null;
  let cursor = 0;
  let count = 0;
  let warnedMissed = false;
  let warnedTracingDisabled = false;

  const emitBatch = (
    batch: RawHsrTraceBatch | undefined,
    prevCursor: number,
  ): boolean => {
    if (!batch) return false;
    if (batch.tracing === false && !warnedTracingDisabled) {
      warnedTracingDisabled = true;
      console.error(
        `[agent-lynx] Warning: HSR trace recording is currently disabled (tracing: false). Re-enable it via 'agent-lynx hsr eval "hsrFramework.debug.setTracing(true)"'.`,
      );
    }
    if (batch.missed && !warnedMissed) {
      warnedMissed = true;
      console.error(
        `[agent-lynx] Warning: HSR trace ring buffer dropped older entries before cursor ${
          String(prevCursor)
        }; some intermediate resource logs may have been skipped.`,
      );
    }
    cursor = Math.max(cursor, batch.cursor ?? 0);
    for (const item of batch.items ?? []) {
      const mapped = traceToResourceLog(item);
      if (!mapped) continue;
      if (
        options.resourceType !== undefined
        && mapped.resourceType !== options.resourceType
      ) {
        continue;
      }
      count++;
      options.onLog(mapped);
      if (options.limit !== undefined && count >= options.limit) return true;
    }
    return false;
  };

  {
    await using session = await connector.openCDPSession(clientId, -1, {
      signal: options.signal,
    });
    const initial = await evalManagedOnSession<
      {
        viewId: string | null;
        batch: RawHsrTraceBatch;
      } | null
    >(
      session,
      'ui',
      buildResourceListInitSnippet(options.sessionId),
      { debug: true, signal: options.signal },
    );
    if (options.sessionId !== undefined && initial === null) {
      throw new Error(
        `No LynxView found for session ${
          String(options.sessionId)
        }. Run 'agent-lynx list-sessions --via-hsr --include-destroyed' to inspect available views.`,
      );
    }
    viewId = initial?.viewId ?? null;
    if (emitBatch(initial?.batch, 0)) return count;

    let hasMore = Boolean(initial?.batch.hasMore);
    while (hasMore && !options.signal.aborted) {
      const prevCursor = cursor;
      const nextBatch = await evalManagedOnSession<RawHsrTraceBatch>(
        session,
        'ui',
        buildResourceListPollSnippet(viewId, cursor),
        { debug: true, signal: options.signal },
      );
      hasMore = Boolean(nextBatch?.hasMore);
      if (emitBatch(nextBatch, prevCursor)) return count;
    }
  }

  if (!options.watch) return count;

  while (!options.signal.aborted) {
    await delay(WATCH_POLL_INTERVAL_MS, undefined, {
      signal: options.signal,
    });
    let hasMore = true;
    while (hasMore && !options.signal.aborted) {
      const prevCursor = cursor;
      try {
        const nextBatch = await evalManaged<RawHsrTraceBatch>(
          connector,
          clientId,
          'ui',
          buildResourceListPollSnippet(viewId, cursor),
          { debug: true },
        );
        hasMore = Boolean(nextBatch?.hasMore);
        if (emitBatch(nextBatch, prevCursor)) return count;
      } catch (pollErr) {
        if (options.signal.aborted || isTransientTransportEof(pollErr)) {
          break;
        }
        throw pollErr;
      }
    }
  }

  return count;
}

async function resolveViewIdForSessionOrThrow(
  connector: Connector,
  clientId: string,
  sessionId: number,
): Promise<string> {
  const view = await evalManaged<RawHsrViewRecord | null>(
    connector,
    clientId,
    'ui',
    buildResolveSessionViewSnippet(sessionId),
    { debug: true },
  );
  if (!view?.viewId) {
    throw new Error(
      `No LynxView found for session ${
        String(sessionId)
      }. Run 'agent-lynx list-sessions --via-hsr --include-destroyed' to inspect available views.`,
    );
  }
  return view.viewId;
}

export async function clearManagedJsbLogs(
  connector: Connector,
  clientId: string,
): Promise<Record<string, unknown>> {
  return await evalManaged(
    connector,
    clientId,
    'bts',
    buildJsbListClearSnippet(),
    { debug: true },
  );
}

interface JsbInFlightState {
  id: string;
  callId: string;
  module: string;
  methodName: string;
  hasCallback: boolean;
  mock: '' | 'hsr';
  startTime: number;
  endTime?: number;
  request?: Record<string, unknown>;
  response?: unknown;
  settled: boolean;
  emitted: boolean;
}

function decodeJsbCallTrace(trace: RawHsrTraceEntry): JsbInFlightState {
  const input = isPlainRecord(trace.inputPreview) ? trace.inputPreview : {};
  const effective = (trace.finalOutcome === 'patched'
      || trace.finalOutcome === 'proceeded')
      && isPlainRecord(trace.finalOutputPreview)
    ? { ...input, ...trace.finalOutputPreview }
    : input;

  const mod = typeof effective['module'] === 'string'
    ? effective['module']
    : (trace.module ?? 'bridge');
  const rawMethod = typeof effective['method'] === 'string'
    ? effective['method']
    : (trace.method ?? 'call');
  const rawArgs = Array.isArray(effective['args']) ? effective['args'] : [];
  const hasCallback = rawArgs.some(isFunctionPlaceholder);
  const nonCbArgs = rawArgs
    .filter(arg => !isFunctionPlaceholder(arg))
    .map(arg => sanitizePreviewValue(arg));

  let methodName = `${mod}.${rawMethod}`;
  let request: Record<string, unknown> = {};

  if (
    mod === 'bridge'
    && (rawMethod === 'call' || rawMethod === 'callSync')
    && typeof nonCbArgs[0] === 'string'
  ) {
    methodName = nonCbArgs[0];
    const second = nonCbArgs[1];
    if (isPlainRecord(second)) {
      request = isPlainRecord(second['data']) ? second['data'] : second;
    } else if (second !== undefined) {
      request = { params: second };
    }
  } else if (mod === 'bridge') {
    methodName = rawMethod;
    if (isPlainRecord(nonCbArgs[0])) request = nonCbArgs[0];
  } else if (isPlainRecord(nonCbArgs[0]) && nonCbArgs.length === 1) {
    request = nonCbArgs[0];
  } else if (nonCbArgs.length > 0) {
    request = { args: nonCbArgs };
  }

  let response: unknown;
  if (
    trace.finalOutcome === 'mocked'
    && isPlainRecord(trace.finalOutputPreview)
  ) {
    if (
      'returnValue' in trace.finalOutputPreview
      && trace.finalOutputPreview['returnValue'] !== '[undefined]'
    ) {
      response = sanitizePreviewValue(trace.finalOutputPreview['returnValue']);
    }
  }

  const callId = trace.invocationId ?? String(trace.traceId);
  return {
    id: callId,
    callId,
    module: mod,
    methodName,
    hasCallback,
    mock: trace.finalOutcome === 'mocked' ? 'hsr' : '',
    startTime: trace.timestamp,
    endTime: trace.timestamp + Math.max(0, trace.durationMs),
    request,
    ...(response === undefined ? {} : { response }),
    settled: trace.finalOutcome === 'mocked' && !hasCallback,
    emitted: false,
  };
}

function applyJsbStageUpdate(
  entry: JsbInFlightState,
  trace: RawHsrTraceEntry,
): boolean {
  entry.endTime = Math.max(
    entry.endTime ?? trace.timestamp,
    trace.timestamp + Math.max(0, trace.durationMs),
  );
  const out = isPlainRecord(trace.finalOutputPreview)
    ? trace.finalOutputPreview
    : isPlainRecord(trace.inputPreview)
    ? trace.inputPreview
    : {};

  if (trace.event === 'jsb.result') {
    const val = sanitizePreviewValue(out['value']);
    if (val !== undefined && val !== null) {
      entry.response = val;
    } else if (
      entry.response === undefined && val === null && !entry.hasCallback
    ) {
      entry.response = null;
    }
    if (!entry.hasCallback) {
      entry.settled = true;
      return true;
    }
    return false;
  }

  if (trace.event === 'jsb.callback') {
    const cbArgs = sanitizePreviewValue(out['args']);
    if (Array.isArray(cbArgs)) {
      entry.response = cbArgs.length === 1 ? cbArgs[0] : cbArgs;
    } else if (cbArgs !== undefined) {
      entry.response = cbArgs;
    }
    entry.settled = true;
    return true;
  }
  return false;
}

function toPublicJsbLog(entry: JsbInFlightState): ManagedJsbPublicLog {
  return {
    id: entry.id,
    methodName: entry.methodName,
    module: entry.module,
    callId: entry.callId,
    source: 'Call',
    mock: entry.mock,
    startTime: entry.startTime,
    ...(entry.endTime === undefined ? {} : { endTime: entry.endTime }),
    ...(entry.request === undefined ? {} : { request: entry.request }),
    ...(entry.response === undefined ? {} : { response: entry.response }),
  };
}

export async function streamManagedJsbLogs(
  connector: Connector,
  clientId: string,
  sessionId: number,
  options: {
    method?: string;
    module?: string;
    source?: 'call' | 'event';
    mockedOnly?: boolean;
    watch?: boolean;
    limit?: number;
    signal: AbortSignal;
    onLog: (log: ManagedJsbPublicLog) => void;
  },
): Promise<number> {
  if (options.source === 'event') return 0;

  let viewId: string;
  const methodNeedle = options.method?.trim().toLowerCase();
  const moduleFilter = options.module?.trim();
  const byCallId = new Map<string, JsbInFlightState>();
  const order: JsbInFlightState[] = [];
  let cursor = 0;
  let emittedCount = 0;
  let warnedMissed = false;

  const matchesFilters = (entry: JsbInFlightState): boolean => {
    if (options.mockedOnly === true && entry.mock !== 'hsr') return false;
    if (moduleFilter !== undefined && entry.module !== moduleFilter) {
      return false;
    }
    if (
      methodNeedle
      && !entry.methodName.toLowerCase().includes(methodNeedle)
    ) {
      return false;
    }
    return true;
  };

  const tryEmit = (entry: JsbInFlightState): boolean => {
    if (entry.emitted) return false;
    entry.emitted = true;
    if (!matchesFilters(entry)) return false;
    emittedCount++;
    options.onLog(toPublicJsbLog(entry));
    return options.limit !== undefined && emittedCount >= options.limit;
  };

  let warnedTracingDisabled = false;
  const ingestBatch = (
    batch: RawHsrTraceBatch | undefined,
    prevCursor: number,
    flushSettledNow: boolean,
  ): boolean => {
    if (!batch) return false;
    if (batch.tracing === false && !warnedTracingDisabled) {
      warnedTracingDisabled = true;
      console.error(
        `[agent-lynx] Warning: HSR trace recording is currently disabled (tracing: false). Re-enable it via 'agent-lynx hsr eval "hsrFramework.debug.setTracing(true)"'.`,
      );
    }
    if (batch.missed && !warnedMissed) {
      warnedMissed = true;
      console.error(
        `[agent-lynx] Warning: HSR trace ring buffer dropped older entries before cursor ${
          String(prevCursor)
        }; some intermediate JSB logs may have been skipped.`,
      );
    }
    cursor = Math.max(cursor, batch.cursor ?? 0);
    for (const trace of batch.items ?? []) {
      if (trace.event === 'jsb.call') {
        const state = decodeJsbCallTrace(trace);
        byCallId.set(state.callId, state);
        order.push(state);
        if (flushSettledNow && state.settled) {
          if (tryEmit(state)) return true;
        }
      } else if (
        (trace.event === 'jsb.result' || trace.event === 'jsb.callback')
        && trace.invocationId
      ) {
        const existing = byCallId.get(trace.invocationId);
        if (existing) {
          const settled = applyJsbStageUpdate(existing, trace);
          if (flushSettledNow && settled) {
            if (tryEmit(existing)) return true;
          }
        }
      }
    }
    return false;
  };

  try {
    {
      await using session = await connector.openCDPSession(clientId, -1, {
        signal: options.signal,
      });
      const view = await evalManagedOnSession<RawHsrViewRecord | null>(
        session,
        'ui',
        buildResolveSessionViewSnippet(sessionId),
        { debug: true, signal: options.signal },
      );
      if (!view?.viewId) {
        throw new Error(
          `No LynxView found for session ${
            String(sessionId)
          }. Run 'agent-lynx list-sessions --via-hsr --include-destroyed' to inspect available views.`,
        );
      }
      viewId = view.viewId;

      const first = await evalManagedOnSession<RawHsrTraceBatch>(
        session,
        'bts',
        buildJsbListInitSnippet(viewId),
        { debug: true, signal: options.signal },
      );
      let hasMore = Boolean(first?.hasMore);
      if (ingestBatch(first, 0, Boolean(options.watch))) return emittedCount;

      while (hasMore && !options.signal.aborted) {
        const prevCursor = cursor;
        const more = await evalManagedOnSession<RawHsrTraceBatch>(
          session,
          'bts',
          buildJsbListPollSnippet(viewId, cursor),
          { debug: true, signal: options.signal },
        );
        hasMore = Boolean(more?.hasMore);
        if (ingestBatch(more, prevCursor, Boolean(options.watch))) {
          return emittedCount;
        }
      }

      if (!options.watch) {
        const settleDeadline = Date.now() + ONESHOT_CALLBACK_SETTLE_BUDGET_MS;
        while (
          order.some(item => !item.emitted && !item.settled)
          && Date.now() < settleDeadline
          && !options.signal.aborted
        ) {
          await delay(WATCH_POLL_INTERVAL_MS, undefined, {
            signal: options.signal,
          });
          const prevCursor = cursor;
          const polled = await evalManagedOnSession<RawHsrTraceBatch>(
            session,
            'bts',
            buildJsbListPollSnippet(viewId, cursor),
            { debug: true, signal: options.signal },
          );
          if (ingestBatch(polled, prevCursor, false)) return emittedCount;
        }
        for (const item of order) {
          if (!item.emitted && tryEmit(item)) return emittedCount;
        }
        return emittedCount;
      }
    }

    for (const item of order) {
      if (!item.emitted && item.settled) {
        if (tryEmit(item)) return emittedCount;
      }
    }

    while (!options.signal.aborted) {
      await delay(WATCH_POLL_INTERVAL_MS, undefined, {
        signal: options.signal,
      });
      const prevCursor = cursor;
      try {
        const polled = await evalManaged<RawHsrTraceBatch>(
          connector,
          clientId,
          'bts',
          buildJsbListPollSnippet(viewId, cursor),
          { debug: true },
        );
        if (ingestBatch(polled, prevCursor, true)) return emittedCount;
      } catch (pollErr) {
        if (options.signal.aborted || isTransientTransportEof(pollErr)) {
          continue;
        }
        throw pollErr;
      }
      const now = Date.now();
      for (const item of order) {
        if (
          !item.emitted
          && now - item.startTime >= ONESHOT_CALLBACK_SETTLE_BUDGET_MS
        ) {
          if (tryEmit(item)) return emittedCount;
        }
      }
    }
  } catch (error) {
    if (
      error instanceof Error
      && (error.name === 'AbortError' || error.name === 'TimeoutError')
    ) {
      for (const item of order) {
        if (!item.emitted && tryEmit(item)) break;
      }
      return emittedCount;
    }
    throw error;
  }

  return emittedCount;
}

export async function addManagedJsbMock(
  connector: Connector,
  clientId: string,
  options: {
    target: string;
    module?: string;
    sessionId?: number;
    hasReturnValue: boolean;
    returnValue?: unknown;
    hasCallback: boolean;
    callbackArgs?: unknown[];
    callbackIndex?: number;
    delayMs?: number;
    match?: Record<string, unknown>;
    stubMissingModule: boolean;
    once: boolean;
  },
): Promise<Record<string, unknown>> {
  const viewId = options.sessionId === undefined
    ? undefined
    : await resolveViewIdForSessionOrThrow(
      connector,
      clientId,
      options.sessionId,
    );
  const created = await evalManaged<Record<string, unknown>>(
    connector,
    clientId,
    'bts',
    buildJsbMockSnippet({
      target: options.target,
      ...(options.module === undefined ? {} : { module: options.module }),
      ...(viewId === undefined ? {} : { viewId }),
      hasReturnValue: options.hasReturnValue,
      ...(options.hasReturnValue ? { returnValue: options.returnValue } : {}),
      hasCallback: options.hasCallback,
      ...(options.callbackArgs === undefined
        ? {}
        : { callbackArgs: options.callbackArgs }),
      ...(options.callbackIndex === undefined
        ? {}
        : { callbackIndex: options.callbackIndex }),
      delayMs: options.delayMs ?? 0,
      ...(options.match === undefined ? {} : { match: options.match }),
      stubMissingModule: options.stubMissingModule,
      once: options.once,
    }),
  );
  return {
    status: 'mocked',
    via: 'hsr',
    ...created,
  };
}

export async function listManagedJsbMocks(
  connector: Connector,
  clientId: string,
): Promise<ManagedJsbMockRuleSummary[]> {
  const items = await evalManaged<ManagedJsbMockRuleSummary[]>(
    connector,
    clientId,
    'bts',
    buildJsbMockListSnippet(),
    { debug: true },
  );
  return items ?? [];
}

export async function clearManagedJsbMocks(
  connector: Connector,
  clientId: string,
  methodFilter?: string,
): Promise<Record<string, unknown>> {
  return await evalManaged(
    connector,
    clientId,
    'bts',
    buildJsbMockClearSnippet(methodFilter),
  );
}

export async function addManagedJsbRewrite(
  connector: Connector,
  clientId: string,
  options: {
    target: string;
    module?: string;
    sessionId?: number;
    redirectMethod?: string;
    patchArgs?: Record<string, unknown>;
    hasPatchResult: boolean;
    patchResult?: unknown;
    patchCallback?: unknown;
    delayCallbackMs?: number;
    match?: Record<string, unknown>;
    once: boolean;
  },
): Promise<Record<string, unknown>> {
  const viewId = options.sessionId === undefined
    ? undefined
    : await resolveViewIdForSessionOrThrow(
      connector,
      clientId,
      options.sessionId,
    );
  const created = await evalManaged<Record<string, unknown>>(
    connector,
    clientId,
    'bts',
    buildJsbRewriteSnippet({
      target: options.target,
      ...(options.module === undefined ? {} : { module: options.module }),
      ...(viewId === undefined ? {} : { viewId }),
      ...(options.redirectMethod === undefined
        ? {}
        : { redirectMethod: options.redirectMethod }),
      ...(options.patchArgs === undefined
        ? {}
        : { patchArgs: options.patchArgs }),
      hasPatchResult: options.hasPatchResult,
      ...(options.hasPatchResult ? { patchResult: options.patchResult } : {}),
      ...(options.patchCallback === undefined
        ? {}
        : { patchCallback: options.patchCallback }),
      ...(options.delayCallbackMs === undefined
        ? {}
        : { delayCallbackMs: options.delayCallbackMs }),
      ...(options.match === undefined ? {} : { match: options.match }),
      once: options.once,
    }),
  );
  return {
    status: 'rewriting',
    via: 'hsr',
    ...created,
  };
}

export async function listManagedJsbRewrites(
  connector: Connector,
  clientId: string,
): Promise<ManagedJsbRewriteRuleSummary[]> {
  const items = await evalManaged<ManagedJsbRewriteRuleSummary[]>(
    connector,
    clientId,
    'bts',
    buildJsbRewriteListSnippet(),
    { debug: true },
  );
  return items ?? [];
}

export async function clearManagedJsbRewrites(
  connector: Connector,
  clientId: string,
  methodFilter?: string,
): Promise<Record<string, unknown>> {
  return await evalManaged(
    connector,
    clientId,
    'bts',
    buildJsbRewriteClearSnippet(methodFilter),
  );
}

export async function triggerManagedJsbEvent(
  connector: Connector,
  clientId: string,
  sessionId: number,
  event: string,
  params: unknown,
): Promise<Record<string, unknown>> {
  const res = await evalManaged<{
    accepted: boolean;
    viewId?: string;
  }>(
    connector,
    clientId,
    'ui',
    buildJsbTriggerEventSnippet(sessionId, event, params),
  );
  if (!res?.accepted || !res.viewId) {
    throw new Error(
      `No live LynxView found for session ${String(sessionId)}.`,
    );
  }
  return {
    status: 'triggered',
    via: 'hsr',
    event,
    viewId: res.viewId,
    session_id: sessionId,
  };
}
