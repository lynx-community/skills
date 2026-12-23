#!/usr/bin/env node
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
// Lynx Heap Snapshot Analyzer
//
// Parses a V8 `.heapsnapshot` JSON file (as captured by Chrome DevTools
// Memory tab or `Runtime.getHeapUsage` + `HeapProfiler.takeHeapSnapshot`
// over CDP) and reports:
//
//   - retained size approximation per top-level globalThis property
//   - suspicious third-party globals (anything that is not an
//     officially-sanctioned Lynx global listed in LYNX_OFFICIAL_GLOBALS)
//   - multiApps enumeration (each key == one Lynx page / card)
//   - sharedData / shareDataSubject cross-page cross-referencing:
//     any reference that goes from sharedData back into a multiApps entry
//     is reported as a high-confidence leak.
//   - node-type totals, Top families per node type, and practical
//     optimization hints for Lynx heap triage.
//   - closure / string / object aggregates by class name for general
//     heap-hotspot discovery.
//   - multi-snapshot summary/growth trends for quick leak triage.
//
// Usage:
//   node analyze.mjs <snapshot-file...> [--top=50] [--mode=all|summary|types|globals|shared|multiapps|classes|retainers]
//   node analyze.mjs <snapshot-file> --mode=retainers --target=SomeService
//
// The snapshot may be several hundred MB. The parser streams the file
// using standard JSON.parse, so keep `--max-old-space-size=8192` in mind
// for very large captures:
//
//   node --max-old-space-size=8192 analyze.mjs big.heapsnapshot
//
// The output is plain text to stdout, optimised for being consumed back
// by an LLM inside the agent context.

import { argv, exit } from 'node:process';
import {
  aggregateFamilies,
  buildIncoming,
  fmtBytes,
  fmtClass,
  fmtSigned,
  isLongLivedHolder,
  isNoiseEdge,
  isNoiseFamily,
  isNoiseNode,
  loadSnapshot,
  pathToHolder,
  reachableSize as computeReachableSize,
} from './snapshot-lib.mjs';

// Officially-sanctioned Lynx globals. Everything else (that is not a
// built-in JS / Web intrinsic) is a candidate leak.
const LYNX_OFFICIAL_GLOBALS = new Set([
  'nativeConsole',
  'SystemInfo',
  'LynxJSBI',
  'TextCodecHelper',
  'groupId',
  'enableDebugMode',
  'console',
  'regeneratorRuntime',
  'multiApps',
  'currentAppId',
  'globComponentRegistPath',
  'sharedData',
  'globDynamicComponentEntry',
  'shareDataSubject',
  'TaroLynx',
  'bundleSupportLoadScript',
  'LynxSDKCore',
  'currentDebugAppId',
  'napiSharedMarker',
  'globalThis',
  'getNapiLoader',
  '__Engine',
  '__lynxNapiLoader',
  'nativeGlobal_default',
  'nativeGlobal_default2',
]);

// Built-in language / runtime globals that ECMAScript / V8 / QuickJS
// always expose. These are not leak candidates.
const JS_BUILTIN_GLOBALS = new Set([
  'Object',
  'Function',
  'Array',
  'Boolean',
  'Number',
  'String',
  'Symbol',
  'BigInt',
  'RegExp',
  'Date',
  'Error',
  'EvalError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError',
  'AggregateError',
  'Promise',
  'Proxy',
  'Reflect',
  'Map',
  'Set',
  'WeakMap',
  'WeakSet',
  'WeakRef',
  'FinalizationRegistry',
  'ArrayBuffer',
  'SharedArrayBuffer',
  'DataView',
  'Atomics',
  'Int8Array',
  'Uint8Array',
  'Uint8ClampedArray',
  'Int16Array',
  'Uint16Array',
  'Int32Array',
  'Uint32Array',
  'Float32Array',
  'Float64Array',
  'BigInt64Array',
  'BigUint64Array',
  'JSON',
  'Math',
  'Intl',
  'WebAssembly',
  'globalThis',
  'undefined',
  'null',
  'NaN',
  'Infinity',
  'parseInt',
  'parseFloat',
  'isNaN',
  'isFinite',
  'encodeURI',
  'encodeURIComponent',
  'decodeURI',
  'decodeURIComponent',
  'eval',
  'escape',
  'unescape',
  // Timers / URL / Streams / Fetch that Lynx runtime exposes:
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'queueMicrotask',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'URL',
  'URLSearchParams',
  'TextEncoder',
  'TextDecoder',
  'ReadableStream',
  'WritableStream',
  'TransformStream',
  'Request',
  'Response',
  'Headers',
  'fetch',
  'AbortController',
  'AbortSignal',
  'Event',
  'EventTarget',
  'getPromise', // QuickJS/Lynx helper exposed by the runtime loader
]);

const LYNX_OFFICIAL_GLOBAL_PATTERNS = [
  /^napiLoaderOnRT\d+$/,
  /^napiRestrictedLoader\d+$/,
];

function classifyGlobal(name) {
  if (JS_BUILTIN_GLOBALS.has(name)) return 'BUILTIN';
  if (LYNX_OFFICIAL_GLOBALS.has(name)) return 'LYNX';
  for (const re of LYNX_OFFICIAL_GLOBAL_PATTERNS) {
    if (re.test(name)) return 'LYNX';
  }
  return '3P'; // third-party / business code / LEAK CANDIDATE
}

// ---------------------------------------------------------------------------
// CLI parsing
// ---------------------------------------------------------------------------

const args = argv.slice(2);
if (args.length === 0) {
  console.error(
    'usage: node analyze.mjs <snapshot-file...> [--top=50] [--mode=all|summary|types|globals|shared|multiapps|classes|retainers] [--target=Name]',
  );
  exit(1);
}

let snapshotPath = null;
const snapshotPaths = [];
let mode = 'all';
let top = 50;
const targetNames = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a.startsWith('--top=')) top = Number(a.slice('--top='.length));
  else if (a === '--top') top = Number(args[++i]);
  else if (a.startsWith('--mode=')) mode = a.slice('--mode='.length);
  else if (a === '--mode') mode = args[++i];
  else if (a.startsWith('--target=')) {
    targetNames.push(a.slice('--target='.length));
  } else if (a === '--target') targetNames.push(args[++i]);
  else if (a === '-h' || a === '--help') {
    console.error(
      'usage: node analyze.mjs <snapshot-file...> [--top=50] [--mode=all|summary|types|globals|shared|multiapps|classes|retainers] [--target=Name]',
    );
    exit(0);
  } else snapshotPaths.push(a);
}

const validModes = new Set([
  'all',
  'summary',
  'types',
  'globals',
  'multiapps',
  'shared',
  'classes',
  'retainers',
]);
if (!validModes.has(mode)) {
  console.error(`error: unknown mode ${mode}`);
  exit(1);
}

if (mode === 'retainers') {
  snapshotPath = snapshotPaths[0] ?? null;
  targetNames.push(...snapshotPaths.slice(1));
} else {
  snapshotPath = snapshotPaths[0] ?? null;
  if (targetNames.length > 0) {
    console.error('error: --target is only valid with --mode=retainers');
    exit(1);
  }
}

if (!snapshotPath) {
  console.error('error: snapshot file is required');
  exit(1);
}

if (mode !== 'retainers' && snapshotPaths.length > 1 && mode !== 'summary') {
  console.error(
    'error: multiple snapshot files are supported only with --mode=summary; use diff.mjs for lifecycle diff analysis',
  );
  exit(1);
}

if (
  mode === 'retainers'
  && (targetNames.length === 0 || targetNames.some((name) => !name))
) {
  console.error('error: retainers mode requires at least one --target=Name');
  exit(1);
}

if (mode === 'summary' && snapshotPaths.length > 1) {
  try {
    reportMultiSnapshotSummary(snapshotPaths);
  } catch (error) {
    console.error(error.message || String(error));
    exit(1);
  }
  exit(0);
}

// ---------------------------------------------------------------------------
// Load + decode snapshot
// ---------------------------------------------------------------------------

let snapshot;
try {
  snapshot = loadSnapshot(snapshotPath);
} catch (error) {
  console.error(error.message || String(error));
  exit(1);
}

const { strings, nodeCount } = snapshot;

function nodeTypeName(nodeIndex) {
  return snapshot.nodeTypeName(nodeIndex);
}

function nodeName(nodeIndex) {
  return snapshot.nodeName(nodeIndex);
}

function nodeSelfSize(nodeIndex) {
  return snapshot.nodeSelfSize(nodeIndex);
}

function nodeId(nodeIndex) {
  return snapshot.nodeId(nodeIndex);
}

function forEachEdge(nodeIndex, cb) {
  snapshot.forEachEdge(nodeIndex, cb);
}

// ---------------------------------------------------------------------------
// Locate globalThis / "Window" / "global" node.
// ---------------------------------------------------------------------------
//
// In V8 snapshots the global object is the node called "Window /", "global",
// or in embedded runtimes (such as QuickJS bridged via V8-style snapshots)
// it is simply an "object" whose name is something like "global" or "system".
// We find it by following the `(GC roots)` synthetic root's property edges
// until we reach an object that has `multiApps` as a named property, which
// uniquely identifies the Lynx global.

function findLynxGlobal() {
  // Heuristic: iterate all object nodes and pick the one with both
  // `multiApps` AND `sharedData` AND `shareDataSubject` as outgoing
  // property edges. The global object should be unique.
  for (let i = 0; i < nodeCount; i++) {
    if (nodeTypeName(i) !== 'object') continue;
    let hasMultiApps = false;
    let hasSharedData = false;
    let hasShareDataSubject = false;
    forEachEdge(i, (_et, name) => {
      if (name === 'multiApps') hasMultiApps = true;
      else if (name === 'sharedData') hasSharedData = true;
      else if (name === 'shareDataSubject') hasShareDataSubject = true;
    });
    if (hasMultiApps && hasSharedData && hasShareDataSubject) return i;
  }
  return -1;
}

const globalIndex = findLynxGlobal();

// ---------------------------------------------------------------------------
// Retained size approximation.
// ---------------------------------------------------------------------------
//
// A real retained size (exclusive) requires building a dominator tree;
// that is expensive both in code and CPU. For first-pass triage we use
// a capped BFS "reachable size" from the object: we walk all non-weak
// outgoing edges with a visited set, summing self_size. Any node we
// have already accounted for in a sibling subtree gets double-counted,
// which makes this a conservative UPPER BOUND on retained size. That is
// fine for "who is suspiciously large?" questions but users should
// cross-check against Chrome DevTools for precise numbers.

function reachableSize(rootNodeIndex, maxNodes = 200_000, blockedNodes = null) {
  return computeReachableSize(snapshot, rootNodeIndex, maxNodes, blockedNodes);
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

function reportSummary() {
  console.log('=== Snapshot summary ===');
  console.log(`file            : ${snapshotPath}`);
  console.log(`node_count      : ${nodeCount}`);
  console.log(`edge_count      : ${snapshot.edgeCount}`);
  console.log(`strings         : ${strings.length}`);
  console.log(`total_self_size : ${fmtBytes(snapshot.totalSelfSize())}`);
  console.log(`samples         : ${snapshot.sampleCount}`);
  console.log(`locations       : ${snapshot.locationCount}`);
  console.log(
    `lynx_global     : ${
      globalIndex >= 0
        ? `node#${globalIndex} id=${nodeId(globalIndex)}`
        : 'NOT FOUND (Lynx roots unavailable; root-specific sections skipped)'
    }`,
  );
  console.log();
}

function analyzeHeapSnapshot(s) {
  const typeTotals = new Map();
  const familyTotals = new Map();
  let totalSelf = 0;

  for (let i = 0; i < s.nodeCount; i++) {
    const node = s.nodeInfo(i);
    totalSelf += node.self;

    const typeEntry = typeTotals.get(node.type) ?? { count: 0, self: 0 };
    typeEntry.count++;
    typeEntry.self += node.self;
    typeTotals.set(node.type, typeEntry);

    const family = s.classOf(i);
    const familyEntry = familyTotals.get(family) ?? {
      count: 0,
      self: 0,
      sample: node,
    };
    familyEntry.count++;
    familyEntry.self += node.self;
    familyTotals.set(family, familyEntry);
  }

  return { snapshot: s, totalSelf, typeTotals, familyTotals };
}

function sortedEntries(map, sortFn) {
  return [...map.entries()].sort(sortFn);
}

function reportCompactTopFamilies(familyTotals, limit = top) {
  const rows = sortedEntries(
    familyTotals,
    (a, b) => b[1].count - a[1].count || b[1].self - a[1].self,
  )
    .filter(([, entry]) => !isNoiseFamily(entry.sample))
    .slice(0, limit);

  console.log('top_families:');
  for (const [family, entry] of rows) {
    console.log(
      `  ${sanitizeClassName(family, 120)}\tcount=${entry.count}\tself=${
        fmtBytes(entry.self)
      }`,
    );
  }
}

function diffHeapFamilies(prev, cur) {
  const rows = [];
  const keys = new Set([
    ...prev.familyTotals.keys(),
    ...cur.familyTotals.keys(),
  ]);
  for (const key of keys) {
    const previous = prev.familyTotals.get(key)
      ?? { count: 0, self: 0, sample: null };
    const current = cur.familyTotals.get(key)
      ?? { count: 0, self: 0, sample: previous.sample };
    const countDelta = current.count - previous.count;
    const selfDelta = current.self - previous.self;
    const sample = current.sample ?? previous.sample;
    if ((countDelta > 0 || selfDelta > 0) && sample && !isNoiseFamily(sample)) {
      rows.push({ family: key, countDelta, selfDelta });
    }
  }
  return rows.sort((a, b) =>
    b.countDelta - a.countDelta || b.selfDelta - a.selfDelta
  );
}

function reportMultiSnapshotSummary(paths) {
  const analyses = paths.map((p) =>
    analyzeHeapSnapshot(loadSnapshot(p, { keepGraph: false }))
  );
  console.log('=== Multi-snapshot summary ===');
  for (const analysis of analyses) {
    const s = analysis.snapshot;
    console.log(`\n# ${s.base}`);
    console.log(
      `nodes=${s.nodeCount} edges=${s.edgeCount} self_size=${
        fmtBytes(analysis.totalSelf)
      } samples=${s.sampleCount} locations=${s.locationCount}`,
    );
    console.log('by_type:');
    for (
      const [type, entry] of sortedEntries(
        analysis.typeTotals,
        (a, b) => b[1].self - a[1].self,
      )
    ) {
      console.log(
        `  ${type}\tcount=${entry.count}\tself=${fmtBytes(entry.self)}`,
      );
    }
    reportCompactTopFamilies(analysis.familyTotals, Math.min(top, 12));
  }

  console.log('\n# growth');
  for (let i = 1; i < analyses.length; i++) {
    const prev = analyses[i - 1];
    const cur = analyses[i];
    const nodeDelta = cur.snapshot.nodeCount - prev.snapshot.nodeCount;
    const edgeDelta = cur.snapshot.edgeCount - prev.snapshot.edgeCount;
    const selfDelta = cur.totalSelf - prev.totalSelf;
    console.log(
      `${prev.snapshot.base} -> ${cur.snapshot.base}: nodes=${
        nodeDelta >= 0 ? '+' : ''
      }${nodeDelta}, edges=${edgeDelta >= 0 ? '+' : ''}${edgeDelta}, self=${
        fmtSigned(selfDelta)
      }`,
    );
    console.log('  suspicious_growth:');
    const growthRows = diffHeapFamilies(prev, cur).slice(0, 10);
    if (growthRows.length === 0) {
      console.log('    (none)');
    } else {
      for (const row of growthRows) {
        console.log(
          `    ${sanitizeClassName(row.family, 120)}\tcount=${
            row.countDelta >= 0 ? '+' : ''
          }${row.countDelta}\tself=${fmtSigned(row.selfDelta)}`,
        );
      }
    }
  }
  console.log();
}

function sanitizeClassName(name, maxLen = 96) {
  return fmtClass(String(name).replace(/\s+/g, ' '), maxLen);
}

function optimizationHintForType(type, topFamilies) {
  const familyText = topFamilies.map((row) => row.k).join(' ');
  switch (type) {
    case 'string':
    case 'concatenated string':
      if (
        /__init_card_bundle__|function\(require,module,exports|sourceMappingURL|sourcemap/i
          .test(familyText)
      ) {
        return 'Large retained bundle/source strings. Check duplicated card runtimes, code-split heavy modules, remove embedded source/source maps from production bundles, and make sure old cards are destroyed.';
      }
      if (
        /\{|\[|recommend_id|response|log|alog|trace|base64/i.test(familyText)
      ) {
        return 'Large retained payload/log strings. Avoid storing raw responses or logs in long-lived state; keep parsed minimal fields and clear buffers/caches on destroy.';
      }
      return 'Reduce long-lived strings: avoid keeping raw JSON, logs, base64, or concatenated payloads after render; trim caches and prefer ids/minimal fields.';
    case 'closure':
      return 'Many closures usually mean listeners, observers, timers, promises, or per-render callbacks are retained. Remove subscriptions/timers on destroy and avoid closures that capture card/component instances in globals or sharedData.';
    case 'object':
      return 'Object memory is often business state, components, stores, controllers, maps, or SDK instances. Inspect the named families, clear page-scoped stores, and do not put component/controller instances into sharedData/global registries.';
    case 'array':
      return 'Arrays point to lists, queues, observer collections, logs, or cached payloads. Cap list/cache sizes, clear queues/listeners on destroy, and virtualize long UI lists.';
    case 'native':
      return 'Native/runtime nodes are usually VM metadata backing functions, closures, shapes, promises, and scopes. Optimize the owning JS objects: reduce duplicate bundle loads, function count, and retained closures; use diff snapshots to confirm growth.';
    case 'object shape':
    case 'hidden':
    case 'code':
      return 'Engine metadata follows object/function diversity. Stabilize object shapes, reduce dynamically created classes/functions, and focus on the JS families that own this metadata.';
    case 'synthetic':
      return 'Synthetic roots are snapshot bookkeeping, not an optimization target.';
    case 'regexp':
      return 'RegExp memory is usually small; if large, reuse compiled patterns and avoid retaining generated regex collections.';
    case 'symbol':
      return 'Symbols are usually negligible; investigate only if they grow across snapshots.';
    default:
      return 'Use the Top families and retainer paths to identify the long-lived holder, then clear or bound the owning cache/store/listener lifecycle.';
  }
}

function reportNodeTypes() {
  const totalSelf = snapshot.totalSelfSize();
  const byType = new Map();
  const byTypeFamily = new Map();

  for (let i = 0; i < nodeCount; i++) {
    const type = nodeTypeName(i);
    const self = nodeSelfSize(i);
    const family = snapshot.classOf(i);

    let typeRec = byType.get(type);
    if (!typeRec) {
      typeRec = { count: 0, selfSize: 0 };
      byType.set(type, typeRec);
    }
    typeRec.count++;
    typeRec.selfSize += self;

    let families = byTypeFamily.get(type);
    if (!families) {
      families = new Map();
      byTypeFamily.set(type, families);
    }
    let familyRec = families.get(family);
    if (!familyRec) {
      familyRec = { count: 0, selfSize: 0 };
      families.set(family, familyRec);
    }
    familyRec.count++;
    familyRec.selfSize += self;
  }

  const rows = [...byType.entries()]
    .map(([type, rec]) => ({
      type,
      count: rec.count,
      selfSize: rec.selfSize,
      share: totalSelf > 0 ? rec.selfSize / totalSelf : 0,
    }))
    .sort((a, b) => b.selfSize - a.selfSize);

  console.log('=== Node types by aggregate self_size ===');
  console.log('count     | self_size        | share  | type');
  console.log('----------+------------------+--------+--------------------');
  for (const r of rows) {
    console.log(
      `${String(r.count).padStart(9)} | ${
        fmtBytes(r.selfSize).padStart(16)
      } | ${(r.share * 100).toFixed(1).padStart(5)}% | ${r.type}`,
    );
  }
  console.log();

  console.log('=== Top families by node type (Top 3 each) ===');
  for (const typeRow of rows) {
    const familyRows = [
      ...(byTypeFamily.get(typeRow.type) ?? new Map()).entries(),
    ]
      .map(([k, rec]) => ({ k, count: rec.count, selfSize: rec.selfSize }))
      .sort((a, b) => b.selfSize - a.selfSize)
      .slice(0, 3);

    console.log(
      `## ${typeRow.type} (${typeRow.count} nodes, ${
        fmtBytes(typeRow.selfSize)
      }, ${(typeRow.share * 100).toFixed(1)}%)`,
    );
    for (let i = 0; i < familyRows.length; i++) {
      const r = familyRows[i];
      console.log(
        `  ${i + 1}. count=${String(r.count).padStart(6)} self=${
          fmtBytes(r.selfSize).padStart(10)
        } ${sanitizeClassName(r.k)}`,
      );
    }
    console.log(
      `  Optimize: ${optimizationHintForType(typeRow.type, familyRows)}`,
    );
  }
  console.log();
}

function reportGlobals() {
  if (globalIndex < 0) {
    console.log('=== Globals ===\n(Lynx global not found; skipping)\n');
    return;
  }

  // Collect all direct property children of global; we use them as a
  // "boundary" so reachable-size of one global property never pierces
  // into a sibling property. This yields a much more honest per-global
  // size estimate.
  const propChildren = [];
  const childSet = new Set();
  forEachEdge(globalIndex, (etype, name, to) => {
    if (etype !== 'property') return;
    if (name === '__proto__') return;
    propChildren.push({ name, to });
    childSet.add(to);
  });
  childSet.add(globalIndex); // never walk back into global

  const rows = [];
  for (const child of propChildren) {
    // Allow walking INTO `child.to` itself; block all OTHER siblings.
    const blocked = new Set(childSet);
    blocked.delete(child.to);
    const { size, count, truncated } = reachableSize(
      child.to,
      200_000,
      blocked,
    );
    rows.push({
      name: child.name,
      klass: classifyGlobal(child.name),
      type: nodeTypeName(child.to),
      self: nodeSelfSize(child.to),
      reachable: size,
      reachableNodes: count,
      truncated,
      to: child.to,
    });
  }

  rows.sort((a, b) => b.reachable - a.reachable);

  console.log('=== globalThis properties (sorted by reachable size) ===');
  console.log(
    'flag    | name                                 | type      | self      | reachable(upper) | nodes',
  );
  console.log(
    '--------+--------------------------------------+-----------+-----------+------------------+------',
  );
  for (const r of rows.slice(0, top)) {
    const flag = r.klass === 'LYNX'
      ? 'LYNX   '
      : r.klass === 'BUILTIN'
      ? 'builtin'
      : '***3P  ';
    console.log(
      `${flag} | ${r.name.padEnd(36).slice(0, 36)} | ${r.type.padEnd(9)} | ${
        fmtBytes(r.self).padStart(9)
      } | ${
        (fmtBytes(r.reachable) + (r.truncated ? '*' : '')).padStart(16)
      } | ${r.reachableNodes}`,
    );
  }
  console.log(
    '\nLegend: LYNX    = sanctioned Lynx global (not a leak candidate).\n'
      + '        builtin = ECMAScript / runtime intrinsic (not a leak candidate).\n'
      + '        ***3P   = third-party / business code. LEAK CANDIDATE.\n'
      + "        '*' on reachable size means BFS was truncated; true size may be larger.\n"
      + '        Reachable-size walk treats sibling global properties as boundaries,\n'
      + '        so the number reflects what is held EXCLUSIVELY through this global.\n',
  );
}

function reportMultiApps() {
  if (globalIndex < 0) {
    console.log('=== multiApps ===\n(Lynx global not found; skipping)\n');
    return null;
  }
  let multiAppsNode = -1;
  forEachEdge(globalIndex, (etype, name, to) => {
    if (etype === 'property' && name === 'multiApps') multiAppsNode = to;
  });
  if (multiAppsNode < 0) {
    console.log('=== multiApps ===\n(multiApps not reachable)\n');
    return;
  }
  console.log('=== multiApps (each entry = one Lynx page / card) ===');
  const pages = [];
  forEachEdge(multiAppsNode, (etype, name, to) => {
    // multiApps keys can appear as either "property" (string keys like "0",
    // "1", "2") or "element" (numeric-index edges). Both are legitimate.
    if (etype !== 'property' && etype !== 'element') return;
    // Skip V8 internals / prototype chain edges.
    if (name === '__proto__' || name === 'map' || name === 'properties') return;
    const { size, count, truncated } = reachableSize(to);
    pages.push({ appId: name, node: to, size, count, truncated });
  });
  pages.sort((a, b) => b.size - a.size);
  if (pages.length === 0) {
    console.log('  (multiApps is empty -- no live pages)');
  } else {
    for (const p of pages) {
      console.log(
        `  app#${p.appId}  node=${p.node} id=${nodeId(p.node)} reachable=${
          fmtBytes(p.size)
        }${p.truncated ? '*' : ''} nodes=${p.count}`,
      );
    }
  }
  console.log(
    '\nNote: if destroyCard(id) has been called on a page but its entry still\n'
      + 'appears here, the page is LEAKED. Usual culprits are closures kept\n'
      + 'alive by sharedData, shareDataSubject, GlobalEventEmitter listeners,\n'
      + 'setInterval timers, or napiLoaderOnRT<N> scopes.\n',
  );
  return pages;
}

function reportSharedData(multiAppsPages) {
  if (globalIndex < 0) {
    console.log('=== sharedData / shareDataSubject cross-page references ===');
    console.log('(Lynx global not found; skipping)\n');
    return;
  }
  let sharedDataNode = -1;
  let subjectNode = -1;
  forEachEdge(globalIndex, (etype, name, to) => {
    if (etype !== 'property') return;
    if (name === 'sharedData') sharedDataNode = to;
    else if (name === 'shareDataSubject') subjectNode = to;
  });

  const pageNodes = new Map(); // to node -> appId
  for (const p of multiAppsPages ?? []) pageNodes.set(p.node, p.appId);

  console.log('=== sharedData / shareDataSubject cross-page references ===');

  // Build a set of node indices that are descendants of each multiApps entry.
  // If a value inside sharedData/shareDataSubject reaches any of those,
  // that is a cross-page leak.
  //
  // To keep the cost reasonable we build, for each page, its reachable set
  // (already capped above) and tag node indices by page id. Then we walk
  // sharedData / shareDataSubject and look up the tags.
  const tag = new Int32Array(nodeCount); // 0 = untagged, else stringId+1 (we use pageIndex+1)
  if (multiAppsPages) {
    for (let pi = 0; pi < multiAppsPages.length; pi++) {
      const p = multiAppsPages[pi];
      const visited = new Uint8Array(nodeCount);
      const stack = [p.node];
      visited[p.node] = 1;
      let budget = 200_000;
      while (stack.length && budget-- > 0) {
        const n = stack.pop();
        if (!tag[n]) tag[n] = pi + 1;
        forEachEdge(n, (etype, _name, to) => {
          if (etype === 'weak') return;
          if (!visited[to]) {
            visited[to] = 1;
            stack.push(to);
          }
        });
      }
    }
  }

  const findings = [];
  const walk = (rootNode, rootLabel) => {
    if (rootNode < 0) return;
    const visited = new Uint8Array(nodeCount);
    const stack = [{ n: rootNode, path: [rootLabel] }];
    visited[rootNode] = 1;
    let budget = 200_000;
    while (stack.length && budget-- > 0) {
      const { n, path } = stack.pop();
      const t = tag[n];
      if (t && n !== rootNode) {
        // Skip V8-internal "shape" / "map" / prototype edges: these are
        // JS engine bookkeeping shared between many objects, not real
        // business references, so they create false positives.
        const nType = nodeTypeName(n);
        if (nType === 'object shape' || nType === 'hidden') continue;
        const lastEdge = path[path.length - 1];
        if (
          lastEdge === 'map'
          || lastEdge === '__proto__'
          || lastEdge === 'prototype'
          || lastEdge === 'constructor'
          || lastEdge === 'shape'
          || lastEdge === 'properties'
        ) {
          continue;
        }
        findings.push({
          pageId: multiAppsPages[t - 1].appId,
          path: path.slice(0, 12),
          nodeName: nodeName(n),
          nodeType: nType,
        });
        continue; // don't recurse further into the leaked subtree
      }
      forEachEdge(n, (etype, name, to) => {
        if (etype === 'weak') return;
        if (visited[to]) return;
        visited[to] = 1;
        stack.push({ n: to, path: path.concat(name) });
      });
    }
  };

  walk(sharedDataNode, 'sharedData');
  walk(subjectNode, 'shareDataSubject');

  if (findings.length === 0) {
    console.log('  (no cross-page references found)\n');
    return;
  }
  // Dedup by first path element + pageId to avoid spamming.
  const dedup = new Map();
  for (const f of findings) {
    const key = `${f.pageId}|${f.path.join('.')}`;
    if (!dedup.has(key)) dedup.set(key, f);
  }
  const list = [...dedup.values()].slice(0, top);
  for (const f of list) {
    console.log(
      `  app#${f.pageId} <- ${
        f.path.join(' -> ')
      }   (${f.nodeType} "${f.nodeName}")`,
    );
  }
  console.log(
    `\n  Total cross-page findings: ${findings.length} (showing ${list.length}).\n`
      + '  Any finding above means a Lynx page (multiApps entry) is being\n'
      + '  retained by a value that business code wrote into sharedData or\n'
      + '  shareDataSubject.\n'
      + '\n'
      + '  HOW TO INTERPRET:\n'
      + '  - If there is only ONE live page in multiApps, a finding that points\n'
      + '    back at it may be legitimate (the current page registered itself).\n'
      + '  - If there are MULTIPLE pages and sharedData reaches page X while the\n'
      + '    current page is Y, page X is almost certainly LEAKED -- the business\n'
      + '    code stored a closure/component/DOM reference from page X into a key\n'
      + '    of sharedData or registered an observer via shareDataSubject that\n'
      + '    was never removed in destroy().\n',
  );
}

function reportClasses() {
  const rows = [
    ...aggregateFamilies(snapshot, { includeIds: false, skipSynthetic: true })
      .entries(),
  ]
    .map(([k, v]) => ({ k, count: v.count, selfSize: v.self }))
    .sort((a, b) => b.selfSize - a.selfSize);
  console.log('=== Top classes by aggregate self_size ===');
  console.log('count     | self_size        | type:name');
  console.log(
    '----------+------------------+----------------------------------',
  );
  for (const r of rows.slice(0, top)) {
    console.log(
      `${String(r.count).padStart(9)} | ${
        fmtBytes(r.selfSize).padStart(16)
      } | ${r.k}`,
    );
  }
  console.log();
}

function reportRetainers() {
  const incoming = buildIncoming(snapshot);

  console.log('=== Retainer paths ===');
  for (const targetName of targetNames) {
    const matches = [];
    for (let i = 0; i < nodeCount; i++) {
      if (nodeName(i) === targetName) matches.push(snapshot.nodeInfo(i));
    }

    console.log(`\n## ${targetName} matches=${matches.length}`);
    let shown = 0;
    for (const node of matches) {
      if (
        !['object', 'closure', 'array', 'regexp', 'native'].includes(node.type)
      ) {
        continue;
      }

      const usefulIncoming = incoming[node.ord]
        .map((edge) => ({ edge, from: snapshot.nodeInfo(edge.from) }))
        .filter(({ edge }) => !isNoiseEdge(edge))
        .filter(({ edge, from }) =>
          !isNoiseNode(from) || isLongLivedHolder(from, edge)
        );

      if (usefulIncoming.length === 0) continue;

      console.log(
        `target ${node.type}:${node.name} ord=${node.ord} id=${node.id} self=${node.self}`,
      );
      for (const item of usefulIncoming.slice(0, 6)) {
        console.log(
          `  incoming ${item.from.type}:${item.from.name} --[${item.edge.type}:${item.edge.name}]--> ${node.type}:${node.name}`,
        );
      }

      const path = pathToHolder(snapshot, incoming, node.ord);
      if (path) {
        console.log('  path_to_holder:');
        for (const step of path) {
          console.log(
            `    ${step.from.type}:${step.from.name} --[${step.edge.type}:${step.edge.name}]--> ${step.to.type}:${step.to.name}`,
          );
        }
      }

      shown++;
      if (shown >= top) break;
    }
  }
  console.log();
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

reportSummary();

let multiAppsPages = null;
if (mode === 'all' || mode === 'summary' || mode === 'types') reportNodeTypes();
if (mode === 'all' || mode === 'globals') reportGlobals();
if (mode === 'all' || mode === 'multiapps' || mode === 'shared') {
  multiAppsPages = reportMultiApps();
}
if (mode === 'all' || mode === 'shared') reportSharedData(multiAppsPages);
if (mode === 'all' || mode === 'classes') reportClasses();
if (mode === 'retainers') reportRetainers();
