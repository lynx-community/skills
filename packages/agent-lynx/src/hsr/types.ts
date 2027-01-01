// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { Session } from '@lynx-js/devtool-connector';

export type HsrThread = 'bts' | 'mts' | 'ui';
export type HsrRuleThreadTarget = 'bts' | 'ui' | 'all';
export type HsrDebugScriptOp =
  | 'loadScript'
  | 'evaluate'
  | 'runOnThread'
  | 'bootstrap';
export type HsrDebugScriptStatus = 'running' | 'ok' | 'failed';

export type ManagedPreviewDataKind = 'init-data' | 'global-props';
export type ManagedPreviewMockMode = 'merge' | 'replace' | 'null';
export type ManagedResourceType =
  | 'template'
  | 'lazyBundle'
  | 'frame'
  | 'externalJs'
  | 'any';
export type ManagedViewportMode = 'exact' | 'at-most' | 'unspecified';

export type HsrNamespace = 'default' | 'agent-lynx';

export const MAX_HSR_SOURCE_BYTES = 16 * 1024 * 1024;
export const MANAGED_HSR_NAMESPACE: HsrNamespace = 'agent-lynx';
export const DEFAULT_HSR_NAMESPACE: HsrNamespace = 'default';
export const ALLOWED_HSR_NAMESPACES: readonly HsrNamespace[] = [
  'default',
  'agent-lynx',
];

export const VIA_HSR_OPTION = [
  '--via-hsr',
  'Execute through Host Script Runtime (HSR)',
] as const;

export interface HsrEvaluateParams {
  thread: HsrThread;
  expression: string;
  namespace?: string;
  debug?: boolean;
}

export interface HsrEvaluateResponse<T = unknown> {
  valueType: 'json' | 'undefined';
  value?: T;
}

export interface HsrLoadScriptParams {
  thread: HsrThread;
  namespace?: string;
  source: { type: 'inline'; script: string; } | { type: 'url'; url: string; };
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

export interface ManagedSessionRecord extends Session {
  view_id?: string;
  available?: boolean;
  created_at?: number;
  destroyed_at?: number | null;
  lifecycle_count?: number;
  last_error?: ManagedViewError | null;
  lifecycle?: ManagedViewLifecycleEntry[];
}

export interface ManagedViewLifecycleSnapshot {
  viewId: string;
  session_id: number;
  available: boolean;
  url: string;
  createdAt: number;
  destroyedAt: number | null;
  lifecycleCount: number;
  lastError: ManagedViewError | null;
  lifecycle: ManagedViewLifecycleEntry[];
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
}

export interface ManagedViewportLockSummary {
  id: string;
  viewId: string;
  width: number;
  height: number;
  widthMode: ManagedViewportMode;
  heightMode: ManagedViewportMode;
  hits: number;
}

export interface ManagedPreviewMockListItem {
  id: string;
  url: string;
  mode: ManagedPreviewMockMode;
  hits: number;
  templateData?: Record<string, unknown> | null;
  globalProps?: Record<string, unknown> | null;
}

export interface ManagedResourceMockSummary {
  id: string;
  url: string;
  resourceType: ManagedResourceType;
  action: 'bytes' | 'redirect';
  byteLength?: number;
  redirectUrl?: string;
  once: boolean;
  hits: number;
}

export interface ManagedResourceLogRecord {
  traceId: number;
  timestamp: number;
  viewId: string;
  resourceType: 'template' | 'lazyBundle' | 'frame' | 'externalJs';
  url: string;
  resolvedUrl: string;
  action: 'proceed' | 'redirect' | 'mock';
  byteLength: number | null;
}

export interface ManagedJsbPublicLog {
  id: string;
  methodName: string;
  module: string;
  callId: string;
  source: 'Call';
  mock: '' | 'hsr';
  startTime: number;
  endTime?: number;
  request?: Record<string, unknown>;
  response?: unknown;
}

export interface ManagedJsbMockRuleSummary {
  id: string;
  module?: string;
  target: string;
  viewId?: string;
  stubMissingModule?: boolean;
  hasReturnValue: boolean;
  hasCallback: boolean;
  delayMs: number;
  match?: Record<string, unknown>;
  once: boolean;
  hits: number;
}

export interface ManagedJsbRewriteRuleSummary {
  id: string;
  module?: string;
  target: string;
  viewId?: string;
  redirectMethod?: string;
  patchArgs?: Record<string, unknown>;
  hasPatchResult?: boolean;
  patchResult?: unknown;
  patchCallback?: unknown;
  delayCallbackMs?: number;
  match?: Record<string, unknown>;
  once: boolean;
  hits: number;
}

export interface ManagedHsrRuleItem {
  id: string;
  thread: 'ui' | 'bts';
  events: string[];
  priority: number;
  name: string;
  kind:
    | 'view-config'
    | 'viewport-lock'
    | 'init-data-mock'
    | 'global-props-mock'
    | 'resource-mock'
    | 'jsb-mock'
    | 'jsb-rewrite';
  target: string;
  hits: number;
  detail: Record<string, unknown>;
}

export interface RawHsrInterceptorItem {
  handlerId: number;
  thread: 'ui' | 'bts';
  event: string;
  priority: number;
  orderIndex: number;
  namespace?: string;
  toolId: number;
  sourceEntryId: number | null;
  name: string;
  registeredAt: number;
}

export interface ManagedHsrThreadStatus {
  thread: HsrThread;
  ready: boolean;
  namespaceIsolationSupported: boolean;
  domain?: string;
  activeToolId?: number;
  activeInterceptorCount?: number;
  scriptCount?: number;
  scriptsDropped?: number;
  latestScript?: unknown;
  tracing?: boolean;
  traceCount?: number;
  tracesDropped?: number;
  errorTraceCount?: number;
  lastErrorTrace?: unknown;
  error?: string;
}

export interface ManagedHsrStatusReport {
  threads: Record<HsrThread, ManagedHsrThreadStatus>;
  views: { live: number; destroyed: number; } | null;
}
