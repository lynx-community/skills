---
name: source-preparation
description: Enforce source readiness and explicit failure decisions before memory analysis and final report delivery.
---

# Source preparation and failure decisions

This is the shared caller contract for Trace and delegated `js-memory-analyzer` work. It takes
precedence over the analyzer's standalone optional-source fallback. Tool output is evidence,
never a user decision. `unresolved`, `skipped`, “not prepared” or a disclaimer in the final report
does not authorize continuing after a source failure.

## Workspace and report paths

Before the first preflight or clone, run `memory-paths` **once per analysis** in the original invocation directory. Supply only the paths the user provided; either may be relative or start with `~/`. For example:

```bash
node "$TRACE_SKILL/scripts/trace_query.bundle.cjs" memory-paths --workspace "$WORKSPACE" --output "$REPORT_OUTPUT"
```

| User input | Clones, downloads and builds | Final report |
| --- | --- | --- |
| Workspace and output | Fresh child of workspace | Explicit output, even when it is outside workspace |
| Workspace only | Fresh child of workspace | `<workspace>/report.html`, with its companion files alongside |
| Output only | Fresh system temp directory | Explicit output; do not require a workspace |
| Neither | Fresh system temp directory | Usual `memory-analysis-report/report.html` under the invocation directory |

`analysisRunPath` records the wall-clock start at this first command. Keep it with the handoff
and pass `--analysis-run "$WORK/analysis-run.json"` to `memory-analysis` (or export `LYNX_ANALYSIS_RUN`).
At final `memory-report`, pass `--analysis-model` with the exact model identity exposed by the
runtime completing the report, or set `LYNX_ANALYSIS_MODEL` for that invocation. If the host
does not expose it, leave it unrecorded; do not infer it from the agent name or directory.

Save the returned absolute `workDir` (`WORK`), `tempDir` and `reportPath` for the entire run, including retries and delegated `js-memory-analyzer` work. A workspace designates **where to work**, not a source checkout or permission to reuse one. Do not empty a pre-existing workspace. Put new frontend, Lynx and remote tool checkouts under `WORK`. Read an explicitly supplied local Skill from its own directory. Keep Gecko downloads, source manifests, build dependencies/outputs, preflight proofs and logs under `WORK`. When a supplied local source needs a temporary build, use an isolated copy under `WORK` preserving local changes; avoid recursively copying the run directory if the source contains it. Supplied read-only inputs stay at their original locations.

Set `TMPDIR`, `TMP` and `TEMP` to `tempDir` for each analysis/build subprocess; direct any build-specific scratch/cache output to `WORK` as well. Run each build from the checkout directory its revision requires. Pass absolute paths across cwd changes. Write the preliminary `memory-analysis --output "$WORK/preliminary"` there. For final `memory-report`, read that preliminary `analysis.json` and pass **`--output "$REPORT_PATH"`** (the returned `reportPath`), including for workspace-only requests. Deliver the HTML and its portable companion files together; exclude `WORK` from report delivery and size totals even when it is under the report directory.

## Step timing

Use the same `analysisRunPath` from the first `memory-paths` for the entire run. Export `LYNX_ANALYSIS_RUN` **in every new shell** or pass `--analysis-run <absolute path>`; give delegates this path and the absolute Trace CLI path. Trace commands record their own intervals, including preliminary queries, snapshot extraction, per-capture preflights and source binding, residual import, packaging and final HTML generation. Do not wrap the same Trace command a second time.

Time **every external operation as it happens**, including retries and fallback branches. Use short labels identifying the action and scope (repository, build variant, resource or `instance N` / `slice N`). Separate fetching and checkout, dependency installation, Lynx core/Krypton and frontend builds, Gecko query/download/decode, Slardar/SCM recovery, snapshot analysis/retainers, symbolization, source investigation, evidence finalization and child HTML generation when they are distinct operations. An opaque tool invocation is one measured interval; never invent its internal timings.

```bash
export LYNX_ANALYSIS_RUN="$WORK/analysis-run.json"
TRACE_CLI="$TRACE_SKILL/scripts/trace_query.bundle.cjs"
node "$TRACE_CLI" memory-step run "检出 · Lynx" -- git -C "$LYNX_SRC" checkout --detach FETCH_HEAD
node "$TRACE_CLI" memory-step run "堆图查询 · instance 6" -- node "$ANALYZER/scripts/analyze-snapshot.js" retainers --with-locations "$SNAPSHOT" "$TARGET"
```

`run` executes the original argv and preserves its streams and exit status. Prefix the external commands shown in the checkout, build, Gecko and analyzer guides with this wrapper; exporting the run path alone does not time an external executable. For agent investigation, a delegate call or waiting for input, start **before** that work, keep the returned ID, and end it immediately when work returns, including `failed` on failure:

```bash
ID=$(node "$TRACE_CLI" memory-step start "源码核查与泄漏归因 · instance 6")
# Perform the investigation. End using the same ID, even from another shell.
node "$TRACE_CLI" memory-step end "$ID" ok
```

Use a fresh interval for each attempt; `memory-step skip "前端构建 · 使用已发布产物"` records a deliberate skip without assigning a duration. Parallel delegates write independently. Close all finished external steps before `memory-report`; an interrupted one remains `OPEN`. The report orders rows by start time and counts overlapping intervals only once in wall-time coverage. Unrecorded time is shown separately, never inferred from file timestamps, Trace events or chat history. The final timing snapshot is taken after report content generation and before the final HTML/JSON writes; offline rerenders and subsequent delivery do not extend the original run.

## Analyzer Skill source

Select `js-memory-analyzer` at the start of memory analysis, before the first snapshot preflight. These are conversation inputs. Select it independently of the Gecko query tool and of frontend and Lynx runtime source decisions.

| Requested analyzer source | Action |
| --- | --- |
| Local Skill directory or `SKILL.md` path | Expand `~` and resolve relative paths from the original invocation directory. Read that `SKILL.md` and use the files beside it, preserving uncommitted changes. |
| Versioned Skill URL | Fetch the addressed Skill directory, including its `SKILL.md`, references and scripts, at the requested revision under `WORK`. |
| `vmsdkcli` commit or branch | Shallow-fetch the exact commit or `refs/heads/<branch>` from `git@code.byted.org:lynx/vmsdkcli.git`. Resolve a short SHA only if unique in that repository. Read `ai/skills/js-memory-analyzer/SKILL.md` from that checkout. |
| No analyzer source specified | Use the same checkout procedure with `refs/heads/develop`, even if another analyzer is installed locally. |

For the default, run once in the fresh work directory. For an explicit branch or commit, set `ANALYZER_REF` to the requested full branch ref or full commit **instead of** the default below:

```bash
ANALYZER_REF=refs/heads/develop
ANALYZER="$WORK/vmsdkcli/ai/skills/js-memory-analyzer"
git init "$WORK/vmsdkcli" &&
  git -C "$WORK/vmsdkcli" remote add origin git@code.byted.org:lynx/vmsdkcli.git &&
  git -C "$WORK/vmsdkcli" fetch --depth 1 origin "$ANALYZER_REF" &&
  git -C "$WORK/vmsdkcli" checkout --detach FETCH_HEAD &&
  git -C "$WORK/vmsdkcli" rev-parse HEAD &&
  test -r "$ANALYZER/SKILL.md"
```

For an explicit commit, verify that `HEAD` equals it. For a local path or Skill URL, set `ANALYZER` to the absolute directory containing the selected `SKILL.md`. Read that file before invoking scripts. Pass this same directory to preflight, symbolization, per-page analysis, rendering, retries and delegated work. Record the requested source and actual revision under `WORK`; use the resolved commit as `analyzerVersion` in residual imports. If no commit describes the files used, record their location and SHA-256 of `SKILL.md` and the scripts actually run.

Every delegated heap request explicitly requests **snapshot locations and source binding**. Pass `--with-locations` to the selected analyzer's `analyze-snapshot.js` for initial evidence and all follow-up `retainers` queries; supply `--residual-context` separately for BTS sequences. The caller owns source preparation, recovery decisions and final delivery. If a pinned analyzer predates the switch, check its help and documented location support; keep its actual capabilities and any limitation visible.

If an explicit source cannot be fetched or read, report the error for that source without switching versions.

## Two checkpoints

1. **Before `memory-analysis`, `memory-snapshot` or delegated heap analysis**: resolve every
   supplied frontend project and Lynx runtime preparation. Record prepared manifests or the
   user's explicit opt-out. An absent runtime selection is **pending**, not `not-provided`:
   automatically read the Trace version, require `>= 4.5.0`, select/probe the remote and prepare public scripts.
   A recorded version below `4.5.0` is invalid even if its tag exists: these memory-analysis capabilities
   started in Lynx 4.5. Use the missing-tag recovery flow and request usable source/revision, without
   silently upgrading or building the invalid tag.
   Ask for missing source/revision only when automatic resolution fails. Tool directories and
   a frontend checkout never count as a Lynx checkout.
   Run `lynx-source-version --path` even for an explicit revision. Gate the actual SDK target
   with `lynx-build-check` before building and pass its proof to runtime `frontend-prepare`
   ([commands and cross-platform SDK rules](./lynx-sources.md#choose-the-build-entry-from-the-repository-and-sdk-consumer)).
   In internal memory analysis first run [Gecko discovery](./gecko-frontend.md), even with no supplied
   frontend repository. `page-metadata` is a preparation preflight. Do not mark frontend `not-provided`
   while a complete explicit/recorded tuple is unprocessed. Try SCM for each unobtainable Gecko
   SourceMap. If template and JS were fetched but any map remains unavailable, record a partial
   release with both the verified inventory and the per-script fallback errors. Record failed
   releases and continue automatically. Retain the ledger, instance associations and snapshot binding
   evidence at final review.
2. **Before analyzer finalization, `memory-report` and delivery**: review snapshot bindings,
   including preflight returned by the analyzer. Pass preliminary `analysis.json` when checking
   business JS to [corroborate sparse bindings](./gecko-frontend.md#corroborate-a-sparse-binding-with-another-snapshot)
   before asking about insufficient evidence. A real mismatch reopens the source decision.
   Pause affected analysis and finalization until that decision is resolved. Returning a
   preliminary report, `source_materials: skipped` or “sources unavailable” cannot close it.

`memory-analysis` emits preliminary artifacts so their snapshots can be checked; those files
are not the final delivery. Version/source preflight and the config inspection needed to resolve
a failure are allowed while the analysis checkpoint is pending.

## One failure policy for both skills

- **Frontend mismatch or supplied-artifact acquisition/validation failure**: inspect project
  configuration, imports and build scripts. Show file/line evidence for variables, conditional
  branches, asset prefix/public path, mode, define, minification and platform inputs that may
  explain the difference. Separate proven causes from hypotheses and unknown recording inputs.
  Ask the user to abort, continue without the affected artifact assistance, or provide an
  explicit artifact locator. **Wait for the answer.** Recheck each replacement and repeat
  these choices until matched or explicitly aborted/opted out. No replacement retry cap.
- **Source and prebuilt artifacts supplied separately**: acquire both as specified, do not
  build the frontend by default. Bind Trace locations → supplied generated JS → matching map →
  the specified original source project. A replacement locator does not replace that project.
- **Lynx acquisition/selection failure**: follow the source/revision recovery loop. Fresh
  initialization/dependency/build failure gets environment diagnosis and one automatic retry;
  after that ask skip-runtime-assistance or abort. At binding, if no core candidate wins but one
  partially matches, **do not ask yet**: compare Trace platform and actual SDK build arguments first;
  correct any wrong target even with zero matching offsets. Keep the binding pending and run the same-revision
  [core rebuild and recheck](./lynx-sources.md#recover-a-partially-matching-core). Ask about an
  unresolved conflict only after recovery. Successful recovery needs no extra approval.
- **Evidence gap**: missing locations, sparse/ambiguous candidates, an unreferenced prod/dev
  variant or absent map do not prove a mismatch. Keep unverified locations unused and record
  the limitation. Do not label a real offset/name conflict or unreadable required input as an
  evidence gap. For a supplied frontend project, keep `frontend.binding.state` **pending** if a
  business location used in the analysis is generated-only and the user has not accepted that scope.
  Follow the [binding question](./frontend-sources.md#generated-only-frontend-locations) before
  finalization. On acceptance record the script/scope and the user's words in `binding.reason`, use
  `limited` with the applicable limitation, and keep the validated JS. This is not a project opt-out.

The analyzer returns binding facts (`status`, `failure_kind`, candidates, counts, hashes and
reason) to the caller. The caller owns config diagnosis, questions, source decisions and the
continuation checkpoint. Neither skill may reinterpret a technical skip as user consent.

## CLI ledger

The Agent writes `source-preparation.json`; never ask the user to author it. Pass the global
`--source-preparation <path>` alongside active `--frontend-manifest` / `--lynx-manifest`.
Both `frontend` and `lynx` are mandatory:

```json
{
  "version": 1,
  "frontend": { "state": "prepared", "manifestDigest": "<frontend manifest digest>" },
  "lynx": { "state": "prepared", "manifestDigest": "<runtime manifest digest>" }
}
```

States:

| State | Required evidence / allowed use |
| --- | --- |
| `prepared` | Current validated manifest and its digest; before final report, completed `binding` review below. |
| `not-provided` | Frontend only, when no frontend source/artifacts were supplied and Gecko acquired none. Never use for Lynx. |
| `opted-out` | `reason` naming scope and limits, plus `userStatement` quoting the actual user answer. Omit that group's manifest. |
| `pending` | Missing inputs, preparation/validation failure or unanswered question. Blocks analysis and delivery. |
| `aborted` | User terminated this analysis. Blocks further analysis and delivery. |

Opt-outs apply only to the scope named by the user. For a single failed project in a multi-project
manifest, use its existing `abandoned: {reason, userConfirmed: true}` entry and preserve other active
projects; include the actual user statement in `reason`. Reprepare the manifest and update its digest.
A whole-group opt-out must not be inferred from a per-project answer. Existing decisions remain valid
for unchanged inputs and do not need another question. A replacement resets its binding review.

For each prepared group, after reviewing every exported snapshot, add:

```json
{
  "state": "verified",
  "snapshotSha256s": ["<each unique exported snapshot SHA-256>"],
  "reason": "<preflight evidence paths, hashes, candidates/counts and verified binding scope>"
}
```

as its `binding`. Use `state: "limited"` only for a documented evidence gap, with `limitation` set
to `no-locations`, `insufficient-evidence`, `unused-artifacts`, `no-snapshots` or `no-map`.
Record all gaps in `reason`; unused variants may coexist with matched artifacts. With no exported
snapshots use `snapshotSha256s: []` and `no-snapshots`. A mismatch uses `binding.state: "mismatch"`
until resolved; unanswered review uses `pending`. Do not mark them limited to bypass a question.

The CLI checks decisions before Trace initialization and before final report side effects, checks
manifest digests and final snapshot coverage, and persists the ledger in `analysis.json`.
Offline rerender may reuse a completed ledger and the same saved inventory. Legacy data requires
an explicit ledger and manifests for prepared groups; legacy absence is not consent.
When refreshing sources, pass every prepared group's manifest together; otherwise omit all manifests
to reuse the saved inventory. Before importing results after an opt-out, refinalize affected analyzer
findings without the abandoned attribution. The report records group opt-out reasons and removes that
group's cached source links while retaining other verified locations.
The ledger records conversation evidence; it cannot independently authenticate user quotations
or prove a binding review was honest.
