# Capturing snapshots with the `agent-lynx` CLI

Read this when preflight selected **automatic capture**. Use the `agent-lynx`
CLI for session discovery, page opening, GC, and heap capture. If
`command -v agent-lynx` fails, replace `agent-lynx` with `npx --yes agent-lynx`.

## Session discovery

```bash
agent-lynx list-clients
agent-lynx list-sessions
agent-lynx open '<url-or-schema>'
```

## Background VM capture

For background VM snapshots, enable the DevTool / QuickJS switches **before the
first capture attempt**, then explicitly call `Runtime.enable` before
`take-heap-snapshot`. Use QuickJS by turning V8 off, and turn on QuickJS
debugging so the background snapshot stream can emit chunks on SDKs that
require the debug bridge:

```bash
agent-lynx global-switch set \
  -c <clientId> --key enable_devtool --status on

agent-lynx global-switch set \
  -c <clientId> --key enable_debug_mode --status on

agent-lynx global-switch set \
  -c <clientId> --key enable_quickjs_debug --status on

agent-lynx global-switch set \
  -c <clientId> --key enable_v8 --status off
```

If a switch is unsupported or times out, report it and continue with the
remaining switches. Prefer setting switches serially; app-level DevTool
switches can be flaky when changed concurrently.

```bash
agent-lynx cdp \
  -c <clientId> -s <sessionId> --thread background -m Runtime.enable

agent-lynx cdp \
  -c <clientId> -s <sessionId> --thread background \
  -m HeapProfiler.collectGarbage

agent-lynx take-heap-snapshot \
  -c <clientId> -s <sessionId> --thread background \
  -o /tmp/lynx-heap-YYYYMMDD-HHMMSS/A-baseline.heapsnapshot
```

## Recovering from "no chunks received or timed out"

On some Lynx DevTool / SDK combinations, `HeapProfiler.takeHeapSnapshot` can
return success but emit no `HeapProfiler.addHeapSnapshotChunk` events, causing
`take-heap-snapshot` to fail with `no chunks received or timed out`. In that
failure mode, do **not** immediately fall back to main-thread snapshots. First
retry background capture by:

1. Reconfirming the QuickJS/debug switches above (`enable_devtool=on`,
   `enable_debug_mode=on`, `enable_quickjs_debug=on`, `enable_v8=off`).
2. Calling `Runtime.enable` against the background thread.
3. Reloading the target LynxView so the switches apply to a fresh runtime; if
   the session URL is HTTP(S), use `Page.reload` with that URL and
   `ignoreCache=true`; otherwise reopen the original route/schema or ask the
   user to re-enter the card/page.
4. Waiting for the card/page to settle, then calling `Runtime.enable`,
   best-effort GC, and `take-heap-snapshot` again.

```bash
agent-lynx cdp \
  -c <clientId> -s <sessionId> --thread background -m Runtime.enable

agent-lynx cdp \
  -c <clientId> -s <sessionId> --thread background \
  -m Page.reload '{"url":"<https-template-url>","ignoreCache":true}'

agent-lynx cdp \
  -c <clientId> -s <sessionId> --thread background -m Runtime.enable

agent-lynx cdp \
  -c <clientId> -s <sessionId> --thread background \
  -m HeapProfiler.collectGarbage

agent-lynx take-heap-snapshot \
  -c <clientId> -s <sessionId> --thread background \
  -o /tmp/lynx-heap-YYYYMMDD-HHMMSS/A-baseline-after-reload.heapsnapshot
```

Only use `--thread main` as a fallback after the QuickJS/debug-switch +
background reload retry fails, and clearly label main-thread snapshots as
unable to answer Lynx background roots such as `multiApps`, `sharedData`, and
`shareDataSubject`.

For each background snapshot, after the switches are set, use the order
`Runtime.enable` -> best-effort `HeapProfiler.collectGarbage` ->
`take-heap-snapshot`. For main-thread snapshots, use `--thread main`; GC is
still best effort. Keep captures in a timestamped temp directory and report
exact paths, thread, and lifecycle meaning for each snapshot.

## How many snapshots

For **high-memory diagnosis**, capture one snapshot after confirming the target
page/card is visible and settled in the bad state.

For **leak diagnosis**, run an interactive A/B/C capture: ask the user to
confirm baseline before target (`A-baseline`), active reproduced state
(`B-active`), then after exit back to A-like state (`C-after-exit`). Do not
skip B unless the user cannot reproduce an active state; do not claim
leak/no-leak from A/B alone unless C is unavailable.
