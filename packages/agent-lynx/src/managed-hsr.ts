// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type {
  CDPSession,
  Connector,
  Session,
} from '@lynx-js/devtool-connector';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import {
  createHsrHelpers,
  hsrAddJsbMock,
  hsrAddJsbRewrite,
  hsrAddPreviewMock,
  hsrAddResourceMock,
  hsrCheckOrClearProbe,
  hsrClearManagedState,
  hsrEnsureJsbCapture,
  hsrEnsureUiObserver,
  hsrGetViewLifecycle,
  type HsrHelpers,
  hsrListViews,
  hsrOperateView,
  hsrPollStream,
  hsrProbeThread,
  hsrReadStore,
  hsrResetStore,
  hsrSetViewConfig,
  hsrStageBinaryChunk,
  hsrStartLifecycleWatch,
  hsrStopStreamWatch,
  type ManagedJsbMockRuleSummary,
  type ManagedJsbRewriteRuleSummary,
  type ManagedPreviewCacheRecord,
  type ManagedPreviewDataKind,
  type ManagedPreviewMockMode,
  type ManagedResourceMockSummary,
  type ManagedResourceType,
  type ManagedViewError,
  type ManagedViewLifecycleEntry,
  type ManagedViewportLockSummary,
} from './hsr-snippets.ts';

export type {
  ManagedJsbMockRuleSummary,
  ManagedJsbRewriteRuleSummary,
  ManagedPreviewCacheRecord,
  ManagedPreviewDataKind,
  ManagedPreviewMockMode,
  ManagedResourceMockSummary,
  ManagedResourceType,
  ManagedViewError,
  ManagedViewLifecycleEntry,
  ManagedViewportLockSummary,
};

export type HsrThread = 'bts' | 'mts' | 'ui';
export type HsrResetTarget = 'bts' | 'ui' | 'all';
export type ManagedViewportMode = 'exact' | 'at-most' | 'unspecified';

export const MAX_HSR_SOURCE_BYTES = 16 * 1024 * 1024;
const BINARY_CHUNK_CHARS = 128 * 1024;

export const VIA_HSR_OPTION = [
  '--via-hsr',
  'Execute through native Host Script Runtime (HSR) calls',
] as const;

export const MANAGED_HSR_NAMESPACE = 'agent-lynx';
export const DEFAULT_HSR_NAMESPACE = 'default';
export const HSR_NAMESPACE_PATTERN = /^[\w.-]{1,64}$/u;

const MANAGED_STORE_KEY = 'agent-lynx.managed-hsr.v2';
const MANAGED_PROBE_KEY = 'agent-lynx.managed-hsr.ns-probe';

export const HSR_CHANNEL_JSB = 'agent-lynx:jsb';
export const HSR_CHANNEL_RESOURCE = 'agent-lynx:resource';
export const HSR_CHANNEL_LIFECYCLE = 'agent-lynx:lifecycle';

export interface HsrEvaluateResponse<T = unknown> {
  valueType: 'json' | 'undefined';
  value?: T;
}

export interface HsrLoadScriptParams {
  thread: HsrThread;
  namespace?: string;
  source: { type: 'inline'; script: string; } | { type: 'url'; url: string; };
}

export interface HsrMessageEnvelope {
  channel?: string;
  seq?: number;
  viewId?: string;
  data?: unknown;
}

export interface ManagedJsbPublicLog {
  id: string;
  methodName: string;
  module?: string;
  rawMethod?: string;
  callId: string;
  source: 'Call' | 'Event';
  mock: string;
  startTime: number;
  endTime?: number;
  request?: Record<string, unknown>;
  response?: unknown;
}

export interface ManagedJsbLogRecord extends ManagedJsbPublicLog {
  seq: number;
  viewId: string;
}

export interface ManagedResourceLogRecord {
  seq: number;
  viewId: string;
  viewURL: string;
  url: string;
  resourceType: 'template' | 'lazyBundle' | 'frame' | 'externalJs';
  action: 'proceed' | 'redirect' | 'mock';
  resolvedUrl?: string;
  byteLength?: number;
  timestamp: number;
}

export interface ManagedSessionRecord extends Session {
  view_id?: string;
  available?: boolean;
  created_at?: number;
  destroyed_at?: number | null;
  lifecycle_count?: number;
  last_error?: ManagedViewError | null;
  lifecycle?: ManagedViewLifecycleEntry[];
}

export interface ManagedViewConfigState {
  threadStrategy?: number;
  enableJSRuntime?: boolean;
  enableAirStrictMode?: boolean;
  enableMTSModule?: boolean;
  forceDarkAllowed?: boolean;
  fontScale?: number;
  density?: number;
  screenSize?: { width: number; height: number; };
  presetMeasuredSpec?: { width: number; height: number; };
  lynxViewConfig?: Record<string, string>;
  hits?: number;
}

export interface ManagedHsrRuleItem {
  id: string;
  thread: 'ui' | 'bts';
  category:
    | 'init-data-mock'
    | 'global-props-mock'
    | 'resource-mock'
    | 'view-config'
    | 'viewport-lock'
    | 'jsb-mock'
    | 'jsb-rewrite';
  target: string;
  hits: number;
  detail: Record<string, unknown>;
}

export interface ManagedHsrThreadStatus {
  thread: HsrThread;
  ready: boolean;
  domain?: string;
  sendMessageSupported: boolean;
  namespaceIsolationSupported: boolean;
  managedInitialized: boolean;
  activeRuleCount: number;
  error?: string;
}

export interface ManagedHsrStatusReport {
  threads: Record<HsrThread, ManagedHsrThreadStatus>;
  views: { live: number; destroyed: number; } | null;
}

export interface ManagedLiveLifecycleEvent {
  seq: number;
  viewId: string;
  url: string;
  name: string;
  code: number;
  message: string;
  timestamp: number;
}

export function assertHsrSourceSize(
  source: string,
  label = 'HSR source',
): void {
  const bytes = Buffer.byteLength(source, 'utf8');
  if (bytes > MAX_HSR_SOURCE_BYTES) {
    throw new Error(
      `${label} exceeds the 16 MiB UTF-8 limit (${String(bytes)} bytes).`,
    );
  }
}

export async function readJsonValueOrAtFile(
  rawInput: string,
  label: string,
): Promise<unknown> {
  const trimmed = rawInput.trim();
  let jsonText = trimmed;
  if (trimmed.startsWith('@')) {
    const filePath = trimmed.slice(1).trim();
    if (!filePath) {
      throw new Error(`Expected a file path after '@' for ${label}.`);
    }
    jsonText = await fs.readFile(filePath, 'utf8');
  }
  try {
    return JSON.parse(jsonText) as unknown;
  } catch (error) {
    throw new Error(`Invalid JSON for ${label}.`, { cause: error });
  }
}

export async function readJsonObjectOrAtFile(
  rawInput: string,
  label: string,
): Promise<Record<string, unknown>> {
  const parsed = await readJsonValueOrAtFile(rawInput, label);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Expected a JSON object for ${label}.`);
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
      `${rawMessage}. Enable Lynx DevTool debugging first (e.g. 'global-switch set enable_devtool true').`,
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
  return extractTemplateTargetUrl(rawInput).split('#')[0]!.split('?')[0]!;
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
): string | undefined {
  if (namespaceOption === undefined) return undefined;
  const trimmed = namespaceOption.trim();
  if (!HSR_NAMESPACE_PATTERN.test(trimmed)) {
    throw new Error(
      `Invalid HSR namespace: ${
        JSON.stringify(namespaceOption)
      }. Expected 1..64 ASCII [A-Za-z0-9._-] characters.`,
    );
  }
  return trimmed;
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

type RemoteSnippet<Arg, Result> =
  | ((arg: Arg) => Result)
  | ((arg: Arg, h: HsrHelpers) => Result);

function serializeRemoteCall<Arg, Result>(
  fn: RemoteSnippet<Arg, Result>,
  arg: Arg,
): string {
  return fn.length >= 2
    ? `(${fn.toString()})(${
      JSON.stringify(arg)
    }, (${createHsrHelpers.toString()})(${JSON.stringify(MANAGED_STORE_KEY)}))`
    : `(${fn.toString()})(${JSON.stringify(arg)})`;
}

function isUnsupportedNamespaceParamError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: unknown; } | null)?.code
    ?? (error as { cause?: { error?: { code?: unknown; }; }; } | null)?.cause
      ?.error?.code;
  return (code === -32602
    || /invalid\s*params|unknown\s*param|-32602/iu.test(msg))
    && /namespace/iu.test(msg);
}

async function runHsrEval<Result>(
  send: (
    params: { thread: HsrThread; expression: string; namespace?: string; },
  ) => Promise<HsrEvaluateResponse<Result>>,
  thread: HsrThread,
  expression: string,
  namespace: string | null = MANAGED_HSR_NAMESPACE,
): Promise<Result> {
  assertHsrSourceSize(expression);
  try {
    let response: HsrEvaluateResponse<Result>;
    try {
      response = await send(
        namespace === null
          ? { thread, expression }
          : { thread, expression, namespace },
      );
    } catch (innerError) {
      if (namespace !== null && isUnsupportedNamespaceParamError(innerError)) {
        response = await send({ thread, expression });
      } else {
        throw innerError;
      }
    }
    return (response?.valueType === 'json'
      ? response.value
      : undefined) as Result;
  } catch (error) {
    throw enrichHsrCdpError(error);
  }
}

function callHsr<Arg, Result>(
  connector: Connector,
  clientId: string,
  thread: HsrThread,
  fn: RemoteSnippet<Arg, Result>,
  arg: Arg,
  namespace: string | null = MANAGED_HSR_NAMESPACE,
): Promise<Result> {
  return runHsrEval(
    params => connector.sendCDPMessage(clientId, -1, 'HSR.evaluate', params),
    thread,
    serializeRemoteCall(fn, arg),
    namespace,
  );
}

function callHsrOnSession<Arg, Result>(
  session: CDPSession,
  thread: HsrThread,
  fn: RemoteSnippet<Arg, Result>,
  arg: Arg,
  signal?: AbortSignal,
): Promise<Result> {
  const opts = signal ? { signal } : {};
  return runHsrEval(
    params => session.call('HSR.evaluate', params, opts),
    thread,
    serializeRemoteCall(fn, arg),
  );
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

export async function streamHsrMessages(
  connector: Connector,
  clientId: string,
  options: {
    signal: AbortSignal;
    limit?: number;
    channel?: string;
    parseJson?: boolean;
    onMessage: (payload: Record<string, unknown>) => void;
  },
): Promise<number> {
  let count = 0;
  await using session = await connector.openCDPSession(clientId, -1, {
    signal: options.signal,
  });
  for await (const { params } of session.events<{ message: string; }>(
    'HSR.messageReceived',
    { signal: options.signal },
  )) {
    if (typeof params?.message !== 'string') continue;
    let parsed: unknown;
    let parsedOk = false;
    if (options.channel !== undefined || options.parseJson === true) {
      try {
        parsed = JSON.parse(params.message) as unknown;
        parsedOk = true;
      } catch {
        parsedOk = false;
      }
    }
    if (options.channel !== undefined) {
      if (
        !parsedOk || !parsed || typeof parsed !== 'object'
        || (parsed as Record<string, unknown>)['channel'] !== options.channel
      ) {
        continue;
      }
    }
    count += 1;
    options.onMessage(
      options.parseJson === true && parsedOk
        ? { message: params.message, data: parsed }
        : { message: params.message },
    );
    if (
      options.signal.aborted
      || (options.limit !== undefined && count >= options.limit)
    ) break;
  }
  return count;
}

export async function getManagedHsrStatus(
  connector: Connector,
  clientId: string,
): Promise<ManagedHsrStatusReport> {
  const threads: HsrThread[] = ['bts', 'ui', 'mts'];
  let views: { live: number; destroyed: number; } | null = null;
  const entries = await Promise.all(
    threads.map(async (thread): Promise<ManagedHsrThreadStatus> => {
      try {
        const info = await callHsr(
          connector,
          clientId,
          thread,
          hsrProbeThread,
          {
            thread,
            storeKey: MANAGED_STORE_KEY,
            probeKey: MANAGED_PROBE_KEY,
            probeVal: MANAGED_HSR_NAMESPACE,
          },
        );
        if (thread === 'ui') views = info.views;
        let namespaceIsolationSupported = false;
        try {
          namespaceIsolationSupported = Boolean(
            await callHsr(
              connector,
              clientId,
              thread,
              hsrCheckOrClearProbe,
              { probeKey: MANAGED_PROBE_KEY, expected: MANAGED_HSR_NAMESPACE },
              null,
            ),
          );
        } finally {
          await callHsr(connector, clientId, thread, hsrCheckOrClearProbe, {
            probeKey: MANAGED_PROBE_KEY,
            clear: true,
          }).catch(() => {});
        }
        return {
          thread,
          ready: true,
          domain: info.domain,
          sendMessageSupported: info.sendMessageSupported,
          namespaceIsolationSupported,
          managedInitialized: info.managedInitialized,
          activeRuleCount: info.activeRuleCount,
        };
      } catch (error) {
        return {
          thread,
          ready: false,
          sendMessageSupported: false,
          namespaceIsolationSupported: false,
          managedInitialized: false,
          activeRuleCount: 0,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }),
  );
  return {
    threads: { bts: entries[0]!, ui: entries[1]!, mts: entries[2]! },
    views,
  };
}

export async function listManagedHsrRules(
  connector: Connector,
  clientId: string,
  target: HsrResetTarget = 'all',
): Promise<ManagedHsrRuleItem[]> {
  const out: ManagedHsrRuleItem[] = [];
  if (target === 'all' || target === 'ui') {
    const ui = await callHsr(connector, clientId, 'ui', hsrReadStore, {
      storeKey: MANAGED_STORE_KEY,
    });
    for (const r of ui?.previewMocks ?? []) {
      if (r.hasTemplateData) {
        out.push({
          id: `${r.payloadId}:init-data`,
          thread: 'ui',
          category: 'init-data-mock',
          target: r.url,
          hits: r.hits ?? 0,
          detail: { mode: r.initDataMode ?? 'replace' },
        });
      }
      if (r.hasGlobalProps) {
        out.push({
          id: `${r.payloadId}:global-props`,
          thread: 'ui',
          category: 'global-props-mock',
          target: r.url,
          hits: r.hits ?? 0,
          detail: { mode: r.globalPropsMode ?? 'merge' },
        });
      }
    }
    for (const r of ui?.resourceMocks ?? []) {
      out.push({
        id: r.id,
        thread: 'ui',
        category: 'resource-mock',
        target: r.url,
        hits: r.hits ?? 0,
        detail: {
          resourceType: r.resourceType,
          action: r.action,
          redirectUrl: r.redirectUrl,
          byteLength: r.byteLength,
          once: Boolean(r.once),
        },
      });
    }
    if (ui?.viewConfig) {
      const { hits, ...detail } = ui.viewConfig;
      out.push({
        id: 'view-config',
        thread: 'ui',
        category: 'view-config',
        target: '*',
        hits: Number(hits) || 0,
        detail,
      });
    }
    for (const lk of ui?.viewportLocks ?? []) {
      out.push({
        id: `viewport:${lk.viewId}`,
        thread: 'ui',
        category: 'viewport-lock',
        target: lk.viewId,
        hits: lk.hits ?? 0,
        detail: { widthSpec: lk.widthSpec, heightSpec: lk.heightSpec },
      });
    }
  }
  if (target === 'all' || target === 'bts') {
    const bts = await callHsr(connector, clientId, 'bts', hsrReadStore, {
      storeKey: MANAGED_STORE_KEY,
    });
    for (const m of bts?.jsbMocks ?? []) {
      out.push({
        id: m.id,
        thread: 'bts',
        category: 'jsb-mock',
        target: m.module ? `${m.module}.${m.target}` : m.target,
        hits: m.hits ?? 0,
        detail: {
          delayMs: m.delayMs ?? 0,
          once: Boolean(m.once),
          stubMissingModule: Boolean(m.stubMissingModule),
        },
      });
    }
    for (const rw of bts?.jsbRewrites ?? []) {
      out.push({
        id: rw.id,
        thread: 'bts',
        category: 'jsb-rewrite',
        target: rw.module ? `${rw.module}.${rw.target}` : rw.target,
        hits: rw.hits ?? 0,
        detail: {
          redirectMethod: rw.redirectMethod,
          delayCallbackMs: rw.delayCallbackMs ?? 0,
          once: Boolean(rw.once),
        },
      });
    }
  }
  return out;
}

export async function resetManagedHsr(
  connector: Connector,
  clientId: string,
  target: HsrResetTarget = 'all',
): Promise<Record<string, unknown>> {
  const threads: string[] = [];
  if (target === 'all' || target === 'ui') {
    await callHsr(connector, clientId, 'ui', hsrResetStore, {
      storeKey: MANAGED_STORE_KEY,
    });
    threads.push('ui');
  }
  if (target === 'all' || target === 'bts') {
    await callHsr(connector, clientId, 'bts', hsrResetStore, {
      storeKey: MANAGED_STORE_KEY,
    });
    threads.push('bts');
  }
  return { status: 'reset', via: 'hsr', threads };
}

async function stageBinaryToUi(
  connector: Connector,
  clientId: string,
  bytes: Uint8Array,
): Promise<string> {
  if (bytes.byteLength === 0) {
    throw new Error('Template or resource file must not be empty.');
  }
  if (bytes.byteLength > MAX_HSR_SOURCE_BYTES) {
    throw new Error(
      `Binary file exceeds 16 MiB limit (${String(bytes.byteLength)} bytes).`,
    );
  }
  const token = `bin_${randomUUID()}`;
  const latin1 = Buffer.from(bytes).toString('latin1');
  for (let offset = 0; offset < latin1.length; offset += BINARY_CHUNK_CHARS) {
    await callHsr(connector, clientId, 'ui', hsrStageBinaryChunk, {
      token,
      chunk: latin1.slice(offset, offset + BINARY_CHUNK_CHARS),
    });
  }
  return token;
}

export async function setManagedPreviewDataMock(
  connector: Connector,
  clientId: string,
  kind: ManagedPreviewDataKind,
  data: Record<string, unknown> | null,
  url: string,
  mode?: ManagedPreviewMockMode,
): Promise<Record<string, unknown>> {
  const normalizedUrl = normalizeManagedTemplateUrl(url);
  const defaultPayloadId = `agent-lynx_${randomUUID()}`;
  const effectiveMode: ManagedPreviewMockMode = mode
    ?? (kind === 'init-data' ? 'replace' : 'merge');
  const [payloadId] = await Promise.all([
    callHsr(connector, clientId, 'ui', hsrAddPreviewMock, {
      key: normalizedUrl,
      defaultPayloadId,
      url,
      kind,
      mode: effectiveMode,
      data: effectiveMode === 'null' ? null : data,
      now: Date.now(),
    }),
    callHsr(connector, clientId, 'ui', hsrEnsureUiObserver, {
      resourceChannel: HSR_CHANNEL_RESOURCE,
      captureViews: true,
    }),
  ]);
  return {
    status: 'cached',
    via: 'hsr',
    mode: effectiveMode,
    key: normalizedUrl,
    payloadId: payloadId ?? defaultPayloadId,
    reason: 'cached_waiting_for_loadTemplate',
  };
}

export async function listManagedPreviewDataMocks(
  connector: Connector,
  clientId: string,
  kind: ManagedPreviewDataKind,
): Promise<ManagedPreviewCacheRecord[]> {
  const st = await callHsr(connector, clientId, 'ui', hsrReadStore, {
    storeKey: MANAGED_STORE_KEY,
  });
  const field = kind === 'init-data' ? 'hasTemplateData' : 'hasGlobalProps';
  return (st?.previewMocks ?? []).filter(item => Boolean(item?.[field]));
}

export async function clearManagedPreviewDataMocks(
  connector: Connector,
  clientId: string,
  url?: string,
): Promise<Record<string, unknown>> {
  await callHsr(connector, clientId, 'ui', hsrClearManagedState, {
    target: 'preview',
    ...(url === undefined
      ? {}
      : { filter: url, normFilter: normalizeManagedTemplateUrl(url) }),
  });
  return {
    status: 'cleared',
    via: 'hsr',
    ...(url === undefined ? {} : { url }),
  };
}

async function getManagedViewData(
  connector: Connector,
  clientId: string,
  sessionId: number,
  kind: ManagedPreviewDataKind,
): Promise<Record<string, unknown>> {
  const result =
    (await callHsr(connector, clientId, 'ui', hsrEnsureUiObserver, {
      resourceChannel: HSR_CHANNEL_RESOURCE,
      readViewData: { sessionId, kind },
    })) as {
      ok?: boolean;
      reason?: string;
      viewId?: string;
      data?: Record<string, unknown>;
    };
  if (!result?.ok) {
    if (result?.reason === 'no-view') {
      throw new Error(
        `No HSR LynxView found for session ${
          String(sessionId)
        }. Verify the session with 'list-sessions --via-hsr'.`,
      );
    }
    const label = kind === 'init-data' ? 'Init data' : 'Global properties';
    throw new Error(
      `${label} was not observed by HSR for session ${
        String(sessionId)
      } (viewId=${
        String(result?.viewId ?? 'unknown')
      }). Native HSR listener is now registered; reload or reopen the page to observe view.loadTemplate.`,
    );
  }
  return result.data ?? {};
}

export function getManagedInitData(
  connector: Connector,
  clientId: string,
  sessionId: number,
) {
  return getManagedViewData(connector, clientId, sessionId, 'init-data');
}

export function getManagedGlobalProps(
  connector: Connector,
  clientId: string,
  sessionId: number,
) {
  return getManagedViewData(connector, clientId, sessionId, 'global-props');
}

export async function updateManagedMetaData(
  connector: Connector,
  clientId: string,
  sessionId: number,
  kind: ManagedPreviewDataKind,
  data: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await callHsr(connector, clientId, 'ui', hsrEnsureUiObserver, {
    resourceChannel: HSR_CHANNEL_RESOURCE,
    captureViews: true,
  });
  const field = kind === 'init-data' ? 'updateData' : 'globalProps';
  const result = await callHsr(connector, clientId, 'ui', hsrOperateView, {
    sessionId,
    action: 'updateMeta',
    meta: { kind, payload: { [field]: data } },
  });
  if (!result?.accepted) {
    throw new Error(
      `Could not update ${kind} via HSR for session ${String(sessionId)} (${
        String(result?.reason ?? 'rejected')
      }).`,
    );
  }
  return {
    status: 'updated',
    via: 'hsr',
    kind,
    session_id: sessionId,
    viewId: result.viewId,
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
  const rich = includeDestroyed || includeLifecycle;
  const raw = await callHsr(connector, clientId, 'ui', hsrListViews, {
    includeDestroyed,
    includeLifecycle,
    ...(options.limit === undefined ? {} : { limit: options.limit }),
  });
  let items = (raw?.items ?? []).filter(item =>
    item && (rich || item.available)
  );
  if (raw?.source === 'proxies' && options.limit !== undefined) {
    items = items.slice(-options.limit);
  }
  return items.map((item) => {
    const record: ManagedSessionRecord = {
      session_id: typeof item.debugRouterSessionId === 'number'
        ? item.debugRouterSessionId
        : (Number(item.viewId) || 0),
      type: 'lynx',
      url: String(item.url ?? ''),
      view_id: String(item.viewId),
    };
    if (rich) {
      record.available = Boolean(item.available);
      if (typeof item.createdAt === 'number') {
        record.created_at = item.createdAt;
      }
      if ('destroyedAt' in item) record.destroyed_at = item.destroyedAt ?? null;
      if (typeof item.lifecycleCount === 'number') {
        record.lifecycle_count = item.lifecycleCount;
      }
      if ('lastError' in item) record.last_error = item.lastError ?? null;
      if (Array.isArray(item.lifecycle)) record.lifecycle = item.lifecycle;
    }
    return record;
  });
}

export async function openManagedUrl(
  connector: Connector,
  clientId: string,
  rawUrl: string,
  sessionId?: number,
  extra: {
    bundlePath?: string;
    initialData?: Record<string, unknown>;
    globalProps?: Record<string, unknown>;
  } = {},
): Promise<Record<string, unknown>> {
  const targetUrl = extractTemplateTargetUrl(rawUrl);
  if (!targetUrl) throw new Error('Expected a non-empty URL to open.');

  await Promise.all([
    callHsr(connector, clientId, 'ui', hsrEnsureUiObserver, {
      resourceChannel: HSR_CHANNEL_RESOURCE,
      captureViews: true,
    }),
    ensureManagedJsbCapture(connector, clientId),
  ]);

  let stagedToken: string | undefined;
  let byteLength: number | undefined;
  if (extra.bundlePath !== undefined) {
    const fileBytes = await fs.readFile(extra.bundlePath);
    byteLength = fileBytes.byteLength;
    stagedToken = await stageBinaryToUi(connector, clientId, fileBytes);
  }

  const result = await callHsr(connector, clientId, 'ui', hsrOperateView, {
    ...(sessionId === undefined ? {} : { sessionId }),
    action: 'open',
    open: {
      url: targetUrl,
      ...(stagedToken === undefined ? {} : { stagedToken }),
      ...(extra.initialData === undefined
        ? {}
        : { initialData: extra.initialData }),
      ...(extra.globalProps === undefined
        ? {}
        : { globalProps: extra.globalProps }),
    },
  });
  if (!result?.accepted) {
    if (result?.reason === 'no-live-view') {
      throw new Error(
        'No live LynxView is registered in HSR yet. Open an initial Lynx page without --via-hsr first, then use open --via-hsr to navigate live views.',
      );
    }
    throw new Error(`HSR lynxView load rejected target URL: ${targetUrl}`);
  }
  return {
    status: 'accepted',
    via: 'hsr',
    mode: stagedToken !== undefined ? 'loadTemplate' : 'loadURL',
    viewId: result.viewId,
    session_id: result.sessionId,
    url: result.url,
    ...(byteLength === undefined ? {} : { byteLength }),
  };
}

export async function ensureManagedJsbCapture(
  connector: Connector,
  clientId: string,
): Promise<void> {
  await callHsr(connector, clientId, 'bts', hsrEnsureJsbCapture, {
    jsbChannel: HSR_CHANNEL_JSB,
  });
}

export async function clearManagedJsbLogs(
  connector: Connector,
  clientId: string,
): Promise<Record<string, unknown>> {
  const clearedCount = await callHsr(
    connector,
    clientId,
    'bts',
    hsrClearManagedState,
    { target: 'jsbLogs' },
  );
  return { status: 'cleared', via: 'hsr', clearedCount: clearedCount ?? 0 };
}

async function runManagedPushOrPollStream<
  TItem extends { seq: number; viewId: string; },
>(options: {
  connector: Connector;
  clientId: string;
  thread: HsrThread;
  channel: string;
  kind: 'jsb' | 'resource' | 'lifecycle';
  sessionId?: number;
  pollIntervalMs?: number;
  signal: AbortSignal;
  start: (session: CDPSession) => Promise<{
    targetViewId: string | null;
    pushSupported: boolean;
    snapshotSeq: number;
    initial: TItem[];
    createdBeforeCollector?: boolean;
  }>;
  refreshViewId?: (session: CDPSession) => Promise<string | null>;
  flushOnEnd?: boolean;
  emit: (item: TItem, targetViewId: string | null) => boolean;
  onEmptyColdStart?: () => void;
}): Promise<number> {
  const pollMs = options.pollIntervalMs ?? 100;
  let emitted = 0;
  await using cdpSession = await options.connector.openCDPSession(
    options.clientId,
    -1,
  );

  const pushedQueue: TItem[] = [];
  let notifyPush: (() => void) | undefined;
  const offPush = cdpSession.on<{ message: string; }>(
    'HSR.messageReceived',
    (params) => {
      if (typeof params?.message !== 'string') return;
      try {
        const env = JSON.parse(params.message) as HsrMessageEnvelope;
        if (
          env.channel === options.channel && env.data
          && typeof env.data === 'object'
        ) {
          pushedQueue.push(env.data as TItem);
          const wake = notifyPush;
          notifyPush = undefined;
          wake?.();
        }
      } catch {
        // Ignore unrelated non-JSON messages.
      }
    },
  );

  try {
    const snapshot = await options.start(cdpSession);
    let targetViewId = snapshot.targetViewId;
    let cursor = snapshot.snapshotSeq;
    for (const item of snapshot.initial) {
      if (options.emit(item, targetViewId)) emitted += 1;
    }

    if (snapshot.pushSupported) {
      while (!options.signal.aborted) {
        while (pushedQueue.length > 0) {
          const item = pushedQueue.shift()!;
          if (item.seq <= cursor) continue;
          cursor = item.seq;
          if (!targetViewId && options.refreshViewId) {
            const refreshed = await options.refreshViewId(cdpSession).catch(
              () => null,
            );
            if (refreshed) targetViewId = refreshed;
          }
          if (options.emit(item, targetViewId)) emitted += 1;
        }
        if (options.signal.aborted) break;
        await new Promise<void>((resolve) => {
          const onAbort = () => {
            notifyPush = undefined;
            resolve();
          };
          notifyPush = () => {
            options.signal.removeEventListener('abort', onAbort);
            resolve();
          };
          options.signal.addEventListener('abort', onAbort, { once: true });
        });
      }
    } else {
      while (!options.signal.aborted) {
        try {
          await delay(pollMs, undefined, { signal: options.signal });
        } catch {
          break;
        }
        if (options.signal.aborted) break;
        const batch = await callHsrOnSession(
          cdpSession,
          options.thread,
          hsrPollStream,
          {
            kind: options.kind,
            mode: 'poll',
            cursor,
            ...(options.sessionId === undefined
              ? {}
              : { sessionId: options.sessionId }),
          },
        );
        if (batch.targetViewId) targetViewId = batch.targetViewId;
        cursor = batch.nextCursor;
        for (const raw of batch.logs) {
          if (options.emit(raw as unknown as TItem, targetViewId)) emitted += 1;
        }
      }
    }

    if (options.flushOnEnd) {
      const tail = await callHsrOnSession(
        cdpSession,
        options.thread,
        hsrPollStream,
        {
          kind: options.kind,
          mode: 'flush',
          cursor,
        },
      ).catch(() => ({ logs: [], nextCursor: cursor }));
      for (const raw of tail.logs) {
        const item = raw as unknown as TItem;
        if (item.seq <= cursor) continue;
        cursor = item.seq;
        if (options.emit(item, targetViewId)) emitted += 1;
      }
    }

    if (
      emitted === 0 && snapshot.createdBeforeCollector
      && options.onEmptyColdStart
    ) {
      options.onEmptyColdStart();
    }
  } finally {
    offPush();
    await callHsrOnSession(cdpSession, options.thread, hsrStopStreamWatch, {
      storeKey: MANAGED_STORE_KEY,
      kind: options.kind,
    }).catch(() => {});
  }
  return emitted;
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
    signal: AbortSignal;
    pollIntervalMs?: number;
    onLog: (log: ManagedJsbPublicLog) => void;
    onNotice?: (warning: string) => void;
  },
): Promise<number> {
  const methodNeedle = options.method?.trim().toLowerCase();
  const modNeedle = options.module?.trim().toLowerCase();
  return runManagedPushOrPollStream<ManagedJsbLogRecord>({
    connector,
    clientId,
    thread: 'bts',
    channel: HSR_CHANNEL_JSB,
    kind: 'jsb',
    sessionId,
    ...(options.pollIntervalMs === undefined
      ? {}
      : { pollIntervalMs: options.pollIntervalMs }),
    signal: options.signal,
    flushOnEnd: !options.watch,
    async start(cdpSession) {
      const snap = (await callHsrOnSession(
        cdpSession,
        'bts',
        hsrEnsureJsbCapture,
        { jsbChannel: HSR_CHANNEL_JSB, startWatch: { sessionId } },
        options.signal,
      )) as {
        targetViewId: string | null;
        createdBeforeCollector: boolean;
        pushSupported: boolean;
        snapshotSeq: number;
        logs: ManagedJsbLogRecord[];
      };
      return {
        targetViewId: snap.targetViewId,
        createdBeforeCollector: snap.createdBeforeCollector,
        pushSupported: snap.pushSupported,
        snapshotSeq: snap.snapshotSeq,
        initial: snap.logs,
      };
    },
    async refreshViewId(cdpSession) {
      const res =
        (await callHsrOnSession(cdpSession, 'bts', hsrEnsureJsbCapture, {
          jsbChannel: HSR_CHANNEL_JSB,
          resolveSessionId: sessionId,
        })) as { targetViewId?: string | null; };
      return res.targetViewId ?? null;
    },
    emit(item, targetViewId) {
      if (targetViewId && item.viewId && item.viewId !== targetViewId) {
        return false;
      }
      if (
        methodNeedle && !item.methodName.toLowerCase().includes(methodNeedle)
      ) return false;
      if (modNeedle && (item.module ?? '').toLowerCase() !== modNeedle) {
        return false;
      }
      if (options.source && item.source.toLowerCase() !== options.source) {
        return false;
      }
      if (options.mockedOnly === true && !item.mock) return false;
      options.onLog({
        id: item.id,
        methodName: item.methodName,
        callId: item.callId,
        source: item.source,
        mock: item.mock,
        startTime: item.startTime,
        ...(item.endTime === undefined ? {} : { endTime: item.endTime }),
        ...(item.request === undefined ? {} : { request: item.request }),
        ...(item.response === undefined ? {} : { response: item.response }),
      });
      return true;
    },
    onEmptyColdStart() {
      const warning = `Note: Session ${
        String(sessionId)
      } was created before the HSR JSB collector attached, so earlier first-screen JSB calls were not recorded. Collector is now armed; run 'view reload --via-hsr' to capture initial calls.\n`;
      if (options.onNotice) options.onNotice(warning);
      else process.stderr.write(warning);
    },
  });
}

export async function addManagedJsbMock(
  connector: Connector,
  clientId: string,
  config: {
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
    stubMissingModule?: boolean;
    once?: boolean;
  },
): Promise<ManagedJsbMockRuleSummary> {
  let stubModule = config.module;
  let stubMethod = config.target;
  if (!stubModule && config.stubMissingModule && config.target.includes('.')) {
    const dot = config.target.indexOf('.');
    stubModule = config.target.slice(0, dot);
    stubMethod = config.target.slice(dot + 1);
  }
  if (config.stubMissingModule && (!stubModule || !stubMethod)) {
    throw new Error(
      "Using '--stub-missing-module' requires either '--module <Module> -m <method>' or '-m <Module>.<method>'.",
    );
  }
  await ensureManagedJsbCapture(connector, clientId);
  const result = await callHsr(connector, clientId, 'bts', hsrAddJsbMock, {
    ...(config.sessionId === undefined ? {} : { sessionId: config.sessionId }),
    rule: {
      id: `jsb_mock_${randomUUID().slice(0, 8)}`,
      target: config.target,
      ...(config.module === undefined ? {} : { module: config.module }),
      hasReturnValue: config.hasReturnValue,
      ...(config.hasReturnValue ? { returnValue: config.returnValue } : {}),
      hasCallback: config.hasCallback,
      ...(config.callbackArgs === undefined
        ? {}
        : { callbackArgs: config.callbackArgs }),
      ...(config.callbackIndex === undefined
        ? {}
        : { callbackIndex: config.callbackIndex }),
      delayMs: config.delayMs ?? 0,
      ...(config.match === undefined ? {} : { match: config.match }),
      stubMissingModule: Boolean(config.stubMissingModule),
      ...(config.stubMissingModule && stubModule && stubMethod
        ? { stubModule, stubMethod }
        : {}),
      once: Boolean(config.once),
      hits: 0,
      createdAt: Date.now(),
    },
  });
  if (!result?.ok || !result.rule) {
    throw new Error(
      `Failed to register JSB mock (${String(result?.reason ?? 'unknown')}).`,
    );
  }
  const { stubModule: _sm, stubMethod: _sf, ...pub } = result.rule;
  return pub;
}

export async function listManagedJsbMocks(
  connector: Connector,
  clientId: string,
): Promise<ManagedJsbMockRuleSummary[]> {
  const st = await callHsr(connector, clientId, 'bts', hsrReadStore, {
    storeKey: MANAGED_STORE_KEY,
  });
  return (st?.jsbMocks ?? []).map((
    { stubModule: _sm, stubMethod: _sf, ...pub },
  ) => pub);
}

export async function clearManagedJsbMocks(
  connector: Connector,
  clientId: string,
  methodFilter?: string,
): Promise<Record<string, unknown>> {
  const removed = await callHsr(
    connector,
    clientId,
    'bts',
    hsrClearManagedState,
    {
      target: 'jsbMocks',
      ...(methodFilter === undefined ? {} : { filter: methodFilter }),
    },
  );
  return {
    status: 'cleared',
    via: 'hsr',
    removed: removed ?? 0,
    ...(methodFilter === undefined ? {} : { method: methodFilter }),
  };
}

export async function addManagedJsbRewrite(
  connector: Connector,
  clientId: string,
  config: {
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
    once?: boolean;
  },
): Promise<ManagedJsbRewriteRuleSummary> {
  await ensureManagedJsbCapture(connector, clientId);
  const result = await callHsr(connector, clientId, 'bts', hsrAddJsbRewrite, {
    ...(config.sessionId === undefined ? {} : { sessionId: config.sessionId }),
    rule: {
      id: `jsb_rw_${randomUUID().slice(0, 8)}`,
      target: config.target,
      ...(config.module === undefined ? {} : { module: config.module }),
      ...(config.redirectMethod === undefined
        ? {}
        : { redirectMethod: config.redirectMethod }),
      ...(config.patchArgs === undefined
        ? {}
        : { patchArgs: config.patchArgs }),
      hasPatchResult: config.hasPatchResult,
      ...(config.hasPatchResult ? { patchResult: config.patchResult } : {}),
      ...(config.patchCallback === undefined
        ? {}
        : { patchCallback: config.patchCallback }),
      delayCallbackMs: config.delayCallbackMs ?? 0,
      ...(config.match === undefined ? {} : { match: config.match }),
      once: Boolean(config.once),
      hits: 0,
      createdAt: Date.now(),
    },
  });
  if (!result?.ok || !result.rule) {
    throw new Error(
      `Failed to register JSB rewrite (${
        String(result?.reason ?? 'unknown')
      }).`,
    );
  }
  return result.rule;
}

export async function listManagedJsbRewrites(
  connector: Connector,
  clientId: string,
): Promise<ManagedJsbRewriteRuleSummary[]> {
  const st = await callHsr(connector, clientId, 'bts', hsrReadStore, {
    storeKey: MANAGED_STORE_KEY,
  });
  return st?.jsbRewrites ?? [];
}

export async function clearManagedJsbRewrites(
  connector: Connector,
  clientId: string,
  methodFilter?: string,
): Promise<Record<string, unknown>> {
  const removed = await callHsr(
    connector,
    clientId,
    'bts',
    hsrClearManagedState,
    {
      target: 'jsbRewrites',
      ...(methodFilter === undefined ? {} : { filter: methodFilter }),
    },
  );
  return {
    status: 'cleared',
    via: 'hsr',
    removed: removed ?? 0,
    ...(methodFilter === undefined ? {} : { method: methodFilter }),
  };
}

export async function triggerManagedJsbEvent(
  connector: Connector,
  clientId: string,
  sessionId: number,
  eventName: string,
  params: unknown,
): Promise<Record<string, unknown>> {
  const uiResult = await callHsr(connector, clientId, 'ui', hsrOperateView, {
    sessionId,
    action: 'sendEvent',
    event: { name: eventName, args: Array.isArray(params) ? params : [params] },
  });
  if (!uiResult?.accepted) {
    throw new Error(
      `HSR could not trigger event '${eventName}' in session ${
        String(sessionId)
      } (${String(uiResult?.reason ?? 'rejected')}).`,
    );
  }
  await callHsr(connector, clientId, 'bts', hsrEnsureJsbCapture, {
    jsbChannel: HSR_CHANNEL_JSB,
    recordEvent: { viewId: uiResult.viewId ?? '', eventName, params },
  });
  return {
    type: 'invoke_resp',
    data: 'success',
    via: 'hsr',
    viewId: uiResult.viewId,
    event: eventName,
  };
}

export async function addManagedResourceMock(
  connector: Connector,
  clientId: string,
  config: {
    url: string;
    filePath?: string;
    redirectUrl?: string;
    resourceType?: ManagedResourceType;
    once?: boolean;
  },
): Promise<ManagedResourceMockSummary> {
  const url = config.url.trim();
  if (!url) throw new Error('Invalid option: --url must not be empty.');

  let stagedToken: string | undefined;
  let byteLength: number | undefined;
  if (config.filePath !== undefined) {
    const bytes = await fs.readFile(config.filePath);
    byteLength = bytes.byteLength;
    stagedToken = await stageBinaryToUi(connector, clientId, bytes);
  } else if (!config.redirectUrl?.trim()) {
    throw new Error('Provide either --file <path> or --redirect <url>.');
  }

  await callHsr(connector, clientId, 'ui', hsrEnsureUiObserver, {
    resourceChannel: HSR_CHANNEL_RESOURCE,
    captureResources: true,
  });

  return callHsr(connector, clientId, 'ui', hsrAddResourceMock, {
    id: `res_${randomUUID().slice(0, 8)}`,
    url,
    normalizedUrl: normalizeManagedTemplateUrl(url),
    resourceType: config.resourceType ?? 'any',
    action: stagedToken ? 'bytes' : 'redirect',
    ...(config.redirectUrl?.trim()
      ? { redirectUrl: config.redirectUrl.trim() }
      : {}),
    ...(byteLength === undefined ? {} : { byteLength }),
    ...(stagedToken === undefined ? {} : { stagedToken }),
    once: Boolean(config.once),
  });
}

export async function listManagedResourceMocks(
  connector: Connector,
  clientId: string,
): Promise<ManagedResourceMockSummary[]> {
  const st = await callHsr(connector, clientId, 'ui', hsrReadStore, {
    storeKey: MANAGED_STORE_KEY,
  });
  return st?.resourceMocks ?? [];
}

export async function clearManagedResourceMocks(
  connector: Connector,
  clientId: string,
  urlFilter?: string,
): Promise<Record<string, unknown>> {
  const removed = await callHsr(
    connector,
    clientId,
    'ui',
    hsrClearManagedState,
    {
      target: 'resourceMocks',
      ...(urlFilter === undefined
        ? {}
        : {
          filter: urlFilter,
          normFilter: normalizeManagedTemplateUrl(urlFilter),
        }),
    },
  );
  return {
    status: 'cleared',
    via: 'hsr',
    removed: removed ?? 0,
    ...(urlFilter === undefined ? {} : { url: urlFilter }),
  };
}

export async function clearManagedResourceLogs(
  connector: Connector,
  clientId: string,
): Promise<Record<string, unknown>> {
  const clearedCount = await callHsr(
    connector,
    clientId,
    'ui',
    hsrClearManagedState,
    { target: 'resourceLogs' },
  );
  return { status: 'cleared', via: 'hsr', clearedCount: clearedCount ?? 0 };
}

export function streamManagedResourceLogs(
  connector: Connector,
  clientId: string,
  options: {
    sessionId?: number;
    resourceType?: Exclude<ManagedResourceType, 'any'>;
    signal: AbortSignal;
    pollIntervalMs?: number;
    onLog: (log: ManagedResourceLogRecord) => void;
  },
): Promise<number> {
  return runManagedPushOrPollStream<ManagedResourceLogRecord>({
    connector,
    clientId,
    thread: 'ui',
    channel: HSR_CHANNEL_RESOURCE,
    kind: 'resource',
    ...(options.sessionId === undefined
      ? {}
      : { sessionId: options.sessionId }),
    ...(options.pollIntervalMs === undefined
      ? {}
      : { pollIntervalMs: options.pollIntervalMs }),
    signal: options.signal,
    async start(cdpSession) {
      const snap = (await callHsrOnSession(
        cdpSession,
        'ui',
        hsrEnsureUiObserver,
        {
          resourceChannel: HSR_CHANNEL_RESOURCE,
          startResourceWatch: {
            ...(options.sessionId === undefined
              ? {}
              : { sessionId: options.sessionId }),
          },
        },
        options.signal,
      )) as {
        targetViewId: string | null;
        pushSupported: boolean;
        snapshotSeq: number;
        logs: ManagedResourceLogRecord[];
      };
      return {
        targetViewId: snap.targetViewId,
        pushSupported: snap.pushSupported,
        snapshotSeq: snap.snapshotSeq,
        initial: snap.logs,
      };
    },
    emit(item, targetViewId) {
      if (targetViewId && item.viewId && item.viewId !== targetViewId) {
        return false;
      }
      if (options.resourceType && item.resourceType !== options.resourceType) {
        return false;
      }
      options.onLog(item);
      return true;
    },
  });
}

export async function setManagedViewConfig(
  connector: Connector,
  clientId: string,
  patch: ManagedViewConfigState,
): Promise<ManagedViewConfigState> {
  return (await callHsr(connector, clientId, 'ui', hsrSetViewConfig, {
    patch: patch as Record<string, unknown>,
  })) as ManagedViewConfigState;
}

export async function getManagedViewConfig(
  connector: Connector,
  clientId: string,
): Promise<ManagedViewConfigState | null> {
  const st = await callHsr(connector, clientId, 'ui', hsrReadStore, {
    storeKey: MANAGED_STORE_KEY,
  });
  return (st?.viewConfig as ManagedViewConfigState | null | undefined) ?? null;
}

export async function clearManagedViewConfig(
  connector: Connector,
  clientId: string,
): Promise<Record<string, unknown>> {
  await callHsr(connector, clientId, 'ui', hsrClearManagedState, {
    target: 'viewConfig',
  });
  return { status: 'cleared', via: 'hsr' };
}

export async function updateManagedViewport(
  connector: Connector,
  clientId: string,
  config: {
    sessionId?: number;
    width: number;
    height: number;
    widthMode?: ManagedViewportMode;
    heightMode?: ManagedViewportMode;
    needLayout?: boolean;
    lock?: boolean;
  },
): Promise<Record<string, unknown>> {
  const widthSpec = encodeAndroidMeasureSpec(
    config.width,
    config.widthMode ?? 'exact',
  );
  const heightSpec = encodeAndroidMeasureSpec(
    config.height,
    config.heightMode ?? 'exact',
  );
  const res = await callHsr(connector, clientId, 'ui', hsrOperateView, {
    ...(config.sessionId === undefined ? {} : { sessionId: config.sessionId }),
    action: 'viewport',
    viewport: {
      widthSpec,
      heightSpec,
      needLayout: config.needLayout ?? true,
      lock: Boolean(config.lock),
    },
  });
  if (!res?.accepted) {
    throw new Error(
      `HSR updateViewport failed (${String(res?.reason ?? 'rejected')}).`,
    );
  }
  return {
    status: 'updated',
    via: 'hsr',
    viewId: res.viewId,
    width: config.width,
    height: config.height,
    widthSpec,
    heightSpec,
    locked: Boolean(config.lock),
  };
}

export async function listManagedViewportLocks(
  connector: Connector,
  clientId: string,
): Promise<ManagedViewportLockSummary[]> {
  const st = await callHsr(connector, clientId, 'ui', hsrReadStore, {
    storeKey: MANAGED_STORE_KEY,
  });
  return st?.viewportLocks ?? [];
}

export async function clearManagedViewportLocks(
  connector: Connector,
  clientId: string,
  sessionId?: number,
): Promise<Record<string, unknown>> {
  const removed = await callHsr(
    connector,
    clientId,
    'ui',
    hsrClearManagedState,
    {
      target: 'viewportLocks',
      ...(sessionId === undefined ? {} : { sessionId }),
    },
  );
  return { status: 'cleared', via: 'hsr', removed: removed ?? 0 };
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
  await callHsr(connector, clientId, 'ui', hsrEnsureUiObserver, {
    resourceChannel: HSR_CHANNEL_RESOURCE,
    captureViews: true,
  });
  const res = await callHsr(connector, clientId, 'ui', hsrOperateView, {
    ...(options.sessionId === undefined
      ? {}
      : { sessionId: options.sessionId }),
    action: 'reload',
    reloadOpts: {
      ...(options.data === undefined ? {} : { data: options.data }),
      ...(options.globalProps === undefined
        ? {}
        : { globalProps: options.globalProps }),
    },
  });
  if (!res?.accepted) {
    throw new Error(
      `HSR reloadTemplate failed (${String(res?.reason ?? 'rejected')}).`,
    );
  }
  return { status: 'reloaded', via: 'hsr', viewId: res.viewId, url: res.url };
}

export async function getManagedViewLifecycle(
  connector: Connector,
  clientId: string,
  options: {
    sessionId?: number;
    viewId?: string;
    includeDestroyed?: boolean;
    limit?: number;
  },
): Promise<Record<string, unknown>> {
  const record = await callHsr(connector, clientId, 'ui', hsrGetViewLifecycle, {
    ...(options.viewId === undefined ? {} : { viewId: options.viewId }),
    ...(options.sessionId === undefined
      ? {}
      : { sessionId: options.sessionId }),
    includeDestroyed: Boolean(options.includeDestroyed),
    ...(options.limit === undefined ? {} : { limit: options.limit }),
  });
  if (!record) {
    throw new Error(
      'No matching HSR View record found. Use list-sessions --via-hsr --include-destroyed to inspect retained views.',
    );
  }
  return record as unknown as Record<string, unknown>;
}

export function streamManagedViewLifecycle(
  connector: Connector,
  clientId: string,
  options: {
    sessionId?: number;
    viewId?: string;
    limit?: number;
    signal: AbortSignal;
    pollIntervalMs?: number;
    onEvent: (event: ManagedLiveLifecycleEvent) => void;
  },
): Promise<number> {
  return runManagedPushOrPollStream<ManagedLiveLifecycleEvent>({
    connector,
    clientId,
    thread: 'ui',
    channel: HSR_CHANNEL_LIFECYCLE,
    kind: 'lifecycle',
    ...(options.sessionId === undefined
      ? {}
      : { sessionId: options.sessionId }),
    ...(options.pollIntervalMs === undefined
      ? {}
      : { pollIntervalMs: options.pollIntervalMs }),
    signal: options.signal,
    async start(cdpSession) {
      const snap = await callHsrOnSession(
        cdpSession,
        'ui',
        hsrStartLifecycleWatch,
        {
          channel: HSR_CHANNEL_LIFECYCLE,
          ...(options.sessionId === undefined
            ? {}
            : { sessionId: options.sessionId }),
          ...(options.viewId === undefined ? {} : { viewId: options.viewId }),
          ...(options.limit === undefined ? {} : { limit: options.limit }),
        },
        options.signal,
      );
      return {
        targetViewId: snap.targetViewId,
        pushSupported: snap.pushSupported,
        snapshotSeq: snap.snapshotSeq,
        initial: snap.initial as unknown as ManagedLiveLifecycleEvent[],
      };
    },
    emit(item, targetViewId) {
      if (targetViewId && item.viewId !== targetViewId) return false;
      options.onEvent(item);
      return true;
    },
  });
}
