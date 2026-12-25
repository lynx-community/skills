---
name: gecko-frontend
description: Acquire published frontend artifacts by exact Gecko identity in internal Trace memory analyses and bind them only to verified page snapshots.
---

# Internal Gecko frontend artifacts

Use this route only for an **internal** analysis (as established by the caller or the selected internal Lynx repository). In OSS mode do not fetch or run a Gecko query Skill, clone `perf_infra`, authenticate, or query either regional service, even if the user supplies a tool override or the Trace contains a tuple. Keep the existing frontend project/build and explicit-artifact workflows. Gecko supplies **frontend** inputs; it never selects the Lynx runtime commit.

## Discover the work before memory analysis

Run this metadata-only preflight over the **entire Trace**, before limiting analysis to pages or preparing frontend outputs. No source manifest is required:

```bash
node "$TRACE_SKILL/scripts/trace_query.bundle.cjs" page-metadata \
  --path "$TRACE" --output "$WORK/page-metadata.json" --gecko-ledger "$WORK/gecko-outcomes.json"
```

One page may emit `LynxPageMetadata` repeatedly while `gecko_channel`, `gecko_bundle` and `res_version` become available. Read **all** observations for that instance before deciding whether to fetch. For example, `(channel, bundle, empty)` followed by `(empty, empty, version)` supplies one complete tuple. Empty fields never erase earlier values. Do not borrow from another instance or process; if the process is unknown, keep different tracks separate. If a field has conflicting nonempty values, retain complete tuples observed in single events, without assembling a new tuple from ambiguous fragments. Keep `res_version` as text; do not infer missing fields from the URL.

`events` preserves the raw observations; `instances` lists their slice IDs and any `missing_fields` or `conflicting_fields`. Each entry in `resources` is a distinct complete tuple, with the supporting `slice_ids` and deduplicated `instances` (`instanceId`, `processUpid`) derived from known processes. If the union is still incomplete, record the missing fields and continue with the existing frontend source workflow for that page. No Gecko request was made for it; other pages and explicitly supplied complete tuples remain eligible.

Also accept a **user-supplied** `(gecko_channel, gecko_bundle, res_version)` with optional region and instance ID. For a single tuple, append `--gecko-channel "$CHANNEL" --gecko-bundle "$BUNDLE" --res-version "$RES_VERSION"` and, if given, `--instance-id "$INSTANCE_ID"`. Merge any further explicit tuples into `resources` by the same exact identity before querying. Use `resources` as the worklist rather than querying per event or per page. Share the inventory, downloaded files and final outcome for that tuple across all associated instances. A tuple without a known instance may be fetched but must not be assigned to every page. Use unambiguous recorded evidence or ask which instance is intended. Preserve conflicting explicit/recorded identities and clarify association rather than overwriting either. With no event and no explicit tuple, continue with the existing source workflow without a Gecko query.

## Select the Gecko query Skill for this run

Accept these as conversation inputs; they are not `trace-query` CLI flags. Set up the tool only if the deduplicated worklist is nonempty. Use one selected tool version for the entire Trace, including region discovery, downloads and retries.

| User input | How to select the tool |
| --- | --- |
| Gecko query Skill address | Accept an explicit local Skill directory, a path to its `SKILL.md`, or a URL identifying the Skill directory or `SKILL.md` at the requested version. Resolve relative paths from the invocation directory and expand `~`. Read that exact local Skill without modifying it, or fetch the addressed remote Skill and its required references and scripts into `WORK` at the same revision. Follow that Skill's own instructions and interface. |
| `perf_infra` commit or branch name (`branch_name`) | Fetch the requested commit or exact `refs/heads/<branch>` from `git@code.byted.org:lynx/perf_infra.git` at depth one into a fresh checkout under `WORK`. Expand a short commit only if it can be resolved uniquely in that repository. Pin the checkout to the fetched commit for the run. |
| No Gecko tool source specified | Fetch `refs/heads/develop` from `git@code.byted.org:lynx/perf_infra.git` at depth one. Do not use the remote's default `HEAD` or an existing checkout. |

For a `perf_infra` checkout read **`gecko/AGENTS.md` in that checkout** and use the `gecko-template-query` Skill it points to. Use the exact-template query and asset-download workflow; the package ZIP downloader does not provide the same contract. A full branch ref selects a branch even when a tag has the same name. For example, for the default source or a requested branch:

```bash
# Use develop only when no override was supplied; otherwise set the requested branch.
GECKO_BRANCH=develop
git init "$WORK/perf_infra" &&
  git -C "$WORK/perf_infra" remote add origin git@code.byted.org:lynx/perf_infra.git &&
  git -C "$WORK/perf_infra" fetch --depth 1 origin "refs/heads/$GECKO_BRANCH" &&
  git -C "$WORK/perf_infra" checkout --detach FETCH_HEAD &&
  git -C "$WORK/perf_infra" rev-parse HEAD
```

For a commit request use the resolved full commit in place of `"refs/heads/$GECKO_BRANCH"` and verify that `HEAD` equals it. In the preparation record under `WORK`, keep the requested locator/ref and the resolved Git commit, or the resolved Skill locator and `SKILL.md` SHA-256 when no Git revision is available. Keep this tool provenance separate from the Gecko `res_version`, SCM build version, and business/Lynx commits.

If inputs point to different tool versions with no clear selection, clarify which one to use. If the chosen tool cannot be obtained or used, record its actual `setup` error for the affected releases and continue under the existing failure policy. Do not fetch or combine with `develop` as an implicit fallback.

## Select one region, then retrieve published files

- **One region per Trace.** Use an explicitly known `cn` or `row` for all requests. If unknown, use one complete tuple to try CN/ROW exact lookup. Confirm the region from an exact inventory hit and reuse that response for the tuple's downloads. A definitive not-found may be tried in the other region. If both are probed and both match, ask for the region. Auth errors, service failures and timeouts do not prove not-found. Once resolved, reuse the region even for later misses; never fill a missing tuple from the other region.
- Example exact inventory for a `perf_infra` revision that provides this script (no files downloaded by this command). For another revision or explicit Skill, use its documented entry point and flags:

  ```bash
  QUERY="$WORK/perf_infra/.agents/skills/gecko-template-query/scripts/query-template.sh"
  "$QUERY" --region cn --channel ecom_mall_cards --bundle cards/activity \
    --res-version '7631398844076441609'
  ```

- In an analysis, use the same concrete region and tuple to download `--asset template`, each required `--asset javascript --js-path "$JS_PATH"`, and the **same JS row's** `--asset sourcemap --js-path "$JS_PATH"` when `sourcemap.status` is `ready`, each with its own `--output`. Use the actual `data.jsFiles[].path`, not the basename of a hashed CDN object. Keep template, decoded entry/other JS and paired maps separate; only decoded JS is a snapshot-position candidate. Store different tuples and scripts in separate directories, preserving the runtime basename and original bytes. Record paths, sizes, SHA-256, regional identity and map status. Inventory/URL alone does not mean a download succeeded. Do not include JWTs, signed URLs or headers in evidence.
- Use published source provenance (`data.source.repositoryUrl` + `commit`, or the equivalent Codebase commit URL) to resolve the **business Git repository and exact commit**. Fetch that commit at depth one into a fresh checkout, verify origin/HEAD and use the indicated source subproject (`targetPath`) to locate original files. SCM alias/version and branch alone do not pin source. No frontend rebuild is needed for these published bytes. If user-specified source differs, keep its identity separate; resolve a conflict before attribution. If provenance is absent, use a compatible supplied source or retain a generated-only limitation; never claim an original location without a matching map and source content.
- **Failure to obtain required template or decoded JS** (including setup, exact lookup, empty JS inventory, failed download or digest verification): record the actual failing step and error and automatically continue without that release. If a shared failure prevents further attempts, distinguish those releases in the ledger. A SourceMap failure alone uses the fallback and partial outcome below.

### Recover unavailable SourceMaps from SCM

For **every** decoded JS with a missing, failed or unverifiable Gecko/Slardar SourceMap, complete the exact SCM fallback before recording the acquisition result. Use the selected Skill's SCM recovery procedure when present (in `perf_infra`, see `.agents/skills/gecko-template-query/references/scm-sourcemap-recovery.md`). If the selected revision has no SCM procedure, apply the steps below without changing the Gecko query tool. When delegating, explicitly request the published files **and** SCM recovery for unavailable maps; an inventory or an unsuccessful Slardar lookup alone is not the completed task.

- Use the exact deployment's `data.source.scmRepoName` and `data.source.scmVersion`. Resolve missing coordinates from the deployment record before giving up, and never substitute the Gecko version or the Slardar release ID. Download the exact SCM archive with the current user's authorized `bytedcli` session. Share that archive or its terminal error across all unresolved JS from the same build; do not download it once per JS or page instance.
- Check the bundle and archive layout, match the archived JS SHA-256 to the decoded Gecko JS, and validate the paired map before accepting it. A name match, list of standalone files, or an inaccessible archive cannot establish whether the exact map exists. SCM recovery success supplies a normal map candidate; snapshot and original source checks still apply.
- If recovery fails, keep the downloaded template, JS and verified maps. Record the Gecko status and the exact SCM step/error for each unresolved JS, including a permission failure such as an archive download returning HTTP 403. Missing coordinates after lookup are a provenance failure; do not claim that a download was attempted. Render and continue with verified generated positions for this Gecko resource, without claiming original source coordinates for the unresolved JS. An independently supplied project or required artifact still follows its own failure policy.

## Save outcomes for the report

Start from `gecko-outcomes.json` created by `page-metadata --gecko-ledger`. Fill each pending row
in place with its outcome, then use that object as `source-preparation.json.gecko`. Keep the three
original identity fields and associated scopes from the worklist. For example, when the Trace says
`pages/root/template.js`, keep that exact string for success, partial success and failure alike.
The Gecko query tool can normalize the input to `pages/root` for lookup and return `data.bundle`
in directory form; never use that response as the ledger key. Different case, version or channel
is a different tuple. Preliminary analysis and final import compare associated, unambiguous pages
against their Trace tuple. On mismatch correct the record using the original worklist and verified
download evidence; no new download is needed solely to restore the key.

Write `gecko: {region?, resources}` in `source-preparation.json`. Save one record per exact tuple, with `gecko_channel`, `gecko_bundle`, string `res_version` and the `instances` list from preflight. Add a user-supplied association only when it resolves to an unambiguous page. Include `processUpid` when known; use an instance-only association only when its page is independently verified. Leave `instances: []` when no page association can be established. The report uses this list, so one shared release is shown for all its verified instances, including pages without a snapshot.

- For failure write `state: "failed"` and `error: {stage, message, attemptedRegions?}`. Use the actual step (for example `setup`, `lookup`, `download`, or `digest`) and a useful diagnostic such as the HTTP status and asset path. Omit `attemptedRegions` if no regional request was made. Strip credentials, headers and signed URLs before writing any report evidence. This terminal state does not require a user statement or make frontend `pending`.
- When template, JS and all their maps were obtained, write `state: "prepared"`. When template and JS were obtained but maps remain unresolved after SCM recovery, write `state: "partial"` with `sourceMapFailures: [{jsPath, gecko: {status, releaseId?, message?}, scm: {stage, repo?, version?, message}}]`. The allowed SCM stages are `provenance`, `download`, `archive`, `match` and `validation`. Include the exact SCM repo/version unless resolution failed at `provenance`. Record `download_failed` or `validation_failed` if a map marked `ready` failed at that step. Record actual errors without credentials or signed URLs.
- Both states include `projectId`, resolved `region` in the Gecko ledger, and `artifacts: [{kind, path, sizeBytes, sha256, localFile}, ...]` for **every** verified download (`kind` is `template`, `javascript`, or `sourcemap`). Use stable release-relative paths, byte counts and SHA-256 digests; a map with a path other than `<jsPath>.map` specifies its paired `jsPath`. `localFile` is an absolute path. The packager verifies size/digest, copies into `gecko-artifacts/`, saves relative links for offline rendering and removes `localFile`. The report preserves the partial inventory and missing map reasons even if no snapshot binds to that release.
- `pending` is only for an unfinished tuple and blocks analysis. Do not leave a failed tuple pending, write a legacy `skipped` record, or infer a whole frontend opt-out. When no Gecko acquisition succeeded and no other frontend input was supplied, use frontend `not-provided`. Keep all supplied inputs on their usual paths.

The ledger is carried into `analysis.json` and used by both Gecko result fields in the report. Preserve it when finalizing bindings or regenerating offline. Rendering reads the saved ledger and never queries Gecko.

## Bind to the instance's snapshot, not just the deployment

Pass the acquisition ledger to **both** preliminary and final `frontend-prepare`:
`node "$CLI" --source-preparation "$WORK/source-preparation.json" frontend-prepare --config "$CONFIG" -o "$MANIFEST"`.
Use the actual downloaded JS pathname recorded in the ledger. The preparer keeps an explicitly supplied map, pairs a map obtained
for that release, or reuses a single map digest from another version in the same region/channel/bundle only after checking
identical template bytes and identical decoded JS bytes at the exact same relative path. Conflicting donor maps are not used.
Check `mapFromResVersion` for the donor. Keep the original per-release acquisition outcomes and the target's own snapshot checks;
do not copy a script ID. Hand the **prepared** map path and digest to `js-memory-analyzer`, including when acquired from Slardar
or a content-identical release. Never strip the map from the binding to work around one ambiguous position.

Inspect `sourcesContent` for a mapped dependency absent from the checkout. A snippet from the map is not a verified repository
permalink. For independent confirmation use the dependency lockfile integrity and compare the published member bytes.
When duplicate generated positions agree on the original file and line, retain the line without claiming one column;
when they disagree on the file or line, only that generated interval is unresolved.

Treat acquired Gecko files like separately supplied prebuilt artifacts in `frontend-prepare`. For a covered project prefer the recorded release's bytes; keep user-specified artifacts/source and any uncovered projects on their existing paths. Do not substitute a failed lookup for the user's explicit inputs. Use a separate project ID per tuple/source revision, the original source root as `root`, the published release as `artifactOrigin` (a stable, non-secret URL), and explicit `artifactFiles` per decoded JS/map. With no available original source use a separate empty local root for generated-only evidence, not the download directory as a claimed source checkout.

1. Register each Gecko JS with **`snapshotChecks: []`** in its artifact entry. This prepares and fingerprints the files but prevents filename-only binding in the preliminary report. Save the per-tuple acquisition outcomes alongside the normal `frontend` and `lynx` decisions, then extract snapshots using the normal preliminary `memory-analysis`.
2. Join each prepared or partial resource's `instances` to `analysis.json.snapshots[].instanceId` and check the page's `processUpid` (or `resourceProcessUpid`) against the association when known. Keep the source `slice_ids` and preserve VM generation and slot when applicable. Duplicate instance numbers across processes, multiple tuple revisions on one instance, or shared VM snapshots need independent evidence of ownership. Never infer ownership from `viewN`, filename, order or equality of slot/instance numbers. One page's slot graph may contain other pages' scripts. Compare the actual snapshot script table, full URL and page-owned locations before selecting a candidate.
3. Run the batch check **before** handoff to per-page analysis. Source navigation covers every complete,
   identity-valid viewer capture with matching script locations, including earlier, cleared and trend-only
   captures. A `limited` decision or listing every snapshot SHA does not waive the individual checks.
   `$ANALYZER` is the [analyzer Skill directory selected for this run](./source-preparation.md#analyzer-skill-source).

   ```bash
   node "$TRACE_SKILL/scripts/trace_query.bundle.cjs" --source-preparation "$WORK/source-preparation.json" \
     frontend-check-snapshots --data "$PRELIMINARY/analysis.json" --manifest "$WORK/frontend-manifest.json" \
     --analyzer "$ANALYZER" --output "$WORK/viewer-preflight"
   ```

   Use unchanged JS bytes and the analyzer's distinct function/bytecode offset **and name** checks. Do not force `--script-id`. Test competing artifacts and require a unique high-confidence match; acquisition success or a matching source commit is not snapshot validation.
4. Use the new `viewer-preflight/frontend-manifest.json` in subsequent analysis and `memory-report`.
   Set `frontend.manifestDigest` and `frontend.binding.unboundScripts` from `coverage.json` without
   replacing the other source decisions. Inspect each unresolved result; conflicts still require
   the existing recovery workflow. The command saves individual positive receipts with target-local
   script IDs and cross-snapshot witnesses where applicable. For sparse scripts, the report keeps
   the actual bound release, reason and definition counts; neither a basename nor another capture's
   ordinal/ID is a substitute. Check a representative link and switch to the preceding snapshot and
   at least one other instance in the viewer. Verify the original file/line where a map exists.

### Corroborate a sparse binding with another snapshot

Use this local check for any explicitly scoped frontend JS with available Trace heaps, including
user-supplied artifacts. It does not require Gecko access.
The fallback runs only for `insufficient-evidence` with a unique non-conflicting target script.
It looks in the **same Trace, process and BTS VM generation**, using complete snapshots with a verified
VM pointer and slot assignment. A snapshot from another page can carry the target slot's holder
functions if it was taken from a different slot in that shared VM. The witness must independently
pass the normal preflight for the same full URL and JS
bytes, and share at least three distinct definitions backed by the same live function IDs, names,
offsets and slot ownership. These are links to a verified compilation; the donor's definition count
is never added to the target's local count. Use the **target** script ID and snapshot hash in the new
binding; the final report also checks the Trace hash. Never copy a script ID between snapshots or
chain corroborated bindings. Equal filenames,
versions, offsets, or slot numbers alone are insufficient.

If no witness qualifies, keep the original limitation (`insufficient-evidence`), rather than
describing it as missing JS. No locations, real conflicts, and ambiguous candidates still use
the existing handling. Cross-snapshot corroboration changes neither SourceMap availability nor
the confidence of the leak finding. If only older analyzer tooling is available, keep the
existing single-snapshot check and report cross-snapshot recovery as unavailable.
