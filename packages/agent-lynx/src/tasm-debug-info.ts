// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { TasmRuntimeOptions } from './tasm-package.ts';

export interface TasmDebugMetadata {
  artifacts: unknown[];
  uiSourceMap: unknown;
  buildInfo: Record<string, unknown>;
}

export interface TasmDebugMetadataFetchOptions {
  allowedOrigins?: ReadonlySet<string>;
  maxBytes?: number;
  maxRedirects?: number;
  lookupImpl?: (
    hostname: string,
  ) => Promise<readonly { address: string; family: number; }[]>;
}

export type TasmDebugMetadataLoader = (
  debugMetadataUrl: string,
  fetchImpl: typeof fetch,
) => Promise<TasmDebugMetadata>;

const DEBUG_METADATA_FETCH_TIMEOUT_MS = 30_000;
const MAX_DEBUG_METADATA_BYTES = 50 * 1024 * 1024;
const MAX_DEBUG_METADATA_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(part => Number(part));
  if (
    parts.length !== 4
    || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return true;
  }
  const [a, b, c] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // Link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmark
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function parseIpv6Hextets(raw: string): number[] | undefined {
  const withoutZone = raw.split('%')[0] ?? '';
  const normalized = withoutZone.toLowerCase();
  const halves = normalized.split('::');
  if (halves.length > 2) return undefined;
  const parseHalf = (segment: string): number[] | undefined => {
    if (segment.length === 0) return [];
    const tokens = segment.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]!;
      if (token.includes('.')) {
        if (i !== tokens.length - 1 || isIP(token) !== 4) return undefined;
        const octets = token.split('.').map(part => Number(part)) as [
          number,
          number,
          number,
          number,
        ];
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
        continue;
      }
      if (!/^[0-9a-f]{1,4}$/u.test(token)) return undefined;
      out.push(Number.parseInt(token, 16));
    }
    return out;
  };
  const left = parseHalf(halves[0]!);
  const right = halves.length === 2 ? parseHalf(halves[1]!) : [];
  if (!left || !right) return undefined;
  if (halves.length === 1) {
    return left.length === 8 ? left : undefined;
  }
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return undefined;
  return [
    ...left,
    ...Array.from<number>({ length: missing }).fill(0),
    ...right,
  ];
}

function isPrivateOrReservedIp(raw: string): boolean {
  const unwrapped = raw.startsWith('[') && raw.endsWith(']')
    ? raw.slice(1, -1)
    : raw;
  const withoutZone = unwrapped.split('%')[0] ?? '';
  const family = isIP(withoutZone);
  if (family === 4) {
    return isPrivateOrReservedIpv4(withoutZone);
  }
  if (family === 6) {
    const hextets = parseIpv6Hextets(withoutZone);
    if (!hextets) return true;
    const allZeroPrefix = hextets.slice(0, 6).every(value => value === 0);
    if (allZeroPrefix) {
      return true; // ::/96 (includes ::, ::1, and deprecated IPv4-compatible addresses)
    }
    // IPv4-mapped (::ffff:0:0/96) or IPv4-translated / NAT64 well-known prefix (64:ff9b::/96)
    const isV4Mapped = hextets.slice(0, 5).every(value => value === 0)
      && hextets[5] === 0xffff;
    const isSiit = hextets.slice(0, 4).every(value => value === 0)
      && hextets[4] === 0xffff && hextets[5] === 0;
    const isNat64 = hextets[0] === 0x0064 && hextets[1] === 0xff9b
      && hextets.slice(2, 6).every(value => value === 0);
    if (isV4Mapped || isSiit || isNat64) {
      const hi = hextets[6]!;
      const lo = hextets[7]!;
      const mappedV4 = `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
      return isPrivateOrReservedIpv4(mappedV4);
    }
    if (
      hextets[0] === 0x0064 && hextets[1] === 0xff9b && hextets[2] === 0x0001
    ) {
      return true; // 64:ff9b:1::/48 local-use NAT64
    }
    const first = hextets[0]!;
    if (first === 0x2002) {
      const hi = hextets[1]!;
      const lo = hextets[2]!;
      const mappedV4 = `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
      return isPrivateOrReservedIpv4(mappedV4); // 6to4 2002::/16
    }
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((first & 0xffc0) === 0xfec0) return true; // fec0::/10 deprecated site-local
    if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (first === 0x2001 && hextets[1] === 0x0db8) return true; // 2001:db8::/32 documentation
    if (
      first === 0x0100 && hextets[1] === 0 && hextets[2] === 0
      && hextets[3] === 0
    ) return true;
    return false;
  }
  return true;
}

function isDisallowedHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/\.+$/u, '');
  if (!normalized) return true;
  if (
    normalized === 'localhost'
    || normalized.endsWith('.localhost')
    || normalized.endsWith('.local')
    || normalized.endsWith('.internal')
    || normalized.endsWith('.localdomain')
  ) {
    return true;
  }
  const unwrapped = normalized.startsWith('[') && normalized.endsWith(']')
    ? normalized.slice(1, -1)
    : normalized;
  if (isIP(unwrapped) !== 0) {
    return isPrivateOrReservedIp(unwrapped);
  }
  // Single-label hostnames (e.g. 'metadata', 'redis') resolve only on local/internal networks.
  if (!normalized.includes('.')) {
    return true;
  }
  return false;
}

export async function validateDebugMetadataUrl(
  rawUrl: string,
  options: TasmDebugMetadataFetchOptions = {},
  useSystemDns: boolean = false,
): Promise<URL> {
  const parsed = URL.parse(rawUrl.trim());
  if (!parsed) {
    throw new Error(`Invalid debug metadata URL: ${rawUrl}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(
      `Refusing to fetch debug metadata from non-HTTPS URL: ${rawUrl}`,
    );
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error(
      `Refusing to fetch debug metadata URL containing credentials: ${parsed.origin}${parsed.pathname}`,
    );
  }
  if (options.allowedOrigins) {
    if (!options.allowedOrigins.has(parsed.origin)) {
      throw new Error(
        `Refusing to fetch debug metadata from untrusted origin: ${parsed.origin}`,
      );
    }
    return parsed;
  }
  if (isDisallowedHostname(parsed.hostname)) {
    throw new Error(
      `Refusing to fetch debug metadata from private or local host: ${parsed.hostname}`,
    );
  }
  const unwrapped =
    parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']')
      ? parsed.hostname.slice(1, -1)
      : parsed.hostname;
  const lookupFn = options.lookupImpl
    ?? (useSystemDns
      ? (host: string) => dnsLookup(host, { all: true, verbatim: true })
      : undefined);
  if (lookupFn && isIP(unwrapped) === 0) {
    const records = await lookupFn(unwrapped);
    if (records.length === 0) {
      throw new Error(
        `Failed to resolve debug metadata host: ${parsed.hostname}`,
      );
    }
    for (const record of records) {
      if (isPrivateOrReservedIp(record.address)) {
        throw new Error(
          `Refusing to fetch debug metadata from host resolving to private or local IP: ${parsed.hostname}`,
        );
      }
    }
  }
  return parsed;
}

async function readResponseTextWithLimit(
  response: Response,
  maxBytes: number,
  url: string,
): Promise<string> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel();
      throw new Error(
        `Debug metadata payload from ${url} exceeds maximum allowed size (${maxBytes} bytes).`,
      );
    }
  }
  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength > maxBytes) {
      throw new Error(
        `Debug metadata payload from ${url} exceeds maximum allowed size (${maxBytes} bytes).`,
      );
    }
    return buffer.toString('utf8');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new Error(
          `Debug metadata payload from ${url} exceeds maximum allowed size (${maxBytes} bytes).`,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, totalBytes).toString('utf8');
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const url = URL.parse(value.trim());
  return url?.protocol === 'http:' || url?.protocol === 'https:';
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
  options: TasmDebugMetadataFetchOptions = {},
): Promise<T> {
  const maxBytes = options.maxBytes ?? MAX_DEBUG_METADATA_BYTES;
  const maxRedirects = options.maxRedirects ?? MAX_DEBUG_METADATA_REDIRECTS;
  const useSystemDns = fetchImpl === fetch;
  const initialValidatedUrl = await validateDebugMetadataUrl(
    url,
    options,
    useSystemDns,
  );
  let currentUrl = initialValidatedUrl.toString();
  for (
    let redirectCount = 0;
    redirectCount <= maxRedirects;
    redirectCount += 1
  ) {
    const response = await fetchImpl(currentUrl, {
      credentials: 'omit',
      redirect: 'manual',
      signal: AbortSignal.timeout(DEBUG_METADATA_FETCH_TIMEOUT_MS),
    });
    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) {
        throw new Error(
          `Debug metadata redirect from ${currentUrl} is missing a Location header.`,
        );
      }
      if (redirectCount >= maxRedirects) {
        throw new Error(
          `Too many redirects while fetching debug metadata from ${url}.`,
        );
      }
      const resolved = URL.parse(location, currentUrl);
      if (!resolved) {
        throw new Error(
          `Invalid debug metadata redirect Location from ${currentUrl}: ${location}`,
        );
      }
      const validatedRedirectUrl = await validateDebugMetadataUrl(
        resolved.toString(),
        options,
        useSystemDns,
      );
      currentUrl = validatedRedirectUrl.toString();
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(
        `Failed to fetch debug metadata from ${currentUrl}: HTTP ${response.status}`,
      );
    }
    const text = await readResponseTextWithLimit(
      response,
      maxBytes,
      currentUrl,
    );
    return JSON.parse(text) as T;
  }
  throw new Error(
    `Too many redirects while fetching debug metadata from ${url}.`,
  );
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
