# Comparing multiple snapshots (the A / B / C diff workflow)

Read this for leak diagnosis across a lifecycle cycle using `scripts/diff.mjs`,
and for interpreting the diff and size-hotspot output.

Memory leaks are notoriously hard to see in a single snapshot: the runtime
*always* has live objects, so any one moment is noisy. Leaks become obvious
when you **compare snapshots taken across a lifecycle cycle**. Chrome DevTools
exposes this as the "Comparison" view; this skill ships an equivalent
`scripts/diff.mjs` that works from the CLI and does not require loading
anything into DevTools.

## Recommended capture protocol

Ask the user to take snapshots at the following points:

| Snapshot | Moment to capture                                                                                   |
| :------: | --------------------------------------------------------------------------------------------------- |
| **A**    | Right after the Lynx runtime is up, **before** opening the page under test. This is the baseline.   |
| **B**    | While the page under test is pushed and visible. *(Optional but strongly recommended.)*             |
| **C**    | After popping / destroying the page, returned to the same state as A, ideally after forcing a GC.   |

In a healthy runtime: `C ≈ A` in node count and class-by-class size.
In a leaking runtime: `C` still contains objects that first appeared in `B`.
Those are the leaks.

> Tip: in Chrome DevTools, press the "Collect garbage" button just before
> capturing each snapshot so transient objects do not pollute the diff. The CDP
> equivalent is `HeapProfiler.collectGarbage`.

## Running the diff

```bash
# 3-way (strongly preferred):
node --max-old-space-size=8192 \
  <skill-dir>/scripts/diff.mjs A.heapsnapshot B.heapsnapshot C.heapsnapshot

# 2-way (use when capturing C isn't possible):
node --max-old-space-size=8192 \
  <skill-dir>/scripts/diff.mjs A.heapsnapshot B.heapsnapshot
```

Common flags:

| Flag                 | Default | Meaning                                                               |
| -------------------- | :-----: | --------------------------------------------------------------------- |
| `--top=N`            |   50    | Max rows per table.                                                   |
| `--minBytes=N`       |  1024   | Skip rows whose \|Δself\| is below this (noise floor).                |
| `--warnClassBytes=N` | 100 KB  | Mark `!!` when a class's aggregate size crosses this threshold.       |
| `--warnNodeBytes=N`  |  50 KB  | Flag individual nodes larger than this in the "Size warning" section. |
| `--warnTotalShare=F` |  0.10   | Mark `!!` when a class consumes this fraction or more of total heap.  |
| `--ids`              |    -    | Include sample leaked node ids (useful to look them up in DevTools).  |

## What the diff reports

1. **Snapshots + totals.** Confirms each file loaded, prints heap sizes and,
   for 3-way, the "C − A" net delta. Anything >5% of A is suspicious; >25% is a
   near-certain leak.

2. **Class diff: B − A.** The set of objects that appeared during page B's
   session, bucketed by `(type, constructor_name)`. This tells you what the
   page cost to open — useful even without C.

3. **Class diff: C − A** *(3-way only)*. What is still alive after closing the
   page. **Every row here is a leak candidate.** The leading `!!` flag
   highlights rows that either exceed `--warnClassBytes` or consume more than
   `--warnTotalShare` of the heap.

4. **Class diff: C − B** *(3-way only)*. What the GC *did* release. A
   mostly-empty table means "closing B freed nothing", which is itself a leak
   signal.

5. **Leaked objects** *(3-way)* **/ Added in B** *(2-way)*. Node-level rollup.
   The 3-way version is precise: it intersects `nodes(C) \ nodes(A)` with
   `nodes(B)` using V8's stable numeric node ids, so it reports **exactly** the
   objects that were born during B and survived into C. The 2-way version is
   looser (it treats anything new in B as suspect) and is only meaningful if
   you believe B should have no new objects relative to A.

6. **Size warnings.** For each snapshot independently, any node whose
   `self_size` alone exceeds `--warnNodeBytes` is listed with its id and class.
   Typical hits:
   - long strings (base64-encoded images embedded in bundles, accumulated log
     buffers, cached responses);
   - large typed arrays / `ArrayBuffer` nodes;
   - giant compiled-code blobs.
   These are warnings, **not** necessarily leaks — but each one is worth a
   conscious decision about whether it has to be in the heap.

7. **Verdict** *(3-way only)*. One of `HEALTHY / MINOR / SUSPECT / LEAK`,
   derived from the C−A ratio.

## Interpreting the leaks table

For every row in *"Leaked objects …"*, map the class name to a fix:

| Class                                              | Likely cause                                       | Fix                                                                |
| -------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------ |
| `object:App` / `object:ReactApp`                   | `multiApps[id]` not deleted                        | Verify `destroyCard(id)` is called and returns                     |
| `closure:<fn>` (large count)                       | Callback never removed                             | Pair each `on*` / `addEventListener` with a matching removal       |
| `object:Function` with name containing `bind`      | Event handler bound to a page component            | Store the bound ref and remove it in `onDestroy`                   |
| `object:Array` with high count growth each cycle   | Accumulating cache (`sharedData`, arrays on global)| Add eviction policy; never store whole components                  |
| `string:` huge blobs                               | Retained response / screenshot / base64 asset      | Null out after use; avoid keeping data-URIs on application state   |
| `object:Fiber`, `object:VNode`, `object:LynxCard*` | ReactLynx/Taro virtual tree was not unmounted      | Ensure the page actually calls its unmount path                    |
| `regexp:` spikes                                   | Regex compiled per invocation and cached globally  | Move `new RegExp` to module top-level or memoize per use           |
| `object:Map`, `object:Set`, `object:WeakMap`       | Cache / observer set growing unbounded             | Delete keys on page destroy, or swap to `WeakMap`/`WeakSet`        |

Pair every identified leak with the single-snapshot analysis
(`analyze.mjs --mode=shared`) to see **through which retainer path** the object
is still reachable (`sharedData`, `shareDataSubject`, `GlobalEventEmitter`, a
`napiLoaderOnRT*` cache, etc.). The diff says *what* leaked; the
single-snapshot analyzer says *why*.

## Size-hotspot warnings (independent of diff)

Even on a single snapshot, objects that are unusually large deserve attention:

- `string` nodes >50 KB: almost always embedded data-URIs (PNG/JPEG base64),
  inlined SVGs, or accumulated logs. These are legal but expensive; flag them
  to the user.
- `code` / `compiled code` nodes of outsized size: often an indication that a
  huge bundle was eval'd and retained; consider code-splitting.
- `array` with millions of elements: usually an unbounded cache or log buffer;
  ask whether the application code has an eviction policy.
- Anything above ~5% of `total_self_size` for its class: cross-check against
  feature expectations.

Both `analyze.mjs` (indirectly via "classes" mode) and `diff.mjs` (directly via
the "Size warning" section) surface these; mention them whenever they appear in
the digest.
