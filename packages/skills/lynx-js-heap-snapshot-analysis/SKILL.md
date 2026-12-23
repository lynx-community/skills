---
name: lynx-js-heap-snapshot-analysis
description: Analyzes one or compares multiple Lynx JS heap snapshots (V8 .heapsnapshot JSON from Chrome DevTools Memory tab or Lynx DevTool CDP) to find leaks, page/card lifecycle residue, retainer chains, node-type/class hotspots, and size hotspots. Applies when the user supplies Heap-*.txt / *.heapsnapshot files, asks to compare before/during/after snapshots, requests Lynx memory or leak diagnosis, mentions page-not-destroyed or multiApps/sharedData/shareDataSubject retainers, or wants DevTool to capture snapshots automatically. Does not apply to native C++ profilers, ASAN/tombstone, or dumpsys meminfo.
---

# Lynx Heap Snapshot Analyzer

This skill is the user-facing entrypoint for Lynx page/card JS memory analysis.
It covers both cases: the user already has heap snapshots, or the agent must
capture them through the `agent-lynx` CLI first. Do not create another heap
parser here; capture with the `agent-lynx` CLI when needed, analyze Lynx heap
semantics with the bundled `scripts/analyze.mjs` and `scripts/diff.mjs`, then
correlate findings with source code when source is available.

Examples use the `agent-lynx` CLI on `PATH`. If `command -v agent-lynx` fails,
use `npx` instead:

```bash
npx --yes agent-lynx <command> [options]
```

This skill does not provide a local `scripts/index.mjs` entry.

A Lynx JavaScript heap snapshot is the same JSON dump you get from Chrome
DevTools -> Memory -> "Take heap snapshot", or from Lynx DevTool via CDP
`HeapProfiler.takeHeapSnapshot`. The file usually lands as
`Heap-<timestamp>.txt` or `*.heapsnapshot` and is too large (>=1 MB, often tens
of MB) to drop verbatim into the model context, so always pre-digest it with
the bundled analyzer and reason on the digest.

The goal of this skill is to answer, in order:

1. **Are there pages that should have been destroyed but are still live?**
   (leaked `multiApps["<id>"]`)
2. **Which globals are hoarding memory?** (business or third-party values on
   `globalThis` are suspect.)
3. **Is `sharedData` / `shareDataSubject` transitively keeping a destroyed page
   alive?** — the most common application-side leak.
4. **Which node types, object families, and classes dominate the heap
   overall?** (useful when none of the above obvious leaks exist.)
5. **Did objects created during an operation survive after cleanup?**
6. **Which long-lived holder keeps a suspicious object reachable?**
7. **Is the evidence enough for `likely leaking`, `high memory hotspot found`,
   `no obvious issue found`, or `insufficient evidence`?**

---

## When to invoke

Trigger this skill when **any** of the following apply:

- User attaches a file named like `Heap-*.txt`, `*.heapsnapshot`, or pastes
  JSON whose top-level keys are `snapshot`, `nodes`, `edges`, `strings`.
- User attaches **two or three** heap-snapshot files (typical filenames:
  `Heap-A.heapsnapshot` / `Heap-B.*` / `Heap-C.*`, or several
  `Heap-<timestamp>.txt` files captured minutes apart). In this case use the
  **A/B/C diff workflow** documented below, not single-snapshot analysis.
- User mentions heap snapshots, memory leaks, page-not-destroyed issues,
  `multiApps` growth, `sharedData` or `shareDataSubject` leaks, retained-size
  or retainer-chain questions, or comparing before/during/after snapshots.
- User asks for Lynx JS memory diagnosis, high memory usage analysis, automatic
  snapshot capture with the `agent-lynx` CLI, or source-code correlation for a
  heap finding.

Do **not** invoke this skill for native (C++) memory profilers, tombstone /
ASAN reports, or Android `dumpsys meminfo` output — those need other tooling.

---

## Snapshot format

Heap snapshots are single large JSON files with flat `nodes`, `edges`, and
`strings` arrays. Do not read them whole into context. For raw schema details,
analyzer internals, or example output, read
[Snapshot format and script internals](references/snapshot-format-and-scripts.md).

The analyzer expects Lynx heap object-graph JSON, not every file with a
heap-like extension. If required graph fields are missing, report the
`Incompatible snapshot ...` error instead of guessing. If `lynx_global` is
`NOT FOUND`, explain that Lynx root detection failed in this dump: skip
root-specific `globals`, `multiApps`, and `sharedData` conclusions, then use
`summary`, `types`, `classes`, `diff.mjs`, and `retainers` mode for
snapshot-wide evidence.

---

## Lynx-specific roots

In a Lynx JS runtime, `globalThis` hosts a fixed set of sanctioned objects.
**Anything that is not in this list and is not an ECMAScript / runtime builtin
is a third-party or application global and therefore a leak candidate.**

Sanctioned Lynx globals (authoritative list):

| Global                                                 | Role                                 |
| ------------------------------------------------------ | ------------------------------------ |
| `nativeConsole`, `console`                             | Logging bridge                       |
| `SystemInfo`                                           | Device / platform info               |
| `TextCodecHelper`                                      | Text encoder/decoder bridge          |
| `LynxJSBI`                                             | JSB (JS-Bridge Interface) dispatcher |
| `LynxSDKCore`                                          | SDK core handle                      |
| `TaroLynx`                                             | Taro runtime hook                    |
| `regeneratorRuntime`                                   | Async/generator polyfill             |
| `multiApps`                                            | Map of `appId -> App` — one per page |
| `currentAppId`, `currentDebugAppId`                    | Which page is active                 |
| `groupId`                                              | Runtime group id                     |
| `enableDebugMode`, `bundleSupportLoadScript`           | Feature flags                        |
| `globComponentRegistPath`, `globDynamicComponentEntry` | Dynamic component routing            |
| `sharedData`, `shareDataSubject`                       | Cross-page shared bag + pub/sub      |
| `napiLoaderOnRT<N>`, `napiRestrictedLoader<N>`         | NAPI loader, one per runtime         |
| `napiSharedMarker`                                     | Shared NAPI marker                   |

Anything else on `globalThis` (for example, a third-party SDK that did
`window.xxx = ...`) is a leak candidate and will be flagged with `***3P` in the
analyzer output.

### Why `multiApps` matters

`multiApps[id]` is the **root reference** for one Lynx page / card. Lifecycle
in pseudo-code:

```js
// load (simplified from the runtime):
nativeGlobal.multiApps[id] = new ReactApp(...);
nativeGlobal.currentAppId = id;

// destroy:
function destroyCard(id) {
  nativeGlobal.multiApps[id].destroy();
  delete nativeGlobal.multiApps[id];
}
```

So **every live entry of `multiApps` is a live page**. If the user pushed N
pages and popped N pages but memory keeps growing, `multiApps` should be empty
(or contain only the active page). Any stale id here is a leaked page.

### Why `sharedData` / `shareDataSubject` deserves a dedicated check

`lynx.setSharedData(key, value)` stores `value` directly under
`nativeGlobal.sharedData[key]`. It also notifies every registered observer
through `shareDataSubject`.

Application code frequently misuses this by storing:

- a component instance / element from page A,
- a closure that captures `this` of page A,
- an observer callback registered by page A that is **never removed** in
  `destroy()`.

When page A is later destroyed, `multiApps[A]` is deleted, but
`sharedData[key]` still reaches into page A's object graph and keeps it alive.
This is the most common Lynx memory leak pattern.

The analyzer's `--mode=shared` walks from `sharedData` and `shareDataSubject`
and reports any path that re-enters a `multiApps[*]` subtree, filtering out V8
internal shape/map edges to avoid false positives.

---

## Workflow

### 0. Mandatory preflight gate

Before running **any** tool (`list-clients`, `list-sessions`, `cdp`,
`take-heap-snapshot`, `analyze.mjs`, `diff.mjs`) or scanning local snapshot
directories, check whether the request already answers the preflight checklist.
If not, the first response must ask the missing items and then stop. Do not
silently pick a currently open Lynx session or a random local snapshot.
Required preflight checklist:

1. **Snapshot source**: automatic fresh capture with the `agent-lynx` CLI, or
   manual files with exact paths/attachments and lifecycle labels.
2. **Diagnosis mode**: high-memory hotspot (one current-state snapshot) or
   leak/lifecycle residue (prefer A/B/C: baseline, active, after-exit; at least
   two comparable snapshots).
3. **Target and lifecycle**: page/card name, how to enter and exit it, and what
   should remain alive afterward.
4. **Capture protocol**: whether best-effort GC is OK; for automatic leak
   capture, use an interactive confirmation before A, B, and C.
5. **Thread scope**: ask before defaulting to `background`; use `main` for
   main-thread JS/UI callback suspicion; capture both only with user agreement.
6. **Source and environment**: ask for local repo/source map/bundle map or code
   URL; for automatic capture also ask device/app/client and route/schema. If
   multiple sessions are found later, ask the user to choose instead of
   inferring from an unrelated URL.

```text
I need to confirm a few details before capturing/analyzing so I do not capture the wrong page or treat a hotspot as a leak:

1. Do you want me to capture new snapshots with the `agent-lynx` CLI, or analyze files you provide? If files are provided, share the paths and label their A/B/C lifecycle moments.
2. Are we investigating high memory usage, or whether memory leaks after exit? High-memory analysis needs one current-state snapshot; leak analysis preferably needs three snapshots: A before entering, B after reproducing, and C after exit.
3. How do we enter and exit the target page/card? Which pages are expected to remain alive after exit?
4. May I trigger best-effort GC before capture? Is the background thread enough, or should I also analyze the main thread?
5. Can you provide the source repository, local path, source map, or bundle map? If not, I can still perform snapshot-wide analysis.
```

Only proceed without asking when the user already answered these points or
explicitly asks you to use defaults / best effort. In that delegated case
choose automatic fresh capture, `background`, best-effort GC, no source
correlation, infer leak only from clear leak/growth/destroy language, and
report assumptions before running tools.

For explicit local snapshot paths, do not require DevTool capture details.
Confirm only the missing facts that affect interpretation: lifecycle labels,
whether snapshots are comparable, whether GC was run, and which target
constructors/functions need retainer inspection. If the user provides one
snapshot, classify only hotspots and retainers; do not claim a leak without
lifecycle evidence.

### 1. Capture snapshots with the `agent-lynx` CLI when selected

Use this path only after preflight selects automatic capture. For the full
capture procedure — session discovery, the QuickJS/debug global-switch
sequence, the `Runtime.enable` -> best-effort GC -> `take-heap-snapshot` order,
recovery from the `no chunks received or timed out` failure mode, the
main-thread fallback caveat, and how many snapshots to take for high-memory vs.
leak diagnosis — read
[Capturing snapshots with the `agent-lynx` CLI](references/capture-with-agent-lynx.md).

Keep captures in a timestamped temp directory and report exact paths, thread,
and lifecycle meaning for each snapshot. For high-memory diagnosis capture one
settled snapshot; for leak diagnosis run the interactive A/B/C capture
(`A-baseline`, `B-active`, `C-after-exit`).

### 2. Locate and label snapshots

Confirm the exact snapshot file path supplied by the user or saved during
capture. Never try to read the whole file into the model context — it is
routinely 1 MB – 100 MB.

For lifecycle diagnosis, label snapshots as A/B/C and say what each one means.
If the user supplies only two snapshots, state the lifecycle moments explicitly
and lower confidence.

Before comparing files, optionally run `shasum <snapshot...>` when the paths or
filenames are suspiciously similar. If two files have the same hash, report
that they are duplicates and do not treat them as a before/after comparison.

### 3. Run the analyzer

The analyzer is shipped alongside this skill:

```bash
node --max-old-space-size=8192 \
  <skill-dir>/scripts/analyze.mjs \
  <snapshot-path...> \
  [--mode=all|summary|types|globals|multiapps|shared|classes|retainers] \
  [--target=ConstructorOrFunctionName] \
  [--top=N]
```

Default `--mode=all` prints every section. For large snapshots or when you only
need one aspect, narrow the mode:

| Mode        | Answers                                                                                                                    |
| ----------- | -------------------------------------------------------------------------------------------------------------------------- |
| `summary`   | Did the snapshot parse? How big? Which node types dominate? With multiple snapshots, what grew between adjacent files?     |
| `types`     | Heap node-type totals, Top3 families per node type, and optimization hints.                                                |
| `globals`   | Which `globalThis.*` owns the most memory? Any 3P globals?                                                                 |
| `multiapps` | Which pages are live right now, sorted by retained size?                                                                   |
| `shared`    | Does `sharedData`/`shareDataSubject` transitively retain any page?                                                         |
| `classes`   | What types of objects dominate the heap overall?                                                                           |
| `retainers` | Which incoming edges and long-lived holder paths retain target names?                                                      |

The script writes plain text to `stdout`; paste that output into subsequent
reasoning. **Do not** attempt to parse the raw snapshot by hand with `Grep` /
`head` — the JSON is a single line and the record arrays are flat integers, so
line-based tools are essentially useless.

For high-memory-usage diagnosis, run `analyze.mjs` on the current snapshot with
`--mode=all --top=50`. Focus on top `globalThis` properties, `multiApps` size
and count, `sharedData` / `shareDataSubject` paths, node-type totals, Top3
families per node type, large classes, strings, arrays, ArrayBuffers, closures,
maps/sets, caches, and application objects. Classify the result as a hotspot
unless lifecycle evidence shows a leak.

For heap-summary coverage, run `--mode=all --top=50` first. If `lynx_global` is
`NOT FOUND`, explain that Lynx roots were unavailable in this dump and use the
`summary` / `types` / `classes` output plus `diff.mjs` for growth.

For a quick trend scan across multiple snapshots, run
`analyze.mjs A.heapsnapshot B.heapsnapshot C.heapsnapshot --mode=summary`. This
prints each file's node/type/family totals and an adjacent-pair
`suspicious_growth` section. Use it to choose suspect targets before running
`retainers` or the stronger lifecycle-aware `diff.mjs` A/B/C workflow.

When a class, constructor, or closure name is suspicious, inspect holder paths:

```bash
node --max-old-space-size=8192 \
  <skill-dir>/scripts/analyze.mjs \
  <snapshot-path> \
  --mode=retainers \
  --target=SomeService \
  --target=SomeManager
```

### 4. Interpret the digest

Walk through the output in this order:

1. **`summary`** — verify the snapshot parsed. If `lynx_global` is `NOT FOUND`,
   continue with snapshot-wide analysis; only Lynx root-specific sections are
   unavailable. Also read `Node types by aggregate self_size` and `Top families
   by node type` to identify whether the heap is dominated by strings,
   closures, objects, arrays, native VM metadata, or other families. With
   multiple snapshots, read the adjacent-pair `suspicious_growth` section to
   find families that keep increasing in count and `self_size`. If the script
   reports `Incompatible snapshot`, stop and ask for a Lynx heap object-graph
   JSON export.
2. **`types`** — for each large node type, use the Top3 families and
   optimization hint to decide the first action: trim raw strings/logs, remove
   retained closures/listeners, clear application stores/caches, or reduce
   duplicate bundle/runtime instances.
3. **`globals`** — scan for any row flagged `***3P`. These are third-party or
   application globals. For each: tell the user who probably set it (search the
   codebase for `globalThis.<name>` / `window.<name>` / `nativeGlobal.<name>`
   assignments) and whether its size is alarming relative to `total_self_size`
   from `summary`.
4. **`multiapps`** — compare the count of entries with what the user expects to
   be alive. Common verdicts:
   - `0` entries: runtime was fully torn down. Healthy.
   - `1` entry: normal single-page steady state.
   - `>1` AND the user only expects 1 active page: **leaked pages**. Each stale
     `app#<id>` is a whole leaked page (tens of KB to MBs).
5. **`shared`** — any finding here is a near-certain application-side leak **if
   there is more than one page**. For a single-page snapshot, it is usually
   just the current page registering itself; still double-check that the path
   does not obviously carry stale page state.
6. **`classes`** — if no obvious leak was found above, scan the top classes.
   Warning signs:
   - huge counts of `closure` nodes with the same function name (often a
     listener leak),
   - huge `string` aggregates (log buffers, accidentally retained responses),
   - `array` with millions of elements,
   - ReactLynx / Taro internal classes (`FiberNode`, `VNode`, etc.) in counts
     far larger than the DOM justifies.
7. **`retainers`** — for suspicious class names, inspect incoming edges and
   `path_to_holder`. Long-lived roots such as globals, service registries,
   managers, caches, stores, subscriptions, observers, and listener lists are
   strong evidence of a lifecycle leak.

### 5. Propose fixes

When reporting to the user, pair every finding with a concrete actionable fix.
Typical remediations:

| Symptom                                             | Likely cause                                                                  | Fix                                                                 |
| --------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `multiApps["<id>"]` still alive after page pop      | `destroyCard(id)` was not called                                              | Ensure the container calls `destroyCard` / `callDestroyLifetimeFun` |
| `multiApps["<id>"]` alive, `destroyCard` was called | Retained via `sharedData`, timers, `GlobalEventEmitter`                       | See `shared` findings below                                         |
| `sharedData.<key>` reaches page N                   | Application code put a page-scoped object into `sharedData`                   | Store plain data only, or `delete sharedData[key]` in `onDestroy`   |
| `shareDataSubject._observers.<n>` reaches page N    | Observer callback registered via `registerSharedDataObserver` captured `this` | Call `removeSharedDataObserver(cb)` in `onDestroy`                  |
| `GlobalEventEmitter._events.<name>` reaches page N  | Listener never removed                                                        | `GlobalEventEmitter.removeListener(...)` in `onDestroy`             |
| `setInterval` timer still referencing page          | Interval not cleared                                                          | `clearInterval` in `onDestroy`                                      |
| `napiLoaderOnRT<N>` size keeps growing across pages | Runtime cache bloat                                                           | Likely SDK-level bug; investigate cache eviction                    |
| A `***3P` global with nontrivial reachable size     | Third-party SDK assigned to `globalThis`                                      | Ask the SDK owner for proper teardown, or null it out after use     |

### 6. Double-check with Chrome DevTools when in doubt

The analyzer's retained size is a **conservative BFS upper bound**. Chrome
DevTools' dominator tree is authoritative. When the analyzer flags something
ambiguous, load the snapshot into Chrome (`chrome://` -> DevTools -> Memory ->
*Load*) and cross-check:

- `Comparison` view between two snapshots,
- `Containment` view to see exact retainer path,
- `Retainers` pane on the suspect node.

The analyzer output is designed to give you the right *question* to ask
DevTools, not to replace it.

---

## Comparing multiple snapshots (the A / B / C workflow)

Single snapshots are noisy; leaks become obvious when you compare snapshots
across a lifecycle cycle. This skill ships `scripts/diff.mjs`, a CLI equivalent
of the Chrome DevTools "Comparison" view. For the full A/B/C capture protocol,
`diff.mjs` invocation and flags, the meaning of each diff table (`B−A`, `C−A`,
`C−B`, leaked-object rollup, size warnings, verdict), the class-to-fix leak
table, and standalone size-hotspot guidance, read
[Comparing multiple snapshots](references/diff-workflow.md).

## Source-code correlation

If the user provides a local source path, inspect it with `rg`. If the user
provides a Git repository URL, clone or fetch only after confirming an
accessible local destination if needed. Do not require source code for
snapshot-wide diagnosis.

Search for likely roots:

```bash
rg -n "setSharedData|registerSharedDataObserver|removeSharedDataObserver|shareDataSubject|sharedData" <repo>
rg -n "GlobalEventEmitter\.(addListener|on|once|removeListener|off)" <repo>
rg -n "setInterval|setTimeout|clearInterval|clearTimeout|requestAnimationFrame|cancelAnimationFrame" <repo>
rg -n "globalThis\.|window\.|nativeGlobal\." <repo>
rg -n "new Map|new Set|WeakMap|WeakSet|cache|Cache|singleton|manager|registry|listeners|observers|subscriptions" <repo>
```

Map heap findings to source conservatively: `sharedData.<key>` points to writes
and cleanup for that key; `shareDataSubject` points to observer
registration/removal; `***3P` globals point to global assignments or SDK
initialization; closure/listener growth points to missing cleanup; large
strings/arrays point to caches, logs, base64/data URI retention, response
buffers, or preloaded assets. Present source locations as candidates unless
both heap retainer path and code support a root cause.

---

## Output format

Always include:

- **Preflight choices**: snapshot source, diagnosis mode, target page/card,
  thread scope, GC choice, and whether source correlation is available.
- **Mode**: leak diagnosis or high memory usage diagnosis.
- **Snapshots**: paths, thread, and lifecycle meaning of each snapshot.
- **Judgment**: one of `likely leaking`, `high memory hotspot found`,
  `no obvious issue found`, or `insufficient evidence`.
- **Evidence**: growing or large families/classes, `multiApps`, node-type
  totals with Top3 per type, `sharedData` / `shareDataSubject`, `***3P`
  globals, and key retainer paths when available.
- **Source suspects**: files/functions searched and candidate lines, if source
  was provided.
- **Fixes**: concrete cleanup or optimization actions.
- **Limitations**: missing snapshots, missing forced GC, missing source,
  unsupported snapshot format, or lack of exact retained-size/dominator data.

Keep the final diagnosis evidence-based. Prefer "likely" and "candidate"
language when confidence is limited.

---

## Example session and script internals

For a worked example of analyzer output and its interpretation, plus the
internals of `scripts/analyze.mjs`, `scripts/diff.mjs`, and
`scripts/snapshot-lib.mjs` (parsing, Lynx-global detection, bounded-BFS
reachable size, id-level diff), read
[Snapshot format and script internals](references/snapshot-format-and-scripts.md).
