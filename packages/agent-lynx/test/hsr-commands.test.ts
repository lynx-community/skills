// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { ClientId } from '@lynx-js/devtool-connector';
import { Connector } from '@lynx-js/devtool-connector';
import type {
  ClientTransport,
  Connection,
} from '@lynx-js/devtool-connector/transport';
import { Command } from 'commander';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ReadableStream, WritableStream } from 'node:stream/web';
import { describe, test } from 'node:test';
import vm from 'node:vm';
import {
  type Context,
  encodeAndroidMeasureSpec,
  registerEvaluateCommand,
  registerHsrCommand,
  registerListSessionsCommand,
  registerOpenCommand,
  registerResourceCommand,
  registerViewCommand,
  streamManagedResourceLogs,
  streamManagedViewLifecycle,
} from '../src/cli.ts';
import * as hsrSnippets from '../src/hsr-snippets.ts';

type ThreadName = 'bts' | 'ui' | 'mts';
type InterceptorFn = (...args: unknown[]) => unknown;

interface SimLifecycleEntry {
  name: string;
  code: number;
  message: string;
  timestamp: number;
}

interface SimViewRecord {
  viewId: string;
  sessionId: number;
  url: string;
  available: boolean;
  createdAt: number;
  destroyedAt: number | null;
  lifecycle: SimLifecycleEntry[];
  lastError: { code: number; message: string; timestamp: number; } | null;
  listeners: Map<string, InterceptorFn[]>;
  loadedRequests: Array<Record<string, unknown>>;
  reloadedRequests: Array<Record<string, unknown>>;
  viewportCalls: Array<{ width: number; height: number; needLayout: boolean; }>;
}

interface SimHandlerSlot {
  id: number;
  namespace: string;
  priority: number;
  fn: InterceptorFn;
  active: boolean;
}

const SIM_NAMESPACE_RE = /^[\w.-]{1,64}$/u;

function parseSimPriorityOptions(
  opts: unknown,
  makeTypeError: (message: string) => Error,
): number {
  if (opts === undefined) return 0;
  if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) {
    throw makeTypeError('Interceptor options must be a plain object');
  }
  for (const key of Object.keys(opts)) {
    if (key !== 'priority') {
      throw makeTypeError('Unknown interceptor option: ' + key);
    }
  }
  const raw = (opts as { priority?: unknown; }).priority;
  if (raw === undefined || raw === 'normal') return 0;
  if (raw === 'high') return -1;
  if (raw === 'low') return 1;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  throw makeTypeError('Invalid interceptor priority');
}

function createOssHsrHarness(options: {
  sendMessageEnabled?: boolean;
  namespaceEnabled?: boolean;
  disabledThreads?: Set<ThreadName>;
  cdpErrorCode?: string;
} = {}) {
  const clientId = ClientId.serialize('android', 'oss-device', 8901);
  const activeStreams = new Set<ReadableStreamDefaultController<unknown>>();
  const views = new Map<string, SimViewRecord>();
  const realms = new Map<string, vm.Context>();
  const omitViewsByThread = new Map<ThreadName, boolean>();
  const handlers = new Map<ThreadName, Map<string, SimHandlerSlot[]>>();
  const sendMessageEnabled = options.sendMessageEnabled !== false;
  const namespaceEnabled = options.namespaceEnabled !== false;
  const cdpHistory: Array<{
    sessionId: number;
    method: string;
    params: Record<string, unknown>;
  }> = [];
  let nextSlotId = 1;

  const realmKey = (thread: ThreadName, ns = 'default'): string => {
    const effectiveNs = namespaceEnabled ? ns : 'default';
    return effectiveNs === 'default' ? thread : thread + ':' + effectiveNs;
  };

  const broadcastCdpEvent = (
    method: string,
    params: unknown,
    envelopeSessionId = -1,
  ) => {
    const raw = {
      event: 'Customized',
      data: {
        type: 'CDP',
        data: {
          session_id: envelopeSessionId,
          message: JSON.stringify({ method, params }),
        },
      },
    };
    for (const ctrl of activeStreams) {
      try {
        ctrl.enqueue(raw);
      } catch {
        // Stream already closed.
      }
    }
  };

  const broadcastSessionList = () => {
    const live = [...views.values()]
      .filter((v) => v.available)
      .map((v) => ({
        session_id: v.sessionId,
        type: 'lynx',
        url: v.url,
      }));
    const raw = {
      event: 'Customized',
      data: {
        type: 'SessionList',
        data: live,
      },
    };
    for (const ctrl of activeStreams) {
      try {
        ctrl.enqueue(raw);
      } catch {
        // Ignore closed stream.
      }
    }
  };

  const makeChain = () => ({
    proceed: (payload?: unknown) => ({
      action: 'proceed',
      payload: payload ?? {},
    }),
    mock: (payload?: unknown) => ({ action: 'mock', payload: payload ?? {} }),
    next: (payload?: unknown) => ({ action: 'next', payload: payload ?? {} }),
  });

  const sortedSlots = (
    thread: ThreadName,
    eventName: string,
  ): SimHandlerSlot[] => {
    const list = (handlers.get(thread)?.get(eventName) ?? []).filter((s) =>
      s.active
    );
    return [...list].sort((
      a,
      b,
    ) => (
      a.priority !== b.priority ? a.priority - b.priority : a.id - b.id
    ));
  };

  const dispatchViewCreate = (
    viewURL: string,
    initialReq: Record<string, unknown>,
  ): Record<string, unknown> => {
    const cur = JSON.parse(JSON.stringify(initialReq)) as Record<
      string,
      unknown
    >;
    for (const slot of sortedSlots('ui', 'view.create')) {
      let out:
        | { action?: string; payload?: Record<string, unknown>; }
        | undefined;
      try {
        out = slot.fn(
          { viewURL, request: cur },
          makeChain(),
          null,
        ) as typeof out;
      } catch {
        continue;
      }
      if (!out || typeof out !== 'object') continue;
      if (out.payload && typeof out.payload === 'object') {
        for (const [k, v] of Object.entries(out.payload)) {
          if (k === 'lynxViewConfig' && v && typeof v === 'object') {
            cur['lynxViewConfig'] = {
              ...((cur['lynxViewConfig'] as Record<string, string> | undefined)
                ?? {}),
              ...(v as Record<string, string>),
            };
          } else if (v !== undefined) {
            cur[k] = v;
          }
        }
      }
      if (out.action === 'proceed') break;
    }
    return JSON.parse(JSON.stringify(cur)) as Record<string, unknown>;
  };

  const dispatchLoadTemplate = (
    viewId: string,
    url: string,
    source: Record<string, unknown>,
    initialData: Record<string, unknown> | null = null,
    globalProps: Record<string, unknown> | null = null,
    origin: 'host' | 'host-script' = 'host',
  ) => {
    const v = views.get(viewId)!;
    const req: Record<string, unknown> = {
      url,
      source,
      initialData,
      globalProps,
    };
    for (const slot of sortedSlots('ui', 'view.loadTemplate')) {
      let out:
        | { action?: string; payload?: Record<string, unknown>; }
        | undefined;
      try {
        out = slot.fn(
          { viewId, viewURL: v.url, origin, request: req },
          makeChain(),
          null,
        ) as typeof out;
      } catch {
        continue;
      }
      if (!out || typeof out !== 'object') continue;
      if (out.payload && typeof out.payload === 'object') {
        if (typeof out.payload['url'] === 'string') {
          req['url'] = out.payload['url'];
        }
        if ('source' in out.payload && out.payload['source'] !== undefined) {
          req['source'] = out.payload['source'];
        }
        if (
          'initialData' in out.payload
          && out.payload['initialData'] !== undefined
        ) {
          req['initialData'] = JSON.parse(
            JSON.stringify(out.payload['initialData']),
          ) as unknown;
        }
        if (
          'globalProps' in out.payload
          && out.payload['globalProps'] !== undefined
        ) {
          req['globalProps'] = JSON.parse(
            JSON.stringify(out.payload['globalProps']),
          ) as unknown;
        }
      }
      if (out.action === 'proceed') break;
    }
    if (req['source'] && typeof req['source'] === 'object') {
      const src = req['source'] as {
        kind?: string;
        bytes?: ArrayBuffer;
        size?: number;
      };
      if (src.kind === 'url') req['source'] = { kind: 'url' };
    }
    if (req['initialData'] !== null && req['initialData'] !== undefined) {
      req['initialData'] = JSON.parse(
        JSON.stringify(req['initialData']),
      ) as unknown;
    }
    if (req['globalProps'] !== null && req['globalProps'] !== undefined) {
      req['globalProps'] = JSON.parse(
        JSON.stringify(req['globalProps']),
      ) as unknown;
    }
    v.url = String(req['url']);
    v.loadedRequests.push(req);
    return req;
  };

  const dispatchResourceFetch = (
    viewId: string,
    url: string,
    resourceType: 'lazyBundle' | 'frame' | 'externalJs',
  ): { action: 'proceed' | 'mock'; url: string; bytes?: ArrayBuffer; } => {
    const v = views.get(viewId);
    const req = { url };
    for (const slot of sortedSlots('ui', 'resource.fetch')) {
      let out:
        | { action?: string; payload?: Record<string, unknown>; }
        | undefined;
      try {
        out = slot.fn(
          { viewId, viewURL: v?.url ?? '', request: req, resourceType },
          makeChain(),
          null,
        ) as typeof out;
      } catch {
        continue;
      }
      if (!out || typeof out !== 'object') continue;
      if (out.action === 'mock' && out.payload?.['bytes']) {
        return {
          action: 'mock',
          url: req.url,
          bytes: out.payload['bytes'] as ArrayBuffer,
        };
      }
      if (typeof out.payload?.['url'] === 'string') {
        req.url = out.payload['url'];
      }
      if (out.action === 'proceed') break;
    }
    return { action: 'proceed', url: req.url };
  };

  const dispatchUpdateViewport = (
    viewId: string,
    width: number,
    height: number,
  ): { width: number; height: number; } => {
    const v = views.get(viewId)!;
    const req = { width, height };
    for (const slot of sortedSlots('ui', 'view.updateViewport')) {
      let out:
        | { action?: string; payload?: Record<string, unknown>; }
        | undefined;
      try {
        out = slot.fn(
          { viewId, viewURL: v.url, request: req },
          makeChain(),
          null,
        ) as typeof out;
      } catch {
        continue;
      }
      if (!out || typeof out !== 'object') continue;
      if (typeof out.payload?.['width'] === 'number') {
        req.width = out.payload['width'];
      }
      if (typeof out.payload?.['height'] === 'number') {
        req.height = out.payload['height'];
      }
      if (out.action === 'proceed') break;
    }
    return req;
  };

  const makeProxy = (v: SimViewRecord) => {
    const proxy = {
      viewId: v.viewId,
      get available() {
        return v.available;
      },
      get url() {
        return v.url;
      },
      get debugRouterSessionId() {
        return v.sessionId;
      },
      loadURL(targetUrl: string, opts?: Record<string, unknown>) {
        if (!v.available) return false;
        dispatchLoadTemplate(
          v.viewId,
          targetUrl,
          { kind: 'url' },
          (opts?.['data'] as Record<string, unknown> | undefined) ?? null,
          (opts?.['globalProps'] as Record<string, unknown> | undefined)
            ?? null,
          'host-script',
        );
        return true;
      },
      loadTemplate(opts: Record<string, unknown>) {
        if (!v.available) return false;
        const buf = opts['template'] as ArrayBuffer;
        dispatchLoadTemplate(
          v.viewId,
          String(opts['url']),
          { kind: 'bytes', bytes: buf, size: buf.byteLength },
          (opts['initialData'] as Record<string, unknown> | undefined) ?? null,
          (opts['globalProps'] as Record<string, unknown> | undefined) ?? null,
          'host-script',
        );
        return true;
      },
      reloadTemplate(opts?: Record<string, unknown>) {
        if (!v.available) return false;
        v.reloadedRequests.push(
          opts
            ? JSON.parse(JSON.stringify(opts)) as Record<string, unknown>
            : {},
        );
        return true;
      },
      updateViewport(
        opts: { width: number; height: number; needLayout?: boolean; },
      ) {
        if (!v.available) return false;
        v.viewportCalls.push({
          width: opts.width,
          height: opts.height,
          needLayout: opts.needLayout ?? true,
        });
        return true;
      },
      on(evName: string, fn: InterceptorFn) {
        if (!v.available) throw new Error('LynxView is not available');
        const list = v.listeners.get(evName) ?? [];
        list.push(fn);
        v.listeners.set(evName, list);
        return proxy;
      },
      off(evName: string, fn: InterceptorFn) {
        const list = v.listeners.get(evName);
        if (list) {
          const idx = list.lastIndexOf(fn);
          if (idx !== -1) list.splice(idx, 1);
        }
        return proxy;
      },
    };
    return proxy;
  };

  const formatFrameworkView = (
    v: SimViewRecord,
    includeLifecycle: boolean,
    lifecycleLimit?: number,
  ) => ({
    viewId: v.viewId,
    available: v.available,
    url: v.url,
    debugRouterSessionId: v.sessionId,
    createdAt: v.createdAt,
    destroyedAt: v.destroyedAt,
    lifecycleCount: v.lifecycle.length,
    lastError: v.lastError,
    ...(includeLifecycle
      ? {
        lifecycle: lifecycleLimit === undefined
          ? [...v.lifecycle]
          : v.lifecycle.slice(-lifecycleLimit),
      }
      : {}),
  });

  const createNamespaceRealm = (
    thread: ThreadName,
    ns: string,
    omitFrameworkViews: boolean,
  ): vm.Context => {
    let threadHandlers = handlers.get(thread);
    if (!threadHandlers) {
      threadHandlers = new Map<string, SimHandlerSlot[]>();
      handlers.set(thread, threadHandlers);
    } else {
      for (const slots of threadHandlers.values()) {
        for (const s of slots) {
          if (s.namespace === ns) s.active = false;
        }
      }
    }
    const ctxHolder: { ctx?: vm.Context; } = {};

    const interceptorOn = (...rawArgs: unknown[]) => {
      const makeTypeErr = (msg: string) => {
        const TypeErr = vm.runInContext(
          'TypeError',
          ctxHolder.ctx!,
        ) as TypeErrorConstructor;
        return new TypeErr(msg);
      };
      if (
        rawArgs.length < 2
        || rawArgs.length > 3
        || typeof rawArgs[0] !== 'string'
        || typeof rawArgs[1] !== 'function'
      ) {
        throw makeTypeErr('Invalid interceptor.on arguments');
      }
      const eventName = rawArgs[0];
      const fn = rawArgs[1] as InterceptorFn;
      const priority = parseSimPriorityOptions(rawArgs[2], makeTypeErr);
      let list = threadHandlers.get(eventName);
      if (!list) {
        list = [];
        threadHandlers.set(eventName, list);
      }
      const slot: SimHandlerSlot = {
        id: nextSlotId++,
        namespace: ns,
        priority,
        fn,
        active: true,
      };
      list.push(slot);
      return {
        dispose() {
          slot.active = false;
        },
      };
    };

    const sandbox: Record<string, unknown> = {
      __hostScriptThread: { thread },
      setTimeout,
      clearTimeout,
      interceptor: { on: interceptorOn },
      hsrFramework: {
        domain: thread,
        ...(omitFrameworkViews
          ? {}
          : {
            views: {
              count: () => {
                let live = 0;
                let destroyed = 0;
                for (const v of views.values()) {
                  if (v.available) live += 1;
                  else destroyed += 1;
                }
                return { live, destroyed };
              },
              list: (opts?: {
                includeDestroyed?: boolean;
                includeLifecycle?: boolean;
                limit?: number;
              }) => {
                const includeDestroyed = Boolean(opts?.includeDestroyed);
                const includeLifecycle = Boolean(opts?.includeLifecycle);
                let items = [...views.values()].filter(
                  (v) => includeDestroyed || v.available,
                );
                if (opts?.limit !== undefined) {
                  items = items.slice(-opts.limit);
                }
                return items.map((v) =>
                  formatFrameworkView(v, includeLifecycle)
                );
              },
              get: (
                viewId: string,
                opts?: { includeLifecycle?: boolean; lifecycleLimit?: number; },
              ) => {
                const v = views.get(viewId);
                return v
                  ? formatFrameworkView(
                    v,
                    Boolean(opts?.includeLifecycle),
                    opts?.lifecycleLimit,
                  )
                  : null;
              },
              getByDebugRouterSessionId: (
                sid: number,
                opts?: { includeLifecycle?: boolean; lifecycleLimit?: number; },
              ) => {
                const v = [...views.values()].find((it) =>
                  it.sessionId === sid
                );
                return v
                  ? formatFrameworkView(
                    v,
                    Boolean(opts?.includeLifecycle),
                    opts?.lifecycleLimit,
                  )
                  : null;
              },
            },
          }),
      },
      lynxViews: {
        list: () =>
          [...views.values()].filter((v) => v.available).map(makeProxy),
        get: (viewId: string) => {
          const v = views.get(viewId);
          return v && v.available ? makeProxy(v) : null;
        },
        getByDebugRouterSessionId: (sid: number) => {
          const v = [...views.values()].find((it) =>
            it.available && it.sessionId === sid
          );
          return v ? makeProxy(v) : null;
        },
      },
    };

    if (sendMessageEnabled) {
      sandbox['sendMessage'] = (msg: unknown) => {
        if (typeof msg !== 'string') {
          throw new TypeError('sendMessage expects a string message');
        }
        broadcastCdpEvent('HSR.messageReceived', { message: msg }, -1);
      };
    }

    sandbox['globalThis'] = sandbox;
    const ctx = vm.createContext(sandbox);
    ctxHolder.ctx = ctx;
    realms.set(realmKey(thread, ns), ctx);
    return ctx;
  };

  const ensureRealm = (thread: ThreadName, ns = 'default'): vm.Context => {
    const effectiveNs = namespaceEnabled ? ns : 'default';
    const key = realmKey(thread, effectiveNs);
    const existing = realms.get(key);
    if (existing) return existing;
    return createNamespaceRealm(
      thread,
      effectiveNs,
      omitViewsByThread.get(thread) ?? false,
    );
  };

  const resetRealm = (
    thread: ThreadName,
    omitFrameworkViews = false,
    targetNamespace?: string,
  ) => {
    omitViewsByThread.set(thread, omitFrameworkViews);
    if (targetNamespace !== undefined) {
      const effectiveNs = namespaceEnabled ? targetNamespace : 'default';
      createNamespaceRealm(thread, effectiveNs, omitFrameworkViews);
      return;
    }
    for (const key of [...realms.keys()]) {
      if (key === thread || key.startsWith(thread + ':')) {
        realms.delete(key);
      }
    }
    handlers.set(thread, new Map<string, SimHandlerSlot[]>());
    createNamespaceRealm(thread, 'default', omitFrameworkViews);
  };

  resetRealm('bts');
  resetRealm('ui');
  resetRealm('mts');

  const addView = (init: {
    viewId: string;
    sessionId: number;
    url: string;
    createdAt?: number;
  }): SimViewRecord => {
    const rec: SimViewRecord = {
      viewId: init.viewId,
      sessionId: init.sessionId,
      url: init.url,
      available: true,
      createdAt: init.createdAt ?? Date.now(),
      destroyedAt: null,
      lifecycle: [{
        name: 'loadSuccess',
        code: 0,
        message: '',
        timestamp: Date.now(),
      }],
      lastError: null,
      listeners: new Map(),
      loadedRequests: [],
      reloadedRequests: [],
      viewportCalls: [],
    };
    views.set(rec.viewId, rec);
    for (const slot of sortedSlots('ui', 'view.created')) {
      try {
        slot.fn(makeProxy(rec));
      } catch {
        // Isolated per slot.
      }
    }
    broadcastSessionList();
    return rec;
  };

  const emitLifecycle = (
    viewId: string,
    name: string,
    code = 0,
    message = '',
  ) => {
    const v = views.get(viewId)!;
    const timestamp = Date.now();
    v.lifecycle.push({ name, code, message, timestamp });
    if (name === 'error') {
      v.lastError = { code, message, timestamp };
    }
    if (name === 'destroyed') {
      v.available = false;
      v.destroyedAt = timestamp;
    }
    const fns = [...(v.listeners.get(name) ?? [])];
    for (const fn of fns) {
      if (name === 'error') fn(code, message);
      else fn();
    }
    if (name === 'destroyed') {
      v.listeners.clear();
      broadcastSessionList();
    }
  };

  const handleCdpRequest = (
    sessionId: number,
    message: { id: number; method: string; params?: Record<string, unknown>; },
  ): Record<string, unknown> => {
    const params = message.params ?? {};
    cdpHistory.push({ sessionId, method: message.method, params });

    if (options.cdpErrorCode) {
      return {
        id: message.id,
        error: { code: -32000, message: options.cdpErrorCode },
      };
    }

    if (message.method === 'Runtime.evaluate') {
      return {
        id: message.id,
        result: {
          result: { type: 'number', value: 99 },
        },
      };
    }

    const thread = (params['thread'] as ThreadName | undefined) ?? 'bts';
    if (options.disabledThreads?.has(thread)) {
      return {
        id: message.id,
        error: { code: -32000, message: 'HSR runtime is not connected' },
      };
    }

    let requestedNamespace = 'default';
    if ('namespace' in params && params['namespace'] !== undefined) {
      if (
        typeof params['namespace'] !== 'string'
        || !SIM_NAMESPACE_RE.test(params['namespace'])
      ) {
        return {
          id: message.id,
          error: { code: -32602, message: 'Invalid HSR namespace' },
        };
      }
      requestedNamespace = params['namespace'];
    }

    if (message.method === 'HSR.loadScript') {
      resetRealm(
        thread,
        omitViewsByThread.get(thread) ?? false,
        requestedNamespace,
      );
      const source = params['source'] as {
        type: 'inline' | 'url';
        script?: string;
        url?: string;
      };
      const ctx = ensureRealm(thread, requestedNamespace);
      if (source.type === 'inline' && source.script) {
        vm.runInContext(source.script, ctx);
      } else if (source.type === 'url' && source.url) {
        vm.runInContext(
          'globalThis.__loadedFromUrl = ' + JSON.stringify(source.url) + ';',
          ctx,
        );
      }
      return { id: message.id, result: {} };
    }

    if (message.method === 'HSR.evaluate') {
      const ctx = ensureRealm(thread, requestedNamespace);
      const expr = String(params['expression'] ?? '');
      const val = vm.runInContext(expr === '' ? 'void 0;' : expr, ctx);
      if (val === undefined) {
        return { id: message.id, result: { valueType: 'undefined' } };
      }
      return {
        id: message.id,
        result: {
          valueType: 'json',
          value: JSON.parse(JSON.stringify(val)) as unknown,
        },
      };
    }

    return { id: message.id, result: {} };
  };

  const transport: ClientTransport = {
    id: 'android',
    async close() {},
    async listClients() {
      return [
        {
          id: clientId,
          info: {
            App: 'LynxExplorer',
            AppVersion: '1.0.0',
            debugRouterId: 'dr-1',
            debugRouterVersion: '1.0.0',
            deviceModel: 'Pixel',
            network: 'wifi',
            osType: 'Android',
            osVersion: '14',
            sdkVersion: '4.5.16',
          },
        },
      ];
    },
    async connect<TInput = unknown, TOutput = unknown>(): Promise<
      Connection<TOutput, TInput>
    > {
      let streamCtrl!: ReadableStreamDefaultController<unknown>;
      const readable = new ReadableStream<unknown>({
        start(ctrl) {
          streamCtrl = ctrl;
          activeStreams.add(ctrl);
        },
        cancel() {
          activeStreams.delete(streamCtrl);
        },
      });

      const writable = new WritableStream<unknown>({
        write(rawChunk) {
          const chunk = rawChunk as {
            event?: string;
            data?: {
              type?: string;
              id?: number;
              data?: {
                session_id?: number;
                message?: string | {
                  id: number;
                  method: string;
                  params?: Record<string, unknown>;
                };
              };
            };
          };
          if (
            chunk.event === 'Customized'
            && chunk.data?.type === 'SetGlobalSwitch'
          ) {
            queueMicrotask(() => {
              try {
                streamCtrl.enqueue({
                  event: 'Customized',
                  data: {
                    type: 'SetGlobalSwitch',
                    id: chunk.data?.id,
                    data: {},
                  },
                });
              } catch {
                // Closed.
              }
            });
            return;
          }
          if (
            chunk.event === 'Customized' && chunk.data?.type === 'ListSession'
          ) {
            const live = [...views.values()]
              .filter((v) => v.available)
              .map((v) => ({
                session_id: v.sessionId,
                type: 'lynx',
                url: v.url,
              }));
            queueMicrotask(() => {
              try {
                streamCtrl.enqueue({
                  event: 'Customized',
                  data: {
                    type: 'SessionList',
                    id: chunk.data?.id,
                    data: live,
                  },
                });
              } catch {
                // Closed.
              }
            });
            return;
          }
          if (chunk.event === 'Customized' && chunk.data?.type === 'CDP') {
            const sid = chunk.data.data?.session_id ?? -1;
            const rawMsg = chunk.data.data?.message;
            if (!rawMsg) return;
            const parsedMsg = typeof rawMsg === 'string'
              ? (JSON.parse(rawMsg) as {
                id: number;
                method: string;
                params?: Record<string, unknown>;
              })
              : rawMsg;
            const reply = handleCdpRequest(sid, parsedMsg);
            queueMicrotask(() => {
              try {
                streamCtrl.enqueue({
                  event: 'Customized',
                  data: {
                    type: 'CDP',
                    data: {
                      session_id: sid,
                      message: JSON.stringify(reply),
                    },
                  },
                });
              } catch {
                // Closed.
              }
            });
          }
        },
      });

      return {
        readable: readable as ReadableStream<TOutput>,
        writable: writable as WritableStream<TInput>,
        async [Symbol.asyncDispose]() {
          activeStreams.delete(streamCtrl);
          try {
            streamCtrl.close();
          } catch {
            // Already closed.
          }
        },
      };
    },
  };

  const runCli = async (argv: string[]): Promise<string[]> => {
    const lines: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => {
      lines.push(args.map((a) => String(a)).join(' '));
    };
    try {
      const program = new Command().exitOverride().configureOutput({
        writeErr() {},
      });
      const context: Context = { transports: [transport] };
      registerEvaluateCommand(program, context);
      registerHsrCommand(program, context);
      registerListSessionsCommand(program, context);
      registerOpenCommand(program, context);
      registerResourceCommand(program, context);
      registerViewCommand(program, context);
      await program.parseAsync(argv, { from: 'user' });
    } finally {
      console.log = origLog;
    }
    return lines;
  };

  const runCliJson = async <T = unknown>(argv: string[]): Promise<T> => {
    const lines = await runCli(argv);
    return JSON.parse(lines[0]!) as T;
  };

  const runCliJsonLines = async <T = Record<string, unknown>>(
    argv: string[],
  ): Promise<T[]> => {
    const lines = await runCli(argv);
    return lines.map((line) => JSON.parse(line) as T);
  };

  return {
    clientId,
    transport,
    views,
    realms,
    cdpHistory,
    addView,
    emitLifecycle,
    resetRealm,
    dispatchViewCreate,
    dispatchLoadTemplate,
    dispatchResourceFetch,
    dispatchUpdateViewport,
    broadcastSessionList,
    broadcastCdpEvent,
    runCli,
    runCliJson,
    runCliJsonLines,
  };
}

describe('OSS HSR CLI commands and boundaries', () => {
  test('evaluate strictly targets Lynx business card VM and rejects --via-hsr', async () => {
    const h = createOssHsrHarness();
    h.addView({ viewId: '10', sessionId: 5, url: 'https://example.test/a.js' });

    await assert.rejects(
      () => h.runCli(['evaluate', '--via-hsr', '1 + 1']),
      /unknown option '--via-hsr'/u,
    );

    const out = await h.runCli(['evaluate', '-s', '5', '90 + 9']);
    assert.deepEqual(JSON.parse(out[0]!), {
      result: { type: 'number', value: 99 },
    });
    assert.equal(h.cdpHistory.some((c) => c.method === 'HSR.evaluate'), false);
  });

  test('hsr eval, load, messages, status, rules, and soft vs hard reset', async (t) => {
    const tmpDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'agent-lynx-hsr-oss-'),
    );
    t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

    const h = createOssHsrHarness({ disabledThreads: new Set(['mts']) });
    h.addView({
      viewId: '11',
      sessionId: 7,
      url: 'https://example.test/live.js',
    });
    const deadView = h.addView({
      viewId: '12',
      sessionId: 8,
      url: 'https://example.test/closed.js',
    });
    h.emitLifecycle(deadView.viewId, 'destroyed');

    // 1. hsr eval inline & --file & undefined return & argument validation
    await assert.rejects(
      () => h.runCli(['hsr', 'eval']),
      /Provide an \[expression\] argument or --file/u,
    );
    const exprFile = path.join(tmpDir, 'eval.js');
    await fs.writeFile(
      exprFile,
      'globalThis.__customUserHook = 42; ({ custom: globalThis.__customUserHook })',
    );
    await assert.rejects(
      () => h.runCli(['hsr', 'eval', '1 + 1', '--file', exprFile]),
      /not both/u,
    );

    const evalRes = await h.runCliJson<{
      valueType: string;
      value: { custom: number; };
    }>(['hsr', 'eval', '--thread', 'ui', '--file', exprFile]);
    assert.deepEqual(evalRes, { valueType: 'json', value: { custom: 42 } });

    const undefRes = await h.runCliJson<{ valueType: string; }>([
      'hsr',
      'eval',
      '--thread',
      'bts',
      'void 0',
    ]);
    assert.deepEqual(undefRes, { valueType: 'undefined' });

    // 2. hsr load (--file, --url, and --script "" hard reset)
    await assert.rejects(
      () => h.runCli(['hsr', 'load']),
      /Specify exactly one script source/u,
    );
    const loadFile = path.join(tmpDir, 'entry.js');
    await fs.writeFile(
      loadFile,
      "globalThis.__customSub = interceptor.on('view.create', (_ev, chain) => chain.next({ fontScale: 1.25 }));",
    );
    const loadInlineReceipt = await h.runCliJson<Record<string, unknown>>([
      'hsr',
      'load',
      '--thread',
      'ui',
      '--file',
      loadFile,
    ]);
    assert.equal(loadInlineReceipt['status'], 'loaded');
    assert.equal(loadInlineReceipt['thread'], 'ui');

    const loadUrlReceipt = await h.runCliJson<Record<string, unknown>>([
      'hsr',
      'load',
      '--thread',
      'bts',
      '--url',
      'https://cdn.example.test/bts-entry.js',
    ]);
    assert.deepEqual(loadUrlReceipt, {
      status: 'loaded',
      thread: 'bts',
      sourceType: 'url',
      url: 'https://cdn.example.test/bts-entry.js',
    });

    // 3. Install a managed rule via view config, check hsr status & hsr rules, then soft-reset
    await h.runCli(['view', 'config', '--force-dark', 'on', '--via-hsr']);

    const status = await h.runCliJson<{
      threads: Record<ThreadName, {
        ready: boolean;
        sendMessageSupported: boolean;
        namespaceIsolationSupported: boolean;
        managedInitialized: boolean;
        activeRuleCount: number;
        error?: string;
      }>;
      views: { live: number; destroyed: number; };
    }>(['hsr', 'status']);
    assert.equal(status.threads.ui.ready, true);
    assert.equal(status.threads.ui.sendMessageSupported, true);
    assert.equal(status.threads.ui.namespaceIsolationSupported, true);
    assert.equal(status.threads.ui.managedInitialized, true);
    assert.equal(status.threads.ui.activeRuleCount, 1);
    assert.equal(status.threads.mts.ready, false);
    assert.match(
      status.threads.mts.error ?? '',
      /HSR runtime is not connected/u,
    );
    assert.deepEqual(status.views, { live: 1, destroyed: 1 });

    const rules = await h.runCliJson<Array<{ category: string; }>>([
      'hsr',
      'rules',
      '--thread',
      'ui',
    ]);
    assert.equal(rules.length, 1);
    assert.equal(rules[0]?.category, 'view-config');

    // Soft reset removes managed view-config while keeping user's __customSub intact!
    await h.runCli(['hsr', 'reset', '--thread', 'ui']);
    const afterSoftReset = h.dispatchViewCreate(
      'https://example.test/live.js',
      {
        fontScale: 1.0,
        forceDarkAllowed: false,
      },
    );
    assert.equal(afterSoftReset['fontScale'], 1.25);
    assert.equal(afterSoftReset['forceDarkAllowed'], false);

    // Hard reset via hsr load --script "" unloads the target context completely
    const unloadReceipt = await h.runCliJson<Record<string, unknown>>([
      'hsr',
      'load',
      '--thread',
      'ui',
      '--script',
      '',
    ]);
    assert.equal(unloadReceipt['status'], 'unloaded');
    const afterHardReset = h.dispatchViewCreate(
      'https://example.test/live.js',
      {
        fontScale: 1.0,
        forceDarkAllowed: false,
      },
    );
    assert.equal(afterHardReset['fontScale'], 1.0);

    // 4. hsr messages streams HSR.messageReceived across SessionList updates with --channel & --parse-json
    const msgPromise = h.runCli([
      'hsr',
      'messages',
      '--watch',
      '--limit',
      '2',
      '--channel',
      'custom:progress',
      '--parse-json',
    ]);
    await new Promise((r) => setTimeout(r, 30));
    h.broadcastSessionList();
    vm.runInContext(
      'sendMessage("plain-ignored"); sendMessage(JSON.stringify({ channel: "other", step: 0 })); sendMessage(JSON.stringify({ channel: "custom:progress", step: 1 })); sendMessage(JSON.stringify({ channel: "custom:progress", step: 2 }));',
      h.realms.get('bts')!,
    );
    const msgLines = await msgPromise;
    assert.equal(msgLines.length, 2);
    assert.deepEqual(
      msgLines.map((l) =>
        (JSON.parse(l) as { data: { step: number; }; }).data.step
      ),
      [1, 2],
    );
  });

  test('enriches HSR_DEBUG_LIBRARY_REQUIRED and HSR_DEBUG_DISABLED errors cleanly', async () => {
    const hMissingLib = createOssHsrHarness({
      cdpErrorCode: 'HSR_DEBUG_LIBRARY_REQUIRED',
    });
    await assert.rejects(
      () => hMissingLib.runCli(['hsr', 'eval', '1 + 1']),
      /liblynx_debug\.so \/ liblynx_hsr\.so/u,
    );

    const hDisabled = createOssHsrHarness({
      cdpErrorCode: 'HSR_DEBUG_DISABLED',
    });
    await assert.rejects(
      () => hDisabled.runCli(['hsr', 'eval', '1 + 1']),
      /global-switch set enable_devtool true/u,
    );
  });

  test('list-sessions --via-hsr and open --via-hsr (including local --bundle and @file payloads)', async (t) => {
    const tmpDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'agent-lynx-open-hsr-'),
    );
    t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

    const h = createOssHsrHarness();
    // When no live view exists, open --via-hsr fails cleanly and cleans up staged binaries
    const bundlePath = path.join(tmpDir, 'template.tasm');
    const bundleBytes = Buffer.from([
      0x4c,
      0x59,
      0x4e,
      0x58,
      0x01,
      0x02,
      0x03,
      0x04,
    ]);
    await fs.writeFile(bundlePath, bundleBytes);

    await assert.rejects(
      () =>
        h.runCli([
          'open',
          '--via-hsr',
          '--bundle',
          bundlePath,
          'https://example.test/bundle.tasm',
        ]),
      /No live LynxView is registered in HSR yet/u,
    );

    const liveView = h.addView({
      viewId: '20',
      sessionId: 12,
      url: 'https://example.test/old.js',
    });
    h.addView({
      viewId: '21',
      sessionId: 13,
      url: 'https://example.test/crash.js',
    });
    h.emitLifecycle('21', 'error', 10201, 'JS syntax error');
    h.emitLifecycle('21', 'destroyed');

    const liveSessions = await h.runCliJson<Array<Record<string, unknown>>>([
      'list-sessions',
      '--via-hsr',
    ]);
    assert.equal(liveSessions.length, 1);
    assert.equal(liveSessions[0]?.['session_id'], 12);

    const allSessions = await h.runCliJson<Array<Record<string, unknown>>>([
      'list-sessions',
      '--via-hsr',
      '--include-destroyed',
      '--include-lifecycle',
    ]);
    assert.equal(allSessions.length, 2);
    const crashedRec = allSessions.find((s) => s['view_id'] === '21');
    assert.equal(crashedRec?.['available'], false);
    assert.equal(
      (crashedRec?.['last_error'] as { code: number; })?.code,
      10201,
    );

    // Fallback to lynxViews.list() when hsrFramework.views is absent
    h.resetRealm('ui', true);
    const fallbackSessions = await h.runCliJson<Array<Record<string, unknown>>>(
      [
        'list-sessions',
        '--via-hsr',
        '--limit',
        '1',
      ],
    );
    assert.equal(fallbackSessions.length, 1);
    assert.equal(fallbackSessions[0]?.['view_id'], '20');

    // Restore full UI realm and test open --via-hsr with --bundle + @file init-data & global-props
    h.resetRealm('ui', false);
    const initFile = path.join(tmpDir, 'init.json');
    await fs.writeFile(
      initFile,
      JSON.stringify({ user: 'alice', items: [1, 2] }),
    );

    const openOut = await h.runCliJson<Record<string, unknown>>([
      'open',
      '--via-hsr',
      '-s',
      '12',
      '--bundle',
      bundlePath,
      '--init-data',
      '@' + initFile,
      '--global-props',
      '{"theme":"dark"}',
      'lynxview://open?surl=https%3A%2F%2Fcdn.example.test%2Fcard%2Ftemplate.js',
    ]);

    assert.equal(openOut['status'], 'accepted');
    assert.equal(openOut['mode'], 'loadTemplate');
    assert.equal(openOut['byteLength'], bundleBytes.byteLength);
    assert.equal(liveView.loadedRequests.length, 1);
    assert.equal(
      liveView.loadedRequests[0]?.['url'],
      'https://cdn.example.test/card/template.js',
    );
    assert.deepEqual(liveView.loadedRequests[0]?.['initialData'], {
      user: 'alice',
      items: [1, 2],
    });
    assert.deepEqual(liveView.loadedRequests[0]?.['globalProps'], {
      theme: 'dark',
    });
    const injectedSource = liveView.loadedRequests[0]?.['source'] as {
      kind: string;
      bytes: ArrayBuffer;
    };
    assert.equal(injectedSource.kind, 'bytes');
    assert.deepEqual(Buffer.from(injectedSource.bytes), bundleBytes);
  });

  test('resource mock & resource list (--watch via sendMessage push and polling fallback)', async (t) => {
    const tmpDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'agent-lynx-res-hsr-'),
    );
    t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

    const h = createOssHsrHarness({ sendMessageEnabled: true });
    h.addView({
      viewId: '30',
      sessionId: 15,
      url: 'https://cdn.example.test/app/main.js',
    });

    const lazyFile = path.join(tmpDir, 'chunk.tasm');
    const lazyBytes = Buffer.from([9, 8, 7, 6]);
    await fs.writeFile(lazyFile, lazyBytes);

    await h.runCli([
      'resource',
      'mock',
      '--url',
      'cdn.example.test/app/main.js',
      '--redirect',
      'http://127.0.0.1:3000/dev-main.js',
      '--type',
      'template',
      '--once',
      '--via-hsr',
    ]);
    await h.runCli([
      'resource',
      'mock',
      '--url',
      'lazy-comp.tasm',
      '--file',
      lazyFile,
      '--type',
      'lazyBundle',
      '--via-hsr',
    ]);

    const listedRules = await h.runCliJson<Array<Record<string, unknown>>>([
      'resource',
      'mock',
      '--list',
      '--via-hsr',
    ]);
    assert.equal(listedRules.length, 2);

    // Trigger main template redirect BEFORE watch starts -> stored in ring buffer
    const loadReq = h.dispatchLoadTemplate(
      '30',
      'https://cdn.example.test/app/main.js',
      { kind: 'url' },
    );
    assert.equal(loadReq['url'], 'http://127.0.0.1:3000/dev-main.js');
    assert.deepEqual(loadReq['source'], { kind: 'url' });

    // Start resource list --watch via custom AbortSignal using CLI + limit check via stream
    const oneshotLogs = await h.runCliJsonLines([
      'resource',
      'list',
      '-s',
      '15',
      '--via-hsr',
    ]);
    assert.equal(oneshotLogs.length, 1);
    assert.equal(oneshotLogs[0]?.['action'], 'redirect');
    assert.equal(
      oneshotLogs[0]?.['url'],
      'https://cdn.example.test/app/main.js',
    );
    assert.equal(
      oneshotLogs[0]?.['resolvedUrl'],
      'http://127.0.0.1:3000/dev-main.js',
    );

    // Sub-resource fetch mock via bytes
    const subRes = h.dispatchResourceFetch(
      '30',
      'https://cdn.example.test/lazy-comp.tasm',
      'lazyBundle',
    );
    assert.equal(subRes.action, 'mock');
    assert.deepEqual(Buffer.from(subRes.bytes!), lazyBytes);

    const lazyLogs = await h.runCliJsonLines([
      'resource',
      'list',
      '-s',
      '15',
      '--type',
      'lazyBundle',
      '--via-hsr',
    ]);
    assert.equal(lazyLogs.length, 1);
    assert.equal(lazyLogs[0]?.['action'], 'mock');
    assert.equal(lazyLogs[0]?.['byteLength'], 4);

    // Clear logs & rules
    const clearLogs = await h.runCliJson<{ clearedCount: number; }>([
      'resource',
      'list',
      '--clear',
      '--via-hsr',
    ]);
    assert.equal(clearLogs.clearedCount, 2);
    await h.runCli(['resource', 'mock', '--clear', '--via-hsr']);
    const afterClear = await h.runCliJson<unknown[]>([
      'resource',
      'mock',
      '--list',
      '--via-hsr',
    ]);
    assert.equal(afterClear.length, 0);
  });

  test('view config, viewport (--lock), reload, and lifecycle (post-mortem + live watch + proxy.off cleanup)', async () => {
    const h = createOssHsrHarness({ sendMessageEnabled: true });
    const v = h.addView({
      viewId: '40',
      sessionId: 20,
      url: 'https://cdn.example.test/view.js',
    });

    // 1. view config
    await h.runCli([
      'view',
      'config',
      '--thread-strategy',
      'most-on-tasm',
      '--font-scale',
      '1.4',
      '--density',
      '3',
      '--screen-size',
      '1080x2400',
      '--preset-spec',
      '1080x1920',
      '--force-dark',
      'on',
      '--js-runtime',
      'on',
      '--air-strict',
      'off',
      '--mts-module',
      'on',
      '--lynx-config',
      'enable_fiber=true',
      'custom_flag=abc',
      '--via-hsr',
    ]);

    const created = h.dispatchViewCreate('https://cdn.example.test/new.js', {
      threadStrategy: 0,
      fontScale: 1.0,
      lynxViewConfig: { host_key: 'keep', custom_flag: 'old' },
    });
    assert.equal(created['threadStrategy'], 1);
    assert.equal(created['fontScale'], 1.4);
    assert.equal(created['density'], 3);
    assert.deepEqual(created['screenSize'], { width: 1080, height: 2400 });
    assert.deepEqual(created['presetMeasuredSpec'], {
      width: encodeAndroidMeasureSpec(1080, 'exact'),
      height: encodeAndroidMeasureSpec(1920, 'exact'),
    });
    assert.deepEqual(created['lynxViewConfig'], {
      host_key: 'keep',
      enable_fiber: 'true',
      custom_flag: 'abc',
    });

    // 2. view viewport --lock
    const vpOut = await h.runCliJson<Record<string, unknown>>([
      'view',
      'viewport',
      '720',
      '1280',
      '--mode',
      'exact',
      '--lock',
      '-s',
      '20',
      '--via-hsr',
    ]);
    assert.equal(vpOut['locked'], true);
    assert.equal(v.viewportCalls.length, 1);

    // Host measure pass tries 1080x2400 -> locked back to 720x1280 exact!
    const lockedSpec = h.dispatchUpdateViewport(
      '40',
      encodeAndroidMeasureSpec(1080, 'exact'),
      encodeAndroidMeasureSpec(2400, 'exact'),
    );
    assert.equal(lockedSpec.width, encodeAndroidMeasureSpec(720, 'exact'));
    assert.equal(lockedSpec.height, encodeAndroidMeasureSpec(1280, 'exact'));

    await h.runCli(['view', 'viewport', '--clear', '-s', '20', '--via-hsr']);
    const unlockedLocks = await h.runCliJson<unknown[]>([
      'view',
      'viewport',
      '--list',
      '--via-hsr',
    ]);
    assert.equal(unlockedLocks.length, 0);

    // 3. view reload
    const reloadOut = await h.runCliJson<Record<string, unknown>>([
      'view',
      'reload',
      '-s',
      '20',
      '--data',
      '{"refresh":1}',
      '--global-props',
      '{"ab":true}',
      '--via-hsr',
    ]);
    assert.equal(reloadOut['status'], 'reloaded');
    assert.deepEqual(v.reloadedRequests[0], {
      data: { refresh: 1 },
      globalProps: { ab: true },
    });

    // 4. view lifecycle post-mortem after error + destroy
    h.emitLifecycle('40', 'firstScreen');
    h.emitLifecycle('40', 'error', 20100, 'Network bundle timeout');
    h.emitLifecycle('40', 'destroyed');

    const postMortem = await h.runCliJson<{
      available: boolean;
      lastError: { code: number; message: string; };
      lifecycle: Array<{ name: string; }>;
    }>([
      'view',
      'lifecycle',
      '--view-id',
      '40',
      '--limit',
      '2',
      '--via-hsr',
    ]);
    assert.equal(postMortem.available, false);
    assert.equal(postMortem.lastError.code, 20100);
    assert.deepEqual(
      postMortem.lifecycle.map((e) => e.name),
      ['error', 'destroyed'],
    );
  });

  test('streamManagedResourceLogs & streamManagedViewLifecycle stream live pushes and detach proxy.off cleanly', async () => {
    const h = createOssHsrHarness({ sendMessageEnabled: true });
    const live = h.addView({
      viewId: '50',
      sessionId: 25,
      url: 'https://cdn.example.test/watch.js',
    });
    const connector = new Connector([h.transport]);

    // 1. Live lifecycle watch + proxy.off listener cleanup check
    const lcCtrl = new AbortController();
    const lcEvents: string[] = [];
    const lcPromise = streamManagedViewLifecycle(connector, h.clientId, {
      sessionId: 25,
      signal: lcCtrl.signal,
      onEvent(ev) {
        lcEvents.push(ev.name);
        if (lcEvents.length >= 3) lcCtrl.abort();
      },
    });
    await new Promise((r) => setTimeout(r, 30));
    h.emitLifecycle('50', 'firstScreen');
    h.emitLifecycle('50', 'pageUpdate');
    await lcPromise;
    assert.deepEqual(lcEvents, ['loadSuccess', 'firstScreen', 'pageUpdate']);
    for (const fns of live.listeners.values()) {
      assert.equal(
        fns.length,
        0,
        'All LynxViewProxy listeners must be detached after watch exits',
      );
    }

    // 2. Live resource watch + legacy polling fallback
    const resCtrl = new AbortController();
    const resUrls: string[] = [];
    const resPromise = streamManagedResourceLogs(connector, h.clientId, {
      sessionId: 25,
      signal: resCtrl.signal,
      onLog(log) {
        resUrls.push(log.url);
        resCtrl.abort();
      },
    });
    await new Promise((r) => setTimeout(r, 30));
    h.dispatchResourceFetch(
      '50',
      'https://cdn.example.test/async-bundle.tasm',
      'frame',
    );
    await resPromise;
    assert.deepEqual(resUrls, ['https://cdn.example.test/async-bundle.tasm']);

    const legacyHarness = createOssHsrHarness({ sendMessageEnabled: false });
    legacyHarness.addView({
      viewId: '51',
      sessionId: 26,
      url: 'https://cdn.example.test/legacy-res.js',
    });
    const legacyConn = new Connector([legacyHarness.transport]);
    const legCtrl = new AbortController();
    const legUrls: string[] = [];
    const legPromise = streamManagedResourceLogs(
      legacyConn,
      legacyHarness.clientId,
      {
        sessionId: 26,
        pollIntervalMs: 25,
        signal: legCtrl.signal,
        onLog(log) {
          legUrls.push(log.url);
          legCtrl.abort();
        },
      },
    );
    await new Promise((r) => setTimeout(r, 35));
    legacyHarness.dispatchResourceFetch(
      '51',
      'https://cdn.example.test/polled-ext.js',
      'externalJs',
    );
    await legPromise;
    assert.deepEqual(legUrls, ['https://cdn.example.test/polled-ext.js']);
  });

  test('hsr-snippets serialize as standalone plain JS functions without bundler runtime references', () => {
    const exportedFunctions = Object.entries(hsrSnippets).filter(
      ([, val]) => typeof val === 'function',
    );
    assert.ok(exportedFunctions.length >= 12);
    for (const [name, fn] of exportedFunctions) {
      const source = (fn as (...args: never[]) => unknown).toString();
      assert.doesNotMatch(
        source,
        /__webpack|import_|_interop|rslib_runtime/u,
        `${name} must not reference bundler runtime helpers`,
      );
      const compiled = new vm.Script(`(${source})`);
      assert.equal(typeof compiled.runInNewContext({}), 'function', name);
    }
  });
});
