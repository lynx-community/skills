// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { TasmRuntimeOptions } from './tasm-package.ts';

export interface TasmDebugMetadata {
  artifacts: unknown[];
  uiSourceMap: unknown;
  buildInfo: Record<string, unknown>;
}

export type TasmDebugMetadataLoader = (
  debugMetadataUrl: string,
  fetchImpl: typeof fetch,
) => Promise<TasmDebugMetadata>;

const DEBUG_METADATA_FETCH_TIMEOUT_MS = 30_000;

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const { protocol } = new URL(value.trim());
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

export function findDebugMetadataUrl(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        return findDebugMetadataUrl(JSON.parse(trimmed));
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (
        typeof item === 'string' || (typeof item === 'object' && item !== null)
      ) {
        const found = findDebugMetadataUrl(item);
        if (found) return found;
      }
    }
    return undefined;
  }
  if (typeof value === 'object' && value !== null) {
    if ('debugMetadataUrl' in value) {
      const candidate = (value as Record<string, unknown>)['debugMetadataUrl'];
      if (isHttpUrl(candidate)) return candidate.trim();
    }
    for (const entry of Object.values(value)) {
      if (
        typeof entry === 'string'
        || (typeof entry === 'object' && entry !== null)
      ) {
        const found = findDebugMetadataUrl(entry);
        if (found) return found;
      }
    }
  }
  return undefined;
}

export async function fetchTasmDebugMetadataJson<T>(
  url: string,
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(DEBUG_METADATA_FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(
      `Failed to fetch debug metadata from ${url}: HTTP ${response.status}`,
    );
  }
  return await response.json() as T;
}

export const fetchTasmDebugMetadata: TasmDebugMetadataLoader = async (
  debugMetadataUrl,
  fetchImpl,
) => {
  const payload = await fetchTasmDebugMetadataJson<unknown>(
    debugMetadataUrl,
    fetchImpl,
  );
  if (
    payload === null || typeof payload !== 'object' || Array.isArray(payload)
  ) {
    throw new Error(
      `Invalid debug metadata payload from ${debugMetadataUrl}.`,
    );
  }
  return payload as TasmDebugMetadata;
};

export async function resolveTemplateDebugInfo(
  decodedTemplate: unknown,
  options: TasmRuntimeOptions = {},
  warn: (message: string) => void = () => {},
): Promise<TasmDebugMetadata> {
  const debugMetadataUrl = findDebugMetadataUrl(decodedTemplate);
  if (!debugMetadataUrl) {
    warn('Warning: No debugMetadataUrl found in decoded template.');
    return {
      artifacts: [],
      uiSourceMap: { version: 1, sources: [], mappings: [], uiMaps: [] },
      buildInfo: {},
    };
  }
  if ((options.env ?? process.env)['CODEX_SANDBOX_NETWORK_DISABLED'] === '1') {
    throw new Error(
      'Cannot fetch debug metadata because network access is disabled.',
    );
  }
  const loader = options.debugMetadataLoader ?? fetchTasmDebugMetadata;
  return await loader(debugMetadataUrl, options.fetchImpl ?? fetch);
}
