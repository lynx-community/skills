// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { type Command, InvalidArgumentError } from 'commander';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { replaceCliPlaceholder } from '../cli-invocation.ts';

export const PUBLIC_EXAMPLES_REGISTRY_URL = 'https://registry.npmjs.org';
export const PUBLIC_EXAMPLES_UNPKG_URL = 'https://unpkg.com';
export const PUBLIC_EXAMPLES_SCOPE = '@lynx-example';
export const DEFAULT_EXAMPLES_TIMEOUT_SECONDS = 15;

const DEFAULT_ORG_CONCURRENCY = 24;
const SEARCH_PAGE_SIZE = 100;
const NPM_PACKAGE_NAME_RE =
  /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/u;
const VERSION_OR_TAG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._+-]*$/u;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export type ExamplesFetch = (
  url: URL,
  init?: RequestInit,
) => Promise<Response>;

export type ExamplesDiscoveryMode = 'auto' | 'org' | 'search';
export type ExampleBundlePlatform = 'lynx' | 'web';

export interface ParsedExampleSpecifier {
  packageName: string;
  scope: string;
  shortName: string;
  version?: string;
}

export interface ExampleSummaryItem {
  deprecated?: string;
  description: string;
  name: string;
  shortName: string;
  version: string;
}

export interface ListExamplesOptions {
  concurrency?: number;
  discoveryMode?: ExamplesDiscoveryMode;
  fetchImpl?: ExamplesFetch;
  filter?: string;
  includeDeprecated?: boolean;
  limit?: number;
  registryUrl?: string;
  scope?: string;
  timeoutMs?: number;
}

export interface ListExamplesResult {
  count: number;
  items: ExampleSummaryItem[];
  registryUrl: string;
  scope: string;
  total: number;
}

export interface ExampleFileEntry {
  contentType?: string;
  path: string;
  size?: number;
}

export interface ExampleBundleEntry {
  explorerUrl?: string;
  name: string;
  path: string;
  platform: ExampleBundlePlatform;
  url: string;
}

export interface GetExampleOptions {
  defaultScope?: string;
  explorerBaseUrl?: string;
  fetchImpl?: ExamplesFetch;
  filePath?: string;
  outputPath?: string;
  registryUrl?: string;
  timeoutMs?: number;
  unpkgUrl?: string;
}

export interface GetExampleOverviewResult {
  defaultEntry?: ExampleBundleEntry;
  description: string;
  entries: ExampleBundleEntry[];
  files: ExampleFileEntry[];
  kind: 'overview';
  name: string;
  registryUrl: string;
  shortName: string;
  unpkgBaseUrl: string;
  version: string;
}

export interface GetExampleFileResult {
  content?: string;
  contentType?: string;
  file: string;
  kind: 'file';
  name: string;
  outputPath?: string;
  shortName: string;
  size: number;
  url: string;
  version: string;
}

export type GetExampleResult = GetExampleOverviewResult | GetExampleFileResult;

export interface PreviewExampleOptions {
  defaultScope?: string;
  entry?: string;
  explorerBaseUrl?: string;
  fetchImpl?: ExamplesFetch;
  platform?: ExampleBundlePlatform;
  registryUrl?: string;
  timeoutMs?: number;
  unpinned?: boolean;
  unpkgUrl?: string;
}

export interface PreviewExampleResult {
  entries: ExampleBundleEntry[];
  name: string;
  platform: ExampleBundlePlatform;
  selected: ExampleBundleEntry;
  shortName: string;
  unpinned: boolean;
  version: string;
}

export interface InitExampleOptions {
  defaultScope?: string;
  directory?: string;
  fetchImpl?: ExamplesFetch;
  force?: boolean;
  includeDist?: boolean;
  packageNameOverride?: string;
  registryUrl?: string;
  timeoutMs?: number;
}

export interface InitExampleResult {
  directory: string;
  extractedFiles: string[];
  name: string;
  projectName: string;
  recommendedScript?: string;
  shortName: string;
  tarballUrl: string;
  version: string;
}

export interface RegisterExamplesCommandOptions {
  afterHelp?: string;
  defaultDiscoveryMode?: ExamplesDiscoveryMode;
  defaultExplorerBaseUrl?: string;
  defaultRegistryUrl?: string;
  defaultScope?: string;
  defaultUnpkgUrl?: string;
  description?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: ExamplesFetch;
  getDescription?: string;
  initDescription?: string;
  listDescription?: string;
  previewDescription?: string;
  writeOut?: (value: string) => void;
}

interface RegistryVersionManifest {
  deprecated?: string;
  description?: string;
  dist?: {
    integrity?: string;
    shasum?: string;
    tarball?: string;
  };
  name?: string;
  version?: string;
}

export function normalizeBaseUrl(rawUrl: string, label: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error(`Invalid ${label}: URL must not be empty.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (error) {
    throw new Error(`Invalid ${label}: ${rawUrl}`, { cause: error });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(
      `Unsupported protocol in ${label} (${parsed.protocol}); expected http: or https:.`,
    );
  }
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString().replace(/\/+$/u, '');
}

export function normalizeExampleScope(rawScope: string): string {
  const trimmed = rawScope.trim().replace(/\/+$/u, '');
  const withAt = trimmed.startsWith('@') ? trimmed : `@${trimmed}`;
  if (!/^@[a-z0-9-~][a-z0-9-._~]*$/u.test(withAt)) {
    throw new Error(`Invalid npm scope: ${rawScope}`);
  }
  return withAt;
}

export function parseExampleSpecifier(
  rawSpecifier: string,
  defaultScope: string = PUBLIC_EXAMPLES_SCOPE,
): ParsedExampleSpecifier {
  const trimmed = rawSpecifier.trim();
  if (!trimmed) {
    throw new Error('Example name must not be empty.');
  }

  const normalizedDefaultScope = normalizeExampleScope(defaultScope);
  let namePart: string;
  let versionPart: string | undefined;

  if (trimmed.startsWith('@')) {
    const slashIndex = trimmed.indexOf('/');
    if (slashIndex <= 1 || slashIndex === trimmed.length - 1) {
      throw new Error(
        `Invalid scoped example specifier "${rawSpecifier}". Expected @scope/name or @scope/name@version.`,
      );
    }
    const atAfterSlash = trimmed.indexOf('@', slashIndex + 1);
    if (atAfterSlash === -1) {
      namePart = trimmed;
    } else {
      namePart = trimmed.slice(0, atAfterSlash);
      versionPart = trimmed.slice(atAfterSlash + 1);
    }
  } else {
    const atIndex = trimmed.indexOf('@');
    if (atIndex === -1) {
      namePart = `${normalizedDefaultScope}/${trimmed}`;
    } else {
      const bareName = trimmed.slice(0, atIndex);
      versionPart = trimmed.slice(atIndex + 1);
      namePart = `${normalizedDefaultScope}/${bareName}`;
    }
  }

  if (!NPM_PACKAGE_NAME_RE.test(namePart)) {
    throw new Error(`Invalid example package name "${namePart}".`);
  }
  if (versionPart !== undefined) {
    if (!versionPart || !VERSION_OR_TAG_RE.test(versionPart)) {
      throw new Error(
        `Invalid version or dist-tag "${versionPart}" in "${rawSpecifier}".`,
      );
    }
  }

  const slashIndex = namePart.indexOf('/');
  const scope = slashIndex === -1
    ? normalizedDefaultScope
    : namePart.slice(0, slashIndex);
  const shortName = slashIndex === -1
    ? namePart
    : namePart.slice(slashIndex + 1);

  return {
    packageName: namePart,
    scope,
    shortName,
    ...(versionPart === undefined || versionPart === 'latest'
      ? {}
      : { version: versionPart }),
  };
}

export function normalizePackageRelativePath(rawFilePath: string): string {
  const trimmed = rawFilePath.trim();
  if (!trimmed) {
    throw new Error('File path inside example package must not be empty.');
  }
  if (trimmed.includes('\0')) {
    throw new Error(`Invalid file path "${rawFilePath}".`);
  }
  const slashNormalized = trimmed.replaceAll('\\', '/');
  if (slashNormalized.endsWith('/')) {
    throw new Error(
      `Invalid file path "${rawFilePath}": expected a file path, not a directory.`,
    );
  }
  const rawSegments = slashNormalized.replace(/^\/+/u, '').split('/');
  if (rawSegments.some(segment => segment === '..')) {
    throw new Error(
      `Invalid file path "${rawFilePath}": relative path traversal is not allowed.`,
    );
  }
  const segments = rawSegments.filter(
    segment => segment.length > 0 && segment !== '.',
  );
  if (segments.length === 0) {
    throw new Error('File path inside example package must not be empty.');
  }
  return segments.join('/');
}

async function fetchWithTimeout(
  fetchImpl: ExamplesFetch,
  url: URL,
  timeoutMs: number,
  accept: string = 'application/json',
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      headers: { accept },
      redirect: 'follow',
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error(
        `Request timed out after ${
          String(Math.round(timeoutMs / 1000))
        }s: ${url.toString()}`,
        { cause: error },
      );
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex;
        nextIndex += 1;
        const item = items[index]!;
        results[index] = await worker(item, index);
      }
    }),
  );
  return results;
}

function encodeRegistryPackagePath(packageName: string): string {
  if (packageName.startsWith('@')) {
    const slashIndex = packageName.indexOf('/');
    const scope = packageName.slice(1, slashIndex);
    const name = packageName.slice(slashIndex + 1);
    return `@${encodeURIComponent(scope)}/${encodeURIComponent(name)}`;
  }
  return encodeURIComponent(packageName);
}

async function fetchRegistryManifest(
  fetchImpl: ExamplesFetch,
  registryBaseUrl: string,
  packageName: string,
  versionOrTag: string,
  timeoutMs: number,
  hint?: string,
): Promise<RegistryVersionManifest> {
  const encodedPkg = encodeRegistryPackagePath(packageName);
  const url = new URL(
    `${registryBaseUrl}/${encodedPkg}/${encodeURIComponent(versionOrTag)}`,
  );
  const response = await fetchWithTimeout(fetchImpl, url, timeoutMs);
  if (response.status === 404) {
    const suffix = hint ? ` ${hint}` : '';
    throw new Error(
      `Example package "${packageName}@${versionOrTag}" was not found on ${registryBaseUrl}.${suffix}`,
    );
  }
  if (!response.ok) {
    throw new Error(
      `Failed to fetch package metadata from ${url.toString()} (HTTP ${
        String(response.status)
      }).`,
    );
  }
  return (await response.json()) as RegistryVersionManifest;
}

async function discoverExamplesViaOrgEndpoint(
  fetchImpl: ExamplesFetch,
  registryBaseUrl: string,
  scope: string,
  timeoutMs: number,
  concurrency: number,
): Promise<ExampleSummaryItem[] | null> {
  const orgName = scope.slice(1);
  const orgUrl = new URL(
    `${registryBaseUrl}/-/org/${encodeURIComponent(orgName)}/package`,
  );
  const response = await fetchWithTimeout(fetchImpl, orgUrl, timeoutMs);
  if (
    response.status === 404 || response.status === 400
    || response.status === 405
  ) {
    return null;
  }
  if (!response.ok) {
    throw new Error(
      `Failed to list packages for ${scope} from ${orgUrl.toString()} (HTTP ${
        String(response.status)
      }).`,
    );
  }
  const orgMap = (await response.json()) as Record<string, unknown>;
  const packageNames = Object.keys(orgMap)
    .filter(name => name.startsWith(`${scope}/`))
    .sort(compareStrings);

  const manifests = await mapWithConcurrency(
    packageNames,
    concurrency,
    async (pkgName): Promise<ExampleSummaryItem | null> => {
      const encodedPkg = encodeRegistryPackagePath(pkgName);
      const latestUrl = new URL(`${registryBaseUrl}/${encodedPkg}/latest`);
      const latestResp = await fetchWithTimeout(
        fetchImpl,
        latestUrl,
        timeoutMs,
      );
      if (latestResp.status === 404) {
        return null;
      }
      if (!latestResp.ok) {
        throw new Error(
          `Failed to fetch ${latestUrl.toString()} (HTTP ${
            String(latestResp.status)
          }).`,
        );
      }
      const data = (await latestResp.json()) as RegistryVersionManifest;
      const resolvedName = typeof data.name === 'string' ? data.name : pkgName;
      const version = typeof data.version === 'string' ? data.version : '';
      if (!version) return null;
      return {
        name: resolvedName,
        shortName: resolvedName.startsWith(`${scope}/`)
          ? resolvedName.slice(scope.length + 1)
          : resolvedName,
        version,
        description: typeof data.description === 'string'
          ? data.description.trim()
          : '',
        ...(typeof data.deprecated === 'string' && data.deprecated
          ? { deprecated: data.deprecated }
          : {}),
      };
    },
  );

  return manifests.filter((item): item is ExampleSummaryItem => item !== null);
}

async function discoverExamplesViaSearchEndpoint(
  fetchImpl: ExamplesFetch,
  registryBaseUrl: string,
  scope: string,
  timeoutMs: number,
): Promise<ExampleSummaryItem[]> {
  const byName = new Map<string, ExampleSummaryItem>();
  const queryText = `${scope}/`;
  let offset = 0;
  let total = Infinity;

  while (offset < total) {
    const searchUrl = new URL(`${registryBaseUrl}/-/v1/search`);
    searchUrl.searchParams.set('text', queryText);
    searchUrl.searchParams.set('size', String(SEARCH_PAGE_SIZE));
    searchUrl.searchParams.set('from', String(offset));

    const response = await fetchWithTimeout(fetchImpl, searchUrl, timeoutMs);
    if (!response.ok) {
      throw new Error(
        `Failed to search packages for ${scope} from ${searchUrl.toString()} (HTTP ${
          String(response.status)
        }).`,
      );
    }

    const payload = (await response.json()) as {
      objects?: Array<{
        package?: {
          deprecated?: string;
          description?: string;
          name?: string;
          version?: string;
        };
      }>;
      total?: number;
    };

    const objects = Array.isArray(payload.objects) ? payload.objects : [];
    if (typeof payload.total === 'number' && Number.isFinite(payload.total)) {
      total = payload.total;
    } else {
      total = offset + objects.length;
    }

    if (objects.length === 0) break;

    for (const entry of objects) {
      const pkg = entry.package;
      const name = pkg?.name;
      const version = pkg?.version;
      if (
        typeof name !== 'string'
        || !name.startsWith(`${scope}/`)
        || typeof version !== 'string'
        || !version
      ) {
        continue;
      }
      byName.set(name, {
        name,
        shortName: name.slice(scope.length + 1),
        version,
        description: typeof pkg?.description === 'string'
          ? pkg.description.trim()
          : '',
        ...(typeof pkg?.deprecated === 'string' && pkg.deprecated
          ? { deprecated: pkg.deprecated }
          : {}),
      });
    }

    offset += objects.length;
  }

  return [...byName.values()].sort((a, b) => compareStrings(a.name, b.name));
}

export async function listExamples(
  options: ListExamplesOptions = {},
): Promise<ListExamplesResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const registryUrl = normalizeBaseUrl(
    options.registryUrl ?? PUBLIC_EXAMPLES_REGISTRY_URL,
    'examples registry URL',
  );
  const scope = normalizeExampleScope(options.scope ?? PUBLIC_EXAMPLES_SCOPE);
  const timeoutMs = options.timeoutMs
    ?? DEFAULT_EXAMPLES_TIMEOUT_SECONDS * 1_000;
  const concurrency = options.concurrency ?? DEFAULT_ORG_CONCURRENCY;
  const discoveryMode = options.discoveryMode ?? 'auto';

  let discovered: ExampleSummaryItem[] | null = null;
  if (discoveryMode === 'org' || discoveryMode === 'auto') {
    discovered = await discoverExamplesViaOrgEndpoint(
      fetchImpl,
      registryUrl,
      scope,
      timeoutMs,
      concurrency,
    );
    if (discovered === null && discoveryMode === 'org') {
      throw new Error(
        `Registry ${registryUrl} does not support /-/org/${
          scope.slice(1)
        }/package.`,
      );
    }
  }
  if (discovered === null) {
    discovered = await discoverExamplesViaSearchEndpoint(
      fetchImpl,
      registryUrl,
      scope,
      timeoutMs,
    );
  }

  const activeItems = options.includeDeprecated
    ? discovered
    : discovered.filter(item => !item.deprecated);

  const keyword = options.filter?.trim().toLowerCase();
  const matched = keyword
    ? activeItems.filter(
      item =>
        item.shortName.toLowerCase().includes(keyword)
        || item.name.toLowerCase().includes(keyword)
        || item.description.toLowerCase().includes(keyword),
    )
    : activeItems;

  const total = matched.length;
  const items = options.limit !== undefined
    ? matched.slice(0, options.limit)
    : matched;

  return {
    registryUrl,
    scope,
    total,
    count: items.length,
    items,
  };
}

export function flattenUnpkgMetaFiles(
  metaPayload: unknown,
): ExampleFileEntry[] {
  const entries = new Map<string, ExampleFileEntry>();

  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    const rawFiles = record['files'];
    const rawPath = typeof record['path'] === 'string' ? record['path'] : '';
    const nodeType = record['type'];

    if (Array.isArray(rawFiles)) {
      for (const child of rawFiles) {
        visit(child);
      }
      return;
    }

    if (nodeType === 'directory' || !rawPath) return;
    const cleanPath = rawPath.replace(/^\/+/u, '');
    if (!cleanPath) return;

    const size =
      typeof record['size'] === 'number' && Number.isFinite(record['size'])
        ? record['size']
        : undefined;
    const contentType = typeof record['contentType'] === 'string'
      ? record['contentType']
      : typeof record['type'] === 'string' && record['type'] !== 'file'
      ? record['type']
      : undefined;

    entries.set(cleanPath, {
      path: cleanPath,
      ...(size === undefined ? {} : { size }),
      ...(contentType === undefined ? {} : { contentType }),
    });
  };

  visit(metaPayload);
  return [...entries.values()].sort((a, b) => compareStrings(a.path, b.path));
}

function buildExplorerPreviewUrl(
  explorerBaseUrl: string | undefined,
  defaultScope: string,
  spec: ParsedExampleSpecifier,
  version: string,
  entryPath: string,
  unpinned: boolean,
): string | undefined {
  if (!explorerBaseUrl || spec.scope !== defaultScope) {
    return undefined;
  }
  const url = new URL(explorerBaseUrl);
  url.searchParams.set('pkg', spec.shortName);
  if (!unpinned) {
    url.searchParams.set('pkgVersion', version);
  }
  url.searchParams.set('entry', `/${entryPath.replace(/^\/+/u, '')}`);
  return url.toString();
}

export function classifyExampleBundleEntries(options: {
  defaultScope?: string;
  explorerBaseUrl?: string | undefined;
  files: readonly ExampleFileEntry[];
  spec: ParsedExampleSpecifier;
  unpinned?: boolean;
  unpkgBaseUrl: string;
  version: string;
}): ExampleBundleEntry[] {
  const defaultScope = normalizeExampleScope(
    options.defaultScope ?? PUBLIC_EXAMPLES_SCOPE,
  );
  const unpinned = options.unpinned === true;
  const pkgSegment = unpinned
    ? options.spec.packageName
    : `${options.spec.packageName}@${options.version}`;

  const primaryLynx: ExampleFileEntry[] = [];
  const fallbackLynx: ExampleFileEntry[] = [];
  const webEntries: ExampleFileEntry[] = [];

  for (const file of options.files) {
    const p = file.path;
    if (!p.startsWith('dist/')) continue;

    if (p.endsWith('.web.bundle') || p.endsWith('.web.template.js')) {
      webEntries.push(file);
    } else if (p.endsWith('.lynx.bundle') || p.endsWith('.lynx.template.js')) {
      primaryLynx.push(file);
    } else if (
      /^dist\/[^/]+\.(?:bundle|template\.js)$/u.test(p)
    ) {
      fallbackLynx.push(file);
    }
  }

  const lynxFiles = primaryLynx.length > 0 ? primaryLynx : fallbackLynx;

  const toBundleEntry = (
    file: ExampleFileEntry,
    platform: ExampleBundlePlatform,
  ): ExampleBundleEntry => {
    const relativeInDist = file.path.slice('dist/'.length);
    const name = relativeInDist.replace(
      /\.(?:lynx|web)?\.?(?:bundle|template\.js)$/u,
      '',
    );
    const encodedPath = file.path
      .split('/')
      .map(part => encodeURIComponent(part))
      .join('/');
    const url = `${options.unpkgBaseUrl}/${pkgSegment}/${encodedPath}`;
    const explorerUrl = platform === 'lynx'
      ? buildExplorerPreviewUrl(
        options.explorerBaseUrl,
        defaultScope,
        options.spec,
        options.version,
        file.path,
        unpinned,
      )
      : undefined;
    return {
      name,
      platform,
      path: file.path,
      url,
      ...(explorerUrl === undefined ? {} : { explorerUrl }),
    };
  };

  const combined = [
    ...lynxFiles.map(file => toBundleEntry(file, 'lynx')),
    ...webEntries.map(file => toBundleEntry(file, 'web')),
  ];

  // Prefer `main` or `index` first while keeping remaining entries alphabetical
  const rank = (entryName: string): number => {
    if (entryName === 'main') return 0;
    if (entryName === 'index') return 1;
    return 2;
  };

  return combined.sort((a, b) => {
    if (a.platform !== b.platform) {
      return a.platform === 'lynx' ? -1 : 1;
    }
    const rankDiff = rank(a.name) - rank(b.name);
    return rankDiff !== 0 ? rankDiff : compareStrings(a.path, b.path);
  });
}

async function fetchUnpkgMeta(
  fetchImpl: ExamplesFetch,
  unpkgBaseUrl: string,
  packageName: string,
  version: string,
  timeoutMs: number,
): Promise<ExampleFileEntry[]> {
  const metaUrl = new URL(`${unpkgBaseUrl}/${packageName}@${version}/?meta`);
  const response = await fetchWithTimeout(fetchImpl, metaUrl, timeoutMs);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch file index from ${metaUrl.toString()} (HTTP ${
        String(response.status)
      }).`,
    );
  }
  const payload = await response.json();
  return flattenUnpkgMetaFiles(payload);
}

export async function getExample(
  specifier: string,
  options: GetExampleOptions = {},
): Promise<GetExampleResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const defaultScope = normalizeExampleScope(
    options.defaultScope ?? PUBLIC_EXAMPLES_SCOPE,
  );
  const registryUrl = normalizeBaseUrl(
    options.registryUrl ?? PUBLIC_EXAMPLES_REGISTRY_URL,
    'examples registry URL',
  );
  const unpkgBaseUrl = normalizeBaseUrl(
    options.unpkgUrl ?? PUBLIC_EXAMPLES_UNPKG_URL,
    'examples unpkg URL',
  );
  const explorerBaseUrl = options.explorerBaseUrl
    ? normalizeBaseUrl(options.explorerBaseUrl, 'explorer preview URL')
    : undefined;
  const timeoutMs = options.timeoutMs
    ?? DEFAULT_EXAMPLES_TIMEOUT_SECONDS * 1_000;

  const spec = parseExampleSpecifier(specifier, defaultScope);
  const manifest = await fetchRegistryManifest(
    fetchImpl,
    registryUrl,
    spec.packageName,
    spec.version ?? 'latest',
    timeoutMs,
    "Run 'agent-lynx examples list' to browse available examples.",
  );
  const resolvedVersion = manifest.version ?? spec.version;
  if (!resolvedVersion) {
    throw new Error(
      `Registry metadata for "${spec.packageName}" did not include a version.`,
    );
  }

  if (options.filePath !== undefined) {
    const cleanFile = normalizePackageRelativePath(options.filePath);
    const encodedFile = cleanFile
      .split('/')
      .map(segment => encodeURIComponent(segment))
      .join('/');
    const fileUrl = new URL(
      `${unpkgBaseUrl}/${spec.packageName}@${resolvedVersion}/${encodedFile}`,
    );
    const response = await fetchWithTimeout(
      fetchImpl,
      fileUrl,
      timeoutMs,
      '*/*',
    );
    if (response.status === 404) {
      const displaySpec = spec.scope === defaultScope
        ? spec.shortName
        : spec.packageName;
      throw new Error(
        `File "${cleanFile}" was not found in ${spec.packageName}@${resolvedVersion}. Run 'agent-lynx examples get ${displaySpec}' to list all files in the package.`,
      );
    }
    if (!response.ok) {
      throw new Error(
        `Failed to fetch ${fileUrl.toString()} (HTTP ${
          String(response.status)
        }).`,
      );
    }

    const bytes = new Uint8Array(await response.arrayBuffer());
    const contentType = response.headers.get('content-type') ?? undefined;

    if (options.outputPath !== undefined) {
      const resolvedOut = path.resolve(options.outputPath);
      await fs.mkdir(path.dirname(resolvedOut), { recursive: true });
      await fs.writeFile(resolvedOut, bytes);
      return {
        kind: 'file',
        name: spec.packageName,
        shortName: spec.shortName,
        version: resolvedVersion,
        file: cleanFile,
        url: fileUrl.toString(),
        size: bytes.byteLength,
        outputPath: resolvedOut,
        ...(contentType === undefined ? {} : { contentType }),
      };
    }

    if (bytes.includes(0)) {
      throw new Error(
        `File "${cleanFile}" in ${spec.packageName}@${resolvedVersion} appears to be binary (${
          String(bytes.byteLength)
        } bytes). Re-run with '--output <path>' to save it to disk.`,
      );
    }

    const content = new TextDecoder('utf-8').decode(bytes);
    return {
      kind: 'file',
      name: spec.packageName,
      shortName: spec.shortName,
      version: resolvedVersion,
      file: cleanFile,
      url: fileUrl.toString(),
      size: bytes.byteLength,
      content,
      ...(contentType === undefined ? {} : { contentType }),
    };
  }

  if (options.outputPath !== undefined) {
    throw new Error(
      "Option '--output <path>' requires a [file] argument (or use 'examples init <example> [dir]' to download the full project).",
    );
  }

  const files = await fetchUnpkgMeta(
    fetchImpl,
    unpkgBaseUrl,
    spec.packageName,
    resolvedVersion,
    timeoutMs,
  );
  const entries = classifyExampleBundleEntries({
    defaultScope,
    explorerBaseUrl,
    files,
    spec,
    unpkgBaseUrl,
    version: resolvedVersion,
  });
  const defaultEntry = entries[0];

  return {
    kind: 'overview',
    name: spec.packageName,
    shortName: spec.shortName,
    version: resolvedVersion,
    description: typeof manifest.description === 'string'
      ? manifest.description.trim()
      : '',
    registryUrl,
    unpkgBaseUrl,
    files,
    entries,
    ...(defaultEntry === undefined ? {} : { defaultEntry }),
  };
}

export async function previewExample(
  specifier: string,
  options: PreviewExampleOptions = {},
): Promise<PreviewExampleResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const defaultScope = normalizeExampleScope(
    options.defaultScope ?? PUBLIC_EXAMPLES_SCOPE,
  );
  const registryUrl = normalizeBaseUrl(
    options.registryUrl ?? PUBLIC_EXAMPLES_REGISTRY_URL,
    'examples registry URL',
  );
  const unpkgBaseUrl = normalizeBaseUrl(
    options.unpkgUrl ?? PUBLIC_EXAMPLES_UNPKG_URL,
    'examples unpkg URL',
  );
  const explorerBaseUrl = options.explorerBaseUrl
    ? normalizeBaseUrl(options.explorerBaseUrl, 'explorer preview URL')
    : undefined;
  const timeoutMs = options.timeoutMs
    ?? DEFAULT_EXAMPLES_TIMEOUT_SECONDS * 1_000;
  const platform: ExampleBundlePlatform = options.platform ?? 'lynx';
  const unpinned = options.unpinned === true;

  const spec = parseExampleSpecifier(specifier, defaultScope);
  const manifest = await fetchRegistryManifest(
    fetchImpl,
    registryUrl,
    spec.packageName,
    spec.version ?? 'latest',
    timeoutMs,
    "Run 'agent-lynx examples list' to browse available examples.",
  );
  const resolvedVersion = manifest.version ?? spec.version;
  if (!resolvedVersion) {
    throw new Error(
      `Registry metadata for "${spec.packageName}" did not include a version.`,
    );
  }

  const files = await fetchUnpkgMeta(
    fetchImpl,
    unpkgBaseUrl,
    spec.packageName,
    resolvedVersion,
    timeoutMs,
  );
  const allEntries = classifyExampleBundleEntries({
    defaultScope,
    explorerBaseUrl,
    files,
    spec,
    unpinned,
    unpkgBaseUrl,
    version: resolvedVersion,
  });
  const platformEntries = allEntries.filter(entry =>
    entry.platform === platform
  );

  if (platformEntries.length === 0) {
    const otherPlatform: ExampleBundlePlatform = platform === 'lynx'
      ? 'web'
      : 'lynx';
    const otherCount = allEntries.filter(
      entry => entry.platform === otherPlatform,
    ).length;
    const hint = otherCount > 0
      ? ` Found ${
        String(otherCount)
      } "${otherPlatform}" bundle(s); pass '--platform ${otherPlatform}'.`
      : '';
    throw new Error(
      `No "${platform}" preview bundles found in ${spec.packageName}@${resolvedVersion}.${hint}`,
    );
  }

  let selected: ExampleBundleEntry | undefined;
  if (options.entry !== undefined) {
    const requested = options.entry.trim().replace(/^\/+/u, '');
    selected = platformEntries.find(
      entry =>
        entry.name === requested
        || entry.path === requested
        || entry.path === `dist/${requested}`,
    );
    if (!selected) {
      const available = platformEntries.map(entry => entry.name).join(', ');
      throw new Error(
        `Entry "${options.entry}" was not found for platform "${platform}" in ${spec.packageName}@${resolvedVersion}. Available entries: ${available}`,
      );
    }
  } else {
    selected = platformEntries[0];
  }

  return {
    name: spec.packageName,
    shortName: spec.shortName,
    version: resolvedVersion,
    platform,
    unpinned,
    selected: selected!,
    entries: platformEntries,
  };
}

export function verifyTarballIntegrity(
  bytes: Uint8Array,
  dist: { integrity?: string; shasum?: string; } | undefined,
): void {
  if (!dist) return;

  if (typeof dist.integrity === 'string' && dist.integrity.trim()) {
    // SRI may contain multiple space-separated hashes of the same or different algorithms
    const tokens = dist.integrity.trim().split(/\s+/u);
    const sha512Token = tokens.find(token => token.startsWith('sha512-'));
    const chosen = sha512Token ?? tokens[0];
    if (chosen) {
      const dashIndex = chosen.indexOf('-');
      if (dashIndex > 0) {
        const algorithm = chosen.slice(0, dashIndex);
        const expectedBase64 = chosen.slice(dashIndex + 1);
        const actualBase64 = createHash(algorithm).update(bytes).digest(
          'base64',
        );
        if (actualBase64 !== expectedBase64) {
          throw new Error(
            `Tarball integrity check failed (${algorithm} mismatch).`,
          );
        }
        return;
      }
    }
  }

  if (typeof dist.shasum === 'string' && dist.shasum.trim()) {
    const actualHex = createHash('sha1').update(bytes).digest('hex');
    if (actualHex.toLowerCase() !== dist.shasum.trim().toLowerCase()) {
      throw new Error('Tarball shasum check failed (sha1 mismatch).');
    }
  }
}

export interface TarExtractedEntry {
  content: Uint8Array;
  path: string;
}

function readTarString(
  block: Uint8Array,
  offset: number,
  length: number,
): string {
  let end = offset;
  const max = offset + length;
  while (end < max && block[end] !== 0) {
    end += 1;
  }
  return new TextDecoder('utf-8').decode(block.subarray(offset, end));
}

function readTarOctal(
  block: Uint8Array,
  offset: number,
  length: number,
): number {
  const raw = readTarString(block, offset, length).trim();
  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 8);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid octal header value "${raw}" in tar archive.`);
  }
  return parsed;
}

function parsePaxRecords(bytes: Uint8Array): Record<string, string> {
  const text = new TextDecoder('utf-8').decode(bytes);
  const result: Record<string, string> = {};
  let cursor = 0;
  while (cursor < text.length) {
    const spaceIndex = text.indexOf(' ', cursor);
    if (spaceIndex === -1) break;
    const recordLength = Number.parseInt(text.slice(cursor, spaceIndex), 10);
    if (!Number.isFinite(recordLength) || recordLength <= 0) break;
    const record = text.slice(spaceIndex + 1, cursor + recordLength);
    const eqIndex = record.indexOf('=');
    if (eqIndex !== -1) {
      const key = record.slice(0, eqIndex);
      const value = record.slice(eqIndex + 1).replace(/\n$/u, '');
      result[key] = value;
    }
    cursor += recordLength;
  }
  return result;
}

function stripArchiveRootSegment(rawArchivePath: string): string {
  const trimmed = rawArchivePath.trim();
  if (!trimmed || trimmed.includes('\\') || trimmed.includes('\0')) {
    throw new Error(`Unsafe archive entry path "${rawArchivePath}".`);
  }
  if (trimmed.startsWith('/') || /^[a-zA-Z]:/u.test(trimmed)) {
    throw new Error(
      `Absolute archive entry path is not allowed: "${rawArchivePath}".`,
    );
  }
  const segments = trimmed.split('/').filter(Boolean);
  if (segments.some(seg => seg === '.' || seg === '..')) {
    throw new Error(
      `Path traversal in archive entry is not allowed: "${rawArchivePath}".`,
    );
  }
  if (segments.length <= 1) {
    return '';
  }
  // npm tarballs store contents under a single top-level directory (typically `package/`).
  return segments.slice(1).join('/');
}

export function extractNpmTarballEntries(
  tgzBytes: Uint8Array,
): TarExtractedEntry[] {
  const tarBytes = gunzipSync(tgzBytes);
  const entries = new Map<string, Uint8Array>();

  let offset = 0;
  let globalPaxPath: string | undefined;
  let nextPaxPath: string | undefined;
  let nextLongLinkPath: string | undefined;

  while (offset + 512 <= tarBytes.length) {
    const header = tarBytes.subarray(offset, offset + 512);
    offset += 512;

    if (header.every(byte => byte === 0)) {
      break;
    }

    const name = readTarString(header, 0, 100);
    const size = readTarOctal(header, 124, 12);
    const typeFlagChar = header[156] === 0
      ? '0'
      : String.fromCharCode(header[156]!);
    const magic = readTarString(header, 257, 6);
    const prefix = magic.startsWith('ustar')
      ? readTarString(header, 345, 155)
      : '';

    const dataEnd = offset + size;
    if (dataEnd > tarBytes.length) {
      throw new Error('Truncated tar archive: entry exceeds archive length.');
    }
    const payload = tarBytes.subarray(offset, dataEnd);
    offset += Math.ceil(size / 512) * 512;

    if (typeFlagChar === 'x') {
      const pax = parsePaxRecords(payload);
      if (pax['path']) nextPaxPath = pax['path'];
      continue;
    }
    if (typeFlagChar === 'g') {
      const pax = parsePaxRecords(payload);
      if (pax['path']) globalPaxPath = pax['path'];
      continue;
    }
    if (typeFlagChar === 'L') {
      nextLongLinkPath = readTarString(payload, 0, payload.length);
      continue;
    }

    const fullEntryPath = nextPaxPath
      ?? nextLongLinkPath
      ?? globalPaxPath
      ?? (prefix ? `${prefix}/${name}` : name);
    nextPaxPath = undefined;
    nextLongLinkPath = undefined;

    if (typeFlagChar === '5') {
      // Directory entry — validate path safety even for empty dirs
      if (fullEntryPath.replace(/\/+$/u, '').includes('..')) {
        throw new Error(
          `Path traversal in archive directory is not allowed: "${fullEntryPath}".`,
        );
      }
      continue;
    }

    if (typeFlagChar !== '0' && typeFlagChar !== '\0') {
      throw new Error(
        `Unsupported tar entry type "${typeFlagChar}" for "${fullEntryPath}" (links and special files are rejected).`,
      );
    }

    const relativePath = stripArchiveRootSegment(fullEntryPath);
    if (!relativePath) continue;

    entries.set(relativePath, new Uint8Array(payload));
  }

  return [...entries.entries()]
    .map(([entryPath, content]) => ({ path: entryPath, content }))
    .sort((a, b) => compareStrings(a.path, b.path));
}

function deriveStandaloneProjectName(
  targetDirectory: string,
  fallbackShortName: string,
  overrideName?: string,
): string {
  if (overrideName !== undefined) {
    const trimmed = overrideName.trim();
    if (!NPM_PACKAGE_NAME_RE.test(trimmed)) {
      throw new Error(`Invalid --name package name "${overrideName}".`);
    }
    return trimmed;
  }
  const base = path
    .basename(targetDirectory)
    .toLowerCase()
    .replace(/[^a-z0-9-._~]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
  return base && NPM_PACKAGE_NAME_RE.test(base) ? base : fallbackShortName;
}

function shouldOmitFromInitializedProject(
  relativePath: string,
  includeDist: boolean,
): boolean {
  if (relativePath.toLowerCase() === 'changelog.md') {
    return true;
  }
  if (!includeDist) {
    const topSegment = relativePath.split('/')[0] ?? '';
    if (topSegment === 'dist' || topSegment.startsWith('dist-')) {
      return true;
    }
  }
  return false;
}

async function ensureTargetDirectoryReady(
  resolvedDir: string,
  force: boolean,
): Promise<void> {
  try {
    const stat = await fs.stat(resolvedDir);
    if (!stat.isDirectory()) {
      throw new Error(
        `Target path "${resolvedDir}" already exists and is not a directory.`,
      );
    }
    const existing = await fs.readdir(resolvedDir);
    if (existing.length > 0 && !force) {
      throw new Error(
        `Target directory "${resolvedDir}" is not empty. Pass '--force' to overwrite files in an existing directory.`,
      );
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return;
    }
    throw error;
  }
}

export async function initExample(
  specifier: string,
  options: InitExampleOptions = {},
): Promise<InitExampleResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const defaultScope = normalizeExampleScope(
    options.defaultScope ?? PUBLIC_EXAMPLES_SCOPE,
  );
  const registryUrl = normalizeBaseUrl(
    options.registryUrl ?? PUBLIC_EXAMPLES_REGISTRY_URL,
    'examples registry URL',
  );
  const timeoutMs = options.timeoutMs
    ?? DEFAULT_EXAMPLES_TIMEOUT_SECONDS * 1_000;
  const includeDist = options.includeDist === true;
  const force = options.force === true;

  const spec = parseExampleSpecifier(specifier, defaultScope);
  const targetDir = path.resolve(options.directory ?? spec.shortName);
  const projectName = deriveStandaloneProjectName(
    targetDir,
    spec.shortName,
    options.packageNameOverride,
  );

  await ensureTargetDirectoryReady(targetDir, force);

  const manifest = await fetchRegistryManifest(
    fetchImpl,
    registryUrl,
    spec.packageName,
    spec.version ?? 'latest',
    timeoutMs,
    "Run 'agent-lynx examples list' to browse available examples.",
  );
  const resolvedVersion = manifest.version ?? spec.version;
  const tarballUrl = manifest.dist?.tarball;
  if (!resolvedVersion || typeof tarballUrl !== 'string' || !tarballUrl) {
    throw new Error(
      `Registry metadata for "${spec.packageName}" did not include a downloadable tarball URL.`,
    );
  }

  const parsedTarballUrl = new URL(tarballUrl);
  if (
    parsedTarballUrl.protocol !== 'https:'
    && parsedTarballUrl.protocol !== 'http:'
  ) {
    throw new Error(
      `Unsupported tarball protocol "${parsedTarballUrl.protocol}" for ${spec.packageName}.`,
    );
  }

  const tarballResponse = await fetchWithTimeout(
    fetchImpl,
    parsedTarballUrl,
    timeoutMs,
    'application/octet-stream',
  );
  if (!tarballResponse.ok) {
    throw new Error(
      `Failed to download tarball ${parsedTarballUrl.toString()} (HTTP ${
        String(tarballResponse.status)
      }).`,
    );
  }
  const tgzBytes = new Uint8Array(await tarballResponse.arrayBuffer());
  verifyTarballIntegrity(tgzBytes, manifest.dist);

  const entries = extractNpmTarballEntries(tgzBytes).filter(
    entry => !shouldOmitFromInitializedProject(entry.path, includeDist),
  );

  await fs.mkdir(targetDir, { recursive: true });
  const extractedFiles: string[] = [];
  let recommendedScript: string | undefined;

  for (const entry of entries) {
    const destination = path.resolve(targetDir, entry.path);
    const relativeCheck = path.relative(targetDir, destination);
    if (
      !relativeCheck
      || relativeCheck.startsWith('..')
      || path.isAbsolute(relativeCheck)
    ) {
      throw new Error(
        `Refusing to write outside target directory: "${entry.path}".`,
      );
    }

    await fs.mkdir(path.dirname(destination), { recursive: true });
    if (entry.path === 'package.json') {
      const rawPkg = JSON.parse(
        new TextDecoder('utf-8').decode(entry.content),
      ) as Record<string, unknown>;
      const scripts = rawPkg['scripts'];
      if (scripts && typeof scripts === 'object') {
        const scriptRecord = scripts as Record<string, unknown>;
        if (
          typeof scriptRecord['dev'] === 'string'
          && scriptRecord['dev'].trim()
        ) {
          recommendedScript = 'dev';
        } else if (
          typeof scriptRecord['build'] === 'string'
          && scriptRecord['build'].trim()
        ) {
          recommendedScript = 'build';
        }
      }
      const rewritten: Record<string, unknown> = {
        ...rawPkg,
        name: projectName,
        private: true,
      };
      delete rewritten['publishConfig'];
      await fs.writeFile(
        destination,
        JSON.stringify(rewritten, null, 2) + '\n',
        'utf8',
      );
    } else {
      await fs.writeFile(destination, entry.content);
    }
    extractedFiles.push(entry.path);
  }

  return {
    name: spec.packageName,
    shortName: spec.shortName,
    version: resolvedVersion,
    projectName,
    directory: targetDir,
    tarballUrl: parsedTarballUrl.toString(),
    extractedFiles,
    ...(recommendedScript === undefined ? {} : { recommendedScript }),
  };
}

function parseTimeoutSeconds(value: string): number {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new InvalidArgumentError(
      'Invalid --timeout value: ' + value
        + '. Use a positive number of seconds.',
    );
  }
  return seconds;
}

function parsePositiveInt(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new InvalidArgumentError(
      'Invalid --limit value: ' + value + '. Use a positive integer.',
    );
  }
  return parsed;
}

function parsePlatformOption(value: string): ExampleBundlePlatform {
  if (value === 'lynx' || value === 'web') {
    return value;
  }
  throw new InvalidArgumentError(
    `Invalid --platform value: ${value}. Expected "lynx" or "web".`,
  );
}

function renderExamplesListText(result: ListExamplesResult): string {
  const header =
    `Lynx examples in ${result.scope} from ${result.registryUrl} (showing ${
      String(result.count)
    } of ${String(result.total)}):`;
  if (result.items.length === 0) {
    return `${header}\nNo matching examples found.\n`;
  }
  const lines = result.items.map(item => {
    const label = `${item.shortName}@${item.version}`;
    if (!item.description) return `  ${label}`;
    const collapsed = item.description.replace(/\s+/gu, ' ').trim();
    const codePoints = Array.from(collapsed);
    const summary = codePoints.length > 140
      ? `${codePoints.slice(0, 139).join('').trimEnd()}…`
      : collapsed;
    return `  ${label} — ${summary}`;
  });
  return `${header}\n${lines.join('\n')}\n`;
}

function renderExampleOverviewText(
  result: GetExampleOverviewResult,
  cliPlaceholder: string,
  defaultScope: string,
): string {
  const normalizedDefaultScope = normalizeExampleScope(defaultScope);
  const displaySpec =
    result.name === `${normalizedDefaultScope}/${result.shortName}`
      ? result.shortName
      : result.name;
  const lines: string[] = [`${result.name}@${result.version}`];
  if (result.description) {
    lines.push(`Description: ${result.description}`);
  }
  if (result.entries.length > 0) {
    lines.push('', `Preview bundles (${String(result.entries.length)}):`);
    for (const entry of result.entries) {
      lines.push(`  [${entry.platform}] ${entry.name} -> ${entry.url}`);
      if (entry.explorerUrl) {
        lines.push(`         explorer: ${entry.explorerUrl}`);
      }
    }
  }
  const sourceFiles = result.files.filter(
    file =>
      !file.path.startsWith('dist/')
      && !file.path.startsWith('dist-')
      && file.path.toLowerCase() !== 'changelog.md',
  );
  lines.push('', `Project files (${String(sourceFiles.length)}):`);
  for (const file of sourceFiles) {
    const sizeSuffix = file.size !== undefined
      ? ` (${String(file.size)} B)`
      : '';
    lines.push(`  ${file.path}${sizeSuffix}`);
  }
  lines.push(
    '',
    'Next steps:',
    `  Read a file:     ${cliPlaceholder} examples get ${displaySpec} ${
      sourceFiles.some(f => f.path === 'README.md')
        ? 'README.md'
        : (sourceFiles[0]?.path ?? 'package.json')
    }`,
    `  Create project:  ${cliPlaceholder} examples init ${displaySpec} ./${result.shortName}`,
  );
  return `${lines.join('\n')}\n`;
}

function renderPreviewText(
  result: PreviewExampleResult,
  cliPlaceholder: string,
): string {
  const lines: string[] = [
    `${result.name}@${result.version} (${result.platform} entry: ${result.selected.name})`,
    `Bundle URL: ${result.selected.url}`,
  ];
  if (result.selected.explorerUrl) {
    lines.push(`WasmLynx Explorer: ${result.selected.explorerUrl}`);
  }
  if (result.entries.length > 1) {
    const others = result.entries
      .filter(entry => entry.path !== result.selected.path)
      .map(entry => entry.name)
      .join(', ');
    lines.push(`Other ${result.platform} entries: ${others}`);
  }
  lines.push(
    '',
    `Open on device/simulator:`,
    `  ${cliPlaceholder} open ${result.selected.url}`,
  );
  return `${lines.join('\n')}\n`;
}

const DEFAULT_PUBLIC_EXAMPLES_AFTER_HELP = [
  '',
  'Positioning:',
  "  'agent-lynx examples' browses, reads, previews, and scaffolds official Lynx",
  '  example packages directly from npm and unpkg without cloning git repositories.',
  '',
  'Examples:',
  '  $ agent-lynx examples list --filter list',
  '  $ agent-lynx examples get 7guis',
  '  $ agent-lynx examples get 7guis src/counter/index.tsx',
  '  $ agent-lynx examples preview 7guis --entry counter --raw',
  '  $ agent-lynx examples init hello-world ./my-lynx-app',
  '',
].join('\n');

interface ExamplesListCommandOptions {
  filter?: string;
  json: boolean;
  limit?: number;
  registry: string;
  scope: string;
  timeout: number;
}

interface ExamplesGetCommandOptions {
  json: boolean;
  output?: string;
  registry: string;
  timeout: number;
  unpkgUrl: string;
}

interface ExamplesPreviewCommandOptions {
  entry?: string;
  json: boolean;
  platform: ExampleBundlePlatform;
  raw: boolean;
  registry: string;
  timeout: number;
  unpinned: boolean;
  unpkgUrl: string;
}

interface ExamplesInitCommandOptions {
  force: boolean;
  includeDist: boolean;
  json: boolean;
  name?: string;
  registry: string;
  timeout: number;
}

export function registerExamplesCommand(
  program: Command,
  options: RegisterExamplesCommandOptions = {},
): void {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const writeOut = options.writeOut ?? (value => process.stdout.write(value));

  const defaultRegistryUrl = env['LYNX_EXAMPLES_REGISTRY_URL']?.trim()
    || options.defaultRegistryUrl
    || PUBLIC_EXAMPLES_REGISTRY_URL;
  const defaultUnpkgUrl = env['LYNX_EXAMPLES_UNPKG_URL']?.trim()
    || options.defaultUnpkgUrl
    || PUBLIC_EXAMPLES_UNPKG_URL;
  const defaultScope = env['LYNX_EXAMPLES_SCOPE']?.trim()
    || options.defaultScope
    || PUBLIC_EXAMPLES_SCOPE;
  const defaultExplorerBaseUrl = env['LYNX_EXAMPLES_EXPLORER_URL']?.trim()
    || options.defaultExplorerBaseUrl;
  const defaultDiscoveryMode = options.defaultDiscoveryMode ?? 'auto';
  const afterHelp = options.afterHelp ?? DEFAULT_PUBLIC_EXAMPLES_AFTER_HELP;

  const examples = program
    .command('examples')
    .alias('example')
    .description(
      options.description
        ?? 'Browse, read, preview, and initialize official Lynx example packages',
    )
    .addHelpText(
      'after',
      () => replaceCliPlaceholder(afterHelp, program.name() || 'agent-lynx'),
    );

  examples
    .command('list')
    .description(
      options.listDescription
        ?? `List published Lynx example packages under ${defaultScope}`,
    )
    .option(
      '--filter <keyword>',
      'Case-insensitive substring filter on example name or description',
    )
    .option(
      '--limit <count>',
      'Maximum number of examples to return',
      parsePositiveInt,
    )
    .option(
      '--scope <scope>',
      'npm package scope to query (default: $LYNX_EXAMPLES_SCOPE)',
      defaultScope,
    )
    .option(
      '--registry <url>',
      'npm registry base URL (default: $LYNX_EXAMPLES_REGISTRY_URL)',
      defaultRegistryUrl,
    )
    .option(
      '--timeout <seconds>',
      'HTTP request timeout in seconds',
      parseTimeoutSeconds,
      DEFAULT_EXAMPLES_TIMEOUT_SECONDS,
    )
    .option('-j, --json', 'Output machine-readable JSON', false)
    .action(
      async (commandOptions: ExamplesListCommandOptions, command: Command) => {
        const explicitRegistry =
          command.getOptionValueSource('registry') === 'cli';
        const explicitScope = command.getOptionValueSource('scope') === 'cli';
        const result = await listExamples({
          discoveryMode: explicitRegistry || explicitScope
            ? 'auto'
            : defaultDiscoveryMode,
          fetchImpl,
          registryUrl: commandOptions.registry,
          scope: commandOptions.scope,
          timeoutMs: commandOptions.timeout * 1_000,
          ...(commandOptions.filter === undefined
            ? {}
            : { filter: commandOptions.filter }),
          ...(commandOptions.limit === undefined
            ? {}
            : { limit: commandOptions.limit }),
        });
        if (command.opts<ExamplesListCommandOptions>().json) {
          writeOut(JSON.stringify(result, null, 2) + '\n');
        } else {
          writeOut(renderExamplesListText(result));
        }
      },
    );

  examples
    .command('get')
    .alias('read')
    .description(
      options.getDescription
        ?? 'Inspect an example package file tree or read a specific source file',
    )
    .argument(
      '<example>',
      `Example name (e.g. hello-world, 7guis@0.3.1, or ${defaultScope}/hello-world)`,
    )
    .argument(
      '[file]',
      'Optional relative file path inside the package (e.g. README.md, src/App.tsx)',
    )
    .option('-o, --output <path>', 'Write the fetched file to a local path')
    .option(
      '--registry <url>',
      'npm registry base URL (default: $LYNX_EXAMPLES_REGISTRY_URL)',
      defaultRegistryUrl,
    )
    .option(
      '--unpkg-url <url>',
      'Unpkg CDN base URL (default: $LYNX_EXAMPLES_UNPKG_URL)',
      defaultUnpkgUrl,
    )
    .option(
      '--timeout <seconds>',
      'HTTP request timeout in seconds',
      parseTimeoutSeconds,
      DEFAULT_EXAMPLES_TIMEOUT_SECONDS,
    )
    .option('-j, --json', 'Output machine-readable JSON', false)
    .action(
      async (
        exampleSpec: string,
        filePath: string | undefined,
        commandOptions: ExamplesGetCommandOptions,
        command: Command,
      ) => {
        const result = await getExample(exampleSpec, {
          defaultScope,
          fetchImpl,
          registryUrl: commandOptions.registry,
          timeoutMs: commandOptions.timeout * 1_000,
          unpkgUrl: commandOptions.unpkgUrl,
          ...(defaultExplorerBaseUrl === undefined
            ? {}
            : { explorerBaseUrl: defaultExplorerBaseUrl }),
          ...(filePath === undefined ? {} : { filePath }),
          ...(commandOptions.output === undefined
            ? {}
            : { outputPath: commandOptions.output }),
        });

        const json = command.opts<ExamplesGetCommandOptions>().json;
        if (json) {
          writeOut(JSON.stringify(result, null, 2) + '\n');
          return;
        }

        if (result.kind === 'overview') {
          writeOut(
            renderExampleOverviewText(
              result,
              program.name() || 'agent-lynx',
              defaultScope,
            ),
          );
          return;
        }

        if (result.outputPath !== undefined) {
          writeOut(
            `Saved ${result.name}@${result.version}/${result.file} to ${result.outputPath}\n`,
          );
        } else {
          const text = result.content ?? '';
          writeOut(text.endsWith('\n') ? text : `${text}\n`);
        }
      },
    );

  examples
    .command('preview')
    .description(
      options.previewDescription
        ?? 'Resolve prebuilt unpkg bundle preview URLs for an example package',
    )
    .argument(
      '<example>',
      `Example name (e.g. hello-world, 7guis@0.3.1, or ${defaultScope}/hello-world)`,
    )
    .option(
      '-e, --entry <name>',
      'Bundle entry name for multi-entry examples (e.g. main, counter, waterfall)',
    )
    .option(
      '--platform <platform>',
      'Target bundle platform ("lynx" or "web")',
      parsePlatformOption,
      'lynx',
    )
    .option(
      '--unpinned',
      'Return unpinned package URLs instead of pinning the resolved version',
      false,
    )
    .option(
      '--raw',
      'Print only the selected bundle URL for shell piping into open',
      false,
    )
    .option(
      '--registry <url>',
      'npm registry base URL (default: $LYNX_EXAMPLES_REGISTRY_URL)',
      defaultRegistryUrl,
    )
    .option(
      '--unpkg-url <url>',
      'Unpkg CDN base URL (default: $LYNX_EXAMPLES_UNPKG_URL)',
      defaultUnpkgUrl,
    )
    .option(
      '--timeout <seconds>',
      'HTTP request timeout in seconds',
      parseTimeoutSeconds,
      DEFAULT_EXAMPLES_TIMEOUT_SECONDS,
    )
    .option('-j, --json', 'Output machine-readable JSON', false)
    .action(
      async (
        exampleSpec: string,
        commandOptions: ExamplesPreviewCommandOptions,
        command: Command,
      ) => {
        const result = await previewExample(exampleSpec, {
          defaultScope,
          fetchImpl,
          platform: commandOptions.platform,
          registryUrl: commandOptions.registry,
          timeoutMs: commandOptions.timeout * 1_000,
          unpinned: commandOptions.unpinned,
          unpkgUrl: commandOptions.unpkgUrl,
          ...(defaultExplorerBaseUrl === undefined
            ? {}
            : { explorerBaseUrl: defaultExplorerBaseUrl }),
          ...(commandOptions.entry === undefined
            ? {}
            : { entry: commandOptions.entry }),
        });

        const opts = command.opts<ExamplesPreviewCommandOptions>();
        if (opts.raw) {
          writeOut(`${result.selected.url}\n`);
        } else if (opts.json) {
          writeOut(JSON.stringify(result, null, 2) + '\n');
        } else {
          writeOut(
            renderPreviewText(result, program.name() || 'agent-lynx'),
          );
        }
      },
    );

  examples
    .command('init')
    .alias('download')
    .description(
      options.initDescription
        ?? 'Download and extract an example package into a standalone project directory',
    )
    .argument(
      '<example>',
      `Example name (e.g. hello-world, 7guis@0.3.1, or ${defaultScope}/hello-world)`,
    )
    .argument(
      '[directory]',
      'Destination directory (defaults to ./<example-short-name>)',
    )
    .option(
      '--name <package-name>',
      'Override "name" in the generated package.json',
    )
    .option(
      '--include-dist',
      'Keep prebuilt dist/ bundles from the published package tarball',
      false,
    )
    .option(
      '-f, --force',
      'Allow extracting into an existing non-empty directory',
      false,
    )
    .option(
      '--registry <url>',
      'npm registry base URL (default: $LYNX_EXAMPLES_REGISTRY_URL)',
      defaultRegistryUrl,
    )
    .option(
      '--timeout <seconds>',
      'HTTP request timeout in seconds',
      parseTimeoutSeconds,
      DEFAULT_EXAMPLES_TIMEOUT_SECONDS,
    )
    .option('-j, --json', 'Output machine-readable JSON', false)
    .action(
      async (
        exampleSpec: string,
        directory: string | undefined,
        commandOptions: ExamplesInitCommandOptions,
        command: Command,
      ) => {
        const result = await initExample(exampleSpec, {
          defaultScope,
          fetchImpl,
          force: commandOptions.force,
          includeDist: commandOptions.includeDist,
          registryUrl: commandOptions.registry,
          timeoutMs: commandOptions.timeout * 1_000,
          ...(directory === undefined ? {} : { directory }),
          ...(commandOptions.name === undefined
            ? {}
            : { packageNameOverride: commandOptions.name }),
        });

        if (command.opts<ExamplesInitCommandOptions>().json) {
          writeOut(JSON.stringify(result, null, 2) + '\n');
        } else {
          writeOut(
            [
              `Initialized ${result.name}@${result.version} into ${result.directory} (${
                String(result.extractedFiles.length)
              } files).`,
              '',
              'Next steps:',
              `  cd ${
                (() => {
                  const rel = path.relative(process.cwd(), result.directory);
                  return !rel
                    ? '.'
                    : rel.startsWith('..')
                    ? result.directory
                    : rel;
                })()
              }`,
              '  pnpm install',
              ...(result.recommendedScript
                ? [`  pnpm run ${result.recommendedScript}`]
                : []),
              '',
            ].join('\n'),
          );
        }
      },
    );
}
