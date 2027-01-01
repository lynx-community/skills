// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { buildPlugin, copyPackageFiles, exportPlugin } from '../src/lib.ts';

const tempDirs = [];

async function makePackage(files, name = 'test-package') {
  const dir = await mkdtemp(join(tmpdir(), 'build-plugin-copy-'));
  tempDirs.push(dir);

  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify(
      {
        name,
        version: '1.0.0',
        files,
      },
      null,
      2,
    ),
  );
  await writeFile(join(dir, 'SKILL.md'), '# Test Skill\n');

  const target = join(dir, 'out');
  await mkdir(target);
  return { source: dir, target };
}

after(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

test('copies package.json when package files explicitly include it', async () => {
  const { source, target } = await makePackage(['package.json', 'SKILL.md']);

  await copyPackageFiles(source, target, true);

  assert.equal(existsSync(join(target, 'SKILL.md')), true);
  assert.equal(existsSync(join(target, 'package.json')), true);
});

test('skips package.json when package files do not explicitly include it', async () => {
  const { source, target } = await makePackage(['SKILL.md']);

  await copyPackageFiles(source, target, true);

  assert.equal(existsSync(join(target, 'SKILL.md')), true);
  assert.equal(existsSync(join(target, 'package.json')), false);
});

test('excludes root README.md and CHANGELOG.md when exporting payloads', async () => {
  const { source, target } = await makePackage(['SKILL.md', 'CHANGELOG.md']);
  await writeFile(join(source, 'README.md'), '# Readme\n');
  await writeFile(join(source, 'CHANGELOG.md'), '# Changelog\n');

  await copyPackageFiles(source, target, true);

  assert.equal(existsSync(join(target, 'SKILL.md')), true);
  assert.equal(existsSync(join(target, 'README.md')), false);
  assert.equal(existsSync(join(target, 'CHANGELOG.md')), false);
});

test('excludes evals and stale files when exporting a skill package', async () => {
  const { source, target } = await makePackage(
    ['SKILL.md', 'CHANGELOG.md', 'evals', 'references'],
    '@lynx-js/skill-example',
  );
  await mkdir(join(source, 'evals'), { recursive: true });
  await mkdir(join(source, 'references'), { recursive: true });
  await mkdir(join(target, 'evals'), { recursive: true });
  await writeFile(join(source, 'CHANGELOG.md'), '# Changelog\n');
  await writeFile(join(source, 'evals', 'evals.json'), '{}\n');
  await writeFile(join(source, 'references', 'guide.md'), '# Guide\n');
  await writeFile(join(target, 'evals', 'stale.json'), '{}\n');

  await exportPlugin(source, target);

  assert.equal(existsSync(join(target, 'SKILL.md')), true);
  assert.equal(existsSync(join(target, 'references', 'guide.md')), true);
  assert.equal(existsSync(join(target, 'CHANGELOG.md')), false);
  assert.equal(existsSync(join(target, 'evals')), false);
});

test('generates Antigravity manifest and mcp_config.json when opted in', async () => {
  const { source } = await makePackage(
    ['.antigravity-plugin', '.claude-plugin', 'mcp_config.json'],
    '@lynx-js/ai-plugin-reactlynx',
  );
  await writeFile(
    join(source, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        'lynx-docs': {
          transport: 'stdio',
          command: 'npx',
          args: ['-y', '${CLAUDE_PLUGIN_ROOT}/mcp.mjs'],
        },
      },
    }),
  );

  await buildPlugin(source);

  const manifest = JSON.parse(
    await readFile(join(source, '.antigravity-plugin', 'plugin.json'), 'utf8'),
  );
  assert.equal(manifest.name, 'reactlynx');
  assert.equal(manifest.version, '1.0.0');
  assert.deepEqual(
    JSON.parse(await readFile(join(source, 'mcp_config.json'), 'utf8')),
    {
      mcpServers: {
        'lynx-docs': {
          command: 'npx',
          args: ['-y', '${PLUGIN_ROOT}/mcp.mjs'],
        },
      },
    },
  );
});
