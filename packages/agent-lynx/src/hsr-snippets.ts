// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Self-contained functions serialized with `fn.toString()` and evaluated on
 * demand via `HSR.evaluate`.
 *
 * Keep exported functions free of runtime imports and module-scope variable
 * references so bundler output remains plain ES2022 JavaScript. Functions that
 * declare a second `h: HsrHelpers` parameter automatically receive the shared
 * helper bag from `createHsrHelpers`.
 */

export type ManagedPreviewDataKind = 'init-data' | 'global-props';
export type ManagedPreviewMockMode = 'merge' | 'replace' | 'null';
export type ManagedResourceType =
  | 'template'
  | 'lazyBundle'
  | 'frame'
  | 'externalJs'
  | 'any';

export interface HsrSub {
  dispose(): void;
}

export interface HsrChain {
  next(patch?: Record<string, unknown>): unknown;
  mock(payload?: Record<string, unknown>): unknown;
}

export interface HsrEvent {
  viewId?: string;
  viewURL?: string;
  origin?: string;
  resourceType?: string;
  request?: Record<string, unknown>;
  invocationId?: string;
  module?: string;
  method?: string;
  args?: unknown[];
  callbackIndices?: number[];
  opaqueIndices?: number[];
  value?: unknown;
  mocked?: boolean;
}

export interface HsrViewProxy {
  viewId: string;
  url?: string;
  available?: boolean;
  debugRouterSessionId?: number | null;
  loadURL(url: string, opts?: Record<string, unknown>): boolean;
  loadTemplate(opts: Record<string, unknown>): boolean;
  updateMetaData(meta: Record<string, unknown>): boolean;
  reloadTemplate(opts?: Record<string, unknown>): boolean;
  sendGlobalEvent(name: string, ...args: unknown[]): boolean;
  updateViewport(
    opts: { width: number; height: number; needLayout: boolean; },
  ): boolean;
  on?(event: string, fn: (...args: unknown[]) => void): void;
  off?(event: string, fn: (...args: unknown[]) => void): void;
}

export interface ManagedViewLifecycleEntry {
  name: string;
  code: number;
  message: string;
  timestamp: number;
}

export interface ManagedViewError {
  code: number;
  message: string;
  timestamp: number;
}

export interface HsrViewRecord {
  viewId: string;
  available: boolean;
  url: string;
  debugRouterSessionId?: number | null;
  createdAt?: number;
  destroyedAt?: number | null;
  lifecycleCount?: number;
  lastError?: ManagedViewError | null;
  lifecycle?: ManagedViewLifecycleEntry[];
}

export interface ManagedPreviewCacheRecord {
  payloadId: string;
  url: string;
  templateUrl: string;
  normalizedUrl: string;
  hasTemplateData: boolean;
  hasGlobalProps: boolean;
  initDataMode?: ManagedPreviewMockMode;
  globalPropsMode?: ManagedPreviewMockMode;
  templateData?: Record<string, unknown> | null;
  globalProps?: Record<string, unknown> | null;
  receivedAt: number;
  expireAt: number;
  hits?: number;
}

export interface ManagedResourceMockSummary {
  id: string;
  url: string;
  normalizedUrl: string;
  resourceType: ManagedResourceType;
  action: 'bytes' | 'redirect';
  redirectUrl?: string;
  byteLength?: number;
  once: boolean;
  hits: number;
  createdAt: number;
}

export interface StoredResourceRule extends ManagedResourceMockSummary {
  bytes?: ArrayBuffer;
}

export interface ManagedJsbMockRuleSummary {
  id: string;
  target: string;
  module?: string;
  sessionViewId?: string;
  hasReturnValue: boolean;
  returnValue?: unknown;
  hasCallback: boolean;
  callbackArgs?: unknown[];
  callbackIndex?: number;
  delayMs: number;
  match?: Record<string, unknown>;
  stubMissingModule: boolean;
  once: boolean;
  hits: number;
  createdAt: number;
}

export interface StoredJsbMockRule extends ManagedJsbMockRuleSummary {
  stubModule?: string;
  stubMethod?: string;
}

export interface ManagedJsbRewriteRuleSummary {
  id: string;
  target: string;
  module?: string;
  sessionViewId?: string;
  redirectMethod?: string;
  patchArgs?: Record<string, unknown>;
  hasPatchResult: boolean;
  patchResult?: unknown;
  patchCallback?: unknown;
  delayCallbackMs: number;
  match?: Record<string, unknown>;
  once: boolean;
  hits: number;
  createdAt: number;
}

export interface ManagedViewportLockSummary {
  viewId: string;
  widthSpec: number;
  heightSpec: number;
  hits: number;
}

interface HsrStore {
  attachedAt: number;
  subs: Record<string, HsrSub | null>;
  staged?: Record<string, string>;
  viewConfig?: Record<string, unknown> | null;
  viewportLocks?: Record<string, ManagedViewportLockSummary>;
  previewMocks?: Record<string, ManagedPreviewCacheRecord>;
  resourceMocks?: Record<string, StoredResourceRule>;
  redirects?: Record<string, { from: string; to: string; }>;
  replacedProps?: Record<string, boolean>;
  views?: Record<
    string,
    {
      viewId: string;
      url: string;
      hasInitialData: boolean;
      initialData: Record<string, unknown>;
      hasGlobalProps: boolean;
      globalProps: Record<string, unknown>;
    }
  >;
  captureViews?: boolean;
  captureResources?: boolean;
  watchResources?: number;
  resSeq?: number;
  resourceLogs?: Array<Record<string, unknown>>;
  pushResourceLog?: (rec: Record<string, unknown>) => void;
  watchLifecycle?: number;
  lcSeq?: number;
  lifecycleLogs?: Array<Record<string, unknown>>;
  watchedProxies?: Set<string>;
  proxyOffs?: Array<[HsrViewProxy, string, (...a: unknown[]) => void]>;
  captureJsb?: boolean;
  watchJsb?: number;
  seq?: number;
  callSeq?: number;
  jsbLogs?: Array<Record<string, unknown>>;
  pendingByInv?: Map<string, Record<string, unknown>>;
  jsbMocks?: Record<string, StoredJsbMockRule>;
  jsbRewrites?: Record<string, ManagedJsbRewriteRuleSummary>;
  activeRewrites?: Map<string, ManagedJsbRewriteRuleSummary>;
  finalizeJsb?: (rec: Record<string, unknown>) => Record<string, unknown>;
}

interface HsrGlobal {
  hsrFramework?: {
    domain?: string;
    views?: {
      list(opts?: Record<string, unknown>): HsrViewRecord[];
      get(viewId: string, opts?: Record<string, unknown>): HsrViewRecord | null;
      getByDebugRouterSessionId(
        sid: number,
        opts?: Record<string, unknown>,
      ): HsrViewRecord | null;
      count(): { live: number; destroyed: number; };
    };
  };
  lynxViews?: {
    list(): HsrViewProxy[];
    get(viewId: string): HsrViewProxy | null;
    getByDebugRouterSessionId(sid: number): HsrViewProxy | null;
  };
  interceptor?: {
    on(
      event: string,
      fn: (...args: never[]) => unknown,
      opts?: { priority?: number | string; },
    ): HsrSub;
  };
  sendMessage?: (message: string) => void;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  [key: symbol]: HsrStore | string | undefined;
}

export function createHsrHelpers(storeKey: string) {
  const g = globalThis as unknown as HsrGlobal;
  const sym = Symbol.for(storeKey);
  const getStore = (): HsrStore | undefined => g[sym] as HsrStore | undefined;
  const ensureStore = (): HsrStore => {
    let st = getStore();
    if (!st) {
      st = {
        attachedAt: Date.now(),
        subs: Object.create(null) as Record<string, HsrSub | null>,
      };
      Object.defineProperty(g, sym, {
        value: st,
        enumerable: false,
        configurable: true,
      });
    }
    return st;
  };
  const isPlain = (v: unknown): v is Record<string, unknown> =>
    Boolean(
      v && typeof v === 'object' && !Array.isArray(v)
        && Object.prototype.toString.call(v) === '[object Object]',
    );
  const isArrBuf = (v: unknown): v is ArrayBuffer =>
    Object.prototype.toString.call(v) === '[object ArrayBuffer]';
  const clone = <T>(v: T): T =>
    v === undefined
      ? v
      : (JSON.parse(
        JSON.stringify(v, (_k, x: unknown) =>
          isArrBuf(x)
            ? { __byteLength: x.byteLength }
            : typeof x === 'number' && !Number.isFinite(x)
            ? String(x)
            : x),
      ) as T);
  const subOn = (
    event: string,
    fn: (ev: HsrEvent, chain: HsrChain) => unknown,
    priority?: number,
  ): HsrSub | null => {
    if (typeof g.interceptor?.on !== 'function') return null;
    if (!priority) {
      return g.interceptor.on(event, fn as (...a: never[]) => unknown);
    }
    try {
      return g.interceptor.on(event, fn as (...a: never[]) => unknown, {
        priority,
      });
    } catch (err) {
      if (err instanceof TypeError) {
        return g.interceptor.on(event, fn as (...a: never[]) => unknown);
      }
      throw err;
    }
  };
  const matchUrl = <T extends { url: string; normalizedUrl: string; }>(
    mapObj: Record<string, T> | undefined,
    rawUrl: string,
  ): T[] => {
    if (!rawUrl || !mapObj) return [];
    const m = !/^https?:|^file:/iu.test(rawUrl)
      ? /[?&]s?url=([^&#]+)/iu.exec(rawUrl)
      : null;
    let decoded = rawUrl;
    if (m?.[1]) {
      try {
        decoded = decodeURIComponent(m[1]);
      } catch {
        decoded = m[1];
      }
    }
    const norm = decoded.split('#')[0]!.split('?')[0]!;
    const subs: Array<{ r: T; len: number; }> = [];
    const exact: T[] = [];
    for (const r of Object.values(mapObj)) {
      if (r.url === rawUrl || (norm && r.normalizedUrl === norm)) exact.push(r);
      else if (
        r.normalizedUrl
        && (norm.includes(r.normalizedUrl) || rawUrl.includes(r.normalizedUrl))
      ) {
        subs.push({ r, len: r.normalizedUrl.length });
      }
    }
    subs.sort((a, b) => a.len - b.len);
    return [...subs.map(s => s.r), ...exact];
  };
  const subsetMatch = (actual: unknown, expected: unknown): boolean => {
    if (expected === actual) return true;
    if (expected === null || typeof expected !== 'object') return false;
    if (Array.isArray(expected)) {
      return Array.isArray(actual) && actual.length === expected.length
        && expected.every((item, idx) => subsetMatch(actual[idx], item));
    }
    if (!actual || typeof actual !== 'object' || Array.isArray(actual)) {
      return false;
    }
    const actObj = actual as Record<string, unknown>;
    const expObj = expected as Record<string, unknown>;
    return Object.keys(expObj).every(k =>
      k in actObj && subsetMatch(actObj[k], expObj[k])
    );
  };
  const parseJsb = (
    ev: HsrEvent,
    overrideMethod?: string,
    overrideArgs?: unknown[],
  ) => {
    const method = overrideMethod ?? String(ev.method ?? '');
    const args = overrideArgs ?? (Array.isArray(ev.args) ? ev.args : []);
    const protectedSet = new Set([
      ...(ev.callbackIndices ?? []),
      ...(ev.opaqueIndices ?? []),
    ]);
    const isBridge = ev.module === 'bridge'
      && (method === 'call' || method === 'callSync')
      && typeof args[0] === 'string';
    const methodName = isBridge
      ? (args[0] as string)
      : `${String(ev.module ?? '')}.${method}`;
    const dataArgs = args.filter((_, i) => !protectedSet.has(i));
    const rawArg = isBridge
      ? (args.length >= 2 && !protectedSet.has(1) ? args[1] : {})
      : (dataArgs.length === 0
        ? {}
        : dataArgs.length === 1
        ? dataArgs[0]
        : dataArgs);
    const unpacked = isPlain(rawArg) && isPlain(rawArg['data'])
        && ('containerID' in rawArg || 'protocolVersion' in rawArg
          || 'namespace' in rawArg
          || Object.keys(rawArg).length === 1)
      ? rawArg['data']
      : rawArg;
    return { args, protectedSet, isBridge, methodName, unpacked };
  };
  const resolveSession = (
    sid: number,
  ): { viewId: string; url: string; createdAt?: number; } | null => {
    const rec = g.hsrFramework?.views?.getByDebugRouterSessionId?.(sid, {
      includeLifecycle: false,
    });
    if (rec?.viewId !== undefined) {
      return {
        viewId: String(rec.viewId),
        url: String(rec.url ?? ''),
        ...(typeof rec.createdAt === 'number'
          ? { createdAt: rec.createdAt }
          : {}),
      };
    }
    const p = g.lynxViews?.getByDebugRouterSessionId?.(sid);
    return p?.viewId !== undefined
      ? { viewId: String(p.viewId), url: String(p.url ?? '') }
      : null;
  };
  const consumeBinary = (token: string): ArrayBuffer => {
    const st = getStore();
    const raw = st?.staged?.[token] ?? '';
    if (st?.staged) delete st.staged[token];
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes.buffer;
  };
  return {
    g,
    sym,
    getStore,
    ensureStore,
    isPlain,
    isArrBuf,
    clone,
    subOn,
    matchUrl,
    subsetMatch,
    parseJsb,
    resolveSession,
    consumeBinary,
  };
}

export type HsrHelpers = ReturnType<typeof createHsrHelpers>;

export function hsrProbeThread(arg: {
  thread: 'bts' | 'mts' | 'ui';
  storeKey: string;
  probeKey: string;
  probeVal: string;
}) {
  const g = globalThis as unknown as HsrGlobal;
  Object.defineProperty(g, Symbol.for(arg.probeKey), {
    value: arg.probeVal,
    enumerable: false,
    writable: true,
    configurable: true,
  });
  const st = g[Symbol.for(arg.storeKey)] as HsrStore | undefined;
  const activeRuleCount = !st
    ? 0
    : arg.thread === 'ui'
    ? Object.keys(st.previewMocks ?? {}).length
      + Object.keys(st.resourceMocks ?? {}).length
      + Object.keys(st.viewportLocks ?? {}).length + (st.viewConfig ? 1 : 0)
    : arg.thread === 'bts'
    ? Object.keys(st.jsbMocks ?? {}).length
      + Object.keys(st.jsbRewrites ?? {}).length
    : 0;
  return {
    domain: g.hsrFramework?.domain ? String(g.hsrFramework.domain) : arg.thread,
    sendMessageSupported: typeof g.sendMessage === 'function',
    managedInitialized: Boolean(st),
    activeRuleCount,
    views:
      arg.thread === 'ui' && typeof g.hsrFramework?.views?.count === 'function'
        ? g.hsrFramework.views.count()
        : null,
  };
}

export function hsrCheckOrClearProbe(
  arg: { probeKey: string; expected?: string; clear?: boolean; },
): boolean {
  const g = globalThis as unknown as HsrGlobal;
  const sym = Symbol.for(arg.probeKey);
  if (arg.clear) {
    delete g[sym];
    return true;
  }
  return g[sym] !== arg.expected;
}

export function hsrReadStore(arg: { storeKey: string; }) {
  const st = (globalThis as unknown as HsrGlobal)[Symbol.for(arg.storeKey)] as
    | HsrStore
    | undefined;
  if (!st) return null;
  return {
    ...(st.previewMocks
      ? { previewMocks: Object.values(st.previewMocks) }
      : {}),
    ...(st.resourceMocks
      ? {
        resourceMocks: Object.values(st.resourceMocks).map((
          { bytes: _b, ...rest },
        ) => rest),
      }
      : {}),
    viewConfig: st.viewConfig ?? null,
    ...(st.viewportLocks
      ? { viewportLocks: Object.values(st.viewportLocks) }
      : {}),
    ...(st.jsbMocks ? { jsbMocks: Object.values(st.jsbMocks) } : {}),
    ...(st.jsbRewrites ? { jsbRewrites: Object.values(st.jsbRewrites) } : {}),
  };
}

export function hsrResetStore(arg: { storeKey: string; }): boolean {
  const g = globalThis as unknown as HsrGlobal;
  const sym = Symbol.for(arg.storeKey);
  const st = g[sym] as HsrStore | undefined;
  if (!st) return false;
  for (const [proxy, ev, fn] of st.proxyOffs ?? []) {
    try {
      proxy.off?.(ev, fn);
    } catch {
      // Ignore detach errors.
    }
  }
  for (const key of Object.keys(st.subs)) {
    try {
      st.subs[key]?.dispose();
    } catch {
      // Ignore dispose errors.
    }
    st.subs[key] = null;
  }
  st.pendingByInv?.clear();
  st.activeRewrites?.clear();
  delete g[sym];
  return true;
}

export function hsrListViews(
  arg: {
    includeDestroyed: boolean;
    includeLifecycle: boolean;
    limit?: number;
  },
): { source: 'framework' | 'proxies' | 'none'; items: HsrViewRecord[]; } {
  const g = globalThis as unknown as HsrGlobal;
  if (typeof g.hsrFramework?.views?.list === 'function') {
    return {
      source: 'framework' as const,
      items: g.hsrFramework.views.list({
        includeDestroyed: arg.includeDestroyed,
        includeLifecycle: arg.includeLifecycle,
        ...(arg.limit === undefined ? {} : { limit: arg.limit }),
      }) ?? [],
    };
  }
  if (typeof g.lynxViews?.list === 'function') {
    const items = (g.lynxViews.list() ?? [])
      .filter(p => Boolean(p?.available))
      .map(p => ({
        viewId: String(p.viewId),
        available: true,
        url: String(p.url ?? ''),
        debugRouterSessionId: p.debugRouterSessionId ?? null,
      }));
    return { source: 'proxies' as const, items };
  }
  return { source: 'none' as const, items: [] as HsrViewRecord[] };
}

export function hsrGetViewLifecycle(arg: {
  viewId?: string;
  sessionId?: number;
  includeDestroyed: boolean;
  limit?: number;
}): HsrViewRecord | null {
  const fw = (globalThis as unknown as HsrGlobal).hsrFramework?.views;
  if (!fw) return null;
  const opts = {
    includeLifecycle: true,
    ...(arg.limit === undefined ? {} : { lifecycleLimit: arg.limit }),
  };
  if (arg.viewId) return fw.get(arg.viewId, opts);
  if (arg.sessionId !== undefined) {
    return fw.getByDebugRouterSessionId(arg.sessionId, opts);
  }
  return (fw.list({
    includeDestroyed: arg.includeDestroyed,
    includeLifecycle: true,
    limit: 1,
  }) ?? [])[0] ?? null;
}

export function hsrStageBinaryChunk(
  arg: { token: string; chunk: string; },
  h: HsrHelpers,
): number {
  const staged =
    (h.ensureStore().staged ??= Object.create(null) as Record<string, string>);
  staged[arg.token] = (staged[arg.token] ?? '') + arg.chunk;
  return staged[arg.token]!.length;
}

export function hsrSetViewConfig(
  arg: { patch: Record<string, unknown>; },
  h: HsrHelpers,
): Record<string, unknown> {
  const st = h.ensureStore();
  const prev = st.viewConfig ?? { hits: 0 };
  const merged: Record<string, unknown> = { ...prev, ...arg.patch };
  if (prev['lynxViewConfig'] || arg.patch['lynxViewConfig']) {
    merged['lynxViewConfig'] = {
      ...(prev['lynxViewConfig'] as Record<string, string> | undefined),
      ...(arg.patch['lynxViewConfig'] as Record<string, string> | undefined),
    };
  }
  st.viewConfig = merged;
  st.subs['viewCreate'] ??= h.subOn('view.create', (event, chain) => {
    const cfg = st.viewConfig;
    if (!cfg) return chain.next();
    const { hits: _hits, ...copy } = h.clone(cfg);
    if (
      copy['lynxViewConfig'] && h.isPlain(event.request?.['lynxViewConfig'])
    ) {
      copy['lynxViewConfig'] = {
        ...event.request['lynxViewConfig'],
        ...(copy['lynxViewConfig'] as object),
      };
    }
    cfg['hits'] = (Number(cfg['hits']) || 0) + 1;
    return Object.keys(copy).length > 0 ? chain.next(copy) : chain.next();
  });
  return merged;
}

export function hsrOperateView(
  arg: {
    sessionId?: number;
    action: 'reload' | 'viewport' | 'sendEvent' | 'updateMeta' | 'open';
    reloadOpts?: {
      data?: Record<string, unknown>;
      globalProps?: Record<string, unknown>;
    };
    viewport?: {
      widthSpec: number;
      heightSpec: number;
      needLayout: boolean;
      lock: boolean;
    };
    event?: { name: string; args: unknown[]; };
    meta?: { kind: ManagedPreviewDataKind; payload: Record<string, unknown>; };
    open?: {
      url: string;
      stagedToken?: string;
      initialData?: Record<string, unknown>;
      globalProps?: Record<string, unknown>;
    };
  },
  h: HsrHelpers,
) {
  let proxy: HsrViewProxy | null = null;
  if (arg.sessionId !== undefined) {
    proxy = h.g.lynxViews?.getByDebugRouterSessionId?.(arg.sessionId) ?? null;
    if (!proxy) {
      const rec = h.resolveSession(arg.sessionId);
      if (rec) proxy = h.g.lynxViews?.get?.(rec.viewId) ?? null;
    }
  } else {
    const live = (h.g.lynxViews?.list?.() ?? []).filter(p =>
      Boolean(p?.available)
    );
    proxy = live[live.length - 1] ?? null;
  }

  if (!proxy) {
    if (arg.open?.stagedToken) h.consumeBinary(arg.open.stagedToken);
    return {
      accepted: false,
      reason: arg.action === 'open' ? 'no-live-view' : 'no-view',
    };
  }

  const viewId = String(proxy.viewId);
  const url = String(proxy.url ?? '');

  if (arg.action === 'reload') {
    const opts = arg.reloadOpts && Object.keys(arg.reloadOpts).length > 0
      ? arg.reloadOpts
      : undefined;
    return {
      accepted: Boolean(
        opts ? proxy.reloadTemplate(opts) : proxy.reloadTemplate(),
      ),
      viewId,
      url,
    };
  }
  if (arg.action === 'viewport' && arg.viewport) {
    const accepted = Boolean(
      proxy.updateViewport({
        width: arg.viewport.widthSpec,
        height: arg.viewport.heightSpec,
        needLayout: arg.viewport.needLayout,
      }),
    );
    if (arg.viewport.lock) {
      const st = h.ensureStore();
      const locks = (st.viewportLocks ??= Object.create(null) as Record<
        string,
        ManagedViewportLockSummary
      >);
      locks[viewId] = {
        viewId,
        widthSpec: arg.viewport.widthSpec,
        heightSpec: arg.viewport.heightSpec,
        hits: 0,
      };
      st.subs['viewport'] ??= h.subOn('view.updateViewport', (ev, chain) => {
        const lk = st.viewportLocks?.[String(ev.viewId ?? '')];
        if (!lk) return chain.next();
        lk.hits += 1;
        return chain.next({ width: lk.widthSpec, height: lk.heightSpec });
      });
    }
    return { accepted, viewId, url };
  }
  if (arg.action === 'sendEvent' && arg.event) {
    return {
      accepted: Boolean(
        proxy.sendGlobalEvent(arg.event.name, ...arg.event.args),
      ),
      viewId,
      url,
    };
  }
  if (arg.action === 'updateMeta' && arg.meta) {
    const accepted = Boolean(proxy.updateMetaData(arg.meta.payload));
    const views = h.getStore()?.views;
    if (accepted && views) {
      const entry = (views[viewId] ??= {
        viewId,
        url,
        hasInitialData: false,
        initialData: {},
        hasGlobalProps: false,
        globalProps: {},
      });
      if (arg.meta.kind === 'init-data') {
        entry.hasInitialData = true;
        entry.initialData = {
          ...entry.initialData,
          ...(arg.meta.payload['updateData'] as Record<string, unknown>),
        };
      } else {
        entry.hasGlobalProps = true;
        entry.globalProps = {
          ...entry.globalProps,
          ...(arg.meta.payload['globalProps'] as Record<string, unknown>),
        };
      }
    }
    return { accepted, viewId, url };
  }
  if (arg.action === 'open' && arg.open) {
    const accepted = arg.open.stagedToken
      ? Boolean(
        proxy.loadTemplate({
          template: h.consumeBinary(arg.open.stagedToken),
          url: arg.open.url,
          ...(arg.open.initialData
            ? { initialData: arg.open.initialData }
            : {}),
          ...(arg.open.globalProps
            ? { globalProps: arg.open.globalProps }
            : {}),
        }),
      )
      : (() => {
        const opts = {
          ...(arg.open.initialData ? { data: arg.open.initialData } : {}),
          ...(arg.open.globalProps
            ? { globalProps: arg.open.globalProps }
            : {}),
        };
        return Boolean(
          Object.keys(opts).length > 0
            ? proxy.loadURL(arg.open.url, opts)
            : proxy.loadURL(arg.open.url),
        );
      })();
    return {
      accepted,
      viewId,
      sessionId: typeof proxy.debugRouterSessionId === 'number'
        ? proxy.debugRouterSessionId
        : null,
      url: arg.open.url,
    };
  }
  return { accepted: false, reason: 'invalid-action' };
}

export function hsrEnsureUiObserver(
  arg: {
    resourceChannel: string;
    captureViews?: boolean;
    captureResources?: boolean;
    readViewData?: { sessionId: number; kind: ManagedPreviewDataKind; };
    startResourceWatch?: { sessionId?: number; };
  },
  h: HsrHelpers,
) {
  const st = h.ensureStore();
  const views =
    (st.views ??= Object.create(null) as NonNullable<HsrStore['views']>);
  const redirects = (st.redirects ??= Object.create(null) as NonNullable<
    HsrStore['redirects']
  >);
  const replacedProps =
    (st.replacedProps ??= Object.create(null) as NonNullable<
      HsrStore['replacedProps']
    >);
  const resourceLogs = (st.resourceLogs ??= []);
  st.resSeq ??= 0;
  st.watchResources ??= 0;

  if (arg.captureViews || arg.readViewData) st.captureViews = true;
  if (arg.captureResources || arg.startResourceWatch) {
    st.captureResources = true;
  }
  if (arg.startResourceWatch) st.watchResources += 1;

  st.pushResourceLog ??= (rec) => {
    resourceLogs.push(rec);
    if (resourceLogs.length > 500) resourceLogs.shift();
    if ((st.watchResources ?? 0) > 0 && typeof h.g.sendMessage === 'function') {
      try {
        h.g.sendMessage(
          JSON.stringify({
            channel: arg.resourceChannel,
            seq: rec['seq'],
            viewId: rec['viewId'],
            data: rec,
          }),
        );
      } catch {
        // Ignore push errors.
      }
    }
  };

  if (st.captureViews || st.captureResources) {
    st.subs['loadObserve'] ??= h.subOn('view.loadTemplate', (event, chain) => {
      const req = h.isPlain(event.request) ? event.request : {};
      const viewId = typeof event.viewId === 'string' ? event.viewId : '';
      const rawUrl = typeof req['url'] === 'string'
        ? req['url']
        : String(event.viewURL ?? '');
      if (viewId && st.captureViews) {
        const entry = (views[viewId] ??= {
          viewId,
          url: rawUrl,
          hasInitialData: false,
          initialData: {},
          hasGlobalProps: false,
          globalProps: {},
        });
        if (rawUrl) entry.url = rawUrl;
        if (replacedProps[viewId]) {
          entry.globalProps = {};
          delete replacedProps[viewId];
        }
        entry.hasInitialData = true;
        entry.initialData = h.isPlain(req['initialData'])
          ? h.clone(req['initialData'])
          : {};
        entry.hasGlobalProps = true;
        if (h.isPlain(req['globalProps'])) {
          entry.globalProps = {
            ...entry.globalProps,
            ...h.clone(req['globalProps']),
          };
        }
      }
      if (st.captureResources || (st.watchResources ?? 0) > 0) {
        const src = h.isPlain(req['source']) ? req['source'] : {};
        const redir = viewId ? redirects[viewId] : undefined;
        if (viewId) delete redirects[viewId];
        const seq = (st.resSeq = (st.resSeq ?? 0) + 1);
        st.pushResourceLog!({
          seq,
          viewId,
          viewURL: String(event.viewURL ?? ''),
          url: redir && redir.to === rawUrl ? redir.from : rawUrl,
          resourceType: 'template',
          action: src['kind'] === 'bytes'
            ? 'mock'
            : redir && redir.to === rawUrl
            ? 'redirect'
            : 'proceed',
          resolvedUrl: rawUrl,
          ...(h.isArrBuf(src['bytes'])
            ? { byteLength: src['bytes'].byteLength }
            : typeof src['size'] === 'number'
            ? { byteLength: src['size'] }
            : {}),
          timestamp: Date.now(),
        });
      }
      return chain.next();
    }, 1000);
  }

  if (st.captureViews) {
    st.subs['updateObserve'] ??= h.subOn(
      'view.updateMetaData',
      (event, chain) => {
        const req = h.isPlain(event.request) ? event.request : {};
        const viewId = typeof event.viewId === 'string' ? event.viewId : '';
        if (viewId && st.captureViews) {
          const entry = (views[viewId] ??= {
            viewId,
            url: String(event.viewURL ?? ''),
            hasInitialData: false,
            initialData: {},
            hasGlobalProps: false,
            globalProps: {},
          });
          if (replacedProps[viewId]) {
            entry.globalProps = {};
            delete replacedProps[viewId];
          }
          if (h.isPlain(req['updateData'])) {
            entry.hasInitialData = true;
            entry.initialData = {
              ...entry.initialData,
              ...h.clone(req['updateData']),
            };
          }
          if (req['globalProps'] !== undefined) {
            entry.hasGlobalProps = true;
            entry.globalProps = req['globalProps'] === null
              ? {}
              : h.isPlain(req['globalProps'])
              ? { ...entry.globalProps, ...h.clone(req['globalProps']) }
              : entry.globalProps;
          }
        }
        return chain.next();
      },
      1000,
    );
  }

  if (st.captureResources || st.watchResources > 0) {
    st.subs['resObserve'] ??= h.subOn('resource.fetch', (event, chain) => {
      if (st.captureResources || (st.watchResources ?? 0) > 0) {
        const url = typeof event.request?.['url'] === 'string'
          ? event.request['url']
          : '';
        const viewId = String(event.viewId ?? '');
        const key = `${viewId}:${url}`;
        const redir = redirects[key];
        if (redir) delete redirects[key];
        const seq = (st.resSeq = (st.resSeq ?? 0) + 1);
        st.pushResourceLog!({
          seq,
          viewId,
          viewURL: String(event.viewURL ?? ''),
          url: redir ? redir.from : url,
          resourceType: String(event.resourceType ?? 'lazyBundle'),
          action: redir ? 'redirect' : 'proceed',
          resolvedUrl: url,
          timestamp: Date.now(),
        });
      }
      return chain.next();
    }, 1000);
  }

  if (arg.readViewData) {
    const resolved = h.resolveSession(arg.readViewData.sessionId);
    if (!resolved) return { ok: false, reason: 'no-view' };
    const rec = views[resolved.viewId];
    const hasFlag = arg.readViewData.kind === 'init-data'
      ? rec?.hasInitialData
      : rec?.hasGlobalProps;
    if (!hasFlag || !rec) {
      return {
        ok: false,
        reason: 'no-record',
        viewId: resolved.viewId,
        url: resolved.url,
      };
    }
    return {
      ok: true,
      viewId: resolved.viewId,
      url: resolved.url,
      data: arg.readViewData.kind === 'init-data'
        ? rec.initialData
        : rec.globalProps,
    };
  }

  if (arg.startResourceWatch) {
    const resolved = arg.startResourceWatch.sessionId !== undefined
      ? h.resolveSession(arg.startResourceWatch.sessionId)
      : null;
    return {
      targetViewId: resolved ? resolved.viewId : null,
      pushSupported: typeof h.g.sendMessage === 'function',
      snapshotSeq: st.resSeq,
      logs: resourceLogs.slice(),
    };
  }

  return { ok: true };
}

export function hsrAddPreviewMock(
  arg: {
    key: string;
    defaultPayloadId: string;
    url: string;
    kind: ManagedPreviewDataKind;
    mode: ManagedPreviewMockMode;
    data: Record<string, unknown> | null;
    now: number;
  },
  h: HsrHelpers,
): string {
  const st = h.ensureStore();
  const previewMocks = (st.previewMocks ??= Object.create(null) as Record<
    string,
    ManagedPreviewCacheRecord
  >);
  const replacedProps =
    (st.replacedProps ??= Object.create(null) as Record<string, boolean>);
  const prev = previewMocks[arg.key];
  const payloadId = prev?.payloadId ?? arg.defaultPayloadId;
  previewMocks[arg.key] = {
    payloadId,
    url: arg.url,
    templateUrl: arg.url,
    normalizedUrl: arg.key,
    hasTemplateData: arg.kind === 'init-data'
      ? true
      : Boolean(prev?.hasTemplateData),
    hasGlobalProps: arg.kind === 'global-props'
      ? true
      : Boolean(prev?.hasGlobalProps),
    ...(arg.kind === 'init-data'
      ? {
        initDataMode: arg.mode,
        templateData: arg.mode === 'null' ? null : arg.data,
      }
      : prev?.hasTemplateData
      ? {
        ...(prev.initDataMode ? { initDataMode: prev.initDataMode } : {}),
        ...(prev.templateData !== undefined
          ? { templateData: prev.templateData }
          : {}),
      }
      : {}),
    ...(arg.kind === 'global-props'
      ? {
        globalPropsMode: arg.mode,
        globalProps: arg.mode === 'null' ? null : arg.data,
      }
      : prev?.hasGlobalProps
      ? {
        ...(prev.globalPropsMode
          ? { globalPropsMode: prev.globalPropsMode }
          : {}),
        ...(prev.globalProps !== undefined
          ? { globalProps: prev.globalProps }
          : {}),
      }
      : {}),
    receivedAt: arg.now,
    expireAt: 0,
    ...(typeof prev?.hits === 'number' ? { hits: prev.hits } : {}),
  };

  st.subs['loadRule'] ??= h.subOn('view.loadTemplate', (event, chain) => {
    const req = h.isPlain(event.request) ? event.request : {};
    if (
      event.origin !== 'host'
      && !(event.origin === 'host-script' && req['initialData'] == null
        && req['globalProps'] == null)
    ) {
      return chain.next();
    }
    const viewId = typeof event.viewId === 'string' ? event.viewId : '';
    const rawUrl = typeof req['url'] === 'string'
      ? req['url']
      : String(event.viewURL ?? '');
    const prevProps = st.views?.[viewId]?.globalProps;
    let hasInit = false;
    let nextInit: Record<string, unknown> | null = null;
    let hasProps = false;
    let nextProps: Record<string, unknown> | null = null;
    for (const rule of h.matchUrl(st.previewMocks, rawUrl)) {
      let hit = false;
      if (rule.hasTemplateData) {
        hit = true;
        const mode = rule.initDataMode ?? 'replace';
        if (mode === 'null') {
          hasInit = true;
          nextInit = null;
        } else if (mode === 'merge' && h.isPlain(rule.templateData)) {
          const base: Record<string, unknown> = hasInit && h.isPlain(nextInit)
            ? nextInit
            : (h.isPlain(req['initialData']) ? req['initialData'] : {});
          nextInit = { ...h.clone(base), ...h.clone(rule.templateData) };
          hasInit = true;
        } else if (h.isPlain(rule.templateData)) {
          nextInit = h.clone(rule.templateData);
          hasInit = true;
        }
      }
      if (rule.hasGlobalProps) {
        hit = true;
        const mode = rule.globalPropsMode ?? 'merge';
        if (mode === 'null' || mode === 'replace') {
          hasProps = true;
          nextProps = mode === 'null'
            ? null
            : (h.isPlain(rule.globalProps) ? h.clone(rule.globalProps) : null);
          if (viewId) replacedProps[viewId] = true;
        } else if (h.isPlain(rule.globalProps)) {
          const base: Record<string, unknown> = hasProps && h.isPlain(nextProps)
            ? nextProps
            : {
              ...(h.isPlain(prevProps) ? prevProps : {}),
              ...(h.isPlain(req['globalProps']) ? req['globalProps'] : {}),
            };
          nextProps = { ...h.clone(base), ...h.clone(rule.globalProps) };
          hasProps = true;
        }
      }
      if (hit) rule.hits = (rule.hits ?? 0) + 1;
    }
    const patch = {
      ...(hasInit ? { initialData: nextInit } : {}),
      ...(hasProps ? { globalProps: nextProps } : {}),
    };
    return Object.keys(patch).length > 0 ? chain.next(patch) : chain.next();
  });

  st.subs['updateRule'] ??= h.subOn('view.updateMetaData', (event, chain) => {
    const req = h.isPlain(event.request) ? event.request : {};
    if (event.origin !== 'host' || req['globalProps'] === undefined) {
      return chain.next();
    }
    const viewId = typeof event.viewId === 'string' ? event.viewId : '';
    const rawUrl = String(event.viewURL || st.views?.[viewId]?.url || '');
    let hasProps = false;
    let nextProps: Record<string, unknown> | null = null;
    for (const rule of h.matchUrl(st.previewMocks, rawUrl)) {
      if (!rule.hasGlobalProps) continue;
      rule.hits = (rule.hits ?? 0) + 1;
      const mode = rule.globalPropsMode ?? 'merge';
      if (mode === 'null' || mode === 'replace') {
        hasProps = true;
        nextProps = mode === 'null'
          ? null
          : (h.isPlain(rule.globalProps) ? h.clone(rule.globalProps) : null);
        if (viewId) replacedProps[viewId] = true;
      } else if (h.isPlain(rule.globalProps)) {
        const base: Record<string, unknown> = hasProps && h.isPlain(nextProps)
          ? nextProps
          : (h.isPlain(req['globalProps']) ? req['globalProps'] : {});
        nextProps = { ...h.clone(base), ...h.clone(rule.globalProps) };
        hasProps = true;
      }
    }
    return hasProps ? chain.next({ globalProps: nextProps }) : chain.next();
  });

  return payloadId;
}

export function hsrAddResourceMock(
  arg: {
    id: string;
    url: string;
    normalizedUrl: string;
    resourceType: ManagedResourceType;
    action: 'bytes' | 'redirect';
    redirectUrl?: string;
    byteLength?: number;
    stagedToken?: string;
    once: boolean;
  },
  h: HsrHelpers,
): ManagedResourceMockSummary {
  const st = h.ensureStore();
  const resourceMocks = (st.resourceMocks ??= Object.create(null) as Record<
    string,
    StoredResourceRule
  >);
  const redirects = (st.redirects ??= Object.create(null) as Record<
    string,
    { from: string; to: string; }
  >);
  const entry: StoredResourceRule = {
    id: arg.id,
    url: arg.url,
    normalizedUrl: arg.normalizedUrl,
    resourceType: arg.resourceType,
    action: arg.action,
    ...(arg.redirectUrl !== undefined ? { redirectUrl: arg.redirectUrl } : {}),
    ...(arg.byteLength !== undefined ? { byteLength: arg.byteLength } : {}),
    ...(arg.stagedToken ? { bytes: h.consumeBinary(arg.stagedToken) } : {}),
    once: arg.once,
    hits: 0,
    createdAt: Date.now(),
  };
  resourceMocks[entry.id] = entry;

  const findRule = (rawUrl: string, rType: string) =>
    [...h.matchUrl(st.resourceMocks, rawUrl)].reverse().find(r =>
      r.resourceType === 'any' || r.resourceType === rType
    );

  st.subs['resLoadRule'] ??= h.subOn('view.loadTemplate', (event, chain) => {
    const viewId = typeof event.viewId === 'string' ? event.viewId : '';
    const rawUrl = typeof event.request?.['url'] === 'string'
      ? event.request['url']
      : String(event.viewURL ?? '');
    const rule = findRule(rawUrl, 'template');
    if (!rule) return chain.next();
    rule.hits += 1;
    if (rule.once) delete st.resourceMocks![rule.id];
    if (rule.action === 'bytes' && rule.bytes) {
      return chain.next({ source: { kind: 'bytes', bytes: rule.bytes } });
    }
    if (rule.action === 'redirect' && rule.redirectUrl) {
      if (viewId) redirects[viewId] = { from: rawUrl, to: rule.redirectUrl };
      return chain.next({ url: rule.redirectUrl, source: { kind: 'url' } });
    }
    return chain.next();
  }, -0.1);

  st.subs['resFetchRule'] ??= h.subOn('resource.fetch', (event, chain) => {
    const url = typeof event.request?.['url'] === 'string'
      ? event.request['url']
      : '';
    const rType = String(event.resourceType ?? 'lazyBundle');
    const viewId = String(event.viewId ?? '');
    const rule = findRule(url, rType);
    if (!rule) return chain.next();
    rule.hits += 1;
    if (rule.once) delete st.resourceMocks![rule.id];
    if (rule.action === 'bytes' && rule.bytes) {
      if (st.pushResourceLog) {
        const seq = (st.resSeq = (st.resSeq ?? 0) + 1);
        st.pushResourceLog({
          seq,
          viewId,
          viewURL: String(event.viewURL ?? ''),
          url,
          resourceType: rType,
          action: 'mock',
          resolvedUrl: url,
          byteLength: rule.bytes.byteLength,
          timestamp: Date.now(),
        });
      }
      return chain.mock({ bytes: rule.bytes });
    }
    if (rule.action === 'redirect' && rule.redirectUrl) {
      redirects[`${viewId}:${rule.redirectUrl}`] = {
        from: url,
        to: rule.redirectUrl,
      };
      return chain.next({ url: rule.redirectUrl });
    }
    return chain.next();
  });

  const { bytes: _bytes, ...pub } = entry;
  return pub;
}

export function hsrStartLifecycleWatch(
  arg: {
    channel: string;
    sessionId?: number;
    viewId?: string;
    limit?: number;
  },
  h: HsrHelpers,
) {
  const st = h.ensureStore();
  st.watchLifecycle = (st.watchLifecycle ?? 0) + 1;
  st.lcSeq ??= 0;
  const lifecycleLogs = (st.lifecycleLogs ??= []);
  const watchedProxies = (st.watchedProxies ??= new Set<string>());
  const proxyOffs = (st.proxyOffs ??= []);

  const attachProxy = (proxy: HsrViewProxy | null | undefined): void => {
    if (!proxy?.available || typeof proxy.on !== 'function') return;
    const vid = String(proxy.viewId);
    if (watchedProxies.has(vid)) return;
    watchedProxies.add(vid);
    for (const evName of [
      'loadSuccess',
      'firstScreen',
      'pageUpdate',
      'dataUpdated',
      'error',
      'destroyed',
    ]) {
      const fn = (a?: unknown, b?: unknown) => {
        const seq = (st.lcSeq = (st.lcSeq ?? 0) + 1);
        const rec = {
          seq,
          viewId: vid,
          url: String(proxy.url ?? ''),
          name: evName,
          code: evName === 'error' && typeof a === 'number' ? a : 0,
          message: evName === 'error' && typeof b === 'string' ? b : '',
          timestamp: Date.now(),
        };
        lifecycleLogs.push(rec);
        if (lifecycleLogs.length > 500) lifecycleLogs.shift();
        if (
          (st.watchLifecycle ?? 0) > 0 && typeof h.g.sendMessage === 'function'
        ) {
          try {
            h.g.sendMessage(
              JSON.stringify({
                channel: arg.channel,
                seq,
                viewId: vid,
                data: rec,
              }),
            );
          } catch {
            // Ignore push errors.
          }
        }
        if (evName === 'destroyed') watchedProxies.delete(vid);
      };
      try {
        proxy.on(evName, fn);
        proxyOffs.push([proxy, evName, fn]);
      } catch {
        // Ignore attach errors.
      }
    }
  };

  if (!st.subs['viewCreated'] && typeof h.g.interceptor?.on === 'function') {
    const onCreated = (proxy: HsrViewProxy) => {
      if ((st.watchLifecycle ?? 0) > 0) attachProxy(proxy);
    };
    st.subs['viewCreated'] = h.g.interceptor.on(
      'view.created',
      onCreated as (...a: never[]) => unknown,
    );
  }
  for (const p of h.g.lynxViews?.list?.() ?? []) attachProxy(p);

  const targetViewId = arg.viewId
    ?? (arg.sessionId !== undefined
      ? h.resolveSession(arg.sessionId)?.viewId ?? null
      : null);
  let initial: Array<Record<string, unknown>> = [];
  if (targetViewId && typeof h.g.hsrFramework?.views?.get === 'function') {
    const rec = h.g.hsrFramework.views.get(targetViewId, {
      includeLifecycle: true,
      ...(arg.limit === undefined ? {} : { lifecycleLimit: arg.limit }),
    });
    if (Array.isArray(rec?.lifecycle)) {
      initial = rec.lifecycle.map((e, idx) => ({
        seq: idx,
        viewId: targetViewId,
        url: String(rec.url ?? ''),
        name: e.name,
        code: e.code,
        message: e.message,
        timestamp: e.timestamp,
      }));
    }
  }
  return {
    targetViewId,
    pushSupported: typeof h.g.sendMessage === 'function',
    snapshotSeq: st.lcSeq,
    initial,
  };
}

export function hsrEnsureJsbCapture(
  arg: {
    jsbChannel: string;
    recordEvent?: { viewId: string; eventName: string; params: unknown; };
    startWatch?: { sessionId: number; };
    resolveSessionId?: number;
  },
  h: HsrHelpers,
): Record<string, unknown> {
  if (arg.resolveSessionId !== undefined) {
    return {
      targetViewId: h.resolveSession(arg.resolveSessionId)?.viewId ?? null,
    };
  }
  const st = h.ensureStore();
  st.seq ??= 0;
  st.callSeq ??= 0;
  st.watchJsb ??= 0;
  const jsbLogs = (st.jsbLogs ??= []);
  const pendingByInv =
    (st.pendingByInv ??= new Map<string, Record<string, unknown>>());

  const finalize = (rec: Record<string, unknown>): Record<string, unknown> => {
    if (rec['finalized']) return rec;
    rec['finalized'] = true;
    const seq = (st.seq = (st.seq ?? 0) + 1);
    rec['seq'] = seq;
    if (rec['callId']) pendingByInv.delete(String(rec['callId']));
    jsbLogs.push(rec);
    if (jsbLogs.length > 500) jsbLogs.shift();
    if ((st.watchJsb ?? 0) > 0 && typeof h.g.sendMessage === 'function') {
      try {
        h.g.sendMessage(
          JSON.stringify({
            channel: arg.jsbChannel,
            seq,
            viewId: rec['viewId'],
            data: rec,
          }),
        );
      } catch {
        // Ignore push errors.
      }
    }
    return rec;
  };
  st.finalizeJsb = finalize;

  if (arg.recordEvent) {
    if (st.captureJsb) {
      const id = String(st.callSeq = (st.callSeq ?? 0) + 1);
      finalize({
        seq: 0,
        finalized: false,
        id,
        methodName: arg.recordEvent.eventName,
        callId: `event-${id}`,
        viewId: arg.recordEvent.viewId,
        source: 'Event',
        mock: '',
        startTime: Date.now(),
        hasCallbacks: false,
        response: h.clone(arg.recordEvent.params),
      });
    }
    return { ok: true };
  }

  st.captureJsb = true;
  if (arg.startWatch) st.watchJsb += 1;

  if (!st.subs['preCall']) {
    st.subs['preCall'] = h.subOn('jsb.call', (event, chain) => {
      if (st.captureJsb) {
        const meta = h.parseJsb(event);
        const seqId = String(st.callSeq = (st.callSeq ?? 0) + 1);
        const cid = String(event.invocationId || `call-${seqId}`);
        const hasCallbacks = Array.isArray(event.callbackIndices)
          && event.callbackIndices.length > 0;
        const rec: Record<string, unknown> = {
          seq: 0,
          finalized: false,
          id: seqId,
          methodName: meta.methodName,
          module: String(event.module ?? ''),
          rawMethod: String(event.method ?? ''),
          callId: cid,
          viewId: String(event.viewId ?? ''),
          source: 'Call',
          mock: '',
          startTime: Date.now(),
          hasCallbacks,
          request: h.isPlain(meta.unpacked)
            ? h.clone(meta.unpacked)
            : { args: h.clone(meta.unpacked) },
        };
        pendingByInv.set(cid, rec);
        if (hasCallbacks && typeof h.g.setTimeout === 'function') {
          try {
            h.g.setTimeout(() => {
              if (!rec['finalized']) finalize(rec);
            }, 750);
          } catch {
            // Ignore timer errors.
          }
        }
      }
      return chain.next();
    }, -1000);
    st.subs['postCall'] = h.subOn('jsb.call', (event, chain) => {
      const rec = event.invocationId
        ? pendingByInv.get(String(event.invocationId))
        : undefined;
      if (rec) {
        const meta = h.parseJsb(event);
        rec['methodName'] = meta.methodName;
        rec['request'] = h.isPlain(meta.unpacked)
          ? h.clone(meta.unpacked)
          : { args: h.clone(meta.unpacked) };
      }
      return chain.next();
    }, 1000);
    st.subs['postResult'] = h.subOn('jsb.result', (event, chain) => {
      const cid = event.invocationId ? String(event.invocationId) : '';
      const rec = cid ? pendingByInv.get(cid) : undefined;
      if (rec) {
        if (event.mocked === true) rec['mock'] = 'hsr';
        if (event.value !== undefined) {
          rec['response'] = h.clone(event.value);
          rec['endTime'] = Date.now();
        }
        if (!rec['hasCallbacks']) {
          rec['endTime'] ??= Date.now();
          st.activeRewrites?.delete(cid);
          finalize(rec);
        }
      }
      return chain.next();
    }, 1000);
    st.subs['postCallback'] = h.subOn('jsb.callback', (event, chain) => {
      const cid = event.invocationId ? String(event.invocationId) : '';
      const rec = cid ? pendingByInv.get(cid) : undefined;
      if (rec) {
        if (event.mocked === true) rec['mock'] = 'hsr';
        rec['endTime'] = Date.now();
        if (Array.isArray(event.args)) {
          rec['response'] = event.args.length === 1
            ? h.clone(event.args[0])
            : h.clone(event.args);
        }
        finalize(rec);
      }
      return chain.next();
    }, 1000);
  }

  if (arg.startWatch) {
    const now = Date.now();
    for (const rec of [...pendingByInv.values()]) {
      if (now - Number(rec['startTime']) >= 600) finalize(rec);
    }
    const resolved = h.resolveSession(arg.startWatch.sessionId);
    return {
      targetViewId: resolved ? resolved.viewId : null,
      createdBeforeCollector: Boolean(
        resolved && typeof resolved.createdAt === 'number'
          && resolved.createdAt < st.attachedAt,
      ),
      pushSupported: typeof h.g.sendMessage === 'function',
      snapshotSeq: st.seq,
      logs: jsbLogs.slice(),
    };
  }
  return { ok: true };
}

export function hsrAddJsbMock(
  arg: { sessionId?: number; rule: StoredJsbMockRule; },
  h: HsrHelpers,
): { ok: boolean; reason?: string; rule?: StoredJsbMockRule; } {
  const st = h.ensureStore();
  const rule = { ...arg.rule };
  if (arg.sessionId !== undefined) {
    const rec = h.resolveSession(arg.sessionId);
    if (!rec) return { ok: false, reason: 'no-view' };
    rule.sessionViewId = rec.viewId;
  }
  (st.jsbMocks ??= Object.create(null) as Record<string, StoredJsbMockRule>)[
    rule.id
  ] = rule;

  st.subs['mockCall'] ??= h.subOn('jsb.call', (ev, chain) => {
    const meta = h.parseJsb(ev);
    const fullTarget = `${String(ev.module ?? '')}.${String(ev.method ?? '')}`;
    for (const mk of Object.values(st.jsbMocks ?? {}).reverse()) {
      if (mk.sessionViewId && String(ev.viewId ?? '') !== mk.sessionViewId) {
        continue;
      }
      const matched = mk.module
        ? (ev.module === mk.module && ev.method === mk.target)
        : ((meta.isBridge && meta.methodName === mk.target)
          || fullTarget === mk.target);
      if (!matched) continue;
      if (
        mk.match
        && !h.subsetMatch(
          h.isPlain(meta.unpacked) ? meta.unpacked : { args: meta.unpacked },
          mk.match,
        )
      ) {
        continue;
      }
      mk.hits += 1;
      if (mk.once) delete st.jsbMocks![mk.id];
      const cbIndices = ev.callbackIndices ?? [];
      const payload: Record<string, unknown> = {};
      if (mk.hasReturnValue) payload['returnValue'] = h.clone(mk.returnValue);
      if (mk.hasCallback && cbIndices.length > 0) {
        const targetIdx = typeof mk.callbackIndex === 'number'
            && cbIndices.includes(mk.callbackIndex)
          ? mk.callbackIndex
          : cbIndices[cbIndices.length - 1]!;
        const cbArgs = h.clone(mk.callbackArgs ?? []);
        payload['callbacks'] =
          mk.delayMs > 0 && typeof h.g.setTimeout === 'function'
            ? [
              new Promise(resolve =>
                h.g.setTimeout!(
                  () => resolve({ argumentIndex: targetIdx, args: cbArgs }),
                  mk.delayMs,
                )
              ),
            ]
            : [{ argumentIndex: targetIdx, args: cbArgs }];
      }
      return chain.mock(payload);
    }
    return chain.next();
  });

  if (rule.stubMissingModule && rule.stubModule && rule.stubMethod) {
    st.subs['resolveModule'] ??= h.subOn('jsb.resolveModule', (ev, chain) => {
      const modName = String(ev.module ?? '');
      const methods = [
        ...new Set(
          Object.values(st.jsbMocks ?? {})
            .filter(m =>
              m.stubMissingModule && m.stubModule === modName && m.stubMethod
            )
            .map(m => m.stubMethod!),
        ),
      ];
      return methods.length > 0 ? chain.mock({ methods }) : chain.next();
    });
  }
  return { ok: true, rule };
}

export function hsrAddJsbRewrite(
  arg: { sessionId?: number; rule: ManagedJsbRewriteRuleSummary; },
  h: HsrHelpers,
): { ok: boolean; reason?: string; rule?: ManagedJsbRewriteRuleSummary; } {
  const st = h.ensureStore();
  const rule = { ...arg.rule };
  if (arg.sessionId !== undefined) {
    const rec = h.resolveSession(arg.sessionId);
    if (!rec) return { ok: false, reason: 'no-view' };
    rule.sessionViewId = rec.viewId;
  }
  (st.jsbRewrites ??= Object.create(null) as Record<
    string,
    ManagedJsbRewriteRuleSummary
  >)[rule.id] = rule;
  const activeRewrites =
    (st.activeRewrites ??= new Map<string, ManagedJsbRewriteRuleSummary>());

  if (!st.subs['rwCall']) {
    st.subs['rwCall'] = h.subOn('jsb.call', (ev, chain) => {
      let curMethod = String(ev.method ?? '');
      const curArgs = Array.isArray(ev.args) ? ev.args.slice() : [];
      let patched = false;
      const cid = String(ev.invocationId ?? '');
      for (const rw of Object.values(st.jsbRewrites ?? {})) {
        const meta = h.parseJsb(ev, curMethod, curArgs);
        if (rw.sessionViewId && String(ev.viewId ?? '') !== rw.sessionViewId) {
          continue;
        }
        const matched = rw.module
          ? (ev.module === rw.module && curMethod === rw.target)
          : ((meta.isBridge && meta.methodName === rw.target)
            || `${String(ev.module ?? '')}.${curMethod}` === rw.target);
        if (!matched) continue;
        if (
          rw.match
          && !h.subsetMatch(
            h.isPlain(meta.unpacked)
              ? meta.unpacked
              : { args: meta.unpacked },
            rw.match,
          )
        ) {
          continue;
        }
        rw.hits += 1;
        if (rw.once) delete st.jsbRewrites![rw.id];
        if (rw.redirectMethod || rw.patchArgs) {
          if (meta.isBridge) {
            if (rw.redirectMethod) curArgs[0] = rw.redirectMethod;
            if (
              rw.patchArgs && curArgs.length >= 2 && !meta.protectedSet.has(1)
            ) {
              const cur = h.isPlain(curArgs[1]) ? h.clone(curArgs[1]) : {};
              if (h.isPlain(cur['data'])) {
                cur['data'] = { ...cur['data'], ...h.clone(rw.patchArgs) };
              } else Object.assign(cur, h.clone(rw.patchArgs));
              curArgs[1] = cur;
            }
          } else {
            if (rw.redirectMethod) curMethod = rw.redirectMethod;
            if (
              rw.patchArgs && curArgs.length >= 1 && !meta.protectedSet.has(0)
              && h.isPlain(curArgs[0])
            ) {
              curArgs[0] = { ...h.clone(curArgs[0]), ...h.clone(rw.patchArgs) };
            }
          }
          patched = true;
        }
        if (
          cid
          && (rw.hasPatchResult || rw.patchCallback !== undefined
            || rw.delayCallbackMs > 0)
        ) {
          activeRewrites.set(cid, rw);
        }
      }
      return patched
        ? chain.next({
          ...(curMethod !== ev.method ? { method: curMethod } : {}),
          args: curArgs,
        })
        : chain.next();
    }, -0.1);

    st.subs['rwResult'] = h.subOn('jsb.result', (ev, chain) => {
      const rw = ev.invocationId
        ? activeRewrites.get(String(ev.invocationId))
        : undefined;
      if (!rw?.hasPatchResult) return chain.next();
      const value = h.isPlain(ev.value) && h.isPlain(rw.patchResult)
        ? { ...h.clone(ev.value), ...h.clone(rw.patchResult) }
        : h.clone(rw.patchResult);
      return chain.next({ value });
    });

    st.subs['rwCallback'] = h.subOn('jsb.callback', (ev, chain) => {
      const cid = ev.invocationId ? String(ev.invocationId) : '';
      const rw = cid ? activeRewrites.get(cid) : undefined;
      if (!rw) return chain.next();
      activeRewrites.delete(cid);
      let decision: unknown = chain.next();
      if (rw.patchCallback !== undefined) {
        const cur = Array.isArray(ev.args) ? h.clone(ev.args) : [];
        const nextArgs = Array.isArray(rw.patchCallback)
          ? h.clone(rw.patchCallback)
          : cur.length >= 1 && h.isPlain(cur[0]) && h.isPlain(rw.patchCallback)
          ? [{ ...cur[0], ...h.clone(rw.patchCallback) }, ...cur.slice(1)]
          : [h.clone(rw.patchCallback)];
        decision = chain.next({ args: nextArgs });
      }
      return rw.delayCallbackMs > 0 && typeof h.g.setTimeout === 'function'
        ? new Promise(resolve =>
          h.g.setTimeout!(() => resolve(decision), rw.delayCallbackMs)
        )
        : decision;
    });
  }
  return { ok: true, rule };
}

export function hsrClearManagedState(
  arg: {
    target:
      | 'preview'
      | 'resourceMocks'
      | 'resourceLogs'
      | 'viewConfig'
      | 'viewportLocks'
      | 'jsbMocks'
      | 'jsbRewrites'
      | 'jsbLogs';
    filter?: string;
    normFilter?: string;
    sessionId?: number;
  },
  h: HsrHelpers,
): number {
  const st = h.getStore();
  if (!st) return 0;
  const disposeSlots = (...names: string[]): void => {
    for (const name of names) {
      try {
        st.subs[name]?.dispose();
      } catch {
        // Ignore dispose errors.
      }
      st.subs[name] = null;
    }
  };

  if (arg.target === 'preview') {
    const map = st.previewMocks ?? {};
    if (!arg.filter) {
      const n = Object.keys(map).length;
      st.previewMocks = Object.create(null) as Record<
        string,
        ManagedPreviewCacheRecord
      >;
      disposeSlots('loadRule', 'updateRule');
      return n;
    }
    let removed = 0;
    if (arg.normFilter && map[arg.normFilter]) {
      delete map[arg.normFilter];
      removed += 1;
    }
    for (const k of Object.keys(map)) {
      if (map[k]?.url === arg.filter || map[k]?.templateUrl === arg.filter) {
        delete map[k];
        removed += 1;
      }
    }
    if (Object.keys(map).length === 0) disposeSlots('loadRule', 'updateRule');
    return removed;
  }
  if (arg.target === 'resourceMocks') {
    const map = st.resourceMocks ?? {};
    let removed = 0;
    for (const k of Object.keys(map)) {
      if (
        !arg.filter || map[k]?.url === arg.filter
        || (arg.normFilter && map[k]?.normalizedUrl === arg.normFilter)
      ) {
        delete map[k];
        removed += 1;
      }
    }
    if (Object.keys(map).length === 0) {
      disposeSlots('resLoadRule', 'resFetchRule');
    }
    return removed;
  }
  if (arg.target === 'resourceLogs') {
    return (st.resourceLogs ?? []).splice(0).length;
  }
  if (arg.target === 'viewConfig') {
    const had = st.viewConfig ? 1 : 0;
    st.viewConfig = null;
    disposeSlots('viewCreate');
    return had;
  }
  if (arg.target === 'viewportLocks') {
    const locks = st.viewportLocks ?? {};
    if (arg.sessionId === undefined) {
      const n = Object.keys(locks).length;
      st.viewportLocks = Object.create(null) as Record<
        string,
        ManagedViewportLockSummary
      >;
      disposeSlots('viewport');
      return n;
    }
    const vid = h.resolveSession(arg.sessionId)?.viewId;
    if (vid && locks[vid]) {
      delete locks[vid];
      if (Object.keys(locks).length === 0) disposeSlots('viewport');
      return 1;
    }
    return 0;
  }
  if (arg.target === 'jsbMocks' || arg.target === 'jsbRewrites') {
    const map = (arg.target === 'jsbMocks' ? st.jsbMocks : st.jsbRewrites)
      ?? {};
    let removed = 0;
    for (const k of Object.keys(map)) {
      const r = map[k];
      if (
        !arg.filter || r?.target === arg.filter
        || (r?.module && `${r.module}.${r.target}` === arg.filter)
      ) {
        delete map[k];
        removed += 1;
      }
    }
    if (arg.target === 'jsbMocks') {
      const rem = Object.values(st.jsbMocks ?? {});
      if (!rem.some(m => m.stubMissingModule && m.stubModule && m.stubMethod)) {
        disposeSlots('resolveModule');
      }
      if (rem.length === 0) disposeSlots('mockCall');
    } else if (Object.keys(st.jsbRewrites ?? {}).length === 0) {
      disposeSlots('rwCall', 'rwResult', 'rwCallback');
    }
    return removed;
  }
  const n = (st.jsbLogs?.length ?? 0) + (st.pendingByInv?.size ?? 0);
  if (st.jsbLogs) st.jsbLogs.length = 0;
  st.pendingByInv?.clear();
  return n;
}

export function hsrStopStreamWatch(
  arg: { storeKey: string; kind: 'jsb' | 'resource' | 'lifecycle'; },
): boolean {
  const st = (globalThis as unknown as HsrGlobal)[Symbol.for(arg.storeKey)] as
    | HsrStore
    | undefined;
  if (!st) return false;
  if (arg.kind === 'jsb' && (st.watchJsb ?? 0) > 0) {
    st.watchJsb = (st.watchJsb ?? 0) - 1;
  } else if (arg.kind === 'resource' && (st.watchResources ?? 0) > 0) {
    st.watchResources = (st.watchResources ?? 0) - 1;
  } else if (arg.kind === 'lifecycle' && (st.watchLifecycle ?? 0) > 0) {
    st.watchLifecycle = (st.watchLifecycle ?? 0) - 1;
    if (st.watchLifecycle === 0) {
      for (const [proxy, ev, fn] of st.proxyOffs ?? []) {
        try {
          proxy.off?.(ev, fn);
        } catch {
          // Ignore detach errors.
        }
      }
      if (st.proxyOffs) st.proxyOffs.length = 0;
      st.watchedProxies?.clear();
      try {
        st.subs['viewCreated']?.dispose();
      } catch {
        // Ignore dispose errors.
      }
      st.subs['viewCreated'] = null;
    }
  }
  return true;
}

export function hsrPollStream(
  arg: {
    kind: 'jsb' | 'resource' | 'lifecycle';
    mode: 'poll' | 'flush';
    cursor: number;
    sessionId?: number;
  },
  h: HsrHelpers,
) {
  const st = h.getStore();
  if (!st) {
    return {
      targetViewId: null,
      logs: [] as Array<Record<string, unknown>>,
      nextCursor: arg.cursor,
    };
  }
  if (arg.kind === 'jsb' && st.finalizeJsb) {
    const now = Date.now();
    for (const rec of [...(st.pendingByInv?.values() ?? [])]) {
      if (arg.mode === 'flush' || now - Number(rec['startTime']) >= 600) {
        st.finalizeJsb(rec);
      }
    }
  }
  const targetViewId = arg.sessionId !== undefined
    ? h.resolveSession(arg.sessionId)?.viewId ?? null
    : null;
  const allLogs = (arg.kind === 'jsb'
    ? st.jsbLogs
    : arg.kind === 'resource'
    ? st.resourceLogs
    : st.lifecycleLogs) ?? [];
  let maxSeq = arg.cursor;
  const logs = allLogs.filter((r) => {
    const seq = Number(r['seq']);
    if (seq <= arg.cursor) return false;
    if (seq > maxSeq) maxSeq = seq;
    return true;
  });
  return { targetViewId, logs, nextCursor: maxSeq };
}
