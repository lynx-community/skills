---
name: memory-analysis
description: Analyzes Lynx Perfetto memory, Graphic components, Krypton resources and residual snapshots. Use for page memory, resource growth, VM pools or leak analysis with js-memory-analyzer.
---

# Lynx Memory Analysis

Use the Query API for deterministic calculations and `js-memory-analyzer` for object evidence. Deliver a
portable directory with `report.html` as its entry point, finalized per-page reports, JSON evidence,
the original Trace and the shared snapshot viewer runtime.
Under the report title show analysis start (with timezone), wall-clock elapsed time and the model
that completed the analysis. Use the `memory-paths` run record from before preparation and the
finalizing runtime's `--analysis-model`; an offline rerender preserves these fields. Show missing
legacy metadata as not recorded; Trace duration and file timestamps measure different things.
Record [step timings](./source-preparation.md#step-timing) from workspace allocation through final report generation. The collapsed console log follows Conclusion; its measurements survive offline rerendering.
Package finalized child reports as sibling HTML files and load them lazily by relative URL. Do not
duplicate large exhaustive allocation reports in the main HTML or `analysis.json`; preserve the
child files, download links and portability when rerendering into another directory.
Every report delivery or regeneration must include a file-size summary in the final response:
list the main report, each child HTML, evidence JSON and analysis data; group small assets or
snapshot files by directory/category and give the recursive directory total. Measure actual
file bytes, display clearly labeled MiB (1,048,576 bytes), and distinguish individual files
from combined sizes. Do not substitute allocated disk blocks for file lengths.

## Page resource metadata and JS source inventory

Inside **JS 引擎堆快照 / JS heap snapshots**, show **页面资源元信息 / Page resource metadata**,
**JS 源码来源与绑定状态 / JS source origins and binding status**, and **快照清单 / Snapshot inventory**
in that order. Add all three as nested entries in the left navigation, with stable anchors and active-item
highlighting. The metadata table includes pages without a snapshot and omits the synthetic process-wide
row (`instance_id = -1`). Group pages with the same complete `(gecko_channel, gecko_bundle, res_version)`
in one row at the first member's creation order. List all associated `instance_id` values and identify
which instances have each `page_id` when the values differ. Keep incomplete or conflicting tuples in
separate rows. Each page's basic information remains per instance.
Create the Gecko outcome rows from the original `page-metadata --gecko-ledger` worklist;
the directory path returned by a lookup must never replace the Trace's `gecko_bundle` key.
Show `page_id`, `gecko_channel`, `gecko_bundle`, and `res_version` in both this table
and each page's basic information table under **页面实例分析 / Page instance analysis**.

Use the same saved Trace observations in both tables. Merge nonempty values within the same process
and instance, preserve `res_version` as text, and show an empty field as a red rounded **缺失 / Missing**
badge. Label conflicting nonempty values **有冲突 / Conflicting values** without choosing one. Legacy
analysis data without recorded fields renders missing badges; reading local Trace metadata works in
both internal and OSS analysis and does not require Gecko access.

Add **Gecko 产物获取结果 / Gecko artifact retrieval** as a row in each page's basic information
and a column in the snapshot section's page resource metadata table. Use the saved acquisition
ledger and verified instance/process associations. In a complete tuple's row, show its matching result
once when it is associated with any member page. On failure show the step and recorded error.
When a SourceMap still cannot be obtained after SCM recovery, show **部分获取成功 / Partially retrieved**,
with a rounded panel for each affected JS showing its Gecko/Slardar status and actual SCM failure.
For both full and partial acquisition, list the downloaded template, decoded JS and maps with their paths, sizes and
relative download links to the verified copies beside the report. If an older report has no saved
copy, preserve the acquisition result and say the report does not include the download. Local
Chrome downloads may add a `.bin` suffix; the downloaded bytes are unchanged.
If a page has no associated attempt or saved outcome, show **未记录获取结果 / No retrieval result recorded**.
Retrieval success does not imply that a snapshot bound to the files.

Keep only the source inventory table for source binding; omit the per-snapshot binding/availability
heading and detail table. Include every supplied application and Lynx source, unselected build candidate,
unreferenced artifact and explicitly skipped project; do not limit this to successful runtime matches
or a header summary.

- The source inventory lists project ID/type, local root or Git URL, requested ref and actual commit,
  Lynx platform/revision, full generated JS and map paths (including inline maps), validated original
  file count, preparation/use status, JS/map SHA-256 and skip reasons.
  Independently supplied artifacts retain their own locator/ref/commit. JS-only inputs explicitly
  show “generated JS only; no sourcemap supplied” instead of claiming JS/map preparation.
- For each bound artifact, show the number of snapshots and script IDs bound across those snapshots
  in green. List the deduplicated `instance_id` values of those snapshots and their count. Do not
  invent a page ID for VM-only captures. Render the entire row of
  unbound artifacts and projects without artifacts in gray, including paths, revisions, hashes and
  reasons. Retain text distinguishing candidates not bound, supplied but unreferenced, skipped projects
  and missing inventories; do not rely on color alone or equate unbound with globally unusable.
- Compute counts from saved per-snapshot selections, keeping script IDs snapshot-scoped. Detailed
  candidates, locations and diagnostics remain in analysis data and the snapshot viewer.
- Preparation records do not guarantee source files still exist locally. Function-offset alignment
  does not prove captured-script byte identity or change leak conclusions.
- Preserve lightweight inventory, candidates and selected bindings in `analysis.json`, with locations
  bound to snapshot SHA-256, so offline rerenders need no source checkout. Do not embed full maps.
  Legacy data must explicitly say its inventory is incomplete; never infer missing provenance.
- Translate headings/statuses, escape all paths and diagnostics, wrap long values and allow horizontal
  table scrolling on narrow screens. Snapshot IDs retain viewer links. Missing sources, scripts or
  location records have explicit empty states and must not disable snapshot inspection.

## Required workflow

Resolve optional workspace and report paths [once before preparation](./source-preparation.md#workspace-and-report-paths). Then [select the analyzer Skill](./source-preparation.md#analyzer-skill-source) and keep its absolute directory as `ANALYZER` for the entire run, including snapshot preflight.

The [source-preparation](./source-preparation.md) contract is mandatory at analysis entry and
final delivery, including delegated `js-memory-analyzer` work. Pass `--source-preparation`
with both source decisions. Missing Lynx preparation is pending, never an implicit opt-out.

Apply [source-inputs](./source-inputs.md) to business and Lynx sources. Resolve an unspecified Lynx
repository automatically from remote probes: accessible internal selects internal; only an
inaccessible internal remote proceeds to OSS, without a user question or an intermediate pause.
Fresh Lynx initialization/dependency/build failures first receive environment diagnosis and one
automatic retry. If it still fails, ask whether to skip Lynx source assistance or terminate analysis.
Successful public-script builds continue despite incidental tracked changes. Initial clone/fetch/
checkout failures use acquisition recovery for missing/corrected revision or access information;
do not re-ask the Lynx repository family or switch accessible internal to OSS because a ref is absent.
Business build failures and Lynx mismatches that remain after applicable core recovery use the explicit skip-source/abort decision.
Frontend artifact mismatches require config diagnosis and the abort/continue-without-artifacts/
provide-artifact-locator loop in [frontend-sources](./frontend-sources.md). Record opt-outs, skipped
sources and attribution limits; never infer a skip decision or impose a retry limit on replacement inputs.

Internal and OSS Lynx share the same Trace events and analysis capabilities. OSS root corresponds to
internal's `lynx/`; apply these analysis rules to both, using only evidence actually present in the Trace.

0. **Prepare Lynx public scripts** using [lynx-sources](./lynx-sources.md). Explicit runtime inputs or
   a prior opt-out take priority. Otherwise read `LynxEngineVersion.version` and require `>= 4.5.0`.
   Earlier versions are invalid even if their tags exist, because the relevant memory-analysis
   support was added in Lynx 4.5; use missing-tag recovery and ask for usable source/revision.
   For an eligible version, form and query the tag,
   then acquire/build automatically when it resolves. Ask for source location/revision only when
   the tag is absent or cannot be uniquely resolved. This preflight is allowed before frontend
   preparation. Local analysis tools and frontend projects are not runtime source selections.
   Check the [core TypeScript map chain](./lynx-sources.md#complete-the-lynx-core-typescript-map-chain)
   for prod/dev before preparing the runtime manifest.
1. In internal mode follow [Gecko frontend discovery and retrieval](./gecko-frontend.md) before
   preparing frontend projects. Scan all page metadata, even without a user-supplied project.
   If a map cannot be obtained from Gecko/Slardar, attempt SCM recovery before finalizing the release.
   Persist the downloaded inventory and per-map errors for partial acquisition; keep verified JS as
   generated-only evidence when SCM recovery fails. Continue automatically past failed releases.
   In OSS mode skip this service entirely. Complete [frontend-sources](./frontend-sources.md):
   prepare all active projects and continue without requesting artifact confirmation. If source
   and prebuilt artifacts were supplied independently, acquire the artifacts without building the
   frontend; bind Trace locations to their JS first and map into the specified source project.
   JS-only inputs retain generated positions. When a business position used in the analysis cannot
   be mapped to the supplied project, apply the [binding question](./frontend-sources.md#generated-only-frontend-locations).
   Pass `--frontend-manifest` to analysis and source-enabled report generation.
2. **Check source preparation before analysis:** applicable Lynx public scripts and all supplied
   active frontend projects have prepared manifests, or explicit source opt-outs are recorded.
   Run `memory-analysis` with the user's trace and any page/scenario selectors. Pass `--lynx-manifest`
   when runtime artifacts are available, alongside frontend maps. Pass the source decision ledger;
   the command rejects pending decisions before Trace initialization. No `frontend-confirm` is required.
3. Read the full JSON and every selected page's `residualAnalyses` sequence. The command automatically
   extracts **all** its residual snapshots; source prerequisites now satisfied, no extra permission
   is needed to analyze them.
   For scoped frontend JS, use `frontend-check-snapshots` on the preliminary `analysis.json` for
   all applicable viewer captures before selecting any leak targets. A cleared finding or a capture
   used only for trends still needs its own viewer bindings. This also enables
   [same-VM corroboration](./gecko-frontend.md#corroborate-a-sparse-binding-with-another-snapshot)
   before recording insufficient definitions. Keep witness snapshots available for symbolization,
   even if they belong to a different page's report.
   Inspect saved source bindings and JS/map/source-content evidence; verify core prod/dev against
   actual snapshot function offsets before using source locations. On a real frontend mismatch,
   inspect project config variables/branches and explain likely causes with file/line evidence,
   then offer abort, continue without the affected artifacts, or supply an explicit artifact locator.
   Recheck replacements and repeat the decision until matched or explicitly aborted/opted out.
   If core has no winner, [check the capture platform and actual SDK target before regenerating inputs](./lynx-sources.md#recover-a-partially-matching-core).
   A remaining Lynx mismatch uses the affected-source opt-out/abort decision.
   Do not ask the user to judge map correctness. Unused variants
   and insufficient metadata are evidence gaps, not proven mismatches.
   Inspect Graphic page classification, deduplicated resource series, global Krypton tracks and their
   source identities as part of the base measurements. Missing PSS/BTS/residual data must not suppress
   independently available graphics charts.
4. Follow the finalization contract in the selected `$ANALYZER/SKILL.md`. Hand off the absolute
   `ANALYZER` directory, caller policy, source ledger, absolute `analysisRunPath`, and Trace CLI path. The delegate times its actual heap queries, symbolization, investigation and per-instance finalization in this same run. Pass the original generated JS, `prepared_manifest` and `project_id`
   in each binding so both analyzers follow the same verified maps. Inspect every returned preflight, not only its
   aggregate status:
   a rejected core candidate returns to the caller's recovery step; persistent mismatch/invalid required input returns to the failure interaction. Standalone optional-source
   fallback does not apply. Analyze each
   complete, identity-valid sequence, including pages with one snapshot or zero subsequent page loads.
5. Produce one finalized analyzer JSON and HTML per page. Keep all findings and their limitations.
6. Complete each prepared group's binding review in the source ledger, including current snapshot
   hashes and evidence limitations. Write the residual import manifest, run `memory-report` with
   the updated `--source-preparation`, and deliver the final directory with a link to `report.html`.
   Do not stop after the preliminary report while analyzable residuals remain.

If an analyzer is unavailable, record that fact, continue the other pages/base metrics and explicitly
report incomplete analysis. Never interpret pending, failed or insufficient evidence as absence of leaks.
Keep heap snapshot content out of chat and HTML; pass local file paths to the analyzer.
The final viewer embeds the original snapshot strings for offline inspection. Source locations and
snippets are added by the report packager; node links still open/select the original snapshot first.

## Query commands

```bash
node <skill-dir>/scripts/trace_query.bundle.cjs --source-preparation "<work-dir>/source-preparation.json" memory-analysis \
  --analysis-run "<work-dir>/analysis-run.json" \
  --path "<trace_path_or_url>" \
  --output "<work-dir>/preliminary"
```

Selectors: `--url "<substring>"`, `--instance-id <id>`, or
`--scenario scroll --start <absolute_ms> --end <absolute_ms>` with a page selector.
Without selectors, analyze all pages created during the trace. For page/scenario selection, ask only
if the requested page or scrolling interval cannot be resolved. A broad request needs no page-selection
clarification; the Lynx decision and frontend prerequisites above still apply.

The command returns `directory`, `reportPath`, `dataPath`, summary, issues, snapshots and residual sequence metadata.
The full JSON uses `schemaVersion: 4`. Defaults are `<output>/report.html`, `<output>/analysis.json`,
and `<output>/snapshots/`. The Trace is copied into the directory, including URL inputs. `artifacts.trace`
records its relative filename, size and SHA-256. Pass the user's original local path, HTTP(S) download URL,
or Lynx Trace viewer URL as `--path`. For either online form, keep the resolved download URL as
`artifacts.trace.sourceUrl`. The header shows **View Trace · Browse trace snapshots · Download source trace**:
the first opens the Lynx viewer in a new tab; the last two keep using the packaged files. Offline
rerenders retain this link. Local-only and legacy inputs without an online source show just the last two.
Explicit `.html` output paths remain supported and create
the sibling assets/data/Trace files. `--output-data` writes an additional JSON copy; preserve the primary
`analysis.json` beside its relative resources for rerendering.

If `valid=false`, explain the missing `enable_memory_trace` capture and stop memory analysis.
Memory tracing includes the post-exit collection workflow; no separate capture switch is required.

## Trace interpretation

- `LynxShell::Create` start and `LynxShell::~LynxShell` end define the page/PSS lifecycle.
- With all shared BTS VM names selected (the default), show real page instances even without
  `page_uses_bts_vm`. A narrower VM filter shows only matching pages. Page details and navigation
  follow the Shell lifecycle; do not invent a BTS VM, slot or residual entry for unbound pages.
- `page_uses_bts_vm` and complete `BTSRuntime::Destroy` end define its BTS lifecycle. Bind page,
  VM generation and dedicated slot together. Slots 0/1/2 mean unknown/common/overflow;
  3–255 support individual-page attribution.
- `memory_<instance>` provides MTS memory, UI component counts, Canvas App detail and AnimaX estimates;
  `summary.total-pss` is process PSS. Apply the Graphic rules below instead of summing arbitrary UI `sizeBytes`.
- Process-scoped `Krypton*Mem` tracks provide resource bytes and `Krypton*Cnt` tracks provide counts.
  `KryptonTotalMemEst` is a separate comparison total, never another stacked component or a page attribution source.
- `bts_vm_acc_*` is the BTS source. Bind by pointer and intersection of track sample interval and VM
  generation lifetime, requiring exactly one candidate. Missing/ambiguous counters disable only the
  affected counter analysis, not independently valid snapshot analysis.
- QuickJS(gc/rc) counters provide Accumulate and RSS (`base_usage + page_rss_usage`).
  RSS measures resident engine pages, not slot ownership or proof of leakage.
- `RunGC` is the global collection interval for PSS analysis; use completion plus 10 ms for settled data.
- `VM_GC` belongs to its pointer's active VM generation. It supports the VM Accumulate trend.
- `capture_snapshot` and `snapshot_chunk` provide snapshot metadata and content.

Capture scopes are `mts_instance/<instance>`, `bts_vm/<id>`,
`bts_instance/<instance>/slot_<slot>`, and `bts_residual/<instance>/slot_<slot>`.
VM scopes (including `bts_unknown`, `bts_common`, `bts_overflow`) bind through `bts_vm_acc_<id>` and
its unique generation association. Do not treat the VM identifier as a native pointer. Unresolvable snapshots remain in the
inventory with an identity explanation. Manual snapshots are supplemental, never invented exit baselines.

## Base measurements

Use the query's lifecycle classification and attribution windows. Do not recalculate these from raw SQL
unless diagnosing a failing command.

- Loading PSS peak increase >150 MiB: high-memory issue. Grouped pages share a group result; overlapping
  creations reduce individual attribution confidence.
- MTS pool RSS growth >3 MiB: pool issue. At each endpoint choose the latest state per `pool_instance_id`
  by timestamp/slice ID, exclude destroyed pools, group by URL (`global_pool` for global pools), retain
  negative deltas, and list positive contributors in Abnormal MTS VM pool attribution.
- Post-exit PSS >=2 MiB above baseline is a rollback observation. The final PSS delta point must use the
  exact minimum sample selected for rollback; show both endpoint timestamps and values.
- Component counts cover the page lifecycle. Counts and PSS changes alone do not confirm JS leaks.
- Add Graphic memory and Canvas resource count charts for eligible pages, and process Krypton charts
  over the full Trace. Keep resource estimates separate from PSS and VM memory.
- Scroll trends use aligned samples, moving median, Theil-Sen slope and a noise threshold; require at
  least 10 samples, positive slope, significant endpoint delta and predominantly nondecreasing buckets.
  Show MTS/BTS RSS and Accumulate with PSS, plus component counts.

### Shared BTS VM chart and analyses

Render slot values as stepped stacked areas in ascending slot order over the VM generation lifetime.
Label dedicated slots by page instance, and mark destroyed pages in the tooltip. The tooltip shows bytes
and fraction of all slots. **This chart has no RSS series.**

Show VM/page lifecycle bubbles, assigned captures at capture time, and VM_GC red dashed lines.
Only finalized findings explicitly classified as confirmed leaks add prominent leak markers. Clicking
one opens that page's embedded analyzer report. The marker uses the latest valid observation time.

Keep both VM analyses:

1. VM not destroyed: its track starts >100 ms after trace start and no destroy event occurs before trace
   end. Emit a high-confidence VM state issue and show end RSS. This does not confirm a page leak.
2. Post-VM_GC Accumulate trend: choose the first counter at/after each GC completion, deduplicate reused
   samples, exclude samples after VM destruction. Minimum 3 samples; 3–9 use unsmoothed values. Use
   robust slope, stable-level delta and noise threshold. A rising trend is a medium-confidence VM issue.

## Graphic component memory and resource counts

Use the Query API's structured series and provenance. If the installed query/report version does not
provide these capabilities, explicitly report the missing capability; do not claim a chart was generated
from instructions alone, fabricate data, or silently replace it with page totals.

### Identify and normalize page data

- Classify a component as Graphic when its JSON `category` contains `canvas` or `animax`, case
  insensitively. Only if `category` is absent, use the category argument key after stripping known prefixes.
  Preserve the original component name. A page is eligible if any sample in its observable lifetime
  contains a matching category, including zero-valued samples. Track Canvas eligibility separately.
- Read Canvas resources from `detail.krypton.*`. Accept finite nonnegative integer JSON numbers or
  decimal numeric strings. Preserve missing, invalid, negative and conflicting values with reasons;
  never coerce them to measured zero.
- Bytes are fields beginning with `krypton.` and ending with `.bytes`. Counts end with `.count`,
  plus the explicit `krypton.total.object_count` key. Include new resource keys dynamically, including
  audio buffer/sampler bytes, rather than limiting parsing to today's resources.
- Deduplicate Canvas detail within its process/page/CanvasApp identity. Standard pages share one
  CanvasApp across their Canvas UIs. Use explicit App identity when present; otherwise use that verified
  page association. Multiple categories reporting the same App contribute each resource key once.
  Merge identical duplicate fields; mark unresolved conflicting fields unavailable instead of summing,
  taking the maximum, or selecting an arbitrary category. If multiple independent Apps are verified,
  deduplicate each App before summing resource keys; otherwise expose the attribution ambiguity.
  Never deduplicate different pages merely because their numeric values match.
- When multiple Canvas components share a CanvasApp, older clients count the App total once per
  component in the category's `sizeBytes`. Newer clients fix that duplication, but `sizeBytes` can
  still include component overhead. For both versions, use the deduplicated resource detail;
  do not use `sizeBytes` or scale by `instanceCount`.
- Keep `krypton.total.estimated_bytes` as an independent App comparison total. Do not stack it,
  invent a remainder resource, or rescale resource bytes to force agreement. Preserve coverage and
  separately sampled-total differences.
- Use each AnimaX category's `sizeBytes` once. It already sums its Players' estimates; do not multiply
  or divide by `instanceCount`. Keep the exact component name as its series label, e.g. `animax-view`.
  Without reported detail, keep one area per AnimaX category and do not reverse-engineer subcomponents.
- Explain that AnimaX estimates resource sizes and fixed overhead, caches the result in its Player,
  and in the verified implementation recalculates only when rendering scale changes. Initial zero can
  mean not yet estimated. Page counters may repeat cached UI fields when other categories change;
  counter timestamp/sample count is not a fresh graphics measurement timestamp/count.

### Page charts

Inside each eligible page's analysis card, after its memory-delta and UI component-count charts, render:

1. **Graphic组件内存占用 / Graphic Component Memory Usage** — stepped stacked areas of deduplicated
   Canvas resource bytes together with one area per AnimaX category. The y-axis is bytes displayed as
   KiB/MiB, not a normalized 100% area. Use stable resource/component keys, stacking order and colors.
2. **Canvas组件图形资源计数 / Canvas Graphics Resource Counts** — only for Canvas pages, one stepped
   line per deduplicated resource count field, including `krypton.total.object_count`. Do not substitute
   UI `instanceCount`. Total/WebGL generic/subtype counts can overlap; never stack or sum them.

Use the page's observable Shell window: `t_real_create` (Shell create minus 200 ms, clipped to Trace
start), or Trace start for pre-existing pages, through Shell destroy end or Trace end. Do not extend
these charts into the PSS rollback window. Draw independently of PSS/BTS availability and overlapping
pages. AnimaX-only pages receive the area chart without the Canvas count chart.

Show the hover time once in the tooltip header, resource identities, values and estimate/cache notes.
For all new Graphic, Canvas and global Krypton charts, omit per-row source-time (`@time`), `counter=`
and `track=` suffixes, including comparison-total rows. Keep provenance in structured data only. For the area chart,
show bytes and each visible series' fraction of all valid parts, plus their sum. Hiding a legend item must
not change the percentage denominator; a zero sum yields zero percentages. With missing parts, label
the sum and percentages as known-part values. Show an available App comparison total separately.

Before first reporting and at explicit missing/invalid samples, keep unknown intervals. Hold valid values
between samples and to the observation end without linear interpolation or invented measurements.
Retain a visible point and held interval for a single valid sample, with a sparse-data note; do not infer
its trend. An exit `memory_N=0` without component detail is reporter clearing, not a resource-release
measurement or an area drop. If only some resources are available, render those with coverage notes.
If an eligible chart has no valid series, show the reason. Pages without the relevant category omit it.
Missing Canvas bytes must not fall back to aggregated Canvas `sizeBytes` or global Krypton data.

These charts describe resource statistics/estimates, are not additive to PSS/VM memory, and do not
independently confirm leaks. Preserve title folding, legends and language/filter state.

## Global Graphic analysis

Add the peer section **Graphic内存分析 / Graphic Memory Analysis** immediately after shared BTS VM
slot memory and before JS heap snapshots, including navigation and a stable anchor. The section
does not require BTS or residuals, but requires global Krypton tracks. Without global Krypton tracks,
omit both the section and its navigation entry, even when AnimaX or summary.graphics is available.
Page-level Graphic/Canvas charts remain independent. Omit the "Process upid=..." heading; retain process identity in structured data.

Keep process/track identities. Render separate process groups when needed; ambiguous same-name tracks
within one process make that resource unavailable rather than being silently added. Do not mix processes.

- **Graphic资源内存 / Graphic Resource Memory**: stepped stacked areas for names starting with
  `Krypton` and ending with `Mem`. Exclude `KryptonTotalMemEst` from the stack; retain it only as a
  separate Krypton comparison total when available. Add same-process AnimaX category estimates,
  preserving component names. Include AnimaX in the sum, percentages, peak and tail summaries.
  Also provide a Graphic total estimate comparison: KryptonTotalMemEst plus AnimaX. Never stack either
  comparison total or append page Canvas detail.
- **Krypton图形资源计数 / Krypton Graphics Resource Counts**: separate stepped lines for names
  starting with `Krypton` and ending with `Cnt`, including total objects, WebGL objects and surfaces.
  Counts have overlapping scopes and must not be summed. Unknown suffixes do not imply a unit.

When a unique same-process `summary.graphics` track exists alongside Krypton tracks, overlay it as an
independent thin red line (#dc2626, 1.25 CSS px) on **Graphic资源内存 / Graphic Resource Memory**, retaining its raw name. Use track
presence, not an OS-name assumption; Android may provide it and other platforms can omit it.
It is system-reported process graphics memory, with different accounting from resource estimates.
Share the time and bytes axes; scale the y-axis to cover both the area stack and the line. Never include
this line in stack heights, resource sums, percentage denominators, resource peaks or Graphic total estimates.
Its tooltip shows an absolute value without a percentage, and its legend toggles independently.
Connect its own observed samples, keep unknown leading/missing intervals and real zeros, and hold the
last valid value to Trace end. Do not guess cross-process matches or merge ambiguous same-name tracks.

Both x-axes span the entire Trace. Align independent tracks at the union of sample timestamps using each
track's own last sample at or before the query time. No fixed sampling interval, future-value backfill,
or zero for a track merely because another track updated. Preserve real zero, unknown leading intervals
and single samples; extend the last observed Krypton value to Trace end. For AnimaX, sum each category
across active pages and count each page's sizeBytes once. Use actual Shell lifetimes, unknown values
before reporting/at missing samples, and known-part sums when only some active pages have data.
End a page's contribution at its observed Shell destruction; this ends the estimate scope, not a measured
release. Hold values for pages without an observed exit to Trace end. Include lifecycle boundaries in
timestamp alignment. Page/VM filters must not remove AnimaX values from global sums. Use stable colors/order and the same
known-part bytes, percentage, comparison-total and legend rules as the page area chart. Explain missing
bytes/count tracks independently.

Below **both** x-axes, reuse the shared BTS slot chart's lifecycle-bubble appearance and overlap handling,
but restrict the event set:

- Include only pages that contain Graphic components at some point in their observable lifetime and
  belong to the current Krypton process. Include AnimaX-only pages even when Krypton has no updates
  during them. These bubbles provide context, not per-page attribution of global resource memory.
- Use only actual `LynxShell::Create` start and `LynxShell::~LynxShell` end. Never move a create bubble
  by the 200 ms page-observation offset. Do not synthesize missing creation/destruction endpoints.
- Exclude BTS page events, VM lifecycle events, GC and snapshots. Unknown destruction duration is
  not an observed end. Unknown process association must not produce a guessed cross-process bubble.
- Deduplicate each Shell slice ID once per chart regardless of component count; preserve distinct
  simultaneous events. Both charts use identical event sets. Tooltips include event type/name,
  slice ID, actual instance ID, full URL and event time.
- Page selectors and shared-VM filters affect page cards and these bubbles, not process curves,
  totals or the full Trace time range. Preserve filter/legend/folding state across language changes.

Global tracing is enabled separately from App bookkeeping. Global counters need not equal summed page
details; GL surface counts can be global-only. Never infer a page leak from global residuals or adjacent
page bubbles. Translate titles, resource labels, estimate/cache/coverage notes and Shell event labels;
retain component names, raw keys, track names and evidence IDs.

## Residual sequence analysis

If the generation's only observed page exited, no `bts_residual` snapshot exists, and the VM's
pointer-matched `destroy_vm_instance` is nested in that page's completed `BTSRuntime::Destroy`,
append one explanation after the residual status in the page: the VM was destroyed
with the page and its JS heap has no remaining page objects. A named sharing group can have a
single user in that generation. Preserve the existing byte field, status and gaps; no snapshot
is not a measured zero. This conclusion applies only to that VM heap, not native resources/PSS.

`residualAnalyses` groups `(VM generation, instance, slot)`. Each `snapshotIds` list preserves capture
order (timestamp then slice ID), including incomplete/ambiguous observations. The snapshot inventory
provides `captureReason`, `postExitPageCount`, `retainedBytes`, `triggerRetainedBytes`,
`previousRetainedBytes`, `changePercent`, `includeInternalAllocations`, integrity, output path and SHA-256.

Extraction validates a unique capture ID, declared chunk count, contiguous indices and byte offsets,
UTF-8 byte length and heap JSON structure. Per-snapshot failure does not abort later captures/pages.
Use the latest complete identity-valid capture's `retainedBytes`, not its trigger value, as the observed
residual. `tailComplete=false` means later observations are missing or invalid. Zero metadata can establish
clearing; later nonzero records must still be analyzed. No fixed byte threshold implies leakage.

Explicitly request snapshot locations and source binding in the analyzer handoff. Pass `--with-locations` on every `analyze-snapshot.js` call, including follow-up `retainers` queries; `--residual-context` only selects BTS accounting.

Pass the analyzer the complete ordered sequence, page URL/instance, VM/generation/slot, exit timestamp
or protocol-only exit fact, collection metadata, gaps and any user-defined exclusion rules.
The API writes `analyzerContext` and `contextPath` for each page. Pass
`--residual-context "<contextPath>"` to analyzer `summary` (one snapshot) or `trend` (multiple).
It declares `kind=bts_residual`, `sequence=same-page-post-exit`, `engineMode=gc|rc|unknown`,
VM/instance/slot identity and ordered snapshot hashes/timestamps. Mode comes from VM metadata,
never filenames. Preserve `residual_context` in final evidence; imports require an exact match.

Explicitly state that these are **repeated post-exit observations of one destroyed page**:

- Use `summary` for every snapshot and `retainers` for stable/decreasing as well as growing families.
  `trend` can compare ordered observations, but growth-only candidate filtering is not residual coverage.
- Do not call `page-exit` without actual before/after inputs. Do not invent a baseline.
- Slot snapshots may contain context nodes from other slots; whole graph node counts are not this
  page's object count. Check slot ownership and source/holder boundaries.
- Different coverage settings limit comparability. Repeated hashes are repeated content, and equal
  cross-snapshot IDs do not prove object identity without verified runtime/ID semantics.
- Inspect dominators, independent direct holders, root paths and search coverage. GC, retention,
  lifecycle completion and a release defect are separate facts.
- Confirmed leaks require the analyzer's evidence standard (comparable lifecycle observations and
  verified retention/release gap). A single retained object or constant slot bytes is insufficient.
- Use `confirmed` and **泄漏 / Leak** once lifecycle completion, strong retention and a
  release gap are established. Source `alignment` / `provenance: unverified` limits exact-version/line
  attribution, not an independently established leak. Preserve that source limitation without
  downgrading the finding. One post-exit capture can be combined with independent lifecycle/release
  evidence; never promote retention alone or a release gap inferred only from unverified source.
- Without source verification, preserve the actual evidence strength and avoid claiming a source line
  or assigning responsibility to a specific layer.
- Do not filter leak candidates by key format, numeric length or presumed timestamp meaning, or
  require a particular cache API or Function value. Keys label observed retention edges; snapshots
  alone do not prove how they were generated. User examples supply scenario context, not generic
  matching templates. Confirm leaks from retention paths, expected lifetimes and verified release gaps.

The analyzer's finalized `analysis.findings` is the sole source of finding text. Preserve every finding,
evidence pointer, limitation and gap. `retained`/`suspected` findings stay separate from confirmed issues.

#### Per-step source evidence

For a leak spanning multiple holders, annotate a measured sample `path` or `paths/N` in the finding's
`retention_path` (`path_ref`, `from_id`, ordered `steps: [{to_id, text, source_indices}]`).
Explain each group of consecutive edges in plain language, and translate its `text` for the parent report.
Use `--source-evidence` for the verified statements that register, capture or bind the reference;
do not rely on a function-definition excerpt to explain a different file. Include the path pointer
and each `/source_evidence/N` in `evidence_refs`. Cite only aligned material for a node in that step.
Collect the statements that explain each measured edge group: the owning property write, insertion,
captured value or bound receiver. Use multiple citations when two files explain one step. Pass them
to the analyzer before `--finalize`. Finding-wide `evidence_refs` declare the evidence inventory;
only `step.source_indices` puts an excerpt under that step. For example, when source 0 shows an
insertion and source 1 the registration that passes this callback:

```json
{"to_id":42,"text":"The observer array stores the callback passed at registration.","source_indices":[0,1],
 "origin_annotations":[{"role":"site","edge_index":7,"text":"This call passes the observed callback.","source_indices":[1]}]}
```

A source can support both sections when it explains both claims; cite it explicitly in each. Never
fill steps from all finding sources, upstream candidates, or cleanup calls. If a step has no aligned
statement after checking the bound JS/maps and source, use `"source_indices":[]` and a `source_gap`
string explaining the specific missing evidence. Include that reason verbatim in the step's `text`
and translate the complete text so it appears in both reports. State the actual file or mapping
checked and what cannot be established; copying the heap-edge explanation into `source_gap` is
not a source search. A function nested inside a component is not necessarily that component;
a closure holding an object or a property named `loader` does not prove mounting, DI or teardown.
One valid heap-only reason is “The native handle is visible only in the heap; this capture contains
no JS write site for it.” `display_file` is an optional human-readable path, without line/column;
use the structured location for coordinates and the verified file for syntax coloring. Keep unobserved cleanup causes
in limitations. A missing index list or an unexplained empty one blocks fresh `memory-report` import:
fix the findings, finalize evidence again, render its standalone HTML, then retry import.

In both HTML files, open the finding and check **each** step inside “How the object stays reachable”:
its own file/line, visible code with surrounding lines and the hit highlighted, or its specific
heap-only reason. In both the origin and retention sections, each file/line summary independently
toggles its excerpt, initially expanded. Raw heap edges remain independently collapsed by default.
Verify node navigation too. Code displayed only in the origin section, an object
viewer or a generic sources panel does not pass this check.

For a subscription or long-lived container, annotate where its reference was established separately
from the retaining path. A step may supply `origin_annotations` with role `site` (actual registration/write),
`trigger` (direct initiator corroborated by object identity), or `candidate` (possible upstream callers).
For a site or trigger, cite an `edge_index` from that step, with aligned source evidence for an endpoint.
Candidates cite source only; never infer execution from a call graph or a shared key. Follow the object,
receiver and lexical argument in the emitted JS. Map the call instruction rather than copying the
callback's definition location. Translate each annotation's `text`. Omit annotations without evidence.

#### Stable representatives and downstream branches

Group array backing storage and closure/bound-receiver forwarding into the semantic steps
“observer array → callback” and “callback → receiver”. Keep all raw edges, array indices,
and their registration/trigger annotations. A real fork, target-slot entry or independently relevant
function remains visible. Never split solely because an internal node or wrapper appears.

Before reporting a missing JS property write (including a **root_context** step), use
`node scripts/find-retention-writes.js --input evidence.json --path-ref /queries/Q/samples/S/path --script-id N --manifest prepared.json --preparation source-preparation.json --project PROJECT_ID`
in the analyzer. Check the suggested receiver, assigned value and measured strong edge against
the release. Cite a verified match as `release_correlated` with its excerpt even if the exact VM byte
stream is unavailable. The release revision, platform, matching JS/map digests, snapshot-local binding
and original source location are independent of whether a historical report cited it.
Missing direct assignments, conflicts or multiple candidate writes need further analysis.
Run the same command with `--holding-sources` for corroborated field initializers and getter pairs.
For prototype method properties followed by a named context edge, it also supplies separate
`release_method` citations for the method definition and an unshadowed read in that method.
Keep both at their own edge, including when the display groups the edges. Retain the replayed
`method_searches` result for an unresolved role; zero ordinary writes do not explain a missing method.
A field retaining a container and the container retaining its subscriber are different heap edges:
show each source at its own edge. A verified release in the Trace handoff requires full lookup,
even when the symbolization input defaulted to unverified. Finalize from whole, hash-checked
source files so root steps, downstream steps and origin annotations retain three available lines
on each side; only true file boundaries shorten the excerpt.
A citation can target a measured `target_ref` edge endpoint instead of a separately queried object.
Carry a reviewed `holding_edge_index` into the step containing that edge, not another step ending at a convenient sampled target.
Apply this to root context, main steps **and every branch**. Preserve the chosen capture's
symbolized materials across query merges; the page scan and import cross-check selected script
IDs and JS/map hashes against the Trace. Bind corroborating code to the exact holding edge.
For a stored getter also inspect the captured receiver at the getter closure's own location.
For a property → getter → captured receiver, use the analyzer's `find-retention-writes.js --paired-sources`.
Match the observed owner's constructor and the actual getter definition, then
check the argument index against the parameter assigned to that property. Cite both statements on
their respective edges. A release-correlated getter at its observed offset cannot be replaced by
a general version warning or by another class's field mismatch; do not infer last writer or execution.
When no citation applies, retain the per-artifact `property_searches`, generated write positions
and specific visible reasons for rejected candidates. A missing TS map does not invalidate
verified generated JS. Document genuinely unavailable material separately from zero hits.
String, concatenated-string and sliced-string allocations are payload samples, never standalone
downstream branches. Stop at the semantic holder; preserve the payload's accounting.

Every new retention proof has two directions of explanation, each with its own measured pointer:
`retention_path.root_context: {path_ref, from_id, steps}` starts at the actual snapshot root
(ordinal 0) and ends at the same `id/ord` as the causal main `from_id`. Explain how the root
reaches a long-lived owner, then the property that stores the entry. Cite code per step or give
a visible source gap. When the root owns the entry directly, one step suffices. A root witness
is evidence of reachability, not proof that all its owners are necessary. An independent VM route
can be exported to a fresh evidence file with the analyzer's `--write-root-witness enriched.json`
on `audit-retention-entry.js --input evidence.json --finding FINDING_ID`. Reference the returned
path in `root_context` and `evidence_refs`. Never remove this explanation when shortening the causal prefix.

On the main/branch paths make all representatives, named IDs, target-slot crossings and forks
visible **step endpoints**. Collapsed raw edges alone cannot explain an escaped callback or business
receiver. Bind `site` and `trigger` separately to the main path's measured edges and their specific
source endpoints; if one is unresolved, provide `retention_path.origin_gaps.site` or `.trigger`
explaining the search and missing evidence. A static candidate cannot fill either role. Translate
each root step and gap. Report `name@measured-id` even when the anchor uses an alias.
Residual reachability does not prove cleanup was never invoked; such claims need runtime evidence.

Test the **displayed main `from_id`** separately from the allocation used for byte accounting.
On the same SHA, block that single object and search from the root over the entire strong graph
(exclude weak and bookkeeping edges). Check the main and every branch endpoint, concrete downstream
anchors and conclusion IDs, and displayed crossings into the target slot. A bounded set of exported
paths cannot exclude a bypass. Run `node scripts/audit-retention-entry.js --input evidence.json --finding FINDING_ID`
in the analyzer; `--candidate NODE_ID --targets ID,ID` compares a specific hypothesis and prints the
actual bypass edges. With an older analyzer, perform the same full-graph test, query the missing
target dominator chains and trim the measured steps before handing the result to Trace.
Fresh Trace imports independently require same-snapshot full-graph dominator facts for every target.

Remove bypassable upstream pages from the causal explanation. An external slot holder that dominates
the targets is eligible; allocation slot, retained size and path length cannot establish necessity.
Among necessary objects prefer the container whose measured registration or holding property explains
the lifetime. Removing a node is not proof that removing one of its edges releases the target, or
that a cleanup site ran. If different entries explain different targets, separate the claims. If two
independent owners keep the same target alive, document the alternatives and the missing single
cause; only explain downstream retention from a meaningful proven convergence, never a synthetic root.

Fix the latest complete snapshot SHA, VM generation, target slot, exclusion rules and confirmed
retaining holder first. Keep the shared write/container, the escaped entry and its page-specific
receiver on the main path when the evidence establishes these roles. Do not choose the deepest leaf
or the biggest VM root. For downstream impact, run the selected analyzer's
`node scripts/rank-retained-objects.js --input evidence.json --entry-path /queries/Q/samples/S/path --limit 10`:
use the full root path from a verified retaining witness. The command checks raw strong edges and
selects the unique crossing from outside the exited slot into its allocation that dominates the target.
A callback and its bound receiver are different scopes: use `--holder RECEIVER_ID` only for a
separately labeled subset. If the tool revision lacks `--entry-path`, inspect the same crossing,
record its edge and use `--holder ENTRY_ID`. If crossings are ambiguous or independent roots
bypass the entry, corroborate each cause separately or state the gap; never silently substitute the receiver.
Record entry ID, receiver ID, query pointer, bytes and allocation counts with their scope.
Both modes rank named non-prototype instances from the complete dominated population by non-exempt target-slot
shallow bytes in each dominator subtree (descending), shortest strong distance from the holder, then
numeric node ID and ordinal. For older analyzers reproduce that rule on the measured dominator tree.
Candidates are not proof of a leak; nested byte totals overlap. Keep objects with distinct evidentiary
roles; do not fill a quota. Record the snapshot, holder and ranking basis. IDs break ties only within
one snapshot. Changed builds, scopes or causal holder selections can produce different results.

Every concrete object named by a retention conclusion must have an explicit measured anchor (use
`name@id`, including in translations) and be visible on the measured main path or a downstream branch.
Every representative must be covered too. If a single sentence would mix captures, move supporting
comparisons to observations or limitations. Do not remove an established business consequence merely
to pass validation. If its retention is unproven, narrow the claim and record the gap.
<a id="page-object-review"></a>
**Discover the exited page object before deciding what to claim.** This is mandatory for every
BTS post-exit finding with a retention path, including a finding initially scoped to an RPC
receiver or business module. Give the analyzer the same Trace's preliminary analysis and raw
snapshots. Run `node scripts/scan-page-objects.js --input draft.json --trace-analysis preliminary/analysis.json --output checked.json`;
continue with `checked.json`. Inspect the full target-slot population independently of byte rank.
Include eligible snapshots from the page's lifetime even if they were captured for another
instance in the same process and VM generation. Look for the target slot among live handles,
stable ownership properties, instance markers and getter closures capturing the owner. Also inspect
incidental nodes in other exported paths; supplement the scan with `--candidates ID,ID` when needed.
Another slot's active instance, a same-class name or a reused numeric ID is not identity proof.

Require the measured `/snapshots/N/page_object_search` and a per-finding `page_object_review`.
Every discovered candidate has an individually referenced `page-identity` observation and a
disposition (`page`, `other`, `unresolved`). Bind each observation's `node_ref` to the measured
post-exit node or path endpoint; when matching live handles are available, bind its `live_ref`
to one and explain the supporting or conflicting properties. A verified page that depends on the main entry must
appear as a visible step endpoint, on the main path or a downstream branch. If an independent
root bypasses the entry, identity is inconclusive, or no candidate can be established, state the
actual search and limitation; absence from a partial capture is not collection. A generic
disclaimer about other pages is not a substitute. Independently cover the representative business
impact. Validate observed **IDs and roles**, never an exact number of branches. Don't add nested
byte totals, or duplicate the common prefix just to draw one branch per role.

Business impact is a separate finalization and import requirement for BTS findings with a
retention path. Run the ranking command above with `--output ranked.json` and continue from
that draft. Cite `/snapshots/N/business_impact_searches/ENTRY_ID` for each measured escape.
The saved ranking covers the entire eligible population regardless of the stdout limit.
Review the top ten plus every candidate accounting for at least 1% of its entry's non-exempt
slot bytes. Match by snapshot, ID and ordinal against visible main or branch endpoints. For
each remaining candidate, query its path and source or supply an evidenced `excluded` or
`unresolved` decision in `business_impact_review.decisions` as defined in the analyzer agent
contract. Unresolved gaps must also be visible in limitations. A decision not to display a
business example is not a leak exemption. Multiple downstream routes can share one cause.

A live host handle in the unreused page slot, stable instance-specific properties and a
source-corroborated owner backlink can jointly establish identity without a scalar page ID in
the heap. A missing cleanup call stack or non-identical SDK bytes is not itself an identity conflict.

Use `retention_path.branches: [{path_ref, from_id, steps}]`; every branch obeys the same source,
edge and translation rules as the main path. With the same causal holder, endpoints and strength of
evidence, prefer the shortest measured strong path; break ties by the longest shared prefix, then
lexicographic numeric edge indices. Do not prefer a long detour just because it shares more nodes.
Start each branch at the last common displayed node (main or earlier branch), with the same snapshot
and identical measured prefix. Include its path pointer in `evidence_refs`; never concatenate
unrelated paths. When one path visits several named objects, show it once, with a step endpoint at
each named object. Branch headers name their endpoints and open independently in both reports.

When a finding mentions concrete objects or references measured node evidence, require nonempty
`representative_objects: [{label, evidence_ref}]`, at most ten per finding. This limits displayed links,
not the number of analyzed objects. Each pointer must resolve
directly to a measured node under that finding's referenced `queries` or `snapshots` evidence.
Use a short label from the prose; a property name can label the node it actually references.
The importer derives the snapshot SHA-256 and node ord/id from evidence and requires a unique capture.
`ord` is the zero-based node ordinal, not an offset in the flattened snapshot array. Never infer it
from names or reuse ordinals across snapshots. Missing or ambiguous evidence must not produce a link.
Instead record the actual reason in `object_anchor_gap` (nonempty, at most 2000 characters).
It is displayed by the analyzer and imported as a translated limitation. Pure statistical findings
need no invented object. Finalization and Trace import reject measured node evidence with neither
anchors nor an explicit gap; draft findings may be incomplete. Do not bypass import by editing
the generated HTML or `analysis.json`. Missing JS/maps do not prevent snapshot-node navigation.
Before delivery, check every concrete label in Chinese and English: it must link to the intended
snapshot ord/id or show a concrete gap. A successful render alone does not verify this.
Object links expand the original Summary class and the target object's outgoing references, select
the node, scroll it into view and show Retainers. Load the target's page directly when needed, with
previous/next/all controls; do not duplicate it in a "Located object" section. Zero-size holders and
synthetic nodes outside the class statistics remain accessible as expandable rows without changing
those statistics. Validate ord/id and discard stale results when switching links.
Total slot residual and quantified leak bytes are different measurements. Do not add overlapping
retained sizes; omit `leakBytes` when a defensible non-overlapping estimate is unavailable.

End each BTS retention finding with representatives with “Residual allocations still reachable
after blocking representatives.” Use the same heading level and styling as “How the object stays reachable.”
Import the analyzer's `representative_cuts` (final schema 1.5);
keep the baseline, each declared representative, joint downstream endpoints if distinct, and all
representatives together. Show still-reachable allocation count and exact shallow bytes for the
whole target slot after versioned non-leak exemptions. Preserve snapshot object links in both
languages. This is a simulation on the captured strong graph, not a count of independent leaks.
Rank single cuts by the remaining allocation count. Show all tied representatives, the remaining
bytes and reduction from baseline. If the best byte-saving single cut differs, name it separately.
Prioritize the specific registration/write only when a source-backed site reaches a winning object
on the measured step; tied counts alone do not establish a common cause. Compare with the joint
cut separately, and never sum single cuts or promise that removing one edge frees the measured bytes.
Prioritize the representative retention issues, then record a new trace in the same scenario.
Do not fabricate measurements for historical evidence.

### Known non-leak rules

Shared BTS VMs support both one shared context and a persistent common context plus separate
page contexts. The common context loads lynx_core.js; sharedData remains on its global object until
the VM is destroyed. group_id alone does not identify the context mode. VM-wide cache lifetime does
not exempt page allocations held by its entries. Check write/remove/limit contracts separately.

For remaining residual bytes, require the analyzer's exhaustive `residual.cache_retention`
measurement and `allocation_breakdown: {evidence_ref, node_ids, holders: [{label, evidence_ref}]}`.
The pointer is `/snapshots/N/residual/cache_retention`; select exactly the allocations discussed,
excluding nodes already counted in another finding or quantified leak lower bound.
Supply all holders already identified by the analyzer, using node references within that finding's
query/snapshot evidence. Any holder name/type is allowed, including __Engine closures; there is no
cache allowlist or automatic VM-lifetime claim. Holders have no ten-item display limit. Resolve the
same snapshot hash and node ord/id; never select by prose, label or a circular cache_retention reference.
Run `render-report.js --analysis ... --attribute-residual --finalize --format json ...` before rendering.
This emits `holder-retention-3` measurements from verified raw heaps; old v1 evidence stays readable.
Group by the complete nearest selected holder set and root flags; sum each self_size once.
Show other strong roots, GC atom_array co-retention, and unresolved native retention separately.
Keep all allocations in accounting; at most ten examples per row are displayed with snapshot links.
Attributed bytes are not reclaimable bytes and do not change leak/non-leak dispositions.
Sort source rows by attributed bytes descending (stable ties). Append rounded badges after the
source names without increasing the first-column width; badges may wrap. The user-specified
`residual-source-labels-1` rule marks moduleCacheMonitor, _$factoryCache, _$loadScriptCache and
__Engine as Non-leak. Match raw labels exactly; every holder/alias must match, otherwise show Leak.
Rows with no attributed holder show Needs verification. Keep Chinese/English labels in sync.
This presentation list does not restrict holder attribution or rewrite finalized finding totals.
If any source row is Leak, also show a red Leak badge on its finding title (including remaining
residual), replacing the existing displayed status. Otherwise preserve the title status. Apply
the same rule in main and child reports, with Chinese/English labels.
In the allocations/paths column, show string node contents using the snapshot viewer's string
color (light theme rgb(0, 128, 0)). Keep node links and IDs. Use the measured `string_preview`
text: the first 128 Unicode code points without the slot metadata suffix, appending ASCII `...`
only when truncated. Escape HTML; preserve surrogate pairs. Missing previews fall back to type/ID.
Keep type, linked node ID and size on the first line (e.g. `string @11951 · 80 B`).
Place the green string preview on a separate next line, followed by retention paths.
Wrap the preview in double quotes without JS/JSON string escaping; preserve its characters.
Surrounding quotes do not count toward the 128-character content limit.
Use the same 12px font size for string previews and retention paths.

Make each verified source location open its actual source line in a new tab. Link plain
locations directly; on collapsible source headings keep the native toggle and place a separate
link-colored upward-curving arrow just after the caption text with a small gap. Apply this to entry context, main steps,
branches, origin annotations and the child report. Prefer a content-verified Git permalink;
keep the adjacent `report-sources/` directory when moving local HTML with offline line targets.

Use analyzer `bts-residual-2` rule evidence; show finding badges as **非泄漏 / Non-leak**
in a light-yellow rounded pill matching the confidence badge style. Omit the known-non-leak
status from collapsible instance headings, and bold the full value and unit for known non-leak residual bytes.
Confirmed instance headings display **泄漏 / Leak** in red. Finding dispositions use
rounded pills: **泄漏 / Leak** in red on light red for `confirmed`, **非泄漏 / Non-leak** on light
yellow, and **观察信息 / Observation** in green on light green for `information`. Display labels
do not change the underlying dispositions or confirmed-leak counts.
Use **泄漏 / Leak** consistently in titles, labels, summaries and markers for `confirmed`.
When a finding heading has a matching status pill, remove the repeated terminal status and its
separator from the displayed title: `sharedData 保活页面回调，泄漏` becomes `sharedData 保活页面回调`,
and `GC Atom 字符串：已知非泄漏` becomes `GC Atom 字符串`. Apply the same rule to English and
child headings that have a status badge. Keep the badge and confidence; preserve original finding
titles, translation keys, conclusions and meaningful status words within the title body.
Source-table **泄漏 / Leak** badges do not promote a finding's actual disposition to `confirmed`.
Use **疑似泄漏 / Suspected leak** for `suspected`.
The **高置信度 / High confidence** badge uses blue text on a light-blue background; it indicates
confidence only, not a problem or leak.

- `debugger`: native `[debugger]` aggregates debugger allocations; ignore them.
- `builtin-function`: verified native intrinsics held by rooted context prototypes/constructors,
  such as Object.valueOf and Array.indexOf. Include their exclusively owned property storage/name
  strings, not arbitrary Function objects or descendants.
- `object-shape`: engine object layout metadata; ignore it.
- `gc-atom-string`: **GC only**, one raw non-weak holder, `atom_array`. Explain the GC implementation,
  measured KiB, temporary exemption and reuse on the next load. RC/unknown never use this exemption.
- `vm-current-app-id`: string exclusively held by the rooted VM global's `currentAppId` and its
  exclusively owned property storage (atom bookkeeping allowed). Verify `jscontext → global_obj`;
  reject other business holders or same-named properties on ordinary objects. Next page load
  replaces the VM-wide value and releases the previous string. Applies in GC, RC and unknown mode.
  Do not extend this rule to other VM caches without verified replacement/release contracts.

A string with another holder does not qualify from that snapshot alone. For the same-page sequence,
the analyzer can preserve an earlier atom-only match for a unique value of the same slot/size when
later additional holders all belong to other slots. Cite `reused_values` and the earlier observation;
do not claim object identity from IDs or exempt strings without that prior evidence.
Use the disjoint shallow bytes in `snapshots[].residual.rules`; preserve raw totals and unclassified
targets. Unmatched objects require separate analysis and are not automatically leaks.
Brief bilingual reasons and ignorable bytes belong in the outer report, outside leak candidate counts.

## Result import and rerender

Create this JSON manifest beside the analyzer results. Relative paths resolve against this manifest.

```json
{
  "schemaVersion": 1,
  "translations": {
    "<original finding title>": {"zh": "<Chinese title>", "en": "<English title>"},
    "<original finding conclusion>": {"zh": "<Chinese conclusion>", "en": "<English conclusion>"}
  },
  "pages": [{
    "analysisId": "<residualAnalyses[].id>",
    "inputDigest": "<residualAnalyses[].inputDigest>",
    "analyzerVersion": "<actual analyzer revision or script hash>",
    "rulesVersion": "none",
    "evidencePath": "instance-1-final.json",
    "reportPath": "instance-1.html",
    "decisions": [{
      "findingId": "<analysis.findings[].id>",
      "disposition": "suspected",
      "confidence": "medium"
    }]
  }]
}
```

Every finding requires exactly one explicit disposition: `confirmed`, `suspected`, `retained`, `excluded`, `known-non-leak`
or `information`. This classification is an analyst decision supported by the finding text, never a
counter threshold or automatic statistical verdict. Use `information` for observations without an
established retention finding; these do not establish absence of leaks.

Supply `translations` for every original finding title, conclusion, limitation, analyzer gap,
exclusion reason and optional `leakSizeBasis`. Each exact source string maps to `{zh, en}`; entries can
be shared across pages. Missing or empty translations are rejected during import. Preserve object names,
numbers, evidence references and conclusion strength in both languages. Translations are presentation
data and never overwrite the analyzer's original findings. They also drive confirmed-issue text and
leak-size tooltip text, so these remain consistent with the residual cards.

`excluded` additionally requires `exclusion: {ruleId, version, reason, evidenceRefs}` with pointers into
the finalized evidence. Rules come from the user; do not invent business exemptions.
`known-non-leak` uses the same exclusion object plus `bytes`, with a supported rule ID/version and
a reference to the latest `/snapshots/N/residual/rules/M`. Its bytes must match analyzer evidence.
Set `rulesVersion` to `bts-residual-2`. Fully covered pages with complete observations show
“Known non-leak”; remaining gaps keep their actual status.
Optional `leakBytes` requires confirmed findings and a `leakSizeBasis` describing non-overlap and bounds.

```bash
node <skill-dir>/scripts/trace_query.bundle.cjs --source-preparation "<work-dir>/source-preparation.json" memory-report \
  --analysis-run "<work-dir>/analysis-run.json" \
  --data "<work-dir>/preliminary/analysis.json" \
  --residual-results "<work-dir>/residual-results.json" \
  --output "<resolved-report-path>"
```

The API validates input digests, finalization, latest valid snapshot hash, findings, pointers and
versioned exclusions before modifying results. Each import replaces that page's earlier findings.
When rules change, reanalyze affected pages, regenerate both finalized evidence and HTML, then import
the replacements. Confirmed markers, issue counts and exclusions are rebuilt; no implicit cache reuse.
Partial imports leave other page states unchanged and visibly incomplete where applicable.
Unavailable/failed analyzer work can be recorded as
`failures: [{analysisId, inputDigest, error}]` alongside `pages`, with a translation entry for `error`; it clears that page's stale findings
and shows the failure without stopping other pages.

## Report and delivery

Deliver the **whole directory**, keeping `report.html`, `analysis.json`, `residual-results.json`,
per-page HTML/evidence JSON, extracted `snapshots/`, the source Trace and `assets/` together.
The directory can be moved or compressed later; no automatic archive or external publication is needed.
The master report embeds per-page HTML and offers a standalone child-report download.
The master report also embeds the Trace's extracted heap snapshots as inert JSON for offline inspection.
The original Trace remains a separate file in the directory. No automatic upload is performed.

Issue/finding links identify evidence snapshots through validated JSON pointers and snapshot hashes.
Representative object labels link directly to selected nodes and their Retainers, including zero-size
holders omitted from class summaries. The viewer checks the node ID at the supplied ordinal before
selection. Both report languages preserve these links; labels absent from translated prose appear on
a separate representative-object line. Opening the panel reserves the report's scrollbar gutter.
Clicking opens the shared Trace UI snapshot panel over the right side of the report. The viewer reads
the embedded snapshots and reuses the existing object, reference,
Retainers, comparison and download interactions. Click the uncovered left area, Close, or Escape to
collapse it. Metrics-only issues have no invented object-evidence link; zero-byte clearing metadata
has no heap graph. Snapshot sequence rows also link to captured profiles.
Embed the viewer shell with a same-origin `srcdoc` iframe and load its runtime assets from `assets/`.
A separate file:// HTML iframe has a different opaque origin and cannot open save-file or directory
pickers. Verify single-snapshot saving, directory export, cancellation, and ordinary download fallback.

Double-clicking `report.html` works offline without selecting a Trace or starting a local server.
Generation verifies the source Trace SHA-256 and existing snapshot hashes, and extracts missing
snapshot files from the Trace with chunk, length and JSON validation. Failed or metadata-only captures
show an explanation instead of an object graph. Embedded data is escaped and loaded into the viewer
only on first use; it is not duplicated in `analysis.json`. Runtime code and fonts stay in `assets/`;
the report does not include or require a Perfetto WASM Trace processor.
Rerendering legacy JSON without `artifacts.trace` requires `memory-report --path "<source-trace>"`.

Default Chinese with English toggle. Page and VM headings collapse charts and results. Shared VM name
filters span all generations, pages with their residual details, and issues, updating visible issue/page/confirmed/
suspected/incomplete counts. Language changes and folding preserve filters and chart legend selections.
Use up to seven peer sections: notes, page instances, abnormal MTS VM pool attribution, shared BTS VM slot
memory, optional Graphic memory analysis (only with global Krypton tracks),
JS heap snapshots, and conclusion.
Eligible page cards include Graphic areas and Canvas resource counts. Global Graphic headings also collapse;
its process curves stay global while its Graphic-page Shell bubbles follow page visibility.
Omit the Further analysis heading.
A sticky left contents navigator follows this order, with one creation-ordered list of actual
instance IDs. Show the full residual sequence, evidence, findings, gaps and standalone report
inside its page. A confirmed-leak icon follows the instance label only for `confirmed` residuals,
and follows the page-section label if any visible instance qualifies. All page instances start collapsed,
including analysis targets and confirmed leaks. Selecting an entry opens its page.
Preserve residual detail hashes and links from chart markers and conclusions; open the owning
page, scroll directly to its detail and highlight its instance in the contents. Support browser history.
Keep instance labels stable when filtering; hide filtered page entries while retaining section entries.
Translate navigation labels with the report. At widths <=1000px, use a collapsed sticky menu above
the report; collapse it after navigation and keep the target heading unobscured.
Verify the main report in both languages, including dynamic findings, limitations, gaps, exclusion
reasons, capture reasons and integrity labels, rather than checking only headings and navigation.

For specific user-selected snapshots, resolve the VM-generation-local 1-based number to a unique ID,
then extract it:

```bash
node <skill-dir>/scripts/trace_query.bundle.cjs --source-preparation "<work-dir>/source-preparation.json" memory-snapshot \
  --path "<trace>" --snapshot-id "<id>" --output "<work-dir>/selected.heapsnapshot"
```

Finish with the directory and entry report links, key measurements and actual conclusion strength. Distinguish general
memory issues, confirmed leaks, findings needing verification and unavailable evidence. A completed
statistical check with no issue does not prove all residual objects are released.
