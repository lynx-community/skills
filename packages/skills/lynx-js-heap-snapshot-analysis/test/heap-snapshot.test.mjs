// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const analyzeScript = fileURLToPath(
  new URL('../scripts/analyze.mjs', import.meta.url),
);
const diffScript = fileURLToPath(
  new URL('../scripts/diff.mjs', import.meta.url),
);

const NODE_TYPES = [
  'hidden',
  'array',
  'string',
  'object',
  'code',
  'closure',
  'regexp',
  'number',
  'native',
  'synthetic',
  'concatenated string',
  'sliced string',
  'symbol',
  'bigint',
  'object shape',
];
const EDGE_TYPES = [
  'context',
  'element',
  'property',
  'internal',
  'hidden',
  'shortcut',
  'weak',
];

function buildSnapshot(nodesSpec, edgesSpec) {
  const strings = ['<dummy>', ''];
  const stringIndex = (value) => {
    const existing = strings.indexOf(value);
    if (existing !== -1) return existing;
    strings.push(value);
    return strings.length - 1;
  };

  const nodeFieldCount = 6;
  const edgeCounts = new Array(nodesSpec.length).fill(0);
  const outgoing = Array.from({ length: nodesSpec.length }, () => []);
  for (const edge of edgesSpec) {
    edgeCounts[edge.from] += 1;
    outgoing[edge.from].push(edge);
  }

  const nodes = [];
  for (let i = 0; i < nodesSpec.length; i++) {
    const node = nodesSpec[i];
    const typeIdx = NODE_TYPES.indexOf(node.type);
    if (typeIdx === -1) throw new Error(`Unknown node type: ${node.type}`);
    nodes.push(
      typeIdx,
      stringIndex(node.name),
      node.id,
      node.selfSize,
      edgeCounts[i],
      0,
    );
  }

  const edges = [];
  for (let i = 0; i < nodesSpec.length; i++) {
    for (const edge of outgoing[i]) {
      const typeIdx = EDGE_TYPES.indexOf(edge.type);
      if (typeIdx === -1) throw new Error(`Unknown edge type: ${edge.type}`);
      const nameOrIdx = edge.type === 'element' || edge.type === 'hidden'
        ? edge.name
        : stringIndex(edge.name);
      edges.push(typeIdx, nameOrIdx, edge.to * nodeFieldCount);
    }
  }

  return {
    snapshot: {
      meta: {
        node_fields: [
          'type',
          'name',
          'id',
          'self_size',
          'edge_count',
          'trace_node_id',
        ],
        node_types: [
          NODE_TYPES,
          'string',
          'number',
          'number',
          'number',
          'number',
        ],
        edge_fields: ['type', 'name_or_index', 'to_node'],
        edge_types: [EDGE_TYPES, 'string_or_number', 'node'],
      },
      node_count: nodesSpec.length,
      edge_count: edgesSpec.length,
    },
    nodes,
    edges,
    strings,
  };
}

async function createTempDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lynx-heap-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function makeLynxSnapshot(
  { includeSecondPage = false, leakViaShared = false } = {},
) {
  const nodes = [
    { type: 'synthetic', name: '(GC roots)', id: 1, selfSize: 0 }, // 0
    { type: 'object', name: 'global', id: 2, selfSize: 64 }, // 1
    { type: 'object', name: 'Object', id: 3, selfSize: 64 }, // 2: multiApps
    { type: 'object', name: 'Object', id: 4, selfSize: 64 }, // 3: sharedData
    { type: 'object', name: 'Object', id: 5, selfSize: 64 }, // 4: shareDataSubject
    { type: 'object', name: 'ReactApp', id: 10, selfSize: 2048 }, // 5: app#0
    { type: 'object', name: 'AnalyticsSDK', id: 20, selfSize: 4096 }, // 6: 3P global
  ];
  const edges = [
    { from: 0, to: 1, type: 'element', name: 0 },
    { from: 1, to: 2, type: 'property', name: 'multiApps' },
    { from: 1, to: 3, type: 'property', name: 'sharedData' },
    { from: 1, to: 4, type: 'property', name: 'shareDataSubject' },
    { from: 1, to: 6, type: 'property', name: 'analyticsSDK' },
    { from: 2, to: 5, type: 'property', name: '0' },
  ];
  if (includeSecondPage) {
    nodes.push(
      { type: 'object', name: 'CartStore', id: 30, selfSize: 8192 }, // 7
      { type: 'string', name: 'leaked-cart-payload', id: 31, selfSize: 65536 }, // 8
    );
    edges.push(
      { from: 2, to: 7, type: 'property', name: '1' },
      { from: 7, to: 8, type: 'property', name: 'payload' },
    );
    if (leakViaShared) {
      edges.push({ from: 3, to: 7, type: 'property', name: 'cachedCart' });
    }
  }
  return buildSnapshot(nodes, edges);
}

test('analyze.mjs detects Lynx roots, 3P globals, multiApps, sharedData leaks, and retainers', async (t) => {
  const dir = await createTempDir(t);
  const file = path.join(dir, 'leaking.heapsnapshot');
  await writeFile(
    file,
    JSON.stringify(
      makeLynxSnapshot({ includeSecondPage: true, leakViaShared: true }),
    ),
  );

  const { stdout } = await execute(process.execPath, [
    analyzeScript,
    file,
    '--mode=all',
    '--top=20',
  ]);
  assert.match(stdout, /lynx_global\s+:\s+node#1 id=2/u);
  assert.match(stdout, /\*\*\*3P\s+\|\s+analyticsSDK/u);
  assert.match(stdout, /app#0/u);
  assert.match(stdout, /app#1/u);
  assert.match(stdout, /sharedData -> cachedCart/u);

  const retainers = await execute(process.execPath, [
    analyzeScript,
    file,
    '--mode=retainers',
    '--target=CartStore',
  ]);
  assert.match(retainers.stdout, /CartStore/u);
  assert.match(retainers.stdout, /cachedCart/u);
});

test('analyze.mjs falls back cleanly when lynx_global is absent and rejects invalid snapshots', async (t) => {
  const dir = await createTempDir(t);
  const genericFile = path.join(dir, 'generic.heapsnapshot');
  const generic = buildSnapshot(
    [
      { type: 'synthetic', name: '(GC roots)', id: 1, selfSize: 0 },
      { type: 'object', name: 'PlainObject', id: 2, selfSize: 4096 },
    ],
    [{ from: 0, to: 1, type: 'element', name: 0 }],
  );
  await writeFile(genericFile, JSON.stringify(generic));

  const { stdout } = await execute(process.execPath, [
    analyzeScript,
    genericFile,
    '--mode=all',
  ]);
  assert.match(stdout, /lynx_global\s+:\s+NOT FOUND/u);
  assert.match(stdout, /PlainObject/u);

  const badFile = path.join(dir, 'invalid.heapsnapshot');
  await writeFile(badFile, JSON.stringify({ hello: 'world' }));
  await assert.rejects(
    execute(process.execPath, [analyzeScript, badFile]),
    (error) => {
      assert.equal(error.code, 1);
      assert.match(error.stderr, /Incompatible snapshot/u);
      return true;
    },
  );
});

test('diff.mjs identifies objects born in B that survive into C', async (t) => {
  const dir = await createTempDir(t);
  const fileA = path.join(dir, 'A-baseline.heapsnapshot');
  const fileB = path.join(dir, 'B-active.heapsnapshot');
  const fileC = path.join(dir, 'C-after-exit.heapsnapshot');

  await writeFile(fileA, JSON.stringify(makeLynxSnapshot()));
  const active = makeLynxSnapshot({
    includeSecondPage: true,
    leakViaShared: true,
  });
  await writeFile(fileB, JSON.stringify(active));
  await writeFile(fileC, JSON.stringify(active));

  const { stdout } = await execute(process.execPath, [
    diffScript,
    fileA,
    fileB,
    fileC,
    '--minBytes=1',
  ]);
  assert.match(stdout, /Class diff: C - A/u);
  assert.match(stdout, /Leaked objects/u);
  assert.match(stdout, /CartStore/u);
  assert.match(stdout, /Size warning -- C:/u);
  assert.match(stdout, /leaked-cart-payload/u);
  assert.match(stdout, /LEAK/u);

  const trend = await execute(process.execPath, [
    analyzeScript,
    fileA,
    fileB,
    '--mode=summary',
  ]);
  assert.match(trend.stdout, /suspicious_growth|Growth:/iu);
  assert.match(trend.stdout, /CartStore/u);
});
