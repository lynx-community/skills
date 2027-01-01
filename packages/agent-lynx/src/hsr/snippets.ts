// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type {
  ManagedPreviewDataKind,
  ManagedPreviewMockMode,
  ManagedResourceType,
  ManagedViewportMode,
} from './types.ts';

const j = (val: unknown): string => JSON.stringify(val);

function toSafeJsIdentifierSuffix(raw: string): string {
  const cleaned = raw.replace(/\W+/gu, '_').replace(/^_+|_+$/gu, '');
  return cleaned.length > 0 ? cleaned : 'mod';
}

export function buildBinChunkAppendSnippet(
  token: string,
  chunk: string,
): string {
  return `((g) => ((g.__hsrBins = g.__hsrBins ?? {})[${
    j(token)
  }] = (g.__hsrBins[${j(token)}] ?? '') + ${j(chunk)}).length)(globalThis)`;
}

export function buildBinChunkDiscardSnippet(token: string): string {
  return `delete globalThis.__hsrBins?.[${j(token)}]`;
}

export function buildHsrStatusSnippet(): string {
  return [
    '(() => {',
    '  const scripts = hsrFramework.debug.scripts({ limit: 1 });',
    '  const interceptors = hsrFramework.debug.interceptors();',
    '  const traces = hsrFramework.debug.traces({ limit: 0 });',
    '  const errTraces = hsrFramework.debug.traces({ onlyErrors: true, limit: 10000 });',
    '  return {',
    '    domain: hsrFramework.domain,',
    '    activeToolId: interceptors.activeToolId,',
    '    activeInterceptorCount: interceptors.total,',
    '    scriptCount: scripts.total,',
    '    scriptsDropped: scripts.dropped,',
    '    latestScript: scripts.items[0] ?? null,',
    "    tracing: typeof traces.tracing === 'boolean' ? traces.tracing : true,",
    '    traceCount: traces.total,',
    '    tracesDropped: traces.dropped,',
    '    errorTraceCount: errTraces.items.length,',
    '    lastErrorTrace: errTraces.items[errTraces.items.length - 1] ?? null,',
    "    views: hsrFramework.domain === 'ui' ? hsrFramework.views.count() : null,",
    '  };',
    '})()',
  ].join('\n');
}

export function buildHsrScriptsListSnippet(options: {
  op?: string;
  status?: string;
  namespace?: string;
  limit?: number;
}): string {
  const args: Record<string, unknown> = {};
  if (options.op !== undefined) args['op'] = options.op;
  if (options.status !== undefined) args['status'] = options.status;
  if (options.namespace !== undefined) args['namespace'] = options.namespace;
  if (options.limit !== undefined) args['limit'] = options.limit;
  return Object.keys(args).length === 0
    ? 'hsrFramework.debug.scripts()'
    : `hsrFramework.debug.scripts(${j(args)})`;
}

export function buildHsrScriptSourceSnippet(entryId: number): string {
  return `hsrFramework.debug.scriptSource(${String(entryId)})`;
}

export function buildHsrManagedRulesQuerySnippet(): string {
  return [
    '(() => ({',
    '  interceptors: hsrFramework.debug.interceptors().items,',
    '  rules: (globalThis.__hsrRules ?? []).map(({ sub: _s, ...rest }) => rest),',
    '}))()',
  ].join('\n');
}

export function buildHsrNamespaceInterceptorsSnippet(): string {
  return 'hsrFramework.debug.interceptors()';
}

export function buildHsrLegacySoftResetSnippet(): string {
  return [
    '(() => {',
    '  const rules = (globalThis.__hsrRules ?? []).splice(0);',
    '  for (const r of rules) r.sub?.dispose();',
    '  const stubs = globalThis.__hsrModuleStubs ?? {};',
    '  for (const k of Object.keys(stubs)) stubs[k]?.dispose();',
    '  delete globalThis.__hsrModuleStubs;',
    '  delete globalThis.__hsrBins;',
    '  delete globalThis.__hsrSeq;',
    '  delete globalThis.__hsrResClearedCursor;',
    '  delete globalThis.__hsrJsbClearedCursor;',
    '  return rules.length;',
    '})()',
  ].join('\n');
}

export function buildListSessionsSnippet(options: {
  includeDestroyed: boolean;
  includeLifecycle: boolean;
  limit?: number;
}): string {
  const args: Record<string, unknown> = {
    includeDestroyed: options.includeDestroyed,
    includeLifecycle: options.includeLifecycle,
  };
  if (options.limit !== undefined) args['limit'] = options.limit;
  return `hsrFramework.views.list(${j(args)})`;
}

export function buildViewLifecycleSnippet(options: {
  sessionId?: number;
  viewId?: string;
  includeDestroyed?: boolean;
  limit?: number;
}): string {
  const getOpts: Record<string, unknown> = { includeLifecycle: true };
  if (options.limit !== undefined) getOpts['lifecycleLimit'] = options.limit;

  if (options.viewId !== undefined) {
    return `hsrFramework.views.get(${j(options.viewId)}, ${j(getOpts)})`;
  }
  if (options.sessionId !== undefined) {
    return `hsrFramework.views.getByDebugRouterSessionId(${
      String(options.sessionId)
    }, ${j(getOpts)})`;
  }
  const listOpts: Record<string, unknown> = {
    includeDestroyed: Boolean(options.includeDestroyed),
    includeLifecycle: true,
    limit: 1,
  };
  if (options.limit === undefined) {
    return `(hsrFramework.views.list(${j(listOpts)})[0] ?? null)`;
  }
  return [
    '(() => {',
    `  const view = hsrFramework.views.list(${j(listOpts)})[0] ?? null;`,
    `  if (view && Array.isArray(view.lifecycle) && view.lifecycle.length > ${
      String(options.limit)
    }) {`,
    `    view.lifecycle = view.lifecycle.slice(-${String(options.limit)});`,
    '  }',
    '  return view;',
    '})()',
  ].join('\n');
}

export function buildViewConfigSetSnippet(
  patch: Record<string, unknown>,
): string {
  return [
    '(() => {',
    '  const rules = (globalThis.__hsrRules = globalThis.__hsrRules ?? []);',
    "  const idx = rules.findIndex(r => r.kind === 'view-config');",
    '  const prev = idx >= 0 ? rules.splice(idx, 1)[0] : null;',
    '  prev?.sub.dispose();',
    '',
    `  const incoming = ${j(patch)};`,
    '  const prevDetail = prev?.detail ?? {};',
    '  const mergedConfig = incoming.lynxViewConfig || prevDetail.lynxViewConfig',
    '    ? { ...(prevDetail.lynxViewConfig ?? {}), ...(incoming.lynxViewConfig ?? {}) }',
    '    : undefined;',
    '  const nextPatch = { ...prevDetail, ...incoming };',
    '  if (mergedConfig) nextPatch.lynxViewConfig = mergedConfig;',
    '',
    "  const rule = { id: 'view-config', fnName: 'viewConfig', kind: 'view-config', target: '*', hits: 0, detail: nextPatch, sub: null };",
    "  rule.sub = interceptor.on('view.create', function viewConfig(ev, chain) {",
    '    rule.hits++;',
    '    if (nextPatch.lynxViewConfig) {',
    '      return chain.next({',
    '        ...nextPatch,',
    '        lynxViewConfig: { ...(ev.request?.lynxViewConfig ?? {}), ...nextPatch.lynxViewConfig },',
    '      });',
    '    }',
    '    return chain.next(nextPatch);',
    '  });',
    '  rules.push(rule);',
    '  return nextPatch;',
    '})()',
  ].join('\n');
}

export function buildViewConfigListSnippet(): string {
  return [
    '(() => {',
    "  const rule = (globalThis.__hsrRules ?? []).find(r => r.kind === 'view-config');",
    '  return rule ? { active: true, hits: rule.hits, config: rule.detail } : { active: false, hits: 0, config: null };',
    '})()',
  ].join('\n');
}

export function buildViewConfigClearSnippet(): string {
  return [
    '(() => {',
    '  const rules = globalThis.__hsrRules ?? [];',
    "  const idx = rules.findIndex(r => r.kind === 'view-config');",
    "  if (idx < 0) return { status: 'cleared', via: 'hsr', removed: 0 };",
    '  rules.splice(idx, 1)[0].sub.dispose();',
    "  return { status: 'cleared', via: 'hsr', removed: 1 };",
    '})()',
  ].join('\n');
}

function buildLiveViewLookupLine(sessionId?: number): string {
  return sessionId !== undefined
    ? `  const view = lynxViews.getByDebugRouterSessionId(${
      String(sessionId)
    });`
    : '  const list = lynxViews.list();\n  const view = list.length > 0 ? list[list.length - 1] : null;';
}

export function buildViewportUpdateSnippet(options: {
  sessionId?: number;
  width: number;
  height: number;
  widthSpec: number;
  heightSpec: number;
  widthMode: ManagedViewportMode;
  heightMode: ManagedViewportMode;
  needLayout: boolean;
  lock: boolean;
}): string {
  const spec = { width: options.widthSpec, height: options.heightSpec };
  const lines = [
    '(() => {',
    buildLiveViewLookupLine(options.sessionId),
    "  if (!view) return { accepted: false, reason: 'no-view' };",
    `  const spec = ${j(spec)};`,
    `  const accepted = view.updateViewport({ ...spec, needLayout: ${
      String(options.needLayout)
    } });`,
  ];
  if (options.lock) {
    lines.push(
      '  const rules = (globalThis.__hsrRules = globalThis.__hsrRules ?? []);',
      '  const id = `viewport-lock:${view.viewId}`;',
      '  const prev = rules.findIndex(r => r.id === id);',
      '  if (prev >= 0) rules.splice(prev, 1)[0].sub.dispose();',
      `  const detail = { viewId: view.viewId, width: ${
        String(options.width)
      }, height: ${String(options.height)}, widthMode: ${
        j(options.widthMode)
      }, heightMode: ${j(options.heightMode)} };`,
      "  const rule = { id, fnName: 'viewportLock', kind: 'viewport-lock', target: view.viewId, hits: 0, detail, sub: null };",
      "  rule.sub = interceptor.on('view.updateViewport', function viewportLock(ev, chain) {",
      '    if (ev.viewId !== view.viewId) return chain.next();',
      '    rule.hits++;',
      '    return chain.next(spec);',
      '  });',
      '  rules.push(rule);',
    );
  }
  lines.push(
    '  return { accepted, viewId: view.viewId, sessionId: view.debugRouterSessionId ?? null };',
    '})()',
  );
  return lines.join('\n');
}

export function buildViewportListSnippet(): string {
  return [
    '(() => (globalThis.__hsrRules ?? [])',
    "  .filter(r => r.kind === 'viewport-lock')",
    '  .map(r => ({',
    '    id: r.id,',
    '    viewId: r.detail.viewId,',
    '    width: r.detail.width,',
    '    height: r.detail.height,',
    '    widthMode: r.detail.widthMode,',
    '    heightMode: r.detail.heightMode,',
    '    hits: r.hits,',
    '  })))()',
  ].join('\n');
}

export function buildViewportClearSnippet(sessionId?: number): string {
  if (sessionId === undefined) {
    return [
      '(() => {',
      '  const rules = globalThis.__hsrRules ?? [];',
      '  let removed = 0;',
      '  for (let i = rules.length - 1; i >= 0; i--) {',
      "    if (rules[i].kind === 'viewport-lock') {",
      '      rules.splice(i, 1)[0].sub.dispose();',
      '      removed++;',
      '    }',
      '  }',
      "  return { status: 'cleared', via: 'hsr', removed };",
      '})()',
    ].join('\n');
  }
  return [
    '(() => {',
    `  const view = hsrFramework.views.getByDebugRouterSessionId(${
      String(sessionId)
    }, { includeLifecycle: false });`,
    "  if (!view) return { status: 'cleared', via: 'hsr', removed: 0 };",
    '  const rules = globalThis.__hsrRules ?? [];',
    '  const id = `viewport-lock:${view.viewId}`;',
    '  const idx = rules.findIndex(r => r.id === id);',
    "  if (idx < 0) return { status: 'cleared', via: 'hsr', removed: 0 };",
    '  rules.splice(idx, 1)[0].sub.dispose();',
    "  return { status: 'cleared', via: 'hsr', removed: 1 };",
    '})()',
  ].join('\n');
}

export function buildViewReloadSnippet(options: {
  sessionId?: number;
  data?: Record<string, unknown>;
  globalProps?: Record<string, unknown>;
}): string {
  const reloadArg: Record<string, unknown> = {};
  if (options.data !== undefined) reloadArg['data'] = options.data;
  if (options.globalProps !== undefined) {
    reloadArg['globalProps'] = options.globalProps;
  }
  const callExpr = Object.keys(reloadArg).length === 0
    ? 'view.reloadTemplate()'
    : `view.reloadTemplate(${j(reloadArg)})`;
  return [
    '(() => {',
    buildLiveViewLookupLine(options.sessionId),
    "  if (!view) return { accepted: false, reason: 'no-view' };",
    '  return {',
    `    accepted: ${callExpr},`,
    '    viewId: view.viewId,',
    '    sessionId: view.debugRouterSessionId ?? null,',
    "    url: view.url ?? '',",
    '  };',
    '})()',
  ].join('\n');
}

export function buildOpenUrlSnippet(options: {
  url: string;
  sessionId?: number;
  initialData?: Record<string, unknown>;
  globalProps?: Record<string, unknown>;
}): string {
  const loadOpts: Record<string, unknown> = {};
  if (options.initialData !== undefined) loadOpts['data'] = options.initialData;
  if (options.globalProps !== undefined) {
    loadOpts['globalProps'] = options.globalProps;
  }
  const callExpr = Object.keys(loadOpts).length === 0
    ? `view.loadURL(${j(options.url)})`
    : `view.loadURL(${j(options.url)}, ${j(loadOpts)})`;
  return [
    '(() => {',
    buildLiveViewLookupLine(options.sessionId),
    "  if (!view) return { accepted: false, reason: 'no-live-view' };",
    '  return {',
    `    accepted: ${callExpr},`,
    '    viewId: view.viewId,',
    '    sessionId: view.debugRouterSessionId ?? null,',
    '  };',
    '})()',
  ].join('\n');
}

export function buildOpenBundleSnippet(options: {
  token: string;
  url: string;
  sessionId?: number;
  initialData?: Record<string, unknown>;
  globalProps?: Record<string, unknown>;
}): string {
  const extraProps: string[] = [];
  if (options.initialData !== undefined) {
    extraProps.push(`      initialData: ${j(options.initialData)},`);
  }
  if (options.globalProps !== undefined) {
    extraProps.push(`      globalProps: ${j(options.globalProps)},`);
  }
  return [
    '(() => {',
    `  const raw = globalThis.__hsrBins?.[${j(options.token)}] ?? '';`,
    `  delete globalThis.__hsrBins?.[${j(options.token)}];`,
    buildLiveViewLookupLine(options.sessionId),
    "  if (!view) return { accepted: false, reason: 'no-live-view' };",
    '',
    '  const bytes = new Uint8Array(raw.length);',
    '  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);',
    '  return {',
    '    accepted: view.loadTemplate({',
    `      url: ${j(options.url)},`,
    '      template: bytes.buffer,',
    ...extraProps,
    '    }),',
    '    viewId: view.viewId,',
    '    sessionId: view.debugRouterSessionId ?? null,',
    '  };',
    '})()',
  ].join('\n');
}

export function buildResolveSessionViewSnippet(sessionId: number): string {
  return `hsrFramework.views.getByDebugRouterSessionId(${
    String(sessionId)
  }, { includeLifecycle: false })`;
}

export function buildMetaDataTracesQuerySnippet(sessionId: number): string {
  return [
    '(() => {',
    `  const view = hsrFramework.views.getByDebugRouterSessionId(${
      String(sessionId)
    }, { includeLifecycle: false });`,
    '  if (!view) return null;',
    '  return {',
    '    viewId: view.viewId,',
    '    traces: hsrFramework.debug.traces({ viewId: view.viewId, limit: 1000 }).items,',
    '  };',
    '})()',
  ].join('\n');
}

export function buildPreviewDataMockSetSnippet(options: {
  kind: ManagedPreviewDataKind;
  key: string;
  mode: ManagedPreviewMockMode;
  data: Record<string, unknown> | null;
}): string {
  const priority = Number((options.key.length * 1e-4).toFixed(6));
  const id = `${options.kind}-mock:${options.key}`;

  if (options.kind === 'init-data') {
    const patchExpr = options.mode === 'null'
      ? '{ initialData: null }'
      : options.mode === 'merge'
      ? `{ initialData: { ...(ev.request?.initialData ?? {}), ...${
        j(options.data)
      } } }`
      : `{ initialData: ${j(options.data)} }`;
    return [
      '(() => {',
      `  const urlKey = ${j(options.key)};`,
      '  const rules = (globalThis.__hsrRules = globalThis.__hsrRules ?? []);',
      `  const id = ${j(id)};`,
      '  const prev = rules.findIndex(r => r.id === id);',
      '  if (prev >= 0) rules.splice(prev, 1)[0].sub.dispose();',
      '',
      `  const data = ${j(options.data)};`,
      `  const rule = { id, fnName: 'initDataMock', kind: 'init-data-mock', target: urlKey, hits: 0, detail: { url: urlKey, mode: ${
        j(options.mode)
      }, data }, sub: null };`,
      '  rule.sub = interceptor.on(',
      "    'view.loadTemplate',",
      '    function initDataMock(ev, chain) {',
      "      const reqUrl = String(ev.request?.url ?? ev.viewURL ?? '');",
      "      if ((ev.origin ?? 'host') !== 'host' || !reqUrl.includes(urlKey)) return chain.next();",
      '      rule.hits++;',
      `      return chain.next(${patchExpr});`,
      '    },',
      `    { priority: ${String(priority)} },`,
      '  );',
      '  rules.push(rule);',
      `  return { status: 'cached', via: 'hsr', id, key: urlKey, mode: ${
        j(options.mode)
      } };`,
      '})()',
    ].join('\n');
  }

  const patchExpr = options.mode === 'null'
    ? '{ globalProps: null }'
    : options.mode === 'replace'
    ? `{ globalProps: ${j(options.data)} }`
    : `{ globalProps: { ...(ev.request?.globalProps ?? {}), ...${
      j(options.data)
    } } }`;
  return [
    '(() => {',
    `  const urlKey = ${j(options.key)};`,
    '  const rules = (globalThis.__hsrRules = globalThis.__hsrRules ?? []);',
    `  const id = ${j(id)};`,
    '  const prev = rules.findIndex(r => r.id === id);',
    '  if (prev >= 0) rules.splice(prev, 1)[0].sub.dispose();',
    '',
    `  const data = ${j(options.data)};`,
    `  const rule = { id, fnName: 'globalPropsMock', kind: 'global-props-mock', target: urlKey, hits: 0, detail: { url: urlKey, mode: ${
      j(options.mode)
    }, data }, sub: null };`,
    '  function globalPropsMock(ev, chain) {',
    "    const reqUrl = String(ev.request?.url ?? ev.viewURL ?? '');",
    "    if ((ev.origin ?? 'host') !== 'host' || !reqUrl.includes(urlKey)) return chain.next();",
    '    rule.hits++;',
    `    return chain.next(${patchExpr});`,
    '  }',
    `  const s1 = interceptor.on('view.loadTemplate', globalPropsMock, { priority: ${
      String(priority)
    } });`,
    `  const s2 = interceptor.on('view.updateMetaData', globalPropsMock, { priority: ${
      String(priority)
    } });`,
    '  rule.sub = { dispose() { s1.dispose(); s2.dispose(); } };',
    '  rules.push(rule);',
    `  return { status: 'cached', via: 'hsr', id, key: urlKey, mode: ${
      j(options.mode)
    } };`,
    '})()',
  ].join('\n');
}

export function buildPreviewDataMockListSnippet(
  kind: ManagedPreviewDataKind,
): string {
  const ruleKind = `${kind}-mock`;
  const dataField = kind === 'init-data' ? 'templateData' : 'globalProps';
  return [
    '(() => (globalThis.__hsrRules ?? [])',
    `  .filter(r => r.kind === ${j(ruleKind)})`,
    '  .map(r => ({',
    '    id: r.id,',
    '    url: r.detail.url,',
    '    mode: r.detail.mode,',
    '    hits: r.hits,',
    `    ${dataField}: r.detail.data,`,
    '  })))()',
  ].join('\n');
}

export function buildPreviewDataMockClearSnippet(
  urlKey?: string,
  kind?: ManagedPreviewDataKind,
): string {
  const kindCond = kind === undefined
    ? "(r.kind === 'init-data-mock' || r.kind === 'global-props-mock')"
    : `r.kind === ${j(`${kind}-mock`)}`;
  const cond = urlKey === undefined
    ? kindCond
    : `${kindCond} && r.target === ${j(urlKey)}`;
  return [
    '(() => {',
    '  const rules = globalThis.__hsrRules ?? [];',
    '  let removed = 0;',
    '  for (let i = rules.length - 1; i >= 0; i--) {',
    '    const r = rules[i];',
    `    if (${cond}) {`,
    '      rules.splice(i, 1)[0].sub.dispose();',
    '      removed++;',
    '    }',
    '  }',
    "  return { status: 'cleared', via: 'hsr', removed };",
    '})()',
  ].join('\n');
}

export function buildMetaDataUpdateSnippet(
  sessionId: number,
  kind: ManagedPreviewDataKind,
  data: Record<string, unknown>,
): string {
  const payload = kind === 'init-data'
    ? { updateData: data }
    : { globalProps: data };
  return [
    '(() => {',
    `  const view = lynxViews.getByDebugRouterSessionId(${String(sessionId)});`,
    "  if (!view) return { accepted: false, reason: 'no-view' };",
    '  return {',
    `    accepted: view.updateMetaData(${j(payload)}),`,
    '    viewId: view.viewId,',
    '  };',
    '})()',
  ].join('\n');
}

export function buildResourceMockSnippet(options: {
  url: string;
  resourceType: ManagedResourceType;
  once: boolean;
  token?: string;
  redirectUrl?: string;
}): string {
  const hookTemplate = options.resourceType === 'template'
    || options.resourceType === 'any';
  const hookSub = options.resourceType !== 'template';
  const isBytes = options.token !== undefined;
  const loadTemplatePriority = Number(
    (-0.2 + Math.min(0.19, options.url.length * 1e-4)).toFixed(6),
  );
  const resourceFetchPriority = isBytes
    ? Number((-0.2 - options.url.length * 1e-4).toFixed(6))
    : loadTemplatePriority;

  const lines: string[] = ['(() => {'];
  if (isBytes) {
    lines.push(
      `  const raw = globalThis.__hsrBins?.[${j(options.token)}] ?? '';`,
      `  delete globalThis.__hsrBins?.[${j(options.token)}];`,
      '  const bytes = new Uint8Array(raw.length);',
      '  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);',
      '  const buf = bytes.buffer;',
      '',
    );
  }
  lines.push(
    '  const rules = (globalThis.__hsrRules = globalThis.__hsrRules ?? []);',
    '  const id = `res_${(globalThis.__hsrSeq = (globalThis.__hsrSeq ?? 0) + 1)}`;',
    '  const fnName = `resMock_${id}`;',
    isBytes
      ? `  const detail = { url: ${j(options.url)}, resourceType: ${
        j(options.resourceType)
      }, action: 'bytes', byteLength: buf.byteLength, once: ${
        String(options.once)
      } };`
      : `  const detail = { url: ${j(options.url)}, resourceType: ${
        j(options.resourceType)
      }, action: 'redirect', redirectUrl: ${j(options.redirectUrl)}, once: ${
        String(options.once)
      } };`,
    "  const rule = { id, fnName, kind: 'resource-mock', target: detail.url, hits: 0, detail, sub: null };",
  );

  const onceLines = options.once
    ? [
      '      const idx = rules.indexOf(rule);',
      '      if (idx >= 0) rules.splice(idx, 1);',
      '      rule.sub?.dispose();',
    ]
    : [];

  if (hookTemplate && !hookSub) {
    lines.push(
      '  const onLoadTemplate = {',
      '    [fnName](ev, chain) {',
      "      const reqUrl = String(ev.request?.url ?? ev.viewURL ?? '');",
      '      if (!reqUrl.includes(detail.url)) return chain.next();',
      '      rule.hits++;',
      ...onceLines,
      isBytes
        ? "      return chain.next({ source: { kind: 'bytes', bytes: buf } });"
        : `      return chain.next({ url: ${
          j(options.redirectUrl)
        }, source: { kind: 'url' } });`,
      '    },',
      '  }[fnName];',
      `  rule.sub = interceptor.on('view.loadTemplate', onLoadTemplate, { priority: ${
        String(loadTemplatePriority)
      } });`,
    );
  } else if (!hookTemplate && hookSub) {
    const typeFilter = options.resourceType === 'any'
      ? ''
      : `ev.resourceType !== ${j(options.resourceType)} || `;
    lines.push(
      '  const onResourceFetch = {',
      '    [fnName](ev, chain) {',
      `      if (${typeFilter}!String(ev.request?.url ?? '').includes(detail.url)) return chain.next();`,
      '      rule.hits++;',
      ...onceLines,
      isBytes
        ? '      return chain.mock({ bytes: buf });'
        : `      return chain.next({ url: ${j(options.redirectUrl)} });`,
      '    },',
      '  }[fnName];',
      `  rule.sub = interceptor.on('resource.fetch', onResourceFetch, { priority: ${
        String(resourceFetchPriority)
      } });`,
    );
  } else {
    lines.push(
      '  const onLoadTemplate = {',
      '    [fnName](ev, chain) {',
      "      const reqUrl = String(ev.request?.url ?? ev.viewURL ?? '');",
      '      if (!reqUrl.includes(detail.url)) return chain.next();',
      '      rule.hits++;',
      ...onceLines,
      isBytes
        ? "      return chain.next({ source: { kind: 'bytes', bytes: buf } });"
        : `      return chain.next({ url: ${
          j(options.redirectUrl)
        }, source: { kind: 'url' } });`,
      '    },',
      '  }[fnName];',
      '  const onResourceFetch = {',
      '    [fnName](ev, chain) {',
      "      if (!String(ev.request?.url ?? '').includes(detail.url)) return chain.next();",
      '      rule.hits++;',
      ...onceLines,
      isBytes
        ? '      return chain.mock({ bytes: buf });'
        : `      return chain.next({ url: ${j(options.redirectUrl)} });`,
      '    },',
      '  }[fnName];',
      `  const s1 = interceptor.on('view.loadTemplate', onLoadTemplate, { priority: ${
        String(loadTemplatePriority)
      } });`,
      `  const s2 = interceptor.on('resource.fetch', onResourceFetch, { priority: ${
        String(resourceFetchPriority)
      } });`,
      '  rule.sub = { dispose() { s1.dispose(); s2.dispose(); } };',
    );
  }

  lines.push(
    '  rules.push(rule);',
    '  return { id, ...detail };',
    '})()',
  );
  return lines.join('\n');
}

export function buildResourceMockListSnippet(): string {
  return [
    '(() => (globalThis.__hsrRules ?? [])',
    "  .filter(r => r.kind === 'resource-mock')",
    '  .map(r => ({ id: r.id, ...r.detail, hits: r.hits })))()',
  ].join('\n');
}

export function buildResourceMockClearSnippet(urlFilter?: string): string {
  const cond = urlFilter === undefined
    ? "r.kind === 'resource-mock'"
    : `r.kind === 'resource-mock' && r.target === ${j(urlFilter)}`;
  return [
    '(() => {',
    '  const rules = globalThis.__hsrRules ?? [];',
    '  let removed = 0;',
    '  for (let i = rules.length - 1; i >= 0; i--) {',
    '    const r = rules[i];',
    `    if (${cond}) {`,
    '      rules.splice(i, 1)[0].sub.dispose();',
    '      removed++;',
    '    }',
    '  }',
    "  return { status: 'cleared', via: 'hsr', removed };",
    '})()',
  ].join('\n');
}

export function buildResourceListInitSnippet(sessionId?: number): string {
  if (sessionId === undefined) {
    return [
      '(() => {',
      '  const minId = globalThis.__hsrResClearedCursor ?? 0;',
      '  return {',
      '    viewId: null,',
      '    batch: hsrFramework.debug.traces({ afterTraceId: minId, limit: 200 }),',
      '  };',
      '})()',
    ].join('\n');
  }
  return [
    '(() => {',
    `  const view = hsrFramework.views.getByDebugRouterSessionId(${
      String(sessionId)
    }, { includeLifecycle: false });`,
    '  if (!view) return null;',
    '  const minId = globalThis.__hsrResClearedCursor ?? 0;',
    '  return {',
    '    viewId: view.viewId,',
    '    batch: hsrFramework.debug.traces({ viewId: view.viewId, afterTraceId: minId, limit: 200 }),',
    '  };',
    '})()',
  ].join('\n');
}

export function buildResourceListPollSnippet(
  viewId: string | null,
  afterTraceId: number,
): string {
  const opts: Record<string, unknown> = { afterTraceId, limit: 200 };
  if (viewId !== null) opts['viewId'] = viewId;
  return `hsrFramework.debug.traces(${j(opts)})`;
}

export function buildResourceListClearSnippet(): string {
  return [
    '(() => {',
    '  const cursor = hsrFramework.debug.traces({ limit: 0 }).cursor;',
    '  globalThis.__hsrResClearedCursor = cursor;',
    "  return { status: 'cleared', via: 'hsr', cursor };",
    '})()',
  ].join('\n');
}

export function buildJsbListInitSnippet(viewId?: string): string {
  const opts = viewId === undefined
    ? '{ afterTraceId: minId, limit: 500 }'
    : `{ viewId: ${j(viewId)}, afterTraceId: minId, limit: 500 }`;
  return [
    '(() => {',
    '  const minId = globalThis.__hsrJsbClearedCursor ?? 0;',
    `  return hsrFramework.debug.traces(${opts});`,
    '})()',
  ].join('\n');
}

export function buildJsbListPollSnippet(
  viewId: string | undefined,
  afterTraceId: number,
): string {
  const opts: Record<string, unknown> = { afterTraceId, limit: 200 };
  if (viewId !== undefined) opts['viewId'] = viewId;
  return `hsrFramework.debug.traces(${j(opts)})`;
}

export function buildJsbListClearSnippet(): string {
  return [
    '(() => {',
    '  const cursor = hsrFramework.debug.traces({ limit: 0 }).cursor;',
    '  globalThis.__hsrJsbClearedCursor = cursor;',
    "  return { status: 'cleared', via: 'hsr', cursor };",
    '})()',
  ].join('\n');
}

function parseJsbTargetSpec(
  target: string,
  explicitModule?: string,
): { mode: 'bridge' | 'direct'; moduleName: string; methodName: string; } {
  if (explicitModule !== undefined && explicitModule !== 'bridge') {
    return { mode: 'direct', moduleName: explicitModule, methodName: target };
  }
  if (explicitModule === 'bridge') {
    return { mode: 'bridge', moduleName: 'bridge', methodName: target };
  }
  const dot = target.indexOf('.');
  if (dot > 0) {
    const prefix = target.slice(0, dot);
    const rest = target.slice(dot + 1);
    if (prefix !== 'x' && /^[A-Z]/u.test(prefix) && rest.length > 0) {
      return { mode: 'direct', moduleName: prefix, methodName: rest };
    }
  }
  return { mode: 'bridge', moduleName: 'bridge', methodName: target };
}

function buildJsbMatcherLines(options: {
  mode: 'bridge' | 'direct';
  moduleName: string;
  methodName: string;
  viewId?: string;
  match?: Record<string, unknown>;
  indent: string;
}): string[] {
  const pad = options.indent;
  const lines: string[] = [];
  if (options.viewId !== undefined) {
    lines.push(
      `${pad}if (ev.viewId !== ${j(options.viewId)}) return chain.next();`,
    );
  }
  if (options.mode === 'bridge') {
    lines.push(
      `${pad}const isBridgeCall = ev.module === 'bridge' && (ev.method === 'call' || ev.method === 'callSync') && ev.args[0] === ${
        j(options.methodName)
      };`,
      `${pad}const isDirect = ev.module === 'bridge' && ev.method === ${
        j(options.methodName)
      };`,
      `${pad}if (!isBridgeCall && !isDirect) return chain.next();`,
    );
  } else {
    lines.push(
      `${pad}if (ev.module !== ${j(options.moduleName)} || ev.method !== ${
        j(options.methodName)
      }) return chain.next();`,
    );
  }
  if (options.match !== undefined) {
    lines.push(
      options.mode === 'bridge'
        ? `${pad}const rawParams = isBridgeCall ? (ev.args[1]?.data ?? ev.args[1] ?? {}) : (ev.args[0] ?? {});`
        : `${pad}const rawParams = ev.args[0] ?? {};`,
      `${pad}const expected = ${j(options.match)};`,
      `${pad}const matchesSubset = (actual, sub) => {`,
      `${pad}  if (!sub || typeof sub !== 'object') return actual === sub;`,
      `${pad}  if (!actual || typeof actual !== 'object') return false;`,
      `${pad}  return Object.keys(sub).every(k => matchesSubset(actual[k], sub[k]));`,
      `${pad}};`,
      `${pad}if (!matchesSubset(rawParams, expected)) return chain.next();`,
    );
  }
  return lines;
}

export function buildJsbMockSnippet(options: {
  target: string;
  module?: string;
  viewId?: string;
  hasReturnValue: boolean;
  returnValue?: unknown;
  hasCallback: boolean;
  callbackArgs?: unknown[];
  callbackIndex?: number;
  delayMs: number;
  match?: Record<string, unknown>;
  stubMissingModule: boolean;
  once: boolean;
}): string {
  const parsed = parseJsbTargetSpec(options.target, options.module);
  const matcherLines = buildJsbMatcherLines({
    ...parsed,
    ...(options.viewId === undefined ? {} : { viewId: options.viewId }),
    ...(options.match === undefined ? {} : { match: options.match }),
    indent: '      ',
  });

  const detailObj: Record<string, unknown> = {
    ...(options.module === undefined ? {} : { module: options.module }),
    target: options.target,
    ...(options.viewId === undefined ? {} : { viewId: options.viewId }),
    ...(options.stubMissingModule ? { stubMissingModule: true } : {}),
    hasReturnValue: options.hasReturnValue,
    hasCallback: options.hasCallback,
    delayMs: options.delayMs,
    ...(options.match === undefined ? {} : { match: options.match }),
    once: options.once,
  };

  const lines: string[] = [
    '(() => {',
    '  const rules = (globalThis.__hsrRules = globalThis.__hsrRules ?? []);',
    '  const id = `jm_${(globalThis.__hsrSeq = (globalThis.__hsrSeq ?? 0) + 1)}`;',
    '  const fnName = `jsbMock_${id}`;',
    `  const detail = ${j(detailObj)};`,
    '  const rule = {',
    '    id,',
    '    fnName,',
    "    kind: 'jsb-mock',",
    '    target: detail.target,',
    '    hits: 0,',
    ...(options.stubMissingModule
      ? [
        `    stubModule: ${j(parsed.moduleName)},`,
        `    stubMethod: ${
          j(parsed.mode === 'bridge' ? 'call' : parsed.methodName)
        },`,
      ]
      : []),
    '    detail,',
    '    sub: null,',
    '  };',
    '  const onJsbCall = {',
    '    [fnName](ev, chain) {',
    ...matcherLines,
    '      rule.hits++;',
  ];

  const deferOnceDispose = options.once && options.hasCallback
    && options.delayMs > 0;
  if (options.once) {
    lines.push(
      '      if (rule.fired) return chain.next();',
      '      rule.fired = true;',
      '      const idx = rules.indexOf(rule);',
      '      if (idx >= 0) rules.splice(idx, 1);',
      ...(deferOnceDispose ? [] : ['      rule.sub?.dispose();']),
    );
  }

  if (options.hasCallback) {
    const idxExpr = options.callbackIndex !== undefined
      ? `(ev.callbackIndices?.includes(${String(options.callbackIndex)}) ? ${
        String(options.callbackIndex)
      } : undefined)`
      : 'ev.callbackIndices?.[ev.callbackIndices.length - 1]';
    const delayedCbExpr = deferOnceDispose
      ? `      const callbacks = cbIdx !== undefined ? [new Promise(resolve => setTimeout(() => { resolve({ argumentIndex: cbIdx, args: payload }); setTimeout(() => rule.sub?.dispose(), 0); }, ${
        String(options.delayMs)
      }))] : (rule.sub?.dispose(), undefined);`
      : `      const callbacks = cbIdx !== undefined ? [new Promise(resolve => setTimeout(() => resolve({ argumentIndex: cbIdx, args: payload }), ${
        String(options.delayMs)
      }))] : undefined;`;
    lines.push(
      `      const cbIdx = ${idxExpr};`,
      `      const payload = ${j(options.callbackArgs ?? [])};`,
      options.delayMs > 0
        ? delayedCbExpr
        : '      const callbacks = cbIdx !== undefined ? [{ argumentIndex: cbIdx, args: payload }] : undefined;',
      options.hasReturnValue
        ? `      return chain.mock({ returnValue: ${
          j(options.returnValue)
        }, ...(callbacks ? { callbacks } : {}) });`
        : '      return chain.mock(callbacks ? { callbacks } : {});',
    );
  } else if (options.hasReturnValue) {
    lines.push(
      `      return chain.mock({ returnValue: ${j(options.returnValue)} });`,
    );
  } else {
    lines.push('      return chain.mock({});');
  }

  lines.push(
    '    },',
    '  }[fnName];',
    "  rule.sub = interceptor.on('jsb.call', onJsbCall);",
    '  rules.push(rule);',
  );

  if (options.stubMissingModule) {
    const safeSuffix = toSafeJsIdentifierSuffix(parsed.moduleName);
    lines.push(
      '  const stubs = (globalThis.__hsrModuleStubs = globalThis.__hsrModuleStubs ?? {});',
      `  const modName = ${j(parsed.moduleName)};`,
      '  stubs[modName]?.dispose();',
      `  stubs[modName] = interceptor.on('jsb.resolveModule', function jsbStub_${safeSuffix}(ev, chain) {`,
      '    if (ev.module !== modName) return chain.next();',
      '    const methods = [...new Set(',
      '      (globalThis.__hsrRules ?? [])',
      '        .filter(r => r.stubModule === modName && r.stubMethod)',
      '        .map(r => r.stubMethod)',
      '    )];',
      '    return methods.length > 0 ? chain.mock({ methods }) : chain.next();',
      '  });',
    );
  }

  lines.push(
    '  return { id, ...detail };',
    '})()',
  );
  return lines.join('\n');
}

export function buildJsbMockListSnippet(): string {
  return [
    '(() => (globalThis.__hsrRules ?? [])',
    "  .filter(r => r.kind === 'jsb-mock')",
    '  .map(r => ({ id: r.id, ...r.detail, hits: r.hits })))()',
  ].join('\n');
}

export function buildJsbMockClearSnippet(methodFilter?: string): string {
  const cond = methodFilter === undefined
    ? "r.kind === 'jsb-mock'"
    : `r.kind === 'jsb-mock' && (r.target === ${
      j(methodFilter)
    } || (r.detail.module && \`\${r.detail.module}.\${r.target}\` === ${
      j(methodFilter)
    }))`;
  return [
    '(() => {',
    '  const rules = globalThis.__hsrRules ?? [];',
    '  let removed = 0;',
    '  const touchedModules = new Set();',
    '  for (let i = rules.length - 1; i >= 0; i--) {',
    '    const r = rules[i];',
    `    if (${cond}) {`,
    '      rules.splice(i, 1);',
    '      if (r.stubModule) touchedModules.add(r.stubModule);',
    '      r.sub.dispose();',
    '      removed++;',
    '    }',
    '  }',
    '  const stubs = globalThis.__hsrModuleStubs ?? {};',
    '  for (const modName of touchedModules) {',
    '    const stillUsed = rules.some(r => r.stubModule === modName);',
    '    if (!stillUsed && stubs[modName]) {',
    '      stubs[modName].dispose();',
    '      delete stubs[modName];',
    '    }',
    '  }',
    "  return { status: 'cleared', via: 'hsr', removed };",
    '})()',
  ].join('\n');
}

export function buildJsbRewriteSnippet(options: {
  target: string;
  module?: string;
  viewId?: string;
  redirectMethod?: string;
  patchArgs?: Record<string, unknown>;
  hasPatchResult: boolean;
  patchResult?: unknown;
  patchCallback?: unknown;
  delayCallbackMs?: number;
  match?: Record<string, unknown>;
  once: boolean;
}): string {
  const parsed = parseJsbTargetSpec(options.target, options.module);
  const matcherLines = buildJsbMatcherLines({
    ...parsed,
    ...(options.viewId === undefined ? {} : { viewId: options.viewId }),
    ...(options.match === undefined ? {} : { match: options.match }),
    indent: '      ',
  });
  const needsResultStage = options.hasPatchResult;
  const needsCallbackStage = options.patchCallback !== undefined
    || (options.delayCallbackMs !== undefined && options.delayCallbackMs > 0);
  const needsDownstreamContext = needsResultStage || needsCallbackStage;

  const detailObj: Record<string, unknown> = {
    ...(options.module === undefined ? {} : { module: options.module }),
    target: options.target,
    ...(options.viewId === undefined ? {} : { viewId: options.viewId }),
    ...(options.redirectMethod === undefined
      ? {}
      : { redirectMethod: options.redirectMethod }),
    ...(options.patchArgs === undefined
      ? {}
      : { patchArgs: options.patchArgs }),
    ...(options.hasPatchResult
      ? { hasPatchResult: true, patchResult: options.patchResult }
      : {}),
    ...(options.patchCallback === undefined
      ? {}
      : { patchCallback: options.patchCallback }),
    ...(options.delayCallbackMs === undefined
      ? {}
      : { delayCallbackMs: options.delayCallbackMs }),
    ...(options.match === undefined ? {} : { match: options.match }),
    once: options.once,
  };

  const lines: string[] = [
    '(() => {',
    '  const rules = (globalThis.__hsrRules = globalThis.__hsrRules ?? []);',
    '  const id = `jrw_${(globalThis.__hsrSeq = (globalThis.__hsrSeq ?? 0) + 1)}`;',
    '  const fnName = `jsbRewrite_${id}`;',
    `  const detail = ${j(detailObj)};`,
    "  const rule = { id, fnName, kind: 'jsb-rewrite', target: detail.target, hits: 0, detail, sub: null };",
    '  const subs = [];',
    '',
    '  const onCall = {',
    '    [fnName](ev, chain) {',
    ...matcherLines,
    ...(options.once
      ? [
        '      if (rule.fired) return chain.next();',
        '      rule.fired = true;',
        '      const idx = rules.indexOf(rule);',
        '      if (idx >= 0) rules.splice(idx, 1);',
        ...(needsDownstreamContext ? [] : ['      rule.sub?.dispose();']),
      ]
      : []),
    '      rule.hits++;',
    '      const nextPatch = {};',
    ...(needsDownstreamContext
      ? ['      nextPatch.context = { ...(ev.context ?? {}), [id]: true };']
      : []),
  ];

  if (
    options.redirectMethod !== undefined || options.patchArgs !== undefined
  ) {
    lines.push('      const args = ev.args.slice();');
    if (options.redirectMethod !== undefined) {
      if (parsed.mode === 'bridge') {
        lines.push(
          '      if (isBridgeCall) {',
          `        args[0] = ${j(options.redirectMethod)};`,
          '      } else {',
          `        nextPatch.method = ${j(options.redirectMethod)};`,
          '      }',
        );
      } else {
        lines.push(`      nextPatch.method = ${j(options.redirectMethod)};`);
      }
    }
    if (options.patchArgs !== undefined) {
      lines.push(
        parsed.mode === 'bridge'
          ? '      const paramIdx = isBridgeCall ? 1 : 0;'
          : '      const paramIdx = 0;',
        '      const isReserved = (ev.callbackIndices ?? []).includes(paramIdx) || (ev.opaqueIndices ?? []).includes(paramIdx);',
        '      if (paramIdx < args.length && !isReserved) {',
        "        const cur = args[paramIdx] && typeof args[paramIdx] === 'object' && !Array.isArray(args[paramIdx]) ? { ...args[paramIdx] } : {};",
        parsed.mode === 'bridge'
          ? "        if (isBridgeCall && cur.data && typeof cur.data === 'object' && !Array.isArray(cur.data)) {\n          cur.data = { ...cur.data, ...detail.patchArgs };\n        } else {\n          Object.assign(cur, detail.patchArgs);\n        }"
          : '        Object.assign(cur, detail.patchArgs);',
        '        args[paramIdx] = cur;',
        '      }',
      );
    }
    lines.push('      nextPatch.args = args;');
  }

  lines.push(
    '      return chain.next(nextPatch);',
    '    },',
    '  }[fnName];',
    "  subs.push(interceptor.on('jsb.call', onCall, { priority: -0.1 }));",
  );

  if (needsResultStage) {
    lines.push(
      '',
      '  const resName = `jsbRewriteRes_${id}`;',
      '  const onResult = {',
      '    [resName](ev, chain) {',
      '      if (!ev.context?.[id]) return chain.next();',
      options.patchResult !== null && typeof options.patchResult === 'object'
        && !Array.isArray(options.patchResult)
        ? "      const nextVal = ev.value && typeof ev.value === 'object' && !Array.isArray(ev.value) ? { ...ev.value, ...detail.patchResult } : detail.patchResult;"
        : '      const nextVal = detail.patchResult;',
      ...(options.once && !needsCallbackStage
        ? [
          '      const idx = rules.indexOf(rule);',
          '      if (idx >= 0) rules.splice(idx, 1);',
          '      rule.sub?.dispose();',
        ]
        : []),
      '      return chain.next({ value: nextVal });',
      '    },',
      '  }[resName];',
      "  subs.push(interceptor.on('jsb.result', onResult));",
    );
  }

  if (needsCallbackStage) {
    lines.push(
      '',
      '  const cbName = `jsbRewriteCb_${id}`;',
      '  const onCallback = {',
      '    [cbName](ev, chain) {',
      '      if (!ev.context?.[id]) return chain.next();',
    );
    if (options.patchCallback !== undefined) {
      if (Array.isArray(options.patchCallback)) {
        lines.push('      const nextCbArgs = detail.patchCallback;');
      } else if (
        options.patchCallback !== null
        && typeof options.patchCallback === 'object'
      ) {
        lines.push(
          "      const nextCbArgs = ev.args.length > 0 && ev.args[0] && typeof ev.args[0] === 'object' && !Array.isArray(ev.args[0])",
          '        ? [{ ...ev.args[0], ...detail.patchCallback }, ...ev.args.slice(1)]',
          '        : [detail.patchCallback];',
        );
      } else {
        lines.push('      const nextCbArgs = [detail.patchCallback];');
      }
    } else {
      lines.push('      const nextCbArgs = ev.args;');
    }
    const hasDelayCb = options.delayCallbackMs !== undefined
      && options.delayCallbackMs > 0;
    if (options.once && !hasDelayCb) {
      lines.push('      rule.sub?.dispose();');
    }
    const nextCallExpr = options.patchCallback !== undefined
      ? 'chain.next({ args: nextCbArgs })'
      : 'chain.next()';
    const delayedRewriteExpr = options.once
      ? `      return new Promise(resolve => setTimeout(() => { resolve(${nextCallExpr}); setTimeout(() => rule.sub?.dispose(), 0); }, ${
        String(options.delayCallbackMs)
      }));`
      : `      return new Promise(resolve => setTimeout(() => resolve(${nextCallExpr}), ${
        String(options.delayCallbackMs)
      }));`;
    lines.push(
      hasDelayCb ? delayedRewriteExpr : `      return ${nextCallExpr};`,
      '    },',
      '  }[cbName];',
      "  subs.push(interceptor.on('jsb.callback', onCallback));",
    );
  }

  lines.push(
    '',
    '  rule.sub = { dispose() { for (const s of subs) s.dispose(); } };',
    '  rules.push(rule);',
    '  return { id, ...detail };',
    '})()',
  );
  return lines.join('\n');
}

export function buildJsbRewriteListSnippet(): string {
  return [
    '(() => (globalThis.__hsrRules ?? [])',
    "  .filter(r => r.kind === 'jsb-rewrite')",
    '  .map(r => ({ id: r.id, ...r.detail, hits: r.hits })))()',
  ].join('\n');
}

export function buildJsbRewriteClearSnippet(methodFilter?: string): string {
  const cond = methodFilter === undefined
    ? "r.kind === 'jsb-rewrite'"
    : `r.kind === 'jsb-rewrite' && r.target === ${j(methodFilter)}`;
  return [
    '(() => {',
    '  const rules = globalThis.__hsrRules ?? [];',
    '  let removed = 0;',
    '  for (let i = rules.length - 1; i >= 0; i--) {',
    '    const r = rules[i];',
    `    if (${cond}) {`,
    '      rules.splice(i, 1)[0].sub.dispose();',
    '      removed++;',
    '    }',
    '  }',
    "  return { status: 'cleared', via: 'hsr', removed };",
    '})()',
  ].join('\n');
}

export function buildJsbTriggerEventSnippet(
  sessionId: number,
  event: string,
  params: unknown,
): string {
  return [
    '(() => {',
    `  const view = lynxViews.getByDebugRouterSessionId(${String(sessionId)});`,
    "  if (!view) return { accepted: false, reason: 'no-view' };",
    '  return {',
    `    accepted: view.sendGlobalEvent(${j(event)}, ${j(params)}),`,
    '    viewId: view.viewId,',
    '  };',
    '})()',
  ].join('\n');
}
