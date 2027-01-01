// Copyright 2025 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

async function readJavaScriptFiles(directory: string): Promise<string[]> {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const contents = await Promise.all(
    entries.map(async (entry) => {
      const file = `${directory}/${entry.name}`;
      if (entry.isDirectory()) {
        return readJavaScriptFiles(file);
      }
      return entry.name.endsWith('.mjs')
        ? [await fs.readFile(file, 'utf8')]
        : [];
    }),
  );
  return contents.flat();
}

async function exists(url: URL): Promise<boolean> {
  try {
    await fs.access(url);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

test('the built package starts its bin and exposes the typed connector API', async (t) => {
  const builtBin = new URL('../dist/index.mjs', import.meta.url);
  if (!(await exists(builtBin))) {
    t.skip('build artifacts are not present; run pnpm build first');
    return;
  }

  await fs.access(new URL('../dist/connector.mjs', import.meta.url));
  await fs.access(new URL('../dist/connector.d.ts', import.meta.url));
  await fs.access(new URL('../dist/cli.d.ts', import.meta.url));
  await fs.access(new URL('../dist/devtool.mjs', import.meta.url));
  await fs.access(new URL('../dist/commands/snapshot.mjs', import.meta.url));
  await fs.access(new URL('../dist/commands/skills.mjs', import.meta.url));
  await fs.access(new URL('../dist/commands/trace.mjs', import.meta.url));
  await fs.access(new URL('../dist/commands/trace-query.mjs', import.meta.url));
  assert.equal(
    await exists(new URL('../dist/daemon-entry.mjs', import.meta.url)),
    false,
  );

  // The published command surface is an allow-list: anything not registered by
  // devtool.ts must not appear as a top-level command module in dist.
  const commandEntries = await fs.readdir(
    new URL('../dist/commands', import.meta.url),
  );
  const commandModules = commandEntries
    .filter((name) => name.endsWith('.mjs'))
    .map((name) => name.replace(/\.mjs$/u, ''))
    .sort();
  assert.deepEqual(commandModules, [
    'app',
    'cdp',
    'daemon',
    'docs',
    'evaluate',
    'examples',
    'fill',
    'get',
    'get-console',
    'get-source-info',
    'get-sources',
    'global-switch',
    'hsr',
    'index',
    'inspect',
    'list-clients',
    'list-sessions',
    'open',
    'recorder-analysis',
    'recorder-end',
    'recorder-start',
    'resource',
    'result',
    'screenshot',
    'scroll',
    'simulator',
    'skills',
    'snapshot',
    'take-content-screenshot',
    'take-heap-snapshot',
    'take-screenshot',
    'tap',
    'tasm',
    'trace',
    'trace-query',
    'utils',
    'view',
    'wait',
    'wait-for-client',
  ]);

  const cli = await import(new URL('../dist/cli.mjs', import.meta.url).href);
  assert.ok(import.meta.resolve('agent-lynx/_internal/cli'));
  assert.throws(
    () => import.meta.resolve('agent-lynx/cli'),
    { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' },
  );
  for (
    const name of [
      'HEADLESS_CLIENT_ID',
      'isHeadlessClientId',
      'headlessClientNotice',
      'headlessSessionNotice',
    ]
  ) {
    assert.equal(name in cli, false, `${name} is internal-only`);
  }
  const sharedProgram = cli.createProgram({ env: {} });
  assert.ok(
    sharedProgram.commands.some((command: { name(): string; }) =>
      command.name() === 'skills'
    ),
  );
  assert.doesNotMatch(
    sharedProgram.helpInformation(),
    /headless|EMBEDDED_LYNX/iu,
  );

  const connector = await import('agent-lynx/connector');
  assert.equal(typeof connector.Connector, 'function');
  assert.equal(typeof connector.DaemonTransport, 'function');
  assert.equal(typeof connector.createDefaultConnector, 'function');
  assert.equal(typeof connector.createDefaultTransports, 'function');
  assert.equal(typeof connector.evaluateExpression, 'function');
  assert.equal(typeof connector.wrapExpression, 'function');

  const defaultTransports = connector.createDefaultTransports();
  assert.equal(defaultTransports.length, 1);
  assert.ok(defaultTransports[0] instanceof connector.DaemonTransport);

  const buildFiles = await readJavaScriptFiles(
    fileURLToPath(new URL('../dist', import.meta.url)),
  );
  const connectorReferences = [
    ...buildFiles
      .join('\n')
      .matchAll(/["'](@lynx-js\/devtool-connector(?:\/[^"']*)?)["']/gu),
  ].map((match) => match[1]);
  assert.deepEqual([...new Set(connectorReferences)].sort(), [
    '@lynx-js/devtool-connector',
    '@lynx-js/devtool-connector/_internal/command',
    '@lynx-js/devtool-connector/daemon',
    '@lynx-js/devtool-connector/streams',
    '@lynx-js/devtool-connector/transport',
  ]);
  assert.match(buildFiles.join('\n'), /["']@lynx-js\/trace-processor["']/u);

  const help = await execFileAsync(process.execPath, [
    fileURLToPath(builtBin),
    '--help',
  ]);
  assert.match(
    help.stdout,
    /trace\s+Record, download, and inspect Lynx\s+performance traces/,
  );
  assert.match(
    help.stdout,
    /tasm \[options\]\s+Encode\/decode templates \(powered by\s+@lynx-js\/tasm@/,
  );
  assert.match(
    help.stdout,
    /docs\s+Browse and read official Lynx\s+documentation/,
  );
  assert.match(
    help.stdout,
    /examples\|example\s+Browse, read, preview, and initialize\s+official Lynx example packages/,
  );
  const tasmHelp = await execFileAsync(process.execPath, [
    fileURLToPath(builtBin),
    'tasm',
    '--help',
  ]);
  assert.match(tasmHelp.stdout, /Powered by @lynx-js\/tasm@/);

  const traceHelp = await execFileAsync(process.execPath, [
    fileURLToPath(builtBin),
    'trace',
    '--help',
  ]);
  assert.match(traceHelp.stdout, /start \[options\]/);
  assert.match(traceHelp.stdout, /end \[options\]/);
  assert.match(traceHelp.stdout, /read-data \[options\]/);
  assert.match(traceHelp.stdout, /query \[options\] <trace>/);
  assert.match(traceHelp.stdout, /event-summary \[options\] <trace>/);

  const localOnlyEnvironment = {
    ...process.env,
    CODEX_SANDBOX_NETWORK_DISABLED: '1',
  };
  const list = await execFileAsync(
    process.execPath,
    [fileURLToPath(builtBin), 'skills', 'list'],
    {
      env: localOnlyEnvironment,
    },
  );
  assert.match(list.stdout, /<available_skills>/);
  const expectedPublicSkills = [
    'lynx-api-docs',
    'lynx-check-css-support',
    'lynx-debug-info-remapping',
    'lynx-devtool',
    'lynx-recorder',
    'lynx-recorder-fixture',
    'lynx-simulator',
    'lynx-tasm-codec',
    'lynx-trace-analysis',
    'lynx-trace-record',
    'lynx-typescript',
    'lynx-ui',
    'reactlynx-best-practices',
    'rspeedy-bundle-size',
    'vanilla-lynx',
  ] as const;
  assert.deepEqual(
    [...list.stdout.matchAll(/<name>([^<]+)<\/name>/gu)].map(match => match[1]),
    [...expectedPublicSkills],
  );
  assert.match(list.stdout, /\/SKILL\.md<\/location>/);

  for (
    const skill of expectedPublicSkills.filter(name => name !== 'lynx-devtool')
  ) {
    const result = await execFileAsync(
      process.execPath,
      [fileURLToPath(builtBin), 'skills', 'get', skill],
      { env: localOnlyEnvironment },
    );
    assert.ok(result.stdout.startsWith(`<skill_content name="${skill}">`));
    assert.match(result.stdout, /Skill directory:/u);
    assert.doesNotMatch(result.stdout, /<file>(?:dist|evals|agents)\//u);
    assert.doesNotMatch(
      result.stdout,
      /<file>(?:package\.json|CHANGELOG\.md|LICENSE|README\.md|bin\.mjs)<\/file>/u,
    );
    if (skill === 'lynx-api-docs') {
      assert.match(result.stdout, /<file>best-practices\.md<\/file>/u);
      assert.match(result.stdout, /<file>elements\/scroll-view\.md<\/file>/u);
      assert.match(
        result.stdout,
        /<file>lynx-vs-web\/css-differences\.md<\/file>/u,
      );
      assert.match(result.stdout, /<file>quick-reference\.md<\/file>/u);
    }
    if (skill === 'lynx-check-css-support') {
      assert.match(
        result.stdout,
        /<file>scripts\/query-css-compat\.mjs<\/file>/u,
      );
      assert.match(
        result.stdout,
        /<file>scripts\/css-defines\/package\.json<\/file>/u,
      );
    }
    if (skill === 'reactlynx-best-practices') {
      assert.match(result.stdout, /<file>rules\//u);
      assert.match(result.stdout, /<file>scripts\/index\.mjs<\/file>/u);
    }
    if (skill === 'lynx-recorder-fixture') {
      assert.match(result.stdout, /<file>scripts\/fixture_tool\.mjs<\/file>/u);
      assert.doesNotMatch(result.stdout, /fixture_tool\.py/u);
      assert.match(result.stdout, /<file>references\/replay\.md<\/file>/u);
    }
    if (skill === 'lynx-tasm-codec') {
      assert.match(result.stdout, /agent-lynx tasm encode/);
      assert.match(result.stdout, /agent-lynx tasm decode/);
      assert.match(result.stdout, /@lynx-js\/tasm/);
    }
  }

  const get = await execFileAsync(
    process.execPath,
    [fileURLToPath(builtBin), 'skills', 'get', 'lynx-devtool'],
    {
      env: localOnlyEnvironment,
    },
  );
  assert.match(get.stdout, /^<skill_content name="lynx-devtool">/);
  assert.match(get.stdout, /<file>examples\//);
  assert.match(get.stdout, /<file>references\//);
  assert.doesNotMatch(get.stdout, /<file>dist\//);

  const getReference = await execFileAsync(
    process.execPath,
    [
      fileURLToPath(builtBin),
      'skills',
      'get',
      'lynx-devtool',
      'references/snapshot.md',
    ],
    { env: localOnlyEnvironment },
  );
  assert.match(
    getReference.stdout,
    /^<skill_resource name="lynx-devtool" path="references\/snapshot\.md">/u,
  );
  assert.match(getReference.stdout, /# Snapshot and Ref Actions/u);
  assert.match(getReference.stdout, /<\/skill_resource>\s*$/u);

  const packDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'agent-lynx-public-pack-'),
  );
  t.after(() => fs.rm(packDirectory, { recursive: true, force: true }));
  const archive = path.join(packDirectory, 'agent-lynx.tgz');
  await execFileAsync(
    'pnpm',
    ['pack', '--config.ignore-scripts=true', '--out', archive],
    {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: localOnlyEnvironment,
    },
  );
  const { stdout: packedManifestText } = await execFileAsync('tar', [
    '-xOf',
    archive,
    'package/package.json',
  ]);
  const packedManifest = JSON.parse(packedManifestText) as {
    dependencies?: Record<string, string>;
    exports?: Record<string, unknown>;
  };
  assert.deepEqual(
    Object.keys(packedManifest.dependencies ?? {}).sort(),
    ['@lynx-js/devtool-connector', '@lynx-js/trace-processor'],
  );
  assert.ok(packedManifest.exports?.['./_internal/cli']);
  assert.equal(packedManifest.exports?.['./cli'], undefined);
  const { stdout: archiveEntriesText } = await execFileAsync('tar', [
    '-tzf',
    archive,
  ]);
  const archiveEntries = new Set(
    archiveEntriesText.trim().split('\n').map(entry => entry.trim()),
  );
  for (const skill of expectedPublicSkills) {
    assert.ok(
      archiveEntries.has(`package/skills/${skill}/SKILL.md`),
      `packed archive must ship skills/${skill}/SKILL.md`,
    );
    assert.ok(
      !archiveEntries.has(`package/skills/${skill}/package.json`),
      `packed archive must not ship skills/${skill}/package.json`,
    );
  }
});

test('the built bin runs offline trace analysis without a device', async (t) => {
  const builtBin = new URL('../dist/index.mjs', import.meta.url);
  if (!(await exists(builtBin))) {
    t.skip('build artifacts are not present; run pnpm build first');
    return;
  }

  const workDirectory = await fs.mkdtemp(
    path.join(await fs.realpath('/tmp'), 'agent-lynx-trace-'),
  );
  t.after(() => fs.rm(workDirectory, { recursive: true, force: true }));
  const localOnlyEnvironment = {
    ...process.env,
    CODEX_SANDBOX_NETWORK_DISABLED: '1',
  };

  const traceFixture = path.join(workDirectory, 'trace-fixture.json');
  await fs.writeFile(
    traceFixture,
    JSON.stringify({
      traceEvents: [
        {
          name: 'LynxLoadTemplate',
          cat: 'lynx',
          ph: 'X',
          ts: 1_000,
          dur: 200,
          pid: 1,
          tid: 1,
        },
        {
          name: 'LynxDomReady',
          cat: 'lynx',
          ph: 'X',
          ts: 1_300,
          dur: 50,
          pid: 1,
          tid: 1,
        },
        {
          name: 'LynxLoadTemplate',
          cat: 'lynx',
          ph: 'X',
          ts: 1_500,
          dur: 100,
          pid: 1,
          tid: 1,
        },
      ],
    }),
  );

  const eventSummaryPath = path.join(workDirectory, 'event-summary.json');
  await execFileAsync(
    process.execPath,
    [
      fileURLToPath(builtBin),
      'trace',
      'event-summary',
      traceFixture,
      '--json',
      '--output',
      eventSummaryPath,
    ],
    { cwd: workDirectory, env: localOnlyEnvironment },
  );
  const eventSummary = JSON.parse(
    await fs.readFile(eventSummaryPath, 'utf8'),
  ) as {
    success?: boolean;
    events?: Array<{ name?: string; count?: number; }>;
  };
  assert.equal(eventSummary.success, true);
  assert.deepEqual(eventSummary.events, [
    { name: 'LynxLoadTemplate', count: 2 },
    { name: 'LynxDomReady', count: 1 },
  ]);

  const sqlFile = path.join(workDirectory, 'required-events.sql');
  await fs.writeFile(
    sqlFile,
    'SELECT name, COUNT(*) AS count FROM slice GROUP BY name ORDER BY name ASC',
  );
  const queryPath = path.join(workDirectory, 'query-result.json');
  await execFileAsync(
    process.execPath,
    [
      fileURLToPath(builtBin),
      'trace',
      'query',
      traceFixture,
      '--sql-file',
      sqlFile,
      '--output',
      queryPath,
    ],
    { cwd: workDirectory, env: localOnlyEnvironment },
  );
  const query = JSON.parse(await fs.readFile(queryPath, 'utf8')) as {
    success?: boolean;
    rows?: Array<Record<string, unknown>>;
  };
  assert.equal(query.success, true);
  assert.deepEqual(query.rows, [
    { name: 'LynxDomReady', count: '1' },
    { name: 'LynxLoadTemplate', count: '2' },
  ]);
});
