// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { defineConfig } from '@rslib/core';
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import packageJson from './package.json' with { type: 'json' };

const SKILL_PACKAGE_PATTERN = /^@[^/]+\/skill-([^/]+)$/u;
const NON_SKILL_ENTRIES = new Set([
  'agents',
  'agents.md',
  'bin.mjs',
  'changelog.md',
  'evals',
  'license',
  'notice',
  'package.json',
  'readme.md',
]);
// eslint-disable-next-line n/no-unsupported-features/node-builtins
const packageRequire = createRequire(import.meta.url);
// eslint-disable-next-line n/no-unsupported-features/node-builtins
const skillsOutputRoot = path.resolve(import.meta.dirname, 'skills');

const skillCopies = Object.keys(packageJson.devDependencies)
  .filter((name) => SKILL_PACKAGE_PATTERN.test(name))
  .sort()
  .map((packageName) => {
    const skillName = SKILL_PACKAGE_PATTERN.exec(packageName)![1]!;
    const manifestPath = packageRequire.resolve(`${packageName}/package.json`);
    const packageRoot = path.dirname(manifestPath);
    const { files = [] } = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      files?: string[];
    };
    const patterns = ['SKILL.md'];
    for (const rawEntry of files) {
      const entry = rawEntry.replace(/^\.\//u, '').replace(/\/+$/u, '');
      if (
        !entry
        || entry === 'SKILL.md'
        || NON_SKILL_ENTRIES.has(entry.toLowerCase())
      ) {
        continue;
      }
      const stat = statSync(path.join(packageRoot, entry), {
        throwIfNoEntry: false,
      });
      if (!stat) continue;
      patterns.push(stat.isDirectory() ? `${entry}/**/*` : entry);
    }
    return {
      context: packageRoot,
      from: patterns.length === 1 ? patterns[0]! : `{${patterns.join(',')}}`,
      to: path.join(skillsOutputRoot, skillName),
      info: { minimized: true },
    };
  });

export default defineConfig({
  autoExtension: false,
  exports: {
    source: true,
    custom: (exports) => {
      const { '.': _bin, './cli': cli, ...rest } = exports;
      return {
        ...rest,
        ...(cli ? { './_internal/cli': cli } : {}),
        './bin': './dist/index.mjs',
        './package.json': './package.json',
      };
    },
  },
  source: {
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
  },
  syntax: 'es2022',
  output: {
    autoExternal: true,
    filename: {
      js: '[name].mjs',
    },
    distPath: './dist',
  },
  lib: [
    {
      source: {
        entry: {
          connector: './src/connector.ts',
          cli: './src/cli.ts',
        },
        tsconfigPath: './tsconfig.connector.json',
      },
      dts: {
        bundle: {
          bundledPackages: ['commander', '@lynx-js/docs-mcp-server'],
        },
      },
    },
    {
      source: {
        entry: {
          index: './src/index.ts',
        },
      },
      output: {
        copy: skillCopies,
      },
      tools: {
        rspack: {
          output: {
            // preserveModules needs a string filename to retain .mjs in multi-lib builds.
            filename: '[name].mjs',
            library: {
              type: 'modern-module',
              // See: https://v2.rspack.rs/config/output#outputlibrarypreservemodules
              // eslint-disable-next-line n/no-unsupported-features/node-builtins
              preserveModules: path.resolve(import.meta.dirname, 'src'),
            },
          },
        },
      },
    },
  ],
});
