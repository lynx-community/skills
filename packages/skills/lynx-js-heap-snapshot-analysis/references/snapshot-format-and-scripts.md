# Snapshot format and script internals

Read this only when you need to extend the analyzer scripts, explain their
implementation, or reason about raw V8 heap snapshot structure.

## Snapshot format

A V8 heap snapshot is a single JSON object shaped like:

```jsonc
{
  "snapshot": {
    "meta": {
      "node_fields": ["type", "name", "id", "self_size", "edge_count", "trace_node_id"],
      "node_types": [
        [
          "hidden",
          "array",
          "string",
          "object",
          "code",
          "closure",
          "regexp",
          "number",
          "native",
          "synthetic",
          "concatenated string",
          "sliced string",
          "symbol",
          "bigint",
          "object shape"
        ],
        "string",
        ...
      ],
      "edge_fields": ["type", "name_or_index", "to_node"],
      "edge_types": [
        ["context", "element", "property", "internal", "hidden", "shortcut", "weak"],
        "string_or_number",
        "node"
      ]
    },
    "node_count": 12925,
    "edge_count": 20861
  },
  "nodes": [/* flat Int32Array of node records, 6 ints per node */],
  "edges": [/* flat Int32Array of edge records, 3 ints per edge */],
  "strings": ["<dummy>", "", "(GC roots)", ...]
}
```

Key facts:

- `nodes` is a flattened array: record `i` occupies `nodes[i*6 .. i*6+5]`, and
  `nodes[i*6+4]` is outgoing `edge_count`.
- Edges are stored in node order; the cumulative prefix sum of `edge_count`
  yields each node's edge-range start.
- `to_node` is an element offset into `nodes`; divide by `node_fields.length`
  to get the node index.
- Edge `type` controls `name_or_index`: property/internal/shortcut/weak use
  `strings[]`; element/hidden use a numeric index; context uses a
  closure-context variable name.
- `self_size` is exclusive size. Chrome DevTools retained size is computed by a
  dominator tree; the analyzer uses bounded BFS for a conservative upper bound.
- Lynx heap object-graph exports must provide the same fields. Missing core
  metadata is reported as `Incompatible snapshot <file>: <reason>`.

## Example analyzer output

```bash
$ node --max-old-space-size=8192 \
    <skill-dir>/scripts/analyze.mjs \
    ./Heap-20260424T170821.heapsnapshot \
    --mode=all --top=20

=== Snapshot summary ===
file            : ./Heap-20260424T170821.heapsnapshot
node_count      : 12925
edge_count      : 20861
strings         : 6102
total_self_size : 1.80 MB
lynx_global     : node#6 id=21

=== Node types by aggregate self_size ===
count     | self_size        | share  | type
----------+------------------+--------+--------------------
     6102 |        940.1 KB |  51.0% | string
     2400 |        420.0 KB |  22.8% | closure

=== Top families by node type (Top 3 each) ===
## string (6102 nodes, 940.1 KB, 51.0%)
  1. count=     4 self=  320.0 KB string:function __init_card_bundle__(...)
  Optimize: Large retained bundle/source strings. Check duplicated card runtimes...

=== globalThis properties (sorted by reachable size) ===
flag    | name      | reachable(upper) | nodes
--------+-----------+------------------+------
LYNX    | __Engine  |          1.66 MB | 9125
LYNX    | multiApps |          1.66 MB | 9117

=== multiApps (each entry = one Lynx page / card) ===
  app#0  node=918 id=1845 reachable=1.70 MB nodes=9769

=== sharedData / shareDataSubject cross-page references ===
  app#0 <- shareDataSubject -> observersFunc   (array "[]")
  Total cross-page findings: 1 (showing 1).
```

Interpretation: valid Lynx runtime, one live page, no third-party globals, and
the empty observer array is not a leak by itself.

## `scripts/analyze.mjs`

The single-snapshot analyzer:

- Loads and validates the file through `scripts/snapshot-lib.mjs`; raise
  `--max-old-space-size` for very large snapshots.
- Finds the Lynx global as the unique object with outgoing `multiApps`,
  `sharedData`, and `shareDataSubject` property edges.
- Computes top-level global reachable size with bounded BFS while treating
  sibling globals as boundaries.
- Emits heap totals by node type, Top3 families per node type, and optimization
  hints for strings, closures, objects, arrays, runtime metadata, and other
  common snapshot node types.
- In `--mode=summary`, accepts multiple snapshot paths and emits an
  adjacent-pair growth digest with node/edge/self-size deltas plus
  `suspicious_growth` families sorted by count and size increase.
- For `sharedData` / `shareDataSubject`, tags nodes reachable from each
  `multiApps[*]` entry, then walks shared roots and reports paths that
  re-enter page subtrees while skipping V8 shape/prototype noise.
- If Lynx roots are unavailable, prints a summary/type/classes digest and skips
  root-specific Lynx sections.
- `--mode=retainers --target=<name>` builds incoming edges and prints useful
  incoming references plus a `path_to_holder` toward long-lived roots such as
  globals, registries, managers, caches, observers, and listener lists.

## `scripts/diff.mjs`

The two- or three-snapshot diff:

1. Walks each snapshot once and builds per-node `id`, `self_size`, type, name
   views, a `Map<id, index>`, and class aggregates.
2. Computes per-class `delta count` and `delta self` for each pair.
3. In three-way runs, computes `nodes(C) - nodes(A) intersect nodes(B)`, the
   canonical "appeared in B, still alive in C" leak set.
4. Emits oversize warnings for nodes with `self_size >= --warnNodeBytes`.
5. Emits `HEALTHY / MINOR / SUSPECT / LEAK` from the C-A size ratio.

Class names for string nodes can contain huge literal strings. The diff
renderer truncates them for readability; use reported node ids in DevTools when
the full value matters. The diff uses `self_size`, not retained size.

## `scripts/snapshot-lib.mjs`

Shared parser and graph helpers:

- Validates `snapshot.meta`, `nodes`, `edges`, `strings`, node counts, edge
  counts, string indexes, and edge targets before analysis.
- Exposes node/edge views, `classOf`, family aggregation, id-level diff,
  incoming-edge indexes, retainer noise filters, and bounded reachable size.
- Supports a compact load mode for diff and multi-snapshot summary so those
  workflows validate edges without retaining raw snapshot graphs.
- Throws `SnapshotFormatError` with the user-facing
  `Incompatible snapshot ...` message for unsupported or malformed files.
