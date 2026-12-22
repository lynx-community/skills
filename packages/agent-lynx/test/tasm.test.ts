// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { gzipSync } from 'node:zlib';

import { Command } from 'commander';
import {
  fetchTasmDebugMetadataJson,
  registerTasmCommand,
  validateDebugMetadataUrl,
} from '../src/commands/tasm.ts';
import { createProgram } from '../src/devtool.ts';
import {
  PUBLIC_TASM_PACKAGE,
  resolveTasmModule,
  type TasmPackage,
  type TasmRuntimeOptions,
} from '../src/tasm-package.ts';

const codec = `module.exports = async () => {
  const memory = new Uint8Array(65536);
  let disposed = 0;
  return {
    HEAPU8: memory,
    _malloc: () => 1,
    _free: () => {},
    _encode: json => {
      const value = JSON.parse(json);
      const bytes = Buffer.from(JSON.stringify(value));
      if (disposed) throw Error('instance reused');
      return { status: value.fail ? 1 : 0, error_msg: 'invalid template',
        buffer: { size: () => bytes.length, get: i => bytes[i], delete: () => disposed++ } };
    },
    _decode: (ptr, size) => ({ status: 0, result: Buffer.from(memory.subarray(ptr, ptr + size)).toString() })
  };
};`;

function tarEntry(name: string, content: string, type = '0'): Buffer {
  const body = Buffer.from(content);
  const header = Buffer.alloc(512);
  header.write(name);
  header.write(body.length.toString(8).padStart(11, '0'), 124);
  header.write(type, 156);
  header.write('ustar', 257);
  header.fill(32, 148, 156);
  const checksum = header.reduce((sum, value) => sum + value, 0);
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148);
  return Buffer.concat([
    header,
    body,
    Buffer.alloc((512 - body.length % 512) % 512),
  ]);
}

function archiveFor(
  pkg: TasmPackage,
  source = codec,
  extra: Buffer = Buffer.alloc(0),
): Buffer {
  return gzipSync(Buffer.concat([
    tarEntry('package/package.json', JSON.stringify(pkg)),
    tarEntry('package/lepus.js', source),
    extra,
    Buffer.alloc(1024),
  ]));
}

function integrity(archive: Buffer): string {
  return `sha512-${createHash('sha512').update(archive).digest('base64')}`;
}

async function fixture(t: TestContext): Promise<{
  root: string;
  pkg: TasmPackage;
  archive: Buffer;
  runtime: TasmRuntimeOptions;
  requests: string[];
}> {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), 'agent-lynx-tasm-test-'),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const pkg = { ...PUBLIC_TASM_PACKAGE };
  const archive = archiveFor(pkg);
  pkg.integrity = integrity(archive);
  const requests: string[] = [];
  return {
    root,
    pkg,
    archive,
    requests,
    runtime: {
      package: pkg,
      env: { AGENT_LYNX_TASM_CACHE_DIR: root },
      fetchImpl: async url => {
        requests.push(String(url));
        return new Response(new Uint8Array(archive));
      },
    },
  };
}

test('downloads the exact package once, then verifies and reuses it offline', async t => {
  const f = await fixture(t);
  const first = await resolveTasmModule({
    ...f.runtime,
    env: { AGENT_LYNX_TASM_CACHE_DIR: path.relative(process.cwd(), f.root) },
  });
  assert.equal(path.isAbsolute(first.file), true);
  assert.equal(await fs.readFile(first.file, 'utf8'), codec);
  assert.deepEqual(f.requests, [
    'https://registry.npmjs.org/@lynx-js/tasm/-/tasm-0.0.55.tgz',
  ]);
  const offline = {
    ...f.runtime,
    env: { ...f.runtime.env, CODEX_SANDBOX_NETWORK_DISABLED: '1' },
  };
  assert.deepEqual(await resolveTasmModule(offline), first);
  // An altered extracted module is repaired from the verified archive before use.
  await fs.writeFile(first.file, 'throw Error("altered")');
  await resolveTasmModule(offline);
  assert.equal(await fs.readFile(first.file, 'utf8'), codec);
  assert.equal(f.requests.length, 1);
});

test('concurrent cache population publishes complete files and cleans temporary files', async t => {
  const f = await fixture(t);
  const results = await Promise.all(
    Array.from({ length: 8 }, () => resolveTasmModule(f.runtime)),
  );
  assert.equal(new Set(results.map(result => result.file)).size, 1);
  const dirEntries = await fs.readdir(path.dirname(results[0]!.file));
  assert.deepEqual(
    dirEntries.sort(),
    [path.basename(results[0]!.file), 'package.tgz'].sort(),
  );
  assert.equal(await fs.readFile(results[0]!.file, 'utf8'), codec);
});

test('download integrity failures cannot populate the cache and a retry succeeds', async t => {
  const f = await fixture(t);
  await assert.rejects(
    resolveTasmModule({
      ...f.runtime,
      fetchImpl: async () => new Response('corrupt'),
    }),
    /integrity mismatch/,
  );
  assert.deepEqual(await fs.readdir(f.root), []);
  const result = await resolveTasmModule(f.runtime);
  await fs.writeFile(
    path.join(path.dirname(result.file), 'package.tgz'),
    'corrupt',
  );
  await resolveTasmModule(f.runtime);
  assert.equal(f.requests.length, 2);
});

test('wrong package identity and symlink/duplicate codec entries are rejected', async t => {
  const f = await fixture(t);
  for (
    const archive of [
      archiveFor({ ...f.pkg, name: '@other/tasm' }),
      archiveFor(
        f.pkg,
        codec,
        tarEntry('package/lepus.js', '/tmp/foreign', '2'),
      ),
      archiveFor(f.pkg, codec, tarEntry('package/lepus.js', codec)),
    ]
  ) {
    await assert.rejects(
      resolveTasmModule({
        ...f.runtime,
        package: { ...f.pkg, integrity: integrity(archive) },
        fetchImpl: async () => new Response(new Uint8Array(archive)),
      }),
      /Expected|Invalid or duplicate/,
    );
  }
  assert.deepEqual(await fs.readdir(f.root), []);
});

test('exact alternate versions cache metadata and stay in the configured package and registry', async t => {
  const f = await fixture(t);
  const pkg = { ...f.pkg, version: '0.0.52' };
  const archive = archiveFor(pkg);
  const requests: string[] = [];
  const runtime = {
    ...f.runtime,
    fetchImpl: (async (url: string | URL | Request) => {
      requests.push(String(url));
      return String(url).endsWith('.tgz')
        ? new Response(new Uint8Array(archive))
        : Response.json({
          name: pkg.name,
          version: pkg.version,
          dist: { integrity: integrity(archive) },
        });
    }) as typeof fetch,
  };
  const result = await resolveTasmModule(runtime, pkg.version);
  assert.equal(result.package.version, pkg.version);
  await resolveTasmModule({
    ...runtime,
    env: { ...runtime.env, CODEX_SANDBOX_NETWORK_DISABLED: '1' },
  }, pkg.version);
  assert.deepEqual(requests, [
    'https://registry.npmjs.org/@lynx-js/tasm/0.0.52',
    'https://registry.npmjs.org/@lynx-js/tasm/-/tasm-0.0.52.tgz',
  ]);
  for (
    const version of [
      'latest',
      '^0.0.52',
      '../escape',
      'https://example.test/a.tgz',
    ]
  ) {
    await assert.rejects(resolveTasmModule(runtime, version), /exact version/);
  }
});

test('unavailable network, HTTP failures and mismatched registry metadata fail without execution', async t => {
  const f = await fixture(t);
  await assert.rejects(
    resolveTasmModule({
      ...f.runtime,
      env: { ...f.runtime.env, CODEX_SANDBOX_NETWORK_DISABLED: '1' },
    }),
    /not cached and network access is disabled/,
  );
  await assert.rejects(
    resolveTasmModule({
      ...f.runtime,
      fetchImpl: async () => new Response(null, { status: 404 }),
    }),
    /HTTP 404/,
  );
  await assert.rejects(
    resolveTasmModule({
      ...f.runtime,
      fetchImpl: async () =>
        Response.json({ name: '@wrong/tasm', version: '0.0.52' }),
    }, '0.0.52'),
    /Invalid registry metadata/,
  );
  assert.equal(f.requests.length, 0);
});

test('encode/decode use in-process codec APIs, preserve files on failure, and report identity', async t => {
  const f = await fixture(t);
  t.mock.method(console, 'error', () => {});
  let json = '';
  t.mock.method(console, 'log', (value: string) => {
    json = value;
  });
  const input = path.join(f.root, 'input.json');
  const binary = path.join(f.root, 'out.tasm');
  const output = path.join(f.root, 'out.json');
  await fs.writeFile(
    input,
    JSON.stringify({ sourceContent: { appType: 'card' } }),
  );
  const run = async (args: string[]): Promise<void> => {
    const program = new Command().option('--json', 'JSON output', false)
      .exitOverride();
    registerTasmCommand(program, f.runtime);
    await program.parseAsync(['tasm', ...args], { from: 'user' });
  };
  await run(['encode', '-i', input, '-o', binary, '--json']);
  assert.deepEqual(JSON.parse(json), {
    operation: 'encode',
    output: binary,
    package: f.pkg.name,
    version: f.pkg.version,
  });
  await run(['decode', '-i', binary, '-o', output]);
  assert.deepEqual(
    JSON.parse(await fs.readFile(output, 'utf8')),
    JSON.parse(await fs.readFile(input, 'utf8')),
  );
  await fs.writeFile(input, '{"fail":true}');
  const original = await fs.readFile(binary);
  await assert.rejects(
    run(['encode', '-i', input, '-o', binary]),
    /TASM encode failed \(@lynx-js\/tasm@0.0.55\): invalid template/,
  );
  assert.deepEqual(await fs.readFile(binary), original);
  await fs.writeFile(input, 'not json');
  await assert.rejects(run(['encode', '-i', input, '-o', binary]), SyntaxError);
  await fs.writeFile(input, '[]');
  await assert.rejects(
    run(['encode', '-i', input, '-o', binary]),
    /template JSON object/,
  );
  assert.equal(f.requests.length, 1);
});

test('root and nested help identify providers without downloads, including hosted invocation', async t => {
  const f = await fixture(t);
  const program = createProgram({
    cliPlaceholder: 'host lynx',
    env: { CODEX_SANDBOX_NETWORK_DISABLED: '1' },
  });
  const rootHelp = program.helpInformation();
  assert.doesNotMatch(program.description(), /powered by/i);
  assert.match(
    rootHelp,
    /tasm \[options\]\s+Encode\/decode templates \(powered by\s+@lynx-js\/tasm@0.0.55/,
  );
  const tasm = program.commands.find(command => command.name() === 'tasm')!;
  let help = '';
  tasm.configureOutput({
    writeOut: value => {
      help += value;
    },
  });
  tasm.outputHelp();
  assert.match(help, /Usage: host lynx tasm/);
  assert.match(help, /Powered by @lynx-js\/tasm@0.0.55/);
  let called = false;
  tasm.commands[0]!.action(() => {
    called = true;
  });
  await program.parseAsync(['tasm', 'encode', '-i', 'unused', '-o', 'unused'], {
    from: 'user',
  });
  assert.equal(called, true);
  const offlineProgram = new Command().configureOutput({ writeOut: () => {} });
  registerTasmCommand(offlineProgram, f.runtime);
  offlineProgram.commands[0]!.outputHelp();
  assert.equal(f.requests.length, 0);
});

test('decode --with-debug-info attaches DebugMetadataAsset without coupling to codec property names', async t => {
  const f = await fixture(t);
  t.mock.method(console, 'error', () => {});
  const metadataRequests: string[] = [];
  const metadataPayload = {
    artifacts: [
      {
        kind: 'main-thread',
        filename: 'main-thread.js',
        path: '.lynx/demo/main-thread.js',
        debugSources: [
          {
            kind: 'source-map',
            filename: 'main-thread.js',
            path: '.lynx/demo/main-thread.js.map',
            key: '064209e4',
            map: {
              version: 3,
              file: '.lynx/demo/main-thread.js',
              sources: ['src/App.tsx'],
              sourcesContent: ['export function App() { return <view />; }'],
              names: [],
              mappings: 'AAAA',
            },
          },
          {
            kind: 'bytecode-debug-info',
            debugInfo: {
              lepusNG_debug_info: {
                function_source: 'function App(){}',
                function_number: 1,
                end_line_num: 1,
                function_info: [],
              },
            },
          },
        ],
      },
    ],
    uiSourceMap: {
      version: 1,
      sources: ['src/App.tsx'],
      mappings: [[0, 1, 1]],
      uiMaps: [7],
    },
    buildInfo: {
      git: {
        commit: 'abc123',
        rootDir: '/workspace/app',
        remoteUrl: 'https://example.org/app.git',
        commitUrl: 'https://example.org/app/commit/abc123',
      },
      rspeedy: {
        entryFiles: ['src/App.tsx'],
        bundlePath: 'demo.template.js',
      },
    },
  };
  const runtime: TasmRuntimeOptions = {
    ...f.runtime,
    fetchImpl: (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('.tgz')) {
        return new Response(new Uint8Array(f.archive));
      }
      metadataRequests.push(url);
      if (url === 'https://cdn.example.org/assets/demo.debug-metadata.json') {
        return Response.json(metadataPayload);
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch,
  };

  // Deliberately place URLs under renamed/serialized keys to verify schema-agnostic discovery.
  const templateJson = {
    'arbitrary-config-blob': JSON.stringify({
      nested: {
        debugMetadataUrl:
          'https://cdn.example.org/assets/demo.debug-metadata.json',
      },
    }),
    'main-thread-payload': [1, 2, 3, 4],
  };
  const binary = path.join(f.root, 'demo.tasm');
  const plainOut = path.join(f.root, 'plain.json');
  const richOut = path.join(f.root, 'rich.json');
  await fs.writeFile(binary, JSON.stringify(templateJson));

  const run = async (args: string[]): Promise<void> => {
    const program = new Command().option('--json', 'JSON output', false)
      .exitOverride();
    registerTasmCommand(program, runtime);
    await program.parseAsync(['tasm', ...args], { from: 'user' });
  };

  await run(['decode', '-i', binary, '-o', plainOut]);
  assert.equal(metadataRequests.length, 0);
  assert.deepEqual(
    JSON.parse(await fs.readFile(plainOut, 'utf8')),
    templateJson,
  );

  await run(['decode', '-i', binary, '-o', richOut, '--with-debug-info']);
  assert.deepEqual(metadataRequests, [
    'https://cdn.example.org/assets/demo.debug-metadata.json',
  ]);
  const decoded = JSON.parse(await fs.readFile(richOut, 'utf8')) as Record<
    string,
    unknown
  >;
  assert.equal(
    decoded['arbitrary-config-blob'],
    templateJson['arbitrary-config-blob'],
  );
  assert.deepEqual(decoded['debug-info'], metadataPayload);
});

test('decode --with-debug-info handles empty templates, total fetch failures, and disabled network', async t => {
  const f = await fixture(t);
  t.mock.method(console, 'error', () => {});
  let stderrText = '';
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderrText += String(chunk);
    return true;
  });

  // Populate the codec cache first so subsequent offline checks isolate debug-info network gating.
  await resolveTasmModule(f.runtime);

  const emptyBinary = path.join(f.root, 'empty.tasm');
  const emptyOut = path.join(f.root, 'empty.json');
  await fs.writeFile(emptyBinary, JSON.stringify({ appType: 'card' }));
  const runWith = async (
    runtime: TasmRuntimeOptions,
    args: string[],
  ): Promise<void> => {
    const program = new Command().exitOverride();
    registerTasmCommand(program, runtime);
    await program.parseAsync(['tasm', ...args], { from: 'user' });
  };

  await runWith(f.runtime, [
    'decode',
    '-i',
    emptyBinary,
    '-o',
    emptyOut,
    '--with-debug-info',
  ]);
  assert.match(stderrText, /No debugMetadataUrl found/);
  const emptyDecoded = JSON.parse(await fs.readFile(emptyOut, 'utf8')) as {
    'debug-info': {
      artifacts: unknown[];
      uiSourceMap: { version: number; };
      buildInfo: Record<string, unknown>;
    };
  };
  assert.deepEqual(emptyDecoded['debug-info'], {
    artifacts: [],
    uiSourceMap: { version: 1, sources: [], mappings: [], uiMaps: [] },
    buildInfo: {},
  });

  const brokenBinary = path.join(f.root, 'broken.tasm');
  const brokenOut = path.join(f.root, 'broken.json');
  await fs.writeFile(
    brokenBinary,
    JSON.stringify({
      debugMetadataUrl: 'https://cdn.example.org/missing/debug-metadata.json',
    }),
  );
  await assert.rejects(
    runWith(
      {
        ...f.runtime,
        fetchImpl: async () => new Response('not found', { status: 404 }),
      },
      ['decode', '-i', brokenBinary, '-o', brokenOut, '--with-debug-info'],
    ),
    /TASM decode failed.*HTTP 404/,
  );
  await assert.rejects(fs.access(brokenOut), { code: 'ENOENT' });

  await assert.rejects(
    runWith(
      {
        ...f.runtime,
        fetchImpl: async () => Response.json([]),
      },
      ['decode', '-i', brokenBinary, '-o', brokenOut, '--with-debug-info'],
    ),
    /Invalid debug metadata payload/,
  );

  let debugFetchCalled = false;
  await assert.rejects(
    runWith(
      {
        ...f.runtime,
        env: { ...f.runtime.env, CODEX_SANDBOX_NETWORK_DISABLED: '1' },
        fetchImpl: async () => {
          debugFetchCalled = true;
          return Response.json({});
        },
      },
      ['decode', '-i', brokenBinary, '-o', brokenOut, '--with-debug-info'],
    ),
    /network access is disabled/,
  );
  assert.equal(debugFetchCalled, false);
});

test('decode --with-debug-info blocks SSRF targets, untrusted redirects, and oversized payloads', async () => {
  const blockedUrls = [
    'http://cdn.example.org/meta.json',
    'https://user:pass@cdn.example.org/meta.json',
    'https://127.0.0.1/meta.json',
    'https://169.254.169.254/latest/meta-data/',
    'https://10.0.0.1/meta.json',
    'https://172.16.0.1/meta.json',
    'https://192.168.1.1/meta.json',
    'https://100.64.0.1/meta.json',
    'https://[::1]/meta.json',
    'https://[::ffff:127.0.0.1]/meta.json',
    'https://[fc00::1]/meta.json',
    'https://[fe80::1]/meta.json',
    'https://[2002:7f00:0001::1]/meta.json',
    'https://localhost/meta.json',
    'https://api.localhost/meta.json',
    'https://metadata/meta.json',
    'https://service.internal/meta.json',
  ];
  for (const url of blockedUrls) {
    let called = false;
    await assert.rejects(
      fetchTasmDebugMetadataJson(url, async () => {
        called = true;
        return Response.json({});
      }),
      /Refusing to fetch debug metadata/,
      `expected URL to be rejected: ${url}`,
    );
    assert.equal(called, false, `fetchImpl must not be called for ${url}`);
  }

  // DNS resolution returning private IPs is blocked; public IPs are allowed.
  await assert.rejects(
    validateDebugMetadataUrl('https://rebind.example.org/meta.json', {
      lookupImpl: async () => [{ address: '10.20.30.40', family: 4 }],
    }),
    /resolving to private or local IP/,
  );
  await assert.rejects(
    validateDebugMetadataUrl('https://rebind-v6.example.org/meta.json', {
      lookupImpl: async () => [{
        address: '::ffff:169.254.169.254',
        family: 6,
      }],
    }),
    /resolving to private or local IP/,
  );
  const validUrl = await validateDebugMetadataUrl(
    'https://cdn.example.org/meta.json',
    {
      lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
    },
  );
  assert.equal(validUrl.origin, 'https://cdn.example.org');

  // Redirects are followed manually with credentials omitted and re-validated at every hop.
  const hops: Array<{ url: string; init: RequestInit | undefined; }> = [];
  const redirected = await fetchTasmDebugMetadataJson<{ ok: boolean; }>(
    'https://cdn.example.org/start.json',
    async (input, init) => {
      const url = String(input);
      hops.push({ url, init });
      if (url === 'https://cdn.example.org/start.json') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://assets.example.org/final.json' },
        });
      }
      return Response.json({ ok: true });
    },
  );
  assert.deepEqual(redirected, { ok: true });
  assert.equal(hops.length, 2);
  for (const hop of hops) {
    assert.equal(hop.init?.redirect, 'manual');
    assert.equal(hop.init?.credentials, 'omit');
  }

  // Redirect to a private host or HTTP downgrade is blocked before the second request.
  const blockedRedirectTargets = [
    'https://169.254.169.254/latest/meta-data/',
    'http://cdn.example.org/downgrade.json',
  ];
  for (const target of blockedRedirectTargets) {
    let hopCount = 0;
    await assert.rejects(
      fetchTasmDebugMetadataJson(
        'https://cdn.example.org/start.json',
        async () => {
          hopCount += 1;
          return new Response(null, {
            status: 302,
            headers: { location: target },
          });
        },
      ),
      /Refusing to fetch debug metadata/,
    );
    assert.equal(hopCount, 1);
  }

  // Redirect loop exceeding maxRedirects is rejected.
  await assert.rejects(
    fetchTasmDebugMetadataJson(
      'https://cdn.example.org/loop',
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://cdn.example.org/loop' },
        }),
      { maxRedirects: 2 },
    ),
    /Too many redirects/,
  );

  // allowedOrigins blocks untrusted initial origins and untrusted redirect targets.
  await assert.rejects(
    fetchTasmDebugMetadataJson(
      'https://untrusted.example.org/meta.json',
      async () => Response.json({}),
      { allowedOrigins: new Set(['https://trusted.example.org']) },
    ),
    /untrusted origin/,
  );
  await assert.rejects(
    fetchTasmDebugMetadataJson(
      'https://trusted.example.org/start',
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://untrusted.example.org/end' },
        }),
      { allowedOrigins: new Set(['https://trusted.example.org']) },
    ),
    /untrusted origin/,
  );

  // Oversized payloads are rejected both via Content-Length and streamed body size.
  await assert.rejects(
    fetchTasmDebugMetadataJson(
      'https://cdn.example.org/too-big-header.json',
      async () =>
        new Response('{}', {
          status: 200,
          headers: { 'content-length': '2048' },
        }),
      { maxBytes: 1024 },
    ),
    /exceeds maximum allowed size/,
  );
  await assert.rejects(
    fetchTasmDebugMetadataJson(
      'https://cdn.example.org/too-big-stream.json',
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(600));
              controller.enqueue(new Uint8Array(600));
              controller.close();
            },
          }),
          { status: 200 },
        ),
      { maxBytes: 1024 },
    ),
    /exceeds maximum allowed size/,
  );
});
