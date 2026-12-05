#!/usr/bin/env node
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TextDecoder } from 'node:util';
import { deflateSync, inflateSync } from 'node:zlib';

const TOKEN_RE =
  /"(?:\\.|[^"\\])*"|-?Infinity|NaN|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/gu;
const UTF8 = new TextDecoder('utf-8', { fatal: true });
const COMMANDS = new Set(['decode', 'encode', 'summary', 'roundtrip']);
const VALUE_FLAGS = new Set(['-o', '--output', '--workdir']);
const HELP =
  `Usage: fixture_tool.mjs <decode|encode|summary|roundtrip> <source> [options]

Commands:
  decode <source> [-o <file>]       Decode a fixture to JSON
  encode <source> [-o <file>]       Encode JSON back to fixture format
  summary <source>                  Show fixture summary
  roundtrip <source> [--workdir d]  Read and decode to decoded.json`;

export function parseFixtureJson(text) {
  const tag = `__RAW_${randomUUID()}__:`;
  const tagged = text.replace(TOKEN_RE, (tok) => {
    if (tok.startsWith('"')) return tok;
    if (
      tok === 'NaN'
      || tok === 'Infinity'
      || tok === '-Infinity'
      || tok === '-0'
    ) {
      return `"${tag}${tok}"`;
    }
    if (
      /^-?(?:0|[1-9]\d*)$/u.test(tok)
      && !Number.isSafeInteger(Number(tok))
    ) {
      return `"${tag}bigint:${tok}"`;
    }
    return tok;
  });
  return JSON.parse(tagged, (_k, v) => {
    if (typeof v !== 'string' || !v.startsWith(tag)) return v;
    const raw = v.slice(tag.length);
    return raw.startsWith('bigint:') ? BigInt(raw.slice(7)) : Number(raw);
  });
}

export function stringifyFixtureJson(value, indent = 0) {
  const tag = `__RAW_${randomUUID()}__:`;
  const rawRe = new RegExp(`"${tag}([^"]+)"`, 'gu');
  return JSON.stringify(
    value,
    (_k, v) =>
      typeof v === 'bigint'
        || (typeof v === 'number' && (!Number.isFinite(v) || Object.is(v, -0)))
        ? `${tag}${Object.is(v, -0) ? '-0' : v}`
        : v,
    indent,
  ).replace(rawRe, '$1');
}

async function fetchData(source) {
  if (source.startsWith('http://') || source.startsWith('https://')) {
    const res = await fetch(source);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
  return readFile(source);
}

export function decodeFixture(data) {
  const b64 = UTF8.decode(data).replace(/\s+/gu, '');
  if (!b64 || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(b64)) {
    throw new Error('Invalid base64 fixture payload');
  }
  const fixture = parseFixtureJson(
    UTF8.decode(inflateSync(Buffer.from(b64, 'base64'))),
  );
  if (!fixture || typeof fixture !== 'object' || Array.isArray(fixture)) {
    throw new Error('Fixture root must be a JSON object');
  }
  return fixture;
}

function countByKey(items, key) {
  const counts = new Map();
  for (const item of items) {
    const name =
      item && typeof item === 'object' && typeof item[key] === 'string'
        ? item[key]
        : 'unknown';
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

async function runCommand(cmd, source, opts) {
  if (cmd === 'decode') {
    const output = stringifyFixtureJson(
      decodeFixture(await fetchData(source)),
      2,
    );
    if (opts.output) {
      await writeFile(opts.output, output, 'utf8');
      console.log(
        `Decoded to ${opts.output} (${
          Buffer.byteLength(output, 'utf8')
        } bytes)`,
      );
    } else {
      console.log(output);
    }
    return;
  }
  if (cmd === 'encode') {
    const fixture = parseFixtureJson(await readFile(source, 'utf8'));
    const raw = Buffer.from(stringifyFixtureJson(fixture), 'utf8');
    const encoded = Buffer.from(deflateSync(raw).toString('base64'), 'ascii');
    if (opts.output) {
      await writeFile(opts.output, encoded);
      console.log(`Encoded to ${opts.output} (${encoded.length} bytes)`);
    } else {
      process.stdout.write(encoded);
    }
    return;
  }
  if (cmd === 'summary') {
    const fx = decodeFixture(await fetchData(source));
    console.log('=== TestBench Fixture Summary ===\n');
    console.log(`Top-level keys: ${JSON.stringify(Object.keys(fx))}\n`);
    if (fx.Config && typeof fx.Config === 'object') {
      console.log('Config:');
      console.log(
        `  Screen: ${fx.Config.screenWidth ?? '?'} x ${
          fx.Config.screenHeight ?? '?'
        }`,
      );
      console.log(
        `  JSB Settings: ${
          stringifyFixtureJson(fx.Config.jsbSettings ?? {})
        }\n`,
      );
    }
    if (Array.isArray(fx['Action List'])) {
      console.log(`Action List: ${fx['Action List'].length} entries`);
      for (const [fn, n] of countByKey(fx['Action List'], 'Function Name')) {
        console.log(`  ${fn}: ${n}`);
      }
      console.log();
    }
    if (Array.isArray(fx['Invoked Method Data'])) {
      console.log(
        `Invoked Method Data: ${fx['Invoked Method Data'].length} entries`,
      );
      for (
        const [mod, n] of countByKey(fx['Invoked Method Data'], 'Module Name')
      ) console.log(`  ${mod}: ${n}`);
      console.log();
    }
    if (fx.Callback && typeof fx.Callback === 'object') {
      console.log(`Callback: ${Object.keys(fx.Callback).length} entries\n`);
    }
    if (Array.isArray(fx['Component List'])) {
      const names = fx['Component List'].map((
        c,
      ) => (c && typeof c === 'object'
        ? (c.name ?? c.Name ?? '?')
        : String(c))
      );
      console.log(`Component List: ${JSON.stringify(names)}\n`);
    }
    return;
  }
  console.log(`1. Reading fixture from ${source} ...`);
  const output = stringifyFixtureJson(
    decodeFixture(await fetchData(source)),
    2,
  );
  const decodedPath = path.join(opts['--workdir'] ?? '.', 'decoded.json');
  await writeFile(decodedPath, output, 'utf8');
  console.log(
    `2. Decoded to ${decodedPath} (${Buffer.byteLength(output, 'utf8')} bytes)`,
  );
  console.log(
    `   Edit this file, then re-run with: encode ${decodedPath} -o encoded.fixture`,
  );
}

function parseCli(argv) {
  if (argv[0] === '-h' || argv[0] === '--help') return { help: true };
  const cmd = argv[0];
  if (!cmd || !COMMANDS.has(cmd)) return null;
  const opts = {};
  const pos = [];
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') return { help: true };
    const eq = arg.indexOf('=');
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    if (VALUE_FLAGS.has(flag)) {
      const val = eq === -1 ? argv[++i] : arg.slice(eq + 1);
      const key = flag === '-o' || flag === '--output' ? 'output' : flag;
      if (!val || Object.hasOwn(opts, key)) return null;
      opts[key] = val;
    } else if (arg.startsWith('-')) {
      return null;
    } else {
      pos.push(arg);
    }
  }
  return pos.length === 1 ? { cmd, source: pos[0], opts } : null;
}

function isCliEntry() {
  try {
    return (
      Boolean(process.argv[1])
      && realpathSync(process.argv[1])
        === realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (isCliEntry()) {
  const parsed = parseCli(process.argv.slice(2));
  if (!parsed) {
    console.error(HELP);
    process.exitCode = 2;
  } else if (parsed.help) {
    console.log(HELP);
  } else {
    try {
      await runCommand(parsed.cmd, parsed.source, parsed.opts);
    } catch (error) {
      console.error(
        `Error: ${error instanceof Error ? error.message : String(error)}`,
      );
      process.exitCode = 1;
    }
  }
}
