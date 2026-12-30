// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { DaemonTransport } from '@lynx-js/devtool-connector/transport';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import {
  extractNpmTarballEntries,
  flattenUnpkgMetaFiles,
  parseExampleSpecifier,
  PUBLIC_EXAMPLES_REGISTRY_URL,
  PUBLIC_EXAMPLES_SCOPE,
} from '../src/commands/examples.ts';
import { createProgram } from '../src/devtool.ts';

function buildTarHeader(options: {
  name: string;
  prefix?: string;
  size: number;
  typeFlag?: string;
}): Uint8Array {
  const block = new Uint8Array(512);
  const encoder = new TextEncoder();
  const writeAscii = (value: string, offset: number, maxLen: number): void => {
    const bytes = encoder.encode(value);
    block.set(bytes.subarray(0, maxLen), offset);
  };
  writeAscii(options.name, 0, 100);
  writeAscii('0000644\0', 100, 8);
  writeAscii('0000000\0', 108, 8);
  writeAscii('0000000\0', 116, 8);
  writeAscii(options.size.toString(8).padStart(11, '0') + '\0', 124, 12);
  writeAscii('00000000000\0', 136, 12);
  // Fill checksum field with spaces while computing checksum
  block.fill(0x20, 148, 156);
  writeAscii(options.typeFlag ?? '0', 156, 1);
  writeAscii('ustar\0', 257, 6);
  writeAscii('00', 263, 2);
  if (options.prefix) {
    writeAscii(options.prefix, 345, 155);
  }
  let sum = 0;
  for (const byte of block) sum += byte;
  writeAscii(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return block;
}

function buildGzippedTar(
  entries: Array<{
    content?: string | Uint8Array;
    name: string;
    paxPath?: string;
    typeFlag?: string;
  }>,
): { integrity: string; shasum: string; tgzBytes: Uint8Array; } {
  const chunks: Uint8Array[] = [];
  const encoder = new TextEncoder();

  for (const entry of entries) {
    if (entry.paxPath) {
      const recordBody = `path=${entry.paxPath}\n`;
      // Compute total record length including the length prefix and space
      let lenDigits = String(recordBody.length + 3).length;
      let totalLen = lenDigits + 1 + recordBody.length;
      if (String(totalLen).length !== lenDigits) {
        lenDigits = String(totalLen).length;
        totalLen = lenDigits + 1 + recordBody.length;
      }
      const paxPayload = encoder.encode(`${String(totalLen)} ${recordBody}`);
      chunks.push(
        buildTarHeader({
          name: 'PaxHeader/entry',
          size: paxPayload.byteLength,
          typeFlag: 'x',
        }),
      );
      chunks.push(paxPayload);
      const pad = (512 - (paxPayload.byteLength % 512)) % 512;
      if (pad > 0) chunks.push(new Uint8Array(pad));
    }

    const body = entry.content === undefined
      ? new Uint8Array(0)
      : typeof entry.content === 'string'
      ? encoder.encode(entry.content)
      : entry.content;
    chunks.push(
      buildTarHeader({
        name: entry.name,
        size: body.byteLength,
        ...(entry.typeFlag === undefined ? {} : { typeFlag: entry.typeFlag }),
      }),
    );
    if (body.byteLength > 0) {
      chunks.push(body);
      const pad = (512 - (body.byteLength % 512)) % 512;
      if (pad > 0) chunks.push(new Uint8Array(pad));
    }
  }

  chunks.push(new Uint8Array(1024));
  const totalLength = chunks.reduce((acc, chunk) => acc + chunk.byteLength, 0);
  const tarBuffer = new Uint8Array(totalLength);
  let cursor = 0;
  for (const chunk of chunks) {
    tarBuffer.set(chunk, cursor);
    cursor += chunk.byteLength;
  }

  const tgzBytes = new Uint8Array(gzipSync(tarBuffer));
  const integrity = 'sha512-'
    + createHash('sha512').update(tgzBytes).digest('base64');
  const shasum = createHash('sha1').update(tgzBytes).digest('hex');
  return { tgzBytes, integrity, shasum };
}

test('public examples help exposes examples|example alias and uses public npm/unpkg defaults', () => {
  const program = createProgram({ cliPlaceholder: 'custom-lynx', env: {} });
  const examples = program.commands.find(cmd => cmd.name() === 'examples');
  assert.ok(examples);
  assert.deepEqual(examples.aliases(), ['example']);

  let help = '';
  examples.configureOutput({ writeOut: value => (help += value) });
  examples.outputHelp();

  assert.match(help, /Usage: custom-lynx examples\|example/u);
  assert.match(help, /list \[options\]/u);
  assert.match(help, /get\|read \[options\] <example> \[file\]/u);
  assert.match(help, /preview \[options\] <example>/u);
  assert.match(help, /init\|download \[options\] <example> \[directory\]/u);
  assert.match(help, /\$ custom-lynx examples list --filter list/u);
  assert.match(help, /npm and unpkg/u);
});

test('parseExampleSpecifier handles bare names, versions, and explicit scopes', () => {
  assert.deepEqual(parseExampleSpecifier('hello-world'), {
    packageName: '@lynx-example/hello-world',
    scope: '@lynx-example',
    shortName: 'hello-world',
  });
  assert.deepEqual(parseExampleSpecifier('7guis@0.3.1'), {
    packageName: '@lynx-example/7guis',
    scope: '@lynx-example',
    shortName: '7guis',
    version: '0.3.1',
  });
  assert.deepEqual(parseExampleSpecifier('@lynx-example/list@latest'), {
    packageName: '@lynx-example/list',
    scope: '@lynx-example',
    shortName: 'list',
  });
  assert.throws(
    () => parseExampleSpecifier('../escape'),
    /Invalid example package name/u,
  );
});

test('examples list discovers @lynx-example/* via org package endpoint without creating daemon transports', async t => {
  let daemonClosed = 0;
  t.mock.method(DaemonTransport.prototype, 'close', async () => {
    daemonClosed += 1;
  });

  const fetchImpl = async (url: URL): Promise<Response> => {
    const href = url.toString();
    if (href === 'https://registry.npmjs.org/-/org/lynx-example/package') {
      return Response.json({
        '@lynx-example/7guis': 'developer',
        '@lynx-example/deprecated-demo': 'developer',
        '@lynx-example/list': 'developer',
      });
    }
    if (href === 'https://registry.npmjs.org/@lynx-example/7guis/latest') {
      return Response.json({
        name: '@lynx-example/7guis',
        version: '0.3.1',
        description: '7 GUIs benchmark tasks in ReactLynx.',
      });
    }
    if (href === 'https://registry.npmjs.org/@lynx-example/list/latest') {
      return Response.json({
        name: '@lynx-example/list',
        version: '0.6.1',
        description: 'List element waterfall, grid, and paging layouts.',
      });
    }
    if (
      href === 'https://registry.npmjs.org/@lynx-example/deprecated-demo/latest'
    ) {
      return Response.json({
        name: '@lynx-example/deprecated-demo',
        version: '0.0.1',
        description: 'Old demo',
        deprecated: 'No longer maintained',
      });
    }
    return new Response('Not Found', { status: 404 });
  };

  const out: string[] = [];
  await createProgram({
    env: {},
    examples: { fetchImpl, writeOut: value => out.push(value) },
  }).parseAsync([
    'node',
    'agent-lynx',
    '--json',
    'example',
    'list',
    '--filter',
    'waterfall',
  ]);

  assert.equal(daemonClosed, 0);
  const parsed = JSON.parse(out.join('')) as {
    count: number;
    items: Array<
      { description: string; name: string; shortName: string; version: string; }
    >;
    registryUrl: string;
    scope: string;
    total: number;
  };
  assert.equal(parsed.registryUrl, PUBLIC_EXAMPLES_REGISTRY_URL);
  assert.equal(parsed.scope, PUBLIC_EXAMPLES_SCOPE);
  assert.equal(parsed.total, 1);
  assert.deepEqual(parsed.items, [
    {
      name: '@lynx-example/list',
      shortName: 'list',
      version: '0.6.1',
      description: 'List element waterfall, grid, and paging layouts.',
    },
  ]);
});

test('examples list falls back to paginated /-/v1/search when org endpoint returns 404', async () => {
  const fetchImpl = async (url: URL): Promise<Response> => {
    if (url.pathname.startsWith('/-/org/')) {
      return new Response('Not Found', { status: 404 });
    }
    if (url.pathname === '/-/v1/search') {
      const from = Number(url.searchParams.get('from') ?? '0');
      if (from === 0) {
        return Response.json({
          total: 3,
          objects: [
            {
              package: {
                name: '@lynx-example/hello-world',
                version: '0.7.1',
                description: 'Minimal starter',
              },
            },
            {
              package: {
                name: '@other-scope/unrelated',
                version: '1.0.0',
                description: 'Must be filtered out',
              },
            },
          ],
        });
      }
      return Response.json({
        total: 3,
        objects: [
          {
            package: {
              name: '@lynx-example/animation',
              version: '0.7.1',
              description: 'CSS keyframe and transition demos',
            },
          },
        ],
      });
    }
    return new Response('Not Found', { status: 404 });
  };

  const out: string[] = [];
  await createProgram({
    env: {},
    examples: { fetchImpl, writeOut: value => out.push(value) },
  }).parseAsync(['node', 'agent-lynx', 'examples', 'list', '--json']);

  const parsed = JSON.parse(out.join('')) as {
    items: Array<{ name: string; }>;
    total: number;
  };
  assert.equal(parsed.total, 2);
  assert.deepEqual(
    parsed.items.map(item => item.name),
    ['@lynx-example/animation', '@lynx-example/hello-world'],
  );
});

test('flattenUnpkgMetaFiles normalizes both flat and nested directory meta trees', () => {
  const flat = flattenUnpkgMetaFiles({
    package: '@lynx-example/hello-world',
    version: '0.7.1',
    files: [
      { path: '/src/App.tsx', size: 320, type: 'text/tsx' },
      { path: '/package.json', size: 512, type: 'application/json' },
    ],
  });
  assert.deepEqual(flat, [
    { path: 'package.json', size: 512, contentType: 'application/json' },
    { path: 'src/App.tsx', size: 320, contentType: 'text/tsx' },
  ]);

  const nested = flattenUnpkgMetaFiles({
    path: '/',
    type: 'directory',
    files: [
      {
        path: '/dist',
        type: 'directory',
        files: [
          {
            path: '/dist/main.lynx.template.js',
            type: 'file',
            size: 1024,
            contentType: 'application/javascript',
          },
        ],
      },
      {
        path: '/README.md',
        type: 'file',
        size: 128,
        contentType: 'text/markdown',
      },
    ],
  });
  assert.deepEqual(nested, [
    { path: 'README.md', size: 128, contentType: 'text/markdown' },
    {
      path: 'dist/main.lynx.template.js',
      size: 1024,
      contentType: 'application/javascript',
    },
  ]);
});

test('examples get and preview resolve overview, files, --output, binary guard, fallback template.js, and --raw URLs', async t => {
  const tempDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'agent-lynx-oss-examples-get-'),
  );
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));

  const fetchImpl = async (url: URL): Promise<Response> => {
    const href = url.toString();
    if (
      href === 'https://registry.npmjs.org/@lynx-example/with-solidjs/latest'
    ) {
      return Response.json({
        name: '@lynx-example/with-solidjs',
        version: '0.2.0',
        description: 'Custom SolidJS renderer on Lynx.',
      });
    }
    if (href === 'https://unpkg.com/@lynx-example/with-solidjs@0.2.0/?meta') {
      return Response.json({
        files: [
          {
            path: '/dist/main.template.js',
            size: 4096,
            type: 'application/javascript',
          },
          {
            path: '/dist/main.web.bundle',
            size: 2048,
            type: 'application/octet-stream',
          },
          { path: '/package.json', size: 480, type: 'application/json' },
          { path: '/src/App.tsx', size: 250, type: 'text/plain' },
        ],
      });
    }
    if (
      href === 'https://unpkg.com/@lynx-example/with-solidjs@0.2.0/src/App.tsx'
    ) {
      return new Response('export function App() { return <view />; }', {
        status: 200,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    }
    if (
      href
      === 'https://unpkg.com/@lynx-example/with-solidjs@0.2.0/dist/main.web.bundle'
    ) {
      return new Response(new Uint8Array([0xde, 0xad, 0x00, 0xbe, 0xef]), {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
      });
    }
    return new Response('Not Found', { status: 404 });
  };

  const overviewOut: string[] = [];
  await createProgram({
    env: {},
    examples: { fetchImpl, writeOut: v => overviewOut.push(v) },
  }).parseAsync([
    'node',
    'agent-lynx',
    'examples',
    'get',
    'with-solidjs',
    '--json',
  ]);
  const overview = JSON.parse(overviewOut.join('')) as {
    defaultEntry: { name: string; platform: string; url: string; };
    entries: Array<{ name: string; platform: string; url: string; }>;
    kind: string;
  };
  assert.equal(overview.kind, 'overview');
  assert.equal(
    overview.defaultEntry.url,
    'https://unpkg.com/@lynx-example/with-solidjs@0.2.0/dist/main.template.js',
  );
  assert.deepEqual(
    overview.entries.map(e => `${e.platform}:${e.name}`),
    ['lynx:main', 'web:main'],
  );

  const fileOut: string[] = [];
  await createProgram({
    env: {},
    examples: { fetchImpl, writeOut: v => fileOut.push(v) },
  }).parseAsync([
    'node',
    'agent-lynx',
    'examples',
    'read',
    'with-solidjs',
    './src//App.tsx',
  ]);
  assert.equal(
    fileOut.join(''),
    'export function App() { return <view />; }\n',
  );

  // Binary file without --output should fail with actionable message
  await assert.rejects(
    createProgram({
      env: {},
      examples: { fetchImpl },
    }).parseAsync([
      'node',
      'agent-lynx',
      'examples',
      'get',
      'with-solidjs',
      'dist/main.web.bundle',
    ]),
    /appears to be binary.*--output/u,
  );

  // Binary file with --output succeeds
  const savedBundle = path.join(tempDir, 'main.web.bundle');
  await createProgram({
    env: {},
    examples: { fetchImpl, writeOut: () => {} },
  }).parseAsync([
    'node',
    'agent-lynx',
    'examples',
    'get',
    'with-solidjs',
    'dist/main.web.bundle',
    '--output',
    savedBundle,
  ]);
  const savedBytes = await fs.readFile(savedBundle);
  assert.deepEqual([...savedBytes], [0xde, 0xad, 0x00, 0xbe, 0xef]);

  // Path traversal rejected
  await assert.rejects(
    createProgram({
      env: {},
      examples: { fetchImpl },
    }).parseAsync([
      'node',
      'agent-lynx',
      'examples',
      'get',
      'with-solidjs',
      '../secret',
    ]),
    /relative path traversal is not allowed/u,
  );

  // Preview --raw and --platform web --unpinned
  const rawOut: string[] = [];
  await createProgram({
    env: {},
    examples: { fetchImpl, writeOut: v => rawOut.push(v) },
  }).parseAsync([
    'node',
    'agent-lynx',
    'examples',
    'preview',
    'with-solidjs',
    '--platform',
    'web',
    '--unpinned',
    '--raw',
  ]);
  assert.equal(
    rawOut.join(''),
    'https://unpkg.com/@lynx-example/with-solidjs/dist/main.web.bundle\n',
  );
});

test('examples init verifies tarball SHA-512 integrity, strips dist/CHANGELOG by default, rewrites package.json, and blocks tar-slip', async t => {
  const tempRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), 'agent-lynx-oss-examples-init-'),
  );
  t.after(() => fs.rm(tempRoot, { recursive: true, force: true }));

  const validArchive = buildGzippedTar([
    {
      name: 'package/package.json',
      content: JSON.stringify({
        name: '@lynx-example/hello-world',
        version: '0.7.1',
        publishConfig: { access: 'public' },
        scripts: { build: 'rspeedy build', dev: 'rspeedy dev' },
      }),
    },
    {
      name: 'package/tsconfig.json',
      content: '{"compilerOptions":{"jsx":"react-jsx"}}\n',
    },
    {
      name: 'package/CHANGELOG.md',
      content: '# Changelog\n',
    },
    {
      name: 'package/dist/main.lynx.bundle',
      content: new Uint8Array([1, 2, 3, 4]),
    },
    {
      name: 'package/truncated.tsx',
      paxPath:
        'package/src/components/deeply/nested/feature/WelcomeBannerView.tsx',
      content: 'export const WelcomeBannerView = () => <view />;\n',
    },
  ]);

  const fetchImpl = async (url: URL): Promise<Response> => {
    const href = url.toString();
    if (
      href === 'https://registry.npmjs.org/@lynx-example/hello-world/latest'
    ) {
      return Response.json({
        name: '@lynx-example/hello-world',
        version: '0.7.1',
        dist: {
          tarball:
            'https://registry.npmjs.org/@lynx-example/hello-world/-/hello-world-0.7.1.tgz',
          integrity: validArchive.integrity,
          shasum: validArchive.shasum,
        },
      });
    }
    if (
      href
      === 'https://registry.npmjs.org/@lynx-example/hello-world/-/hello-world-0.7.1.tgz'
    ) {
      return new Response(Buffer.from(validArchive.tgzBytes), { status: 200 });
    }
    return new Response('Not Found', { status: 404 });
  };

  const targetDir = path.join(tempRoot, 'my-starter-app');
  const out: string[] = [];
  await createProgram({
    env: {},
    examples: { fetchImpl, writeOut: v => out.push(v) },
  }).parseAsync([
    'node',
    'agent-lynx',
    'examples',
    'init',
    'hello-world',
    targetDir,
    '--json',
  ]);

  const initJson = JSON.parse(out.join('')) as {
    directory: string;
    extractedFiles: string[];
    projectName: string;
    recommendedScript?: string;
  };
  assert.equal(initJson.projectName, 'my-starter-app');
  assert.equal(initJson.recommendedScript, 'dev');
  assert.deepEqual(initJson.extractedFiles, [
    'package.json',
    'src/components/deeply/nested/feature/WelcomeBannerView.tsx',
    'tsconfig.json',
  ]);

  const writtenPkg = JSON.parse(
    await fs.readFile(path.join(targetDir, 'package.json'), 'utf8'),
  ) as Record<string, unknown>;
  assert.equal(writtenPkg['name'], 'my-starter-app');
  assert.equal(writtenPkg['private'], true);
  assert.equal(writtenPkg['publishConfig'], undefined);

  // Non-empty directory without --force must reject
  await assert.rejects(
    createProgram({
      env: {},
      examples: { fetchImpl },
    }).parseAsync([
      'node',
      'agent-lynx',
      'examples',
      'init',
      'hello-world',
      targetDir,
    ]),
    /Target directory .* is not empty/u,
  );

  // --force --include-dist --name overrides cleanly
  await createProgram({
    env: {},
    examples: { fetchImpl, writeOut: () => {} },
  }).parseAsync([
    'node',
    'agent-lynx',
    'examples',
    'download',
    'hello-world',
    targetDir,
    '--force',
    '--include-dist',
    '--name',
    '@acme/demo',
  ]);
  await fs.access(path.join(targetDir, 'dist/main.lynx.bundle'));
  const forcedPkg = JSON.parse(
    await fs.readFile(path.join(targetDir, 'package.json'), 'utf8'),
  ) as Record<string, unknown>;
  assert.equal(forcedPkg['name'], '@acme/demo');

  // Integrity mismatch must fail closed
  const badFetch = async (url: URL): Promise<Response> => {
    if (url.pathname.endsWith('.tgz')) {
      const tampered = new Uint8Array(validArchive.tgzBytes);
      tampered[tampered.length - 1] ^= 0xff;
      return new Response(Buffer.from(tampered), { status: 200 });
    }
    return fetchImpl(url);
  };
  await assert.rejects(
    createProgram({
      env: {},
      examples: { fetchImpl: badFetch },
    }).parseAsync([
      'node',
      'agent-lynx',
      'examples',
      'init',
      'hello-world',
      path.join(tempRoot, 'tampered'),
    ]),
    /Tarball integrity check failed/u,
  );

  // Tar-Slip & symlink rejection in extractNpmTarballEntries
  const traversalTar = buildGzippedTar([
    { name: 'package/../../escape.txt', content: 'pwn' },
  ]);
  assert.throws(
    () => extractNpmTarballEntries(traversalTar.tgzBytes),
    /Path traversal in archive entry is not allowed/u,
  );

  const symlinkTar = buildGzippedTar([
    { name: 'package/evil-link', typeFlag: '2' },
  ]);
  assert.throws(
    () => extractNpmTarballEntries(symlinkTar.tgzBytes),
    /Unsupported tar entry type "2"/u,
  );
});
