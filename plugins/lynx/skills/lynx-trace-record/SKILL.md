---
name: lynx-trace-record
description: Record, download, and validate Lynx performance traces with agent-lynx. Use for startup, first-frame, interaction, or memory capture, .pftrace export, and capture-quality checks.
---

# Lynx Trace Recording

Capture Lynx performance work as a compressed Perfetto `.pftrace` file, then
verify that the file is parseable and contains the events needed by the task.

Use `agent-lynx global-switch` and `agent-lynx trace` directly. Do not send raw
`Tracing.*` or `IO.*` CDP requests for this workflow.

## Scope

This skill covers:

- selecting the target DevTool client;
- starting before the workload so startup and first-frame events are captured;
- stopping and downloading the returned stream;
- checking data-loss state, parse success, trace identity, event names, and
  task-specific evidence before delivery.

This skill does not perform full bottleneck, jank, rendering-pipeline, or
regression analysis. After the capture is validated, use
`lynx-trace-analysis` when the user asks what caused a performance problem.

## Requirements

- If `agent-lynx` is not on `PATH`, run the same commands with `npx`:

  ```bash
  npx --yes agent-lynx <command> [options]
  ```

- Android requires a `local_test` channel package.
- iOS requires a Lynx Profile package.
- Lynx DevTool must be enabled, and the app must appear in
  `agent-lynx list-clients`.

Runtime integration details are documented in the
[Lynx trace setup guide](https://lynxjs.org/guide/devtool/trace/record-trace.html#setup).

## Recording Workflow

The order matters. Start tracing before building or opening the target page if
the task needs startup or first-frame evidence.

### 1. Select one client

```bash
agent-lynx list-clients
```

- If no client is available, connect the device, launch the target app, and
  wait for DevTool discovery.
- Choose the target app and use its `--client <clientId>` for both switch and
  trace commands throughout the recording.

### 2. Start tracing before the workload

Read the DOM tree switch on the selected client and remember its boolean
`value` for this recording:

```bash
agent-lynx global-switch get --key enable_dom_tree --client <clientId>
```

If `value` is `true`, turn the switch off:

```bash
agent-lynx global-switch set --key enable_dom_tree --status off --client <clientId>
```

If the original value is `false`, skip the write. If the read or write fails,
resolve the error before starting. Once the switch is off, start tracing:

```bash
agent-lynx trace start --client <clientId>
```

Add [recording options](#recording-options) to this command when the task
requests memory data, category filters, or JS profiling.

On Android, the first call may return `restartRequired: true` after enabling
`enable_debug_mode`. In that case:

1. Force-close and restart the app, then rediscover the same app on the same device.
2. With its current client ID, read the switch again and turn it off if needed.
   Keep the original pre-recording value for cleanup.
3. Run `trace start` with the same recording options and the current client ID.
   Confirm `started: true` before opening the target page.

Do not continue to the workload after a response that says tracing was not
started.

### 3. Reproduce the intended workload

Build or open the page only after tracing has started. Then perform exactly the
actions the trace is meant to cover, such as initial page load, scrolling,
clicking, data updates, or navigation.

When the user provides a URL and wants the `agent-lynx` CLI to open it, use the
selected client explicitly:

```bash
agent-lynx open '<lynx-url>' --client <clientId>
```

Avoid unrelated interactions that make the capture harder to attribute.

### 4. Stop and retain the stream handle

```bash
agent-lynx trace end --client <clientId>
```

Keep both fields from the JSON response:

- `stream`: the numeric handle required for download;
- `dataLossOccurred`: whether the trace controller reported lost data.

Keep `enable_dom_tree` off while reading the stream in the next step.

### 5. Download the trace

```bash
agent-lynx trace read-data \
  --client <clientId> \
  --stream <handle> \
  --output ./capture.pftrace
```

Use the exact handle returned by the latest successful `trace end`. Keep the
device connected until the download completes. The stream is closed after the
download attempt and should not be reused.

### 6. Restore the DOM tree switch

Once `trace read-data` finishes, whether it saved the file or returned an
error, turn the switch back on only if its original value was `true`:

```bash
agent-lynx global-switch set --key enable_dom_tree --status on --client <clientId>
```

If the capture ends before download (for example, start or end fails, or the
user cancels), apply the same cleanup when abandoning the capture. If tracing
is still active, attempt `trace end` first. If the client disconnected,
reconnect to the same app and device and report any unresolved restoration failure.

Treat `dataLossOccurred: true` as a capture-quality warning. Prefer recording
again unless the user explicitly accepts partial evidence.

## Validate Before Delivery

A non-empty file is not enough evidence. Parse the trace locally and establish
that it contains the workload the user asked to capture.

### 1. Inventory all trace event names

```bash
agent-lynx trace event-summary ./capture.pftrace \
  --json \
  --output ./capture-events.json
```

Check that:

- `success` and `parseSucceeded` are both `true`;
- `totalEvents` and `uniqueEventNames` are non-zero;
- the output reports the expected absolute path, byte length, and SHA-256;
- event names relevant to the workload are present.

For a quick human scan, omit `--json` and `--output` to print the complete
count table sorted by occurrence count.

### 2. Query task-specific evidence

Use exact event names discovered by `event-summary`. For a page-open capture,
a useful starting query is:

```bash
agent-lynx trace query ./capture.pftrace --sql "
SELECT name, COUNT(*) AS count
FROM slice
WHERE name IN ('LynxLoadTemplate', 'LynxDomReady')
GROUP BY name
ORDER BY name
" --output ./capture-evidence.json
```

For repeatable or longer queries, write SQL to a file and use:

```bash
agent-lynx trace query ./capture.pftrace \
  --sql-file ./evidence.sql \
  --max-rows 5000 \
  --output ./capture-evidence.json
```

Use exactly one of `--sql` and `--sql-file`. Check `totalRows`,
`returnedRows`, and `truncated`; the default output limit is 1,000 rows and the
`agent-lynx` CLI does not rewrite the SQL.

The inspection commands are local and offline. They do not start the daemon,
connect to a device, initialize BDC, or open Android debug-router transport.

For a memory trace, check that the runtime recorded the setting:

```bash
agent-lynx trace query ./capture.pftrace --sql "
SELECT a.display_value AS enable_memory_trace
FROM slice s JOIN args a ON a.arg_set_id = s.arg_set_id
WHERE s.name = 'TRACE_BEGIN' AND a.key = 'debug.enable_memory_trace'
"
```

Expect `1` or `true`, then check for actual memory samples relevant to the
request, such as process PSS or page and VM memory counters. The setting
alone does not prove samples were captured. For post-exit heap evidence,
cover page exit and the following GC, then check for `capture_snapshot`
and `snapshot_chunk` for the target page or VM. These events depend on
runtime support and the presence of residual objects.

### 3. Report delivery evidence

Deliver the trace together with concise evidence:

- resolved trace path, byte length, and SHA-256;
- `dataLossOccurred` from `trace end`;
- successful parse status;
- total and unique event counts;
- the exact query and non-zero rows/counts that prove the intended workload
  was captured;
- any known warning, retry, truncation, or missing expected event.

Do not claim the capture is valid only because the file exists or has a large
size. If expected events are absent, either record again or clearly report
that the trace does not prove the requested workload.

## Recording Options

- Memory data: add `--enable-memory-trace`; it is off by default.
- Category filters: pass comma-separated lists with `--include-categories`
  or `--exclude-categories`. For example, include only JS and JSB events with
  `--include-categories javascript,jsb`, or suppress DevTool and vitals events
  with `--exclude-categories devtool,vitals`. Leave the filters at their
  defaults unless requested. Keep `lynx` when filtering a memory trace so
  configuration and snapshot evidence can be recorded.
- `trace start --no-systrace`: disable systrace; it is enabled by default.
- `trace start --js-profile-type <quickjs|v8>`: enable JS profiling for the selected runtime (disabled when omitted).
- `trace start --js-profile-interval <interval>`: use `-1` or a non-negative integer; defaults to `100` when `--js-profile-type` is set and the supplied interval is `0` or `-1`, otherwise `-1`.
- `trace end --timeout <seconds>`: wait for `Tracing.tracingComplete`; the
  default is 30 seconds.
- `trace read-data --timeout <seconds>`: set the total download timeout; the
  default is 30 seconds.
- `trace read-data --output <path>`: choose the destination; otherwise the
  `agent-lynx` CLI writes a timestamped `.pftrace` in the OS temporary directory.

## Troubleshooting

### Tracing is unsupported

Use an Android `local_test` package or an iOS Lynx Profile package. Ordinary
release runtimes may not expose the native trace controller.

### Tracing was not started

Run `trace start` first and confirm `started: true`. Keep the same client for
the full recording lifecycle.

### The client ID changed after restart

Run `agent-lynx list-clients` again and use the new ID consistently. Do not use
the stale ID returned before the app restart.

### Download timed out or the handle is invalid

Use the stream from the latest successful `trace end`, keep the device
connected, and repeat the recording if that stream has already been consumed.

### The file parses but expected events are missing

Review the complete `event-summary`, verify that tracing started before the
workload, and record again with a narrower, reproducible action sequence. Hand
the validated file to `lynx-trace-analysis` only after capture quality is
established.
