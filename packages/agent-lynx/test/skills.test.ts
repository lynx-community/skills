// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Command } from 'commander';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  readSkillDocument,
  readSkillDocuments,
  readSkillResource,
  registerSkillsCommand,
  renderAvailableSkills,
  renderSkillContent,
  renderSkillResource,
  resolveSkillRootsFromPackageRoot,
  scanSkillResources,
} from '../src/commands/skills.ts';

async function createFixture(t: TestContext): Promise<string> {
  const temporaryDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'agent-lynx-skill-'),
  );
  t.after(async () => {
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  });
  return path.join(temporaryDirectory, 'skill');
}

async function writeFile(
  skillRoot: string,
  relativePath: string,
  content: string | Uint8Array = 'fixture',
): Promise<void> {
  const file = path.join(skillRoot, relativePath);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}

async function writeSkill(
  skillRoot: string,
  options: { name?: string; description?: string; body?: string; } = {},
): Promise<void> {
  await writeFile(
    skillRoot,
    'SKILL.md',
    `---\nname: ${options.name ?? 'fixture-skill'}\ndescription: ${
      options.description ?? 'Fixture description'
    }\n---\n\n${options.body ?? '# Fixture Skill\n\nFixture body.'}\n`,
  );
}

async function runSkillsCli(
  t: TestContext,
  skillRoots: readonly string[],
  args: readonly string[],
  cliName = 'agent-lynx',
): Promise<
  { output: string[]; errors: string[]; exitCode: number | string | undefined; }
> {
  const output: string[] = [];
  const errors: string[] = [];
  const logMock = t.mock.method(
    console,
    'log',
    (value: unknown) => output.push(String(value)),
  );
  const errorMock = t.mock.method(
    console,
    'error',
    (value: unknown) => errors.push(String(value)),
  );
  const originalExitCode = process.exitCode;
  process.exitCode = undefined;
  try {
    const program = new Command().name(cliName).exitOverride();
    registerSkillsCommand(program, { skillRoots });
    await program.parseAsync(['node', cliName, ...args]);
    return { output, errors, exitCode: process.exitCode };
  } finally {
    logMock.mock.restore();
    errorMock.mock.restore();
    process.exitCode = originalExitCode;
  }
}

test('list is generated from SKILL.md metadata without XML escaping', async t => {
  const skillRoot = await createFixture(t);
  await writeSkill(skillRoot, {
    description: 'Inspect <Lynx> & act',
    body: '# Changed body',
  });

  const skill = await readSkillDocument(skillRoot);
  assert.equal(
    renderAvailableSkills([skill]),
    `<available_skills>
  <skill>
    <name>fixture-skill</name>
    <description>Inspect <Lynx> & act</description>
    <location>${path.join(skillRoot, 'SKILL.md')}</location>
  </skill>
</available_skills>`,
  );

  await writeSkill(skillRoot, {
    name: 'renamed-skill',
    description: 'Changed at the source',
  });
  assert.match(
    renderAvailableSkills([await readSkillDocument(skillRoot)]),
    /<name>renamed-skill<\/name>/,
  );
  assert.match(
    renderAvailableSkills([await readSkillDocument(skillRoot)]),
    /Changed at the source/,
  );
});

test('get strips frontmatter and lists sorted skill resources while excluding package metadata', async t => {
  const skillRoot = await createFixture(t);
  await writeSkill(skillRoot, { body: '# Fixture\n\nKeep <raw> & Markdown.' });
  await Promise.all([
    writeFile(skillRoot, 'best-practices.md'),
    writeFile(skillRoot, 'rules/detect-background-only.md'),
    writeFile(skillRoot, 'elements/scroll-view.md'),
    writeFile(skillRoot, 'scripts/run.mjs'),
    writeFile(skillRoot, 'scripts/css-defines/package.json'),
    writeFile(skillRoot, 'references/nested/guide.md'),
    writeFile(skillRoot, 'assets/icon.svg'),
    writeFile(skillRoot, 'examples/a&b.md'),
    writeFile(skillRoot, 'dist/index.mjs'),
    writeFile(skillRoot, 'evals/evals.json'),
    writeFile(skillRoot, 'agents/openai.yaml'),
    writeFile(skillRoot, 'package.json'),
    writeFile(skillRoot, 'bin.mjs'),
    writeFile(skillRoot, 'CHANGELOG.md'),
    writeFile(skillRoot, 'LICENSE'),
    writeFile(skillRoot, 'README.md'),
  ]);

  const skill = await readSkillDocument(skillRoot);
  const resources = await scanSkillResources(skillRoot);
  assert.deepEqual(resources, [
    'assets/icon.svg',
    'best-practices.md',
    'elements/scroll-view.md',
    'examples/a&b.md',
    'references/nested/guide.md',
    'rules/detect-background-only.md',
    'scripts/css-defines/package.json',
    'scripts/run.mjs',
  ]);
  assert.equal(
    renderSkillContent(skill, resources),
    `<skill_content name="fixture-skill">
# Fixture

Keep <raw> & Markdown.

Skill directory: ${skillRoot}
Relative paths in this skill are relative to the skill directory.
Read bundled resources with: agent-lynx skills get fixture-skill <path>

<skill_resources>
  <file>assets/icon.svg</file>
  <file>best-practices.md</file>
  <file>elements/scroll-view.md</file>
  <file>examples/a&b.md</file>
  <file>references/nested/guide.md</file>
  <file>rules/detect-background-only.md</file>
  <file>scripts/css-defines/package.json</file>
  <file>scripts/run.mjs</file>
</skill_resources>
</skill_content>`,
  );

  assert.equal(
    renderSkillContent(skill, []),
    `<skill_content name="fixture-skill">
# Fixture

Keep <raw> & Markdown.

Skill directory: ${skillRoot}
Relative paths in this skill are relative to the skill directory.

<skill_resources>

</skill_resources>
</skill_content>`,
  );
});

test('get reads bundled resource files via <name> <path>', async t => {
  const skillRoot = await createFixture(t);
  await writeSkill(skillRoot, {
    name: 'fixture-skill',
    description: 'Fixture description',
    body: '# Skill Body',
  });
  await Promise.all([
    writeFile(
      skillRoot,
      'references/nested/guide.md',
      '\uFEFF  # Guide\n\nKeep <raw> & Markdown.\n\n',
    ),
    writeFile(skillRoot, 'references/empty.md', ''),
    writeFile(skillRoot, 'best-practices.md', '# Best Practices\n'),
    writeFile(skillRoot, 'rules/detect-background-only.md', '# Rule\n'),
    writeFile(skillRoot, 'examples/a&b.md', '# Example A&B\n'),
    writeFile(skillRoot, 'examples/c#.md', '# C Sharp Example\n'),
    writeFile(skillRoot, 'scripts/run.mjs', 'console.log("hi");\n'),
    writeFile(
      skillRoot,
      'scripts/css-defines/package.json',
      '{"name":"css-defines"}\n',
    ),
    writeFile(skillRoot, 'assets/icon.svg', '<svg></svg>\n'),
  ]);

  const skill = await readSkillDocument(skillRoot);

  const topLevel = await readSkillResource(skill, 'best-practices.md');
  assert.equal(topLevel.path, 'best-practices.md');
  assert.equal(topLevel.content, '# Best Practices');

  const customDir = await readSkillResource(
    skill,
    'rules/detect-background-only.md',
  );
  assert.equal(customDir.path, 'rules/detect-background-only.md');
  assert.equal(customDir.content, '# Rule');

  const nestedPkg = await readSkillResource(
    skill,
    'scripts/css-defines/package.json',
  );
  assert.equal(nestedPkg.path, 'scripts/css-defines/package.json');
  assert.equal(nestedPkg.content, '{"name":"css-defines"}');

  const guide = await readSkillResource(skill, 'references/nested/guide.md');
  assert.equal(guide.path, 'references/nested/guide.md');
  assert.equal(
    guide.location,
    path.join(skillRoot, 'references/nested/guide.md'),
  );
  assert.equal(
    renderSkillResource(guide),
    `<skill_resource name="fixture-skill" path="references/nested/guide.md">
  # Guide

Keep <raw> & Markdown.

Skill directory: ${skillRoot}
Location: ${path.join(skillRoot, 'references/nested/guide.md')}
</skill_resource>`,
  );

  // Empty file renders cleanly without an extra leading blank line.
  const emptyFile = await readSkillResource(skill, 'references/empty.md');
  assert.equal(
    renderSkillResource(emptyFile),
    `<skill_resource name="fixture-skill" path="references/empty.md">
Skill directory: ${skillRoot}
Location: ${path.join(skillRoot, 'references/empty.md')}
</skill_resource>`,
  );

  // Leading ./, repeated slashes, backslashes, and Markdown #anchor fragments work.
  for (
    const variant of [
      './references/nested/guide.md',
      'references//nested/guide.md',
      'references\\nested\\guide.md',
      'references/nested/guide.md#section-1',
      'references/nested/guide.md#foo/../bar',
    ]
  ) {
    const resolved = await readSkillResource(skill, variant);
    assert.equal(resolved.path, 'references/nested/guide.md');
    assert.equal(resolved.content, guide.content);
  }

  // A literal filename containing '#' still resolves verbatim.
  const hashFile = await readSkillResource(skill, 'examples/c#.md');
  assert.equal(hashFile.path, 'examples/c#.md');
  assert.equal(hashFile.content, '# C Sharp Example');

  // CLI accepts two-argument resource paths and SKILL.md alias.
  const twoArg = await runSkillsCli(
    t,
    [skillRoot],
    ['skills', 'get', 'fixture-skill', 'references/nested/guide.md'],
  );
  assert.equal(twoArg.exitCode, undefined);
  assert.deepEqual(twoArg.errors, []);
  assert.equal(twoArg.output.at(-1), renderSkillResource(guide));

  const skillMdCli = await runSkillsCli(
    t,
    [skillRoot],
    ['skills', 'get', 'fixture-skill', 'SKILL.md#overview'],
  );
  assert.equal(skillMdCli.exitCode, undefined);
  assert.match(
    skillMdCli.output.at(-1) ?? '',
    /^<skill_content name="fixture-skill">/u,
  );
  assert.match(skillMdCli.output.at(-1) ?? '', /# Skill Body/u);

  const scriptCli = await runSkillsCli(
    t,
    [skillRoot],
    ['skills', 'get', 'fixture-skill', 'scripts/run.mjs'],
  );
  assert.equal(scriptCli.exitCode, undefined);
  assert.match(
    scriptCli.output.at(-1) ?? '',
    /^<skill_resource name="fixture-skill" path="scripts\/run\.mjs">/u,
  );
  assert.match(scriptCli.output.at(-1) ?? '', /console\.log\("hi"\);/u);

  // Inline <name>/<path> syntax is not accepted.
  const inlineRejected = await runSkillsCli(
    t,
    [skillRoot],
    ['skills', 'get', 'fixture-skill/references/nested/guide.md'],
  );
  assert.equal(inlineRejected.exitCode, 1);
  assert.deepEqual(inlineRejected.errors, [
    'Unknown skill "fixture-skill/references/nested/guide.md". Available skills: fixture-skill.',
  ]);
});

test('resource scanning and reading ignore symlinks and reject traversal, non-resource files, and binary files', async t => {
  const skillRoot = await createFixture(t);
  await writeSkill(skillRoot);
  await Promise.all([
    writeFile(skillRoot, 'references/real.md', '# Real\n'),
    writeFile(skillRoot, 'README.md', '# Readme\n'),
    writeFile(skillRoot, 'dist/index.mjs', 'export {};\n'),
    writeFile(
      skillRoot,
      'assets/logo.bin',
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0a]),
    ),
    writeFile(
      skillRoot,
      'assets/invalid-utf8.dat',
      new Uint8Array([0xff, 0xfe, 0xfd]),
    ),
  ]);

  const outsideDirectory = path.join(path.dirname(skillRoot), 'outside');
  await writeFile(outsideDirectory, 'secret.md', '# Top Secret\n');
  await fs.symlink(
    path.join(outsideDirectory, 'secret.md'),
    path.join(skillRoot, 'references', 'file-link.md'),
  );
  await fs.symlink(
    outsideDirectory,
    path.join(skillRoot, 'references', 'directory-link'),
  );
  await fs.symlink(outsideDirectory, path.join(skillRoot, 'examples'));

  assert.deepEqual(await scanSkillResources(skillRoot), [
    'assets/invalid-utf8.dat',
    'assets/logo.bin',
    'references/real.md',
  ]);

  const skill = await readSkillDocument(skillRoot);
  for (
    const rejected of [
      ['../outside/secret.md', /path traversal/u],
      ['references/../../outside/secret.md', /path traversal/u],
      ['references/../../outside/secret.md#anchor', /path traversal/u],
      ['references/..', /path traversal/u],
      ['/etc/passwd', /must be relative/u],
      ['C:\\Windows\\win.ini', /must be relative/u],
      ['', /must not be empty/u],
      ['   ', /must not be empty/u],
      ['.', /Specify a bundled resource file/u],
      ['#anchor', /Invalid skill resource path/u],
      ['references/real.md\0', /Invalid skill resource path/u],
      ['README.md', /only bundled skill resource files/u],
      ['package.json', /only bundled skill resource files/u],
      ['AGENTS.md', /only bundled skill resource files/u],
      ['dist/index.mjs', /only bundled skill resource files/u],
      ['evals/evals.json', /only bundled skill resource files/u],
      ['agents/openai.yaml', /only bundled skill resource files/u],
      ['.hidden.md', /only bundled skill resource files/u],
      ['references/.hidden.md', /only bundled skill resource files/u],
      ['references', /is a directory, not a file/u],
      ['references/', /is a directory, not a file/u],
      ['references#section', /is a directory, not a file/u],
      ['references/real.md/', /is a file, not a directory/u],
      ['references/real.md/#section', /is a file, not a directory/u],
      ['references/file-link.md', /not found/u],
      ['references/file-link.md#section', /not found/u],
      ['references/directory-link/secret.md', /not found/u],
      ['references/directory-link', /not found/u],
      ['examples', /not found/u],
      ['examples/secret.md', /not found/u],
      ['references/real.md/child.md', /not found/u],
      ['references/missing.md', /not found/u],
      ['assets/logo.bin', /binary file \(6 bytes\)/u],
      ['assets/invalid-utf8.dat', /not valid UTF-8 text \(3 bytes\)/u],
    ] as const
  ) {
    await assert.rejects(
      readSkillResource(skill, rejected[0]),
      rejected[1],
      `Expected "${rejected[0]}" to be rejected`,
    );
  }

  for (
    const cliArgs of [
      ['skills', 'get', 'fixture-skill', 'references'],
      ['skills', 'get', 'fixture-skill', 'references/'],
      ['skills', 'get', 'fixture-skill', 'SKILL.md/'],
      ['skills', 'get', 'fixture-skill', 'SKILL.md#a\0b'],
      ['skills', 'get', 'fixture-skill/references/real.md'],
      ['skills', 'get', 'fixture-skill/references/file-link.md'],
      ['skills', 'get', 'fixture-skill', '../outside/secret.md'],
      ['skills', 'get', '../outside/secret.md'],
      ['skills', 'get', '/etc/passwd'],
    ]
  ) {
    const result = await runSkillsCli(t, [skillRoot], cliArgs);
    assert.equal(
      result.exitCode,
      1,
      `Expected failure for ${cliArgs.join(' ')}`,
    );
    assert.equal(result.output.length, 0);
    assert.equal(result.errors.length, 1);
    assert.doesNotMatch(result.errors[0] ?? '', /Top Secret/u);
  }
});

test('host CLI placeholder is reflected in skills get help, hints, and error messages', async t => {
  const skillRoot = await createFixture(t);
  await writeSkill(skillRoot, { name: 'lynx-devtool', description: 'Debug' });
  await writeFile(skillRoot, 'references/snapshot.md', '# Snapshot\n');

  const program = new Command().name('bytedcli lynx').exitOverride();
  registerSkillsCommand(program, { skillRoots: [skillRoot] });
  const skillsCommand = program.commands.find(c => c.name() === 'skills');
  const getCommand = skillsCommand?.commands.find(c => c.name() === 'get');
  assert.ok(getCommand);
  let help = '';
  getCommand.configureOutput({ writeOut: value => help += value });
  getCommand.outputHelp();
  assert.match(
    help,
    /Usage: bytedcli lynx skills get \[options\] <name> \[path\]/u,
  );
  assert.match(
    help,
    /\$ bytedcli lynx skills get lynx-devtool references\/snapshot\.md/u,
  );
  assert.doesNotMatch(help, /lynx-devtool\/references/u);

  const loaded = await runSkillsCli(
    t,
    [skillRoot],
    ['skills', 'get', 'lynx-devtool'],
    'bytedcli lynx',
  );
  assert.equal(loaded.exitCode, undefined);
  assert.match(
    loaded.output[0] ?? '',
    /Read bundled resources with: bytedcli lynx skills get lynx-devtool <path>/u,
  );

  const missing = await runSkillsCli(
    t,
    [skillRoot],
    ['skills', 'get', 'lynx-devtool', 'references/missing.md'],
    'bytedcli lynx',
  );
  assert.equal(missing.exitCode, 1);
  assert.equal(
    missing.errors[0],
    'Skill resource "references/missing.md" not found in "lynx-devtool". Run "bytedcli lynx skills get lynx-devtool" to list available resources.',
  );

  const directory = await runSkillsCli(
    t,
    [skillRoot],
    ['skills', 'get', 'lynx-devtool', 'references'],
    'bytedcli lynx',
  );
  assert.equal(directory.exitCode, 1);
  assert.equal(
    directory.errors[0],
    'Skill resource "references" in "lynx-devtool" is a directory, not a file. Run "bytedcli lynx skills get lynx-devtool" to list available resources.',
  );
});

test('list and get support multiple canonical package skills', async t => {
  const devtoolSkillRoot = await createFixture(t);
  const sandboxSkillRoot = await createFixture(t);
  await writeSkill(devtoolSkillRoot, {
    name: 'lynx-devtool',
    description: 'Debug Lynx',
  });
  await writeSkill(sandboxSkillRoot, {
    name: 'lynx-sandbox',
    description: 'Lease a device',
    body: '# Sandbox',
  });
  await writeFile(
    sandboxSkillRoot,
    'references/workflow.md',
    '# Sandbox Workflow\n',
  );

  const skillRoots = [devtoolSkillRoot, sandboxSkillRoot];
  const skills = await readSkillDocuments(skillRoots);
  assert.deepEqual(skills.map(skill => skill.name), [
    'lynx-devtool',
    'lynx-sandbox',
  ]);
  const renderedList = renderAvailableSkills(skills);
  assert.ok(
    renderedList.indexOf('<name>lynx-devtool</name>')
      < renderedList.indexOf('<name>lynx-sandbox</name>'),
  );

  const devtoolResult = await runSkillsCli(t, skillRoots, [
    'skills',
    'get',
    'lynx-devtool',
  ]);
  assert.equal(devtoolResult.exitCode, undefined);
  assert.match(
    devtoolResult.output.at(-1) ?? '',
    /^<skill_content name="lynx-devtool">/,
  );

  const sandboxResult = await runSkillsCli(t, skillRoots, [
    'skills',
    'get',
    'lynx-sandbox',
  ]);
  assert.equal(sandboxResult.exitCode, undefined);
  assert.match(
    sandboxResult.output.at(-1) ?? '',
    /^<skill_content name="lynx-sandbox">/,
  );
  assert.match(
    sandboxResult.output.at(-1) ?? '',
    /<file>references\/workflow\.md<\/file>/,
  );

  const sandboxRef = await runSkillsCli(t, skillRoots, [
    'skills',
    'get',
    'lynx-sandbox',
    'references/workflow.md',
  ]);
  assert.equal(sandboxRef.exitCode, undefined);
  assert.match(
    sandboxRef.output.at(-1) ?? '',
    /^<skill_resource name="lynx-sandbox" path="references\/workflow\.md">/u,
  );
  assert.match(sandboxRef.output.at(-1) ?? '', /# Sandbox Workflow/u);

  const unknownResult = await runSkillsCli(t, skillRoots, [
    'skills',
    'get',
    'other-skill',
  ]);
  assert.equal(unknownResult.exitCode, 1);
  assert.deepEqual(unknownResult.errors, [
    'Unknown skill "other-skill". Available skills: lynx-devtool, lynx-sandbox.',
  ]);

  const unknownWithSubpath = await runSkillsCli(t, skillRoots, [
    'skills',
    'get',
    'other-skill',
    'references/workflow.md',
  ]);
  assert.equal(unknownWithSubpath.exitCode, 1);
  assert.deepEqual(unknownWithSubpath.errors, [
    'Unknown skill "other-skill". Available skills: lynx-devtool, lynx-sandbox.',
  ]);
});

test('default discovery resolves bundled skills under skills/', async t => {
  const packageRoot = await createFixture(t);
  await writeSkill(path.join(packageRoot, 'skills/beta'), {
    name: 'beta',
    description: 'Beta skill',
  });
  await writeSkill(path.join(packageRoot, 'skills/alpha'), {
    name: 'alpha',
    description: 'Alpha skill',
  });
  await writeFile(packageRoot, 'skills/README.md', '# Ignored file\n');

  assert.deepEqual(resolveSkillRootsFromPackageRoot(packageRoot), [
    path.join(packageRoot, 'skills/alpha'),
    path.join(packageRoot, 'skills/beta'),
  ]);
  const documents = await readSkillDocuments(
    resolveSkillRootsFromPackageRoot(packageRoot),
  );
  assert.deepEqual(
    documents.map(skill => skill.name),
    ['alpha', 'beta'],
  );
});

test('duplicate canonical skill names fail with both source locations', async t => {
  const firstSkillRoot = await createFixture(t);
  const secondSkillRoot = await createFixture(t);
  await writeSkill(firstSkillRoot, { name: 'duplicate' });
  await writeSkill(secondSkillRoot, { name: 'duplicate' });

  await assert.rejects(
    readSkillDocuments([firstSkillRoot, secondSkillRoot]),
    new RegExp(
      `Duplicate skill name "duplicate" in ${
        path.join(firstSkillRoot, 'SKILL.md')
      } and ${path.join(secondSkillRoot, 'SKILL.md')}\\.`,
    ),
  );
});

test('invalid SKILL.md frontmatter fails with an actionable error', async t => {
  const skillRoot = await createFixture(t);
  await writeFile(skillRoot, 'SKILL.md', '# Missing frontmatter\n');
  await assert.rejects(
    readSkillDocument(skillRoot),
    /must start with YAML frontmatter/,
  );

  await writeFile(
    skillRoot,
    'SKILL.md',
    '---\nname: incomplete\n---\n\n# Missing description\n',
  );
  await assert.rejects(
    readSkillDocument(skillRoot),
    /must define a non-empty description/,
  );
});

test('default public Agent skill discovery resolves the shipped public skills', async t => {
  const packageRoot = fileURLToPath(new URL('..', import.meta.url));
  try {
    await fs.access(path.join(packageRoot, 'skills'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      t.skip('bundled skills are not present; run pnpm build first');
      return;
    }
    throw error;
  }

  const expectedSkills = [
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
  ];
  const skills = await readSkillDocuments(
    resolveSkillRootsFromPackageRoot(packageRoot),
  );
  assert.deepEqual(
    skills.map(skill => skill.name),
    expectedSkills,
  );
  for (const skill of skills) {
    assert.equal(skill.directory, path.join(packageRoot, 'skills', skill.name));
    assert.ok(
      skill.description.length > 0,
      `${skill.name} must have a usable description`,
    );
    assert.ok(
      skill.body.length > 0,
      `${skill.name} must have readable content`,
    );
    const resources = await scanSkillResources(skill.directory);
    assert.match(
      renderSkillContent(skill, resources),
      /<skill_content name="/u,
    );
    if (resources.length > 0) {
      const sample = await readSkillResource(skill, resources[0]!);
      assert.equal(sample.path, resources[0]);
      assert.match(renderSkillResource(sample), /<skill_resource name="/u);
    }
  }
});
