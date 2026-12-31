// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Command } from 'commander';
import {
  constants as fsConstants,
  existsSync,
  readdirSync,
  type Stats,
} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import {
  DEFAULT_CLI_PLACEHOLDER,
  replaceCliPlaceholder,
} from '../cli-invocation.ts';

const IGNORED_ROOT_DIRECTORIES = new Set([
  'agents',
  'dist',
  'evals',
  'node_modules',
  'src',
  'test',
  'tests',
]);

const IGNORED_ROOT_FILES = new Set([
  'agents.md',
  'bin.mjs',
  'package.json',
  'skill.md',
  'tsconfig.json',
]);

const SKILLS_GET_AFTER_HELP = [
  '',
  'Examples:',
  '  $ agent-lynx skills get lynx-devtool',
  '  $ agent-lynx skills get lynx-devtool references/snapshot.md',
  '',
].join('\n');

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

export interface SkillDocument {
  name: string;
  description: string;
  body: string;
  directory: string;
  location: string;
}

export interface SkillResource {
  skill: SkillDocument;
  path: string;
  location: string;
  content: string;
}

interface SkillFrontmatter {
  name?: unknown;
  description?: unknown;
}

interface NormalizedSubpath {
  segments: string[];
  normalized: string;
  trailingSlash: boolean;
}

export interface RegisterSkillsCommandOptions {
  skillRoot?: string;
  skillRoots?: readonly string[];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error
    ? (error as NodeJS.ErrnoException).code
    : undefined;
}

function isMissingPath(error: unknown): boolean {
  return errorCode(error) === 'ENOENT';
}

function isUnresolvableResourceError(error: unknown): boolean {
  const code = errorCode(error);
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP';
}

function isIgnoredRootEntry(name: string, isDirectory: boolean): boolean {
  if (name.startsWith('.')) return true;
  const lower = name.toLowerCase();
  if (isDirectory) {
    return IGNORED_ROOT_DIRECTORIES.has(lower);
  }
  if (IGNORED_ROOT_FILES.has(lower)) return true;
  return (
    lower.startsWith('readme')
    || lower.startsWith('changelog')
    || lower.startsWith('license')
    || lower.startsWith('notice')
    || /\.config\.[cm]?[jt]s$/u.test(lower)
  );
}

function isAllowedResourceSubpath(segments: readonly string[]): boolean {
  if (segments.length === 0) return false;
  if (segments.some(segment => segment.startsWith('.'))) return false;
  const rootSegment = segments[0]!;
  if (isIgnoredRootEntry(rootSegment, true)) return false;
  if (segments.length === 1 && isIgnoredRootEntry(rootSegment, false)) {
    return false;
  }
  return true;
}

function parseFrontmatter(
  source: string,
  location: string,
): { data: SkillFrontmatter; body: string; } {
  const normalizedSource = source.startsWith('\uFEFF')
    ? source.slice(1)
    : source;
  const match = /^---[\t ]*\r?\n([\s\S]*?)\r?\n---[\t ]*(?:\r?\n|$)/u.exec(
    normalizedSource,
  );
  if (!match) {
    throw new Error(
      `${location} must start with YAML frontmatter enclosed by --- lines.`,
    );
  }

  const frontmatter = parse(match[1] ?? '') as unknown;
  if (
    frontmatter === null || typeof frontmatter !== 'object'
    || Array.isArray(frontmatter)
  ) {
    throw new Error(`${location} frontmatter must be a YAML mapping.`);
  }

  return {
    data: frontmatter as SkillFrontmatter,
    body: normalizedSource.slice(match[0].length).trim(),
  };
}

function requireMetadataString(
  value: unknown,
  field: 'name' | 'description',
  location: string,
): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(
      `${location} frontmatter must define a non-empty ${field}.`,
    );
  }
  return value.trim();
}

export function resolveSkillRoot(moduleUrl?: string): string {
  if (moduleUrl !== undefined) {
    return path.resolve(path.dirname(fileURLToPath(moduleUrl)), '../..');
  }
  // The shared CLI entry is bundled into dist/cli.mjs, unlike the bin's
  // preserved commands/skills.mjs. Self-resolution works in either layout.
  return path.dirname(
    fileURLToPath(import.meta.resolve('agent-lynx/package.json')),
  );
}

export function resolveSkillRootsFromPackageRoot(
  packageRoot: string,
): string[] {
  const skillsDirectory = path.join(path.resolve(packageRoot), 'skills');
  if (!existsSync(skillsDirectory)) return [];

  return readdirSync(skillsDirectory, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => path.join(skillsDirectory, entry.name))
    .sort();
}

export function resolveBuiltInSkillRoots(
  moduleUrl?: string,
): string[] {
  return resolveSkillRootsFromPackageRoot(resolveSkillRoot(moduleUrl));
}

export async function readSkillDocument(
  skillRoot: string,
): Promise<SkillDocument> {
  const directory = path.resolve(skillRoot);
  const location = path.join(directory, 'SKILL.md');
  const source = await fs.readFile(location, 'utf8');
  const { data, body } = parseFrontmatter(source, location);

  return {
    name: requireMetadataString(data.name, 'name', location),
    description: requireMetadataString(
      data.description,
      'description',
      location,
    ),
    body,
    directory,
    location,
  };
}

export async function readSkillDocuments(
  skillRoots: readonly string[],
): Promise<SkillDocument[]> {
  const skills = await Promise.all(skillRoots.map(readSkillDocument));
  const locationsByName = new Map<string, string>();

  for (const skill of skills) {
    const existingLocation = locationsByName.get(skill.name);
    if (existingLocation) {
      throw new Error(
        `Duplicate skill name "${skill.name}" in ${existingLocation} and ${skill.location}.`,
      );
    }
    locationsByName.set(skill.name, skill.location);
  }

  return skills;
}

async function collectResourceFiles(
  skillRoot: string,
  directory: string,
  resources: Set<string>,
  isRoot = false,
): Promise<void> {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue;

    const isDirectory = entry.isDirectory();
    if (isRoot && isIgnoredRootEntry(entry.name, isDirectory)) continue;

    const entryPath = path.join(directory, entry.name);
    if (isDirectory) {
      await collectResourceFiles(skillRoot, entryPath, resources);
    } else if (entry.isFile()) {
      resources.add(
        path.relative(skillRoot, entryPath).split(path.sep).join('/'),
      );
    }
  }
}

export async function scanSkillResources(skillRoot: string): Promise<string[]> {
  const directory = path.resolve(skillRoot);
  const resources = new Set<string>();

  try {
    const stat = await fs.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return [];
    await collectResourceFiles(directory, directory, resources, true);
  } catch (error) {
    if (!isMissingPath(error)) throw error;
  }

  return [...resources].sort();
}

function normalizeSubpath(
  rawPath: string,
  displayPath: string,
): NormalizedSubpath {
  if (rawPath.trim().length === 0) {
    throw new Error(
      'Skill resource path must not be empty. Omit the path to read SKILL.md, or specify a bundled resource file.',
    );
  }
  if (rawPath.includes('\0')) {
    throw new Error(`Invalid skill resource path "${displayPath}".`);
  }

  const slashNormalized = rawPath.replaceAll('\\', '/');
  if (
    slashNormalized.startsWith('/')
    || /^[A-Za-z]:/u.test(slashNormalized)
  ) {
    throw new Error(
      `Invalid skill resource path "${displayPath}": path must be relative to the skill directory.`,
    );
  }

  const trailingSlash = slashNormalized.endsWith('/');
  const segments: string[] = [];
  for (const segment of slashNormalized.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      throw new Error(
        `Invalid skill resource path "${displayPath}": path traversal ("..") is not allowed.`,
      );
    }
    segments.push(segment);
  }

  if (segments.length === 0) {
    throw new Error(
      `Invalid skill resource path "${displayPath}". Specify a bundled resource file.`,
    );
  }

  return {
    segments,
    normalized: segments.join('/'),
    trailingSlash,
  };
}

function matchSkillEntrypoint(rawPath: string, skillName: string): boolean {
  if (rawPath.includes('\0')) return false;
  const hashIndex = rawPath.indexOf('#');
  const candidate = hashIndex > 0 ? rawPath.slice(0, hashIndex) : rawPath;
  if (candidate.trim().length === 0) {
    return false;
  }
  const slashNormalized = candidate.replaceAll('\\', '/');
  if (
    slashNormalized.startsWith('/')
    || /^[A-Za-z]:/u.test(slashNormalized)
  ) {
    return false;
  }
  const segments: string[] = [];
  for (const segment of slashNormalized.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') return false;
    segments.push(segment);
  }
  if (segments.length === 1 && segments[0] === 'SKILL.md') {
    if (slashNormalized.endsWith('/')) {
      throw new Error(
        `Skill resource "SKILL.md" in "${skillName}" is a file, not a directory.`,
      );
    }
    return true;
  }
  return false;
}

function disallowedResourceError(
  skillName: string,
  resourcePath: string,
): Error {
  return new Error(
    `Invalid skill resource path "${resourcePath}": only bundled skill resource files may be read. Run "${DEFAULT_CLI_PLACEHOLDER} skills get ${skillName}" to list available resources.`,
  );
}

function missingResourceError(
  skillName: string,
  resourcePath: string,
): Error {
  return new Error(
    `Skill resource "${resourcePath}" not found in "${skillName}". Run "${DEFAULT_CLI_PLACEHOLDER} skills get ${skillName}" to list available resources.`,
  );
}

async function readTextResourceFile(
  location: string,
  skillName: string,
  resourcePath: string,
): Promise<string> {
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  const handle = await fs.open(location, flags);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      throw new Error(
        `Skill resource "${resourcePath}" in "${skillName}" is not a regular file.`,
      );
    }
    const buffer = await handle.readFile();
    if (buffer.includes(0)) {
      throw new Error(
        `Skill resource "${resourcePath}" in "${skillName}" is a binary file (${buffer.byteLength} bytes) and cannot be rendered as text. Read it directly from ${location}.`,
      );
    }
    let decoded: string;
    try {
      decoded = utf8Decoder.decode(buffer);
    } catch {
      throw new Error(
        `Skill resource "${resourcePath}" in "${skillName}" is not valid UTF-8 text (${buffer.byteLength} bytes). Read it directly from ${location}.`,
      );
    }
    const withoutBom = decoded.startsWith('\uFEFF')
      ? decoded.slice(1)
      : decoded;
    return withoutBom.replace(/(?:\r?\n)+$/u, '');
  } finally {
    await handle.close();
  }
}

async function tryReadNormalizedResource(
  skill: SkillDocument,
  subpath: NormalizedSubpath,
): Promise<SkillResource | undefined> {
  const skillDirectory = path.resolve(skill.directory);
  let currentPath = skillDirectory;
  let finalStat: Stats | undefined;

  for (let index = 0; index < subpath.segments.length; index += 1) {
    currentPath = path.join(currentPath, subpath.segments[index]!);
    let stat: Stats;
    try {
      stat = await fs.lstat(currentPath);
    } catch (error) {
      if (isUnresolvableResourceError(error)) return undefined;
      throw error;
    }
    if (stat.isSymbolicLink()) return undefined;
    const isLast = index === subpath.segments.length - 1;
    if (!isLast && !stat.isDirectory()) return undefined;
    finalStat = stat;
  }

  if (!finalStat) return undefined;

  if (finalStat.isDirectory()) {
    throw new Error(
      `Skill resource "${subpath.normalized}" in "${skill.name}" is a directory, not a file. Run "${DEFAULT_CLI_PLACEHOLDER} skills get ${skill.name}" to list available resources.`,
    );
  }

  if (!finalStat.isFile()) return undefined;

  if (subpath.trailingSlash) {
    throw new Error(
      `Skill resource "${subpath.normalized}" in "${skill.name}" is a file, not a directory.`,
    );
  }

  try {
    const content = await readTextResourceFile(
      currentPath,
      skill.name,
      subpath.normalized,
    );
    return {
      skill,
      path: subpath.normalized,
      location: currentPath,
      content,
    };
  } catch (error) {
    if (isUnresolvableResourceError(error)) return undefined;
    throw error;
  }
}

export async function readSkillResource(
  skill: SkillDocument,
  resourcePath: string,
): Promise<SkillResource> {
  if (resourcePath.includes('\0')) {
    throw new Error(`Invalid skill resource path "${resourcePath}".`);
  }
  const hashIndex = resourcePath.indexOf('#');
  if (hashIndex === 0) {
    throw new Error(
      `Invalid skill resource path "${resourcePath}". Specify a bundled resource file.`,
    );
  }

  if (hashIndex > 0) {
    let literalSubpath: NormalizedSubpath | undefined;
    try {
      literalSubpath = normalizeSubpath(resourcePath, resourcePath);
    } catch {
      literalSubpath = undefined;
    }
    if (
      literalSubpath !== undefined
      && isAllowedResourceSubpath(literalSubpath.segments)
    ) {
      const literalResource = await tryReadNormalizedResource(
        skill,
        literalSubpath,
      );
      if (literalResource !== undefined) return literalResource;
    }

    const baseSubpath = normalizeSubpath(
      resourcePath.slice(0, hashIndex),
      resourcePath,
    );
    if (!isAllowedResourceSubpath(baseSubpath.segments)) {
      throw disallowedResourceError(skill.name, resourcePath);
    }
    const baseResource = await tryReadNormalizedResource(skill, baseSubpath);
    if (baseResource !== undefined) return baseResource;
    throw missingResourceError(skill.name, baseSubpath.normalized);
  }

  const subpath = normalizeSubpath(resourcePath, resourcePath);
  if (!isAllowedResourceSubpath(subpath.segments)) {
    throw disallowedResourceError(skill.name, resourcePath);
  }
  const resource = await tryReadNormalizedResource(skill, subpath);
  if (resource !== undefined) return resource;
  throw missingResourceError(skill.name, subpath.normalized);
}

export function renderAvailableSkills(
  skills: readonly SkillDocument[],
): string {
  const skillEntries = skills.map(skill => `  <skill>
    <name>${skill.name}</name>
    <description>${skill.description}</description>
    <location>${skill.location}</location>
  </skill>`).join('\n');
  return `<available_skills>
${skillEntries}
</available_skills>`;
}

export function renderSkillContent(
  skill: SkillDocument,
  resources: readonly string[],
  cliPlaceholder: string = DEFAULT_CLI_PLACEHOLDER,
): string {
  const resourceLines = resources.map(resource => `  <file>${resource}</file>`)
    .join('\n');
  const resourceHint = resources.length > 0
    ? `\nRead bundled resources with: ${cliPlaceholder} skills get ${skill.name} <path>`
    : '';
  return `<skill_content name="${skill.name}">
${skill.body}

Skill directory: ${skill.directory}
Relative paths in this skill are relative to the skill directory.${resourceHint}

<skill_resources>
${resourceLines}
</skill_resources>
</skill_content>`;
}

export function renderSkillResource(resource: SkillResource): string {
  const bodySection = resource.content.length > 0
    ? `${resource.content}\n\n`
    : '';
  return `<skill_resource name="${resource.skill.name}" path="${resource.path}">
${bodySection}Skill directory: ${resource.skill.directory}
Location: ${resource.location}
</skill_resource>`;
}

function selectSkill(
  selector: string,
  skills: readonly SkillDocument[],
): SkillDocument {
  const skill = skills.find(candidate => candidate.name === selector);
  if (skill) return skill;

  throw new Error(
    `Unknown skill "${selector}". Available skills: ${
      skills.map(candidate => candidate.name).join(', ')
    }.`,
  );
}

async function printSkillOutput(
  cliName: string,
  render: () => Promise<string>,
): Promise<void> {
  try {
    console.log(await render());
  } catch (error) {
    console.error(replaceCliPlaceholder(errorMessage(error), cliName));
    process.exitCode = 1;
  }
}

export function registerSkillsCommand(
  program: Command,
  options: RegisterSkillsCommandOptions = {},
): void {
  const skillRoots = options.skillRoots
    ?? (options.skillRoot ? [options.skillRoot] : resolveBuiltInSkillRoots());
  const cliName = (): string => program.name() || DEFAULT_CLI_PLACEHOLDER;

  const skills = program.command('skills')
    .description(
      'Discover and read the Agent Skills shipped with the agent-lynx CLI',
    );

  skills.command('list')
    .description('List available skills as agent-readable XML')
    .action(async () => {
      await printSkillOutput(
        cliName(),
        async () => renderAvailableSkills(await readSkillDocuments(skillRoots)),
      );
    });

  skills.command('get')
    .description(
      'Read a skill or one of its bundled resource files as agent-readable XML',
    )
    .argument(
      '<name>',
      'Canonical skill name returned by skills list',
    )
    .argument(
      '[path]',
      'Relative bundled resource file path within the skill directory',
    )
    .addHelpText(
      'after',
      () => replaceCliPlaceholder(SKILLS_GET_AFTER_HELP, cliName()),
    )
    .action(async (selector: string, resourcePath?: string) => {
      const resolvedCliName = cliName();
      await printSkillOutput(resolvedCliName, async () => {
        const skill = selectSkill(
          selector,
          await readSkillDocuments(skillRoots),
        );
        if (
          resourcePath === undefined
          || matchSkillEntrypoint(resourcePath, skill.name)
        ) {
          return renderSkillContent(
            skill,
            await scanSkillResources(skill.directory),
            resolvedCliName,
          );
        }

        return renderSkillResource(
          await readSkillResource(skill, resourcePath),
        );
      });
    });
}
