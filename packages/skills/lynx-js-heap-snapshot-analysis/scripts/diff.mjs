#!/usr/bin/env node
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
// Lynx Heap Snapshot Diff (2 or 3 snapshots)
//
// Compares heap snapshots taken at different lifecycle points to find
// objects that were created during an intermediate step and NEVER freed
// after returning to the baseline.
//
// Typical usage: the "A / B / C" workflow.
//
//   A = baseline (e.g. just-launched Lynx runtime, nothing opened yet)
//   B = after-open (e.g. page B is currently pushed and visible)
//   C = after-close (e.g. page B has been popped; we are back at A's state)
//
//   Healthy runtime:      C ≈ A in every class / id.
//   Leaked page:          C contains objects that first appeared in B
//                         and are still alive in C. Those ids are printed.
//
// Two-snapshot mode (A, B) is supported too: it reports everything B
// added relative to A and everything A dropped relative to B. Use this
// when you cannot capture C, or when you just want to see what opening
// a page costs.
//
// Usage:
//   node diff.mjs <A> <B>            # 2-way
//   node diff.mjs <A> <B> <C>        # 3-way (leaks = in C, not in A, (ideally) appeared by B)
//   node diff.mjs <A> <B> [<C>] \
//       [--top=50]                   # how many rows per section
//       [--minBytes=1024]            # ignore classes smaller than this
//       [--warnClassBytes=102400]    # warn when a single class exceeds
//       [--warnNodeBytes=51200]      # warn when a single node exceeds
//       [--warnTotalShare=0.10]      # warn when class > 10% of heap
//       [--ids]                      # print sample leaked node ids
//
// All snapshots must be raw V8 .heapsnapshot JSON (same format as
// analyze.mjs). For very large files, raise Node's heap:
//   node --max-old-space-size=8192 diff.mjs ...

import { argv, exit } from 'node:process';
import {
  addedNodes,
  aggregateFamilies,
  classDiff,
  fmtBytes,
  fmtClass,
  fmtSigned,
  leakedThroughCycle,
  loadSnapshot,
} from './snapshot-lib.mjs';

// ---------------------------------------------------------------------------
// CLI parsing
// ---------------------------------------------------------------------------

const args = argv.slice(2);
const positional = [];
const opts = {
  top: 50,
  minBytes: 1024,
  warnClassBytes: 100 * 1024, // 100 KB aggregate
  warnNodeBytes: 50 * 1024, // 50 KB single node
  warnTotalShare: 0.10, // 10% of total heap
  ids: false,
};
for (const a of args) {
  if (a.startsWith('--top=')) opts.top = Number(a.slice(6));
  else if (a.startsWith('--minBytes=')) opts.minBytes = Number(a.slice(11));
  else if (a.startsWith('--warnClassBytes=')) {
    opts.warnClassBytes = Number(a.slice(17));
  } else if (a.startsWith('--warnNodeBytes=')) {
    opts.warnNodeBytes = Number(a.slice(16));
  } else if (a.startsWith('--warnTotalShare=')) {
    opts.warnTotalShare = Number(a.slice(17));
  } else if (a === '--ids') opts.ids = true;
  else if (a === '-h' || a === '--help') {
    console.error(
      'usage: node diff.mjs <A> <B> [<C>] [--top=N] [--minBytes=N]\n'
        + '                    [--warnClassBytes=N] [--warnNodeBytes=N]\n'
        + '                    [--warnTotalShare=F] [--ids]',
    );
    exit(0);
  } else positional.push(a);
}

if (positional.length < 2 || positional.length > 3) {
  console.error(
    'error: expected 2 or 3 snapshot files, got ' + positional.length,
  );
  exit(1);
}

const [pathA, pathB, pathC] = positional;

// ---------------------------------------------------------------------------
// Report formatters
// ---------------------------------------------------------------------------

function reportSummary(snaps) {
  console.log('=== Snapshots ===');
  for (const [label, s] of snaps) {
    console.log(
      `  ${label}: ${s.path}\n      nodes=${s.nodeCount}   total_self_size=${
        fmtBytes(s.totalSelfSize())
      }`,
    );
  }
  console.log();
}

function reportClassDiff(header, aggL, aggR, totalR) {
  const rows = classDiff(aggL, aggR)
    .filter(
      (r) =>
        Math.abs(r.selfDelta) >= opts.minBytes || Math.abs(r.countDelta) > 0,
    )
    .sort((a, b) => b.selfDelta - a.selfDelta);

  console.log(`=== ${header} ===`);
  if (rows.length === 0) {
    console.log('  (no meaningful differences above threshold)\n');
    return [];
  }
  console.log(
    '  Δcount   | Δself             | left.count | right.count | class',
  );
  console.log(
    '  ---------+-------------------+------------+-------------+----------------------------------',
  );
  for (const r of rows.slice(0, opts.top)) {
    const warn = Math.abs(r.selfDelta) >= opts.warnClassBytes
        || (totalR > 0 && r.selfRight / totalR >= opts.warnTotalShare)
      ? '!!'
      : '  ';
    console.log(
      `${warn}${
        String(r.countDelta >= 0 ? '+' + r.countDelta : r.countDelta).padStart(
          7,
        )
      } | ${fmtSigned(r.selfDelta).padStart(17)} | ${
        String(r.countLeft).padStart(10)
      } | ${String(r.countRight).padStart(11)} | ${fmtClass(r.klass)}`,
    );
  }
  console.log(
    "\n  '!!' marks classes whose delta >= "
      + fmtBytes(opts.warnClassBytes)
      + ' OR whose RIGHT-side share of total heap >= '
      + (opts.warnTotalShare * 100).toFixed(0)
      + '%.\n',
  );
  return rows;
}

function reportLeakedIds(label, snap, nodeIdxArr) {
  // Bucket leaked node indices by class.
  const buckets = new Map(); // class -> { count, self, sampleIds[] }
  for (const i of nodeIdxArr) {
    const k = snap.classOf(i);
    let rec = buckets.get(k);
    if (!rec) {
      rec = { count: 0, self: 0, sampleIds: [], maxSelf: 0 };
      buckets.set(k, rec);
    }
    rec.count += 1;
    rec.self += snap.selfSize[i];
    if (snap.selfSize[i] > rec.maxSelf) rec.maxSelf = snap.selfSize[i];
    if (rec.sampleIds.length < 5) rec.sampleIds.push(snap.ids[i]);
  }
  const rows = [...buckets.entries()]
    .map(([klass, v]) => ({ klass, ...v }))
    .filter((r) => r.self >= opts.minBytes)
    .sort((a, b) => b.self - a.self);

  console.log(`=== ${label} ===`);
  if (rows.length === 0) {
    console.log('  (none above threshold)\n');
    return;
  }
  console.log(
    '  count    | self total        | max self   | class'
      + (opts.ids ? '   | sample ids' : ''),
  );
  console.log(
    '  ---------+-------------------+------------+----------------------------------'
      + (opts.ids ? '---+-----------' : ''),
  );
  for (const r of rows.slice(0, opts.top)) {
    const warn = r.self >= opts.warnClassBytes ? '!!' : '  ';
    const idSample = opts.ids ? '  | ' + r.sampleIds.join(',') : '';
    console.log(
      `${warn}${String(r.count).padStart(7)} | ${
        fmtBytes(r.self).padStart(17)
      } | ${fmtBytes(r.maxSelf).padStart(10)} | ${
        fmtClass(r.klass)
      }${idSample}`,
    );
  }
  console.log();
}

function reportBigNodes(label, snap) {
  const rows = [];
  for (let i = 0; i < snap.nodeCount; i++) {
    if (snap.selfSize[i] >= opts.warnNodeBytes) {
      rows.push({
        id: snap.ids[i],
        klass: snap.classOf(i),
        self: snap.selfSize[i],
      });
    }
  }
  rows.sort((a, b) => b.self - a.self);
  console.log(
    `=== ${label}: individual nodes >= ${fmtBytes(opts.warnNodeBytes)} ===`,
  );
  if (rows.length === 0) {
    console.log('  (none)\n');
    return;
  }
  console.log('  !! self      | id       | class');
  console.log('  ------------+----------+----------------------------------');
  for (const r of rows.slice(0, opts.top)) {
    console.log(
      `  ${fmtBytes(r.self).padStart(10)} | ${String(r.id).padStart(8)} | ${
        fmtClass(r.klass)
      }`,
    );
  }
  console.log();
}

// ---------------------------------------------------------------------------
// Main dispatch
// ---------------------------------------------------------------------------

let A;
let B;
let C;
try {
  A = loadSnapshot(pathA, { keepGraph: false });
  B = loadSnapshot(pathB, { keepGraph: false });
  C = pathC ? loadSnapshot(pathC, { keepGraph: false }) : null;
} catch (error) {
  console.error(error.message || String(error));
  exit(1);
}

const snaps = C ? [['A', A], ['B', B], ['C', C]] : [['A', A], ['B', B]];
reportSummary(snaps);

const aggA = aggregateFamilies(A);
const aggB = aggregateFamilies(B);
const aggC = C ? aggregateFamilies(C) : null;

const totalA = A.totalSelfSize();
const totalB = B.totalSelfSize();
const totalC = C ? C.totalSelfSize() : 0;

console.log(
  `Heap totals:  A=${fmtBytes(totalA)}   B=${fmtBytes(totalB)}`
    + (C ? `   C=${fmtBytes(totalC)}` : '')
    + '\n'
    + (C
      ? `Net after cycle: C - A = ${
        fmtSigned(totalC - totalA)
      }   (healthy: ~0)\n`
      : `Delta B - A = ${fmtSigned(totalB - totalA)}\n`),
);

// Always show B - A so the user sees what opening page B costs.
reportClassDiff(
  'Class diff: B - A  (what opening B added)',
  aggA,
  aggB,
  totalB,
);

if (C) {
  reportClassDiff(
    'Class diff: C - A  (what survived after closing B -- LEAK CANDIDATES)',
    aggA,
    aggC,
    totalC,
  );
  reportClassDiff(
    'Class diff: C - B  (what opening->closing actually released)',
    aggB,
    aggC,
    totalC,
  );

  // The authoritative leak list: objects in C that did not exist in A
  // but existed in B. By construction these were born during B's session
  // and the GC failed to reclaim them when returning to the baseline.
  const leakedIdx = leakedThroughCycle(A, B, C);
  reportLeakedIds(
    `Leaked objects (in C, absent in A, first seen in B) -- ${leakedIdx.length} nodes`,
    C,
    leakedIdx,
  );
} else {
  // 2-way only: treat everything added in B as "suspect" if the user
  // believes B should have been fully temporary.
  const addedIdx = addedNodes(A, B);
  reportLeakedIds(
    `Added in B (not present in A) -- ${addedIdx.length} nodes`,
    B,
    addedIdx,
  );
}

// Oversize warnings are independent of diff: print them for every snapshot.
for (const [label, s] of snaps) reportBigNodes(`Size warning -- ${label}`, s);

// Bottom-line verdict for 3-way runs.
if (C) {
  const netBytes = totalC - totalA;
  const netShare = totalA > 0 ? netBytes / totalA : 0;
  let verdict;
  if (netBytes <= opts.minBytes && netShare < 0.01) {
    verdict = 'HEALTHY: C is within noise of A; GC fully reclaimed page B.';
  } else if (netShare < 0.05) {
    verdict =
      'MINOR: small residue after cycle (<5% of A). Could be caches; worth a glance.';
  } else if (netShare < 0.25) {
    verdict =
      "SUSPECT: noticeable residue after cycle. Examine the 'Leaked objects' table.";
  } else {
    verdict =
      'LEAK: major residue after cycle. Business code is almost certainly retaining page B.';
  }
  console.log(`=== Verdict ===\n  ${verdict}\n`);
}
