# Error Code Reference

`agent-lynx` CLI (`--json` and `stderr`), `@lynx-js/devtool-mcp-server` (`structuredContent.error` and text output), and `@lynx-js/devtool-connector/effect` (`ERROR_CATALOG` / `toDevtoolDiagnostic`) share a unified set of `DEVTOOL_*` error codes.

## Reading Error Fields

- `code`: Stable `DEVTOOL_*` identifier for deterministic recovery branching.
- `recoverable`: `true` when follow-up commands (such as rediscovering a client, refreshing a session, or capturing a fresh snapshot) can resolve the failure.
- `retryable`: `true` only when repeating the exact same request without changing arguments has a reasonable chance of succeeding.
- `outcome`: Side-effect safety indicator:
  - `not_sent`: Failed before mutating device state; safe to retry once prerequisites are fixed.
  - `sent_unknown`: Request bytes were written, so the target may have applied the change before timing out or disconnecting; inspect state (`agent-lynx list-sessions` or `agent-lynx snapshot`) before repeating mutating commands such as `agent-lynx open`.
  - `remote_rejected`: Target runtime explicitly rejected the request; adjust parameters, thread, or session before retrying.
  - `cancelled`: Aborted by caller signal or timeout.
- `nextActions`: Ordered recovery steps tailored to the failing surface.

## Error Codes

| Code | Category | Retryable | Default Outcome | Summary and Recovery |
| --- | --- | --- | --- | --- |
| `DEVTOOL_INVALID_PARAMS` | `validation` | `false` | `not_sent` | Invalid command parameters, port range (`1..65535`), JSON payload, or target format. Fix the input before retrying. |
| `DEVTOOL_UNSUPPORTED_OPTION` | `validation` | `false` | `not_sent` | Unsupported flag combination (such as `--no-daemon` on `snapshot` or `@eN` ref commands). Remove `--no-daemon` so the daemon can retain cached refs. |
| `DEVTOOL_NO_CLIENTS` | `target` | `true` | `not_sent` | No Lynx DevTool client responded during discovery. Verify the device/simulator and host app are running, or run `agent-lynx wait-for-client` during launch. |
| `DEVTOOL_TARGET_NOT_FOUND` | `target` | `false` | `not_sent` | Stale or unknown `clientId` / transport. Run `agent-lynx list-clients` to obtain the current `clientId`. |
| `DEVTOOL_NO_SESSIONS` | `target` | `true` | `not_sent` | Client is connected, but no LynxView page session is open. Open a Lynx page (`agent-lynx open <url>`) and run `agent-lynx list-sessions`. |
| `DEVTOOL_SESSION_CLOSED` | `cdp` | `false` | `sent_unknown` | Target LynxView session closed or navigated away mid-call. Run `agent-lynx list-sessions` to select the replacement `sessionId`. |
| `DEVTOOL_DAEMON_UNAVAILABLE` | `transport` | `true` | `not_sent` | Local DevTool daemon or connection pool is unavailable or closed. Run `agent-lynx daemon status`, or restart with `agent-lynx daemon stop && agent-lynx daemon start`. |
| `DEVTOOL_CONNECT_TIMEOUT` | `transport` | `true` | `not_sent` | Timed out or failed opening a transport connection to the device port. Check USB/ADB/HDC connectivity and refresh `agent-lynx list-clients`. |
| `DEVTOOL_HANDSHAKE_TIMEOUT` | `protocol` | `false` | `not_sent` | Socket connected, but the DebugRouter `Register` handshake did not complete. Verify DevTool is enabled in the host build and no other debugger holds the port. |
| `DEVTOOL_PORT_DISPOSAL_FAILED` | `transport` | `false` | `not_sent` | Previous connection cleanup failed; re-dialing is blocked to protect exclusive ports. Run `agent-lynx daemon stop && agent-lynx daemon start` to reset pooled handles. |
| `DEVTOOL_CONNECTION_LOST` | `transport` | `false` | `sent_unknown` | Underlying connection closed or reset during communication. For mutating commands, check `agent-lynx list-sessions` before repeating; then verify `agent-lynx list-clients`. |
| `DEVTOOL_PROTOCOL_TIMEOUT` | `protocol` | `false` | `sent_unknown` | Request was sent, but no matching protocol response arrived before the deadline. Check `agent-lynx list-sessions` before re-sending mutating commands such as `agent-lynx open`, and check whether execution is paused on a breakpoint. |
| `DEVTOOL_PROTOCOL_MALFORMED` | `protocol` | `false` | `sent_unknown` | Malformed Peertalk, DebugRouter, CDP, or App payload. Run with `DEBUG='devtool-mcp-server:connector'` to inspect raw frames and check SDK compatibility. |
| `DEVTOOL_UNSUPPORTED_THREAD` | `cdp` | `false` | `not_sent` | Requested CDP domain is not supported on the Lynx main (Lepus) thread. Target the background thread or use a supported main-thread domain (`Debugger`, `Runtime`, `HeapProfiler`, `Profiler`). |
| `DEVTOOL_CDP_REMOTE_ERROR` | `cdp` | `false` | `remote_rejected` | Lynx CDP runtime returned an error (`remoteCode`). Refresh stale DOM node IDs via `DOM.getDocument` / `agent-lynx snapshot` and verify method parameters. |
| `DEVTOOL_APP_REMOTE_ERROR` | `app` | `false` | `remote_rejected` | Host application or DebugRouter rejected the App/switch command (`remoteCode`). Verify host support and parameters. |
| `DEVTOOL_SNAPSHOT_REF_STALE` | `ref` | `false` | `not_sent` | Missing snapshot or stale `@eN` / ReactLynx ref. Capture a fresh `agent-lynx snapshot` (or `agent-lynx reactlynx tree`) before acting. |
| `DEVTOOL_SNAPSHOT_INTERACTION_BLOCKED` | `ref` | `false` | `not_sent` | Element is offscreen, covered, hidden, disabled, or non-editable. Scroll into view (`agent-lynx scroll`), dismiss overlays, or select an enabled input. |
| `DEVTOOL_CANCELLED` | `cancelled` | `true` | `cancelled` | Cancelled by caller `AbortSignal` or fiber interruption. If a mutating command was in flight, inspect current state before repeating it. |
