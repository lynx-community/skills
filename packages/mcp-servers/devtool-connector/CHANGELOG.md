# @lynx-js/devtool-connector

## 0.21.8

### Patch Changes

- Updated dependency `@rslib/core` to `^1.1.5`.
- Refuse blind ref actions on cold-start `no-snapshot` errors while automatically capturing, caching, and attaching a fresh snapshot in the error response.
- Preserve confirmed screenshot frames when post-capture `Page.stopScreencast` cleanup or session disposal fails.
- Keep direct client discovery within its handshake deadline so an unresponsive port no longer hides healthy clients.
- Add `--serial <serial>` filtering to `list-clients` and `wait-for-client`.
- Mark cached snapshot geometry dirty during screenshots and ref waits instead of deleting snapshot entries, and lazily refresh element coordinates on the next ref command.

## 0.21.7

No changes in this release.

## 0.21.6

No changes in this release.

## 0.21.5

### Patch Changes

- Updated dependency `@rslib/core` to `^1.1.4`.

## 0.21.4

### Patch Changes

- Updated dependency `image-size` to `^2.4.0`.
- Updated dependency `typescript` to `^7.1.2`.
- Updated dependency `ws` to `^8.23.4`.

## 0.21.3

### Patch Changes

- Skip UITree.getUIInfoForNode during iOS snapshot capture so editable <input> and <x-input> nodes do not block the Darwin main thread or mutate live text via UITextInput KVC reflection, and document the Darwin behavior.

## 0.21.2

### Patch Changes

- Updated dependency `plist` to `^5.2.2`.
- Updated dependency `@rslib/core` to `^1.1.3`.
- Try local device discovery when HDT and Aiden return no clients or fail, including after the HDT CLI stops. A local probe can interrupt an existing HDT connection.

## 0.21.1

### Patch Changes

- Updated dependency `dprint` to `^0.67.1`.
- Update public Lynx Simulator defaults to @lynx-js/lynx-simulator-core@0.0.11 and @lynx-js/lynxtron@0.0.34, and adopt Core 0.0.11's jsbContext in page-env guidance and examples.

## 0.21.0

### Minor Changes

- Format localhost `HDTTransport` client IDs as `hdt:<port>:<debugRouterId>` under a single stateless `hdt` transport instance (`19783..19792` by default) and deprecate `HDTTransport.createTransports()`.
- Resolve transports strictly by transportId and reject mixing DaemonTransport with direct transports in Connector.
- Unify the daemon Control subscribe RPC and connection pool keys on serialized clientId, narrow each WebSocket session to a single active subscription, and bump DAEMON_COMMAND_PROTOCOL_VERSION to 2.
- Remove `listDevices()`, `listAvailableApps()`, `openApp()`, `Device`, and `App` across `Connector`, `DevtoolDaemon`, `DaemonTransport`, and `Transport`, and split `Transport` into a `TargetTransport` (`listAvailableTargets()`) | `ClientTransport` (`listClients()`) discriminated union with Android discovery scoped to listening unoccupied `/proc/net/tcp*` ports.
- Keep `listClients()` read-only across all transports and enable default global switches (`enable_devtool` and `enable_quickjs_debug`) on the same session when opening a page via `openPage()`.

### Patch Changes

- Reuse one `CDPSession` across `ActionCore` ref actions, `buildSnapshotStructure`, and `wait` polling.
- Updated dependency `dprint` to `^0.66.3`.
- Updated dependency `image-size` to `^2.3.0`.
- Updated dependency `@types/node` to `^26.6.12`.
- Updated dependency `plist` to `^5.1.3`.
- Updated dependency `ws` to `^8.23.2`.
- Enforce default 30s and deadline-scoped timeouts across evaluate, content screenshot, and MCP CDP sessions, share listGlobalSwitches, and remove legacy non-session fallbacks.
- Correlate `GetGlobalSwitch`/`SetGlobalSwitch` requests and reuse one `ClientSession` in client setup and `global-switch list` / `App_listGlobalSwitch`.
- Keep the daemon responsive during screenshot annotation by running JPEG decoding, drawing and encoding in a reusable worker thread.
- Deprecate Connector.sendStream, Connector.sendCDPStream, and legacy pipeline TransformStream helpers in favor of Connector.openClientSession and Connector.openCDPSession.
- Retry slow daemon version checks during connection setup and report an unresponsive listener separately from an unknown process.
- Clip screenshot outlines and pixel bounds to the visible part of each target inside nested scroll containers while preserving snapshot layout coordinates.
- Preserve colors in annotated screenshots of RGB JPEG frames using MozJPEG compiled to WebAssembly.
- Reclaim pre-Register daemon device connections immediately once cleanup succeeds.
- Make transport and session connect signals dial-only, guard app-global sessionId -1 sessions from SessionList teardown, and flush fire-and-forget session sends before close.
- Speed up snapshot hit testing by skipping pairs of visible elements that cannot overlap vertically.
- Wait briefly after root-order frames during ReactLynx component highlight lookups so trailing highlight envelopes are captured on the first attempt.
- Raise minimum Node.js engine requirement to `>=22.16.0`.
- Stop screencasting over the open `CDPSession` before closing `captureScreenshotFrame` instead of opening a second connection on normal completion.
- Upgrade default public Lynx Simulator Lynxtron version to @lynx-js/lynxtron@0.0.33.
- Add Connector.openClientSession for session-scoped Customized and raw client envelopes.
- Reuse a single openCDPSession across snapshot capture and enrichment.
- Consolidate heap-snapshot, script-listing, and console session workflows across the connector, CLI, and MCP server.
- Keep ClientTransport sources and endpoint-scoped TargetTransport instances active when HDT responds during client discovery, avoid taking over the local DebugRouter lock on custom ADB endpoints, and explain skipped local direct probing when list-clients finds no clients.
- Add Connector.openCDPSession with one-way send(), correlated call(), and event helpers on a single connection.

## 0.20.4

### Patch Changes

- Support dynamic ADB server socket endpoints in daemon mode so `ADB_SERVER_SOCKET`, `ANDROID_ADB_SERVER_ADDRESS`, and `ANDROID_ADB_SERVER_PORT` work without `--no-daemon`.
- Add optional prepareEnv and afterPrepare hooks to LynxSimulatorTransport and enforce package-lock generation during simulator dependency preparation.

## 0.20.3

### Patch Changes

- Updated dependency `dprint` to `^0.66.1`.
- Updated dependency `@rslib/core` to `^1.1.1`.
- Treat scroll-clipped text slivers (<4px or <25% visible along a clipped axis) as offscreen in snapshot visibility computation to prevent blank line-height descender false positives.
- Deduplicate repeated DOM.getNodeForLocation coordinates within a single snapshot.
- Use @lynx-js/lynx-simulator-core@0.0.10 and @lynx-js/lynxtron@0.0.32 in public Lynx Simulator, preserve page-env source context in fetchResource, and document per-window resource mocks.

## 0.20.2

### Patch Changes

- Prevent unhandled request failures after cancellation in DevTool connections and trace or recording downloads.
- Use Node streams to consume DevTool daemon request bodies without the previous 8 MiB limit.
- Align `HDTTransport` route recovery timeouts with `debug-router-connector`'s 3s USB reconnect interval.
- Hit-test overlapping non-scrollable snapshot refs so occluded elements outside scrollers are not reported as visible.

## 0.20.1

### Patch Changes

- Updated dependency `@types/node` to `^24.19.4`.
- Updated dependency `obug` to `^3.0.0`.
- Updated dependency `ws` to `^8.23.1`.
- Decompress zlib-compressed CDP responses for DOM and UITree methods and enable compression by default.
- Defer DebugRouter driver-lock acquisition until raw Peertalk socket connection succeeds and resolve the home directory dynamically.
- Disable ADB sync Brotli compression when deploying the Android app icon helper JAR and skip uploads when a matching file is already present.
- Propagate AbortSignal through session listing, target resolution, and ref actions, and avoid sending mouseReleased when mousePressed fails.
- Re-request Page.startScreencast once on an open screenshot stream when a static page hits the 1s native frame throttle window, and bound stopScreencast cleanup.

## 0.20.0

### Minor Changes

- Move internal-only package exports under `_internal/*` (`agent-lynx/_internal/cli`, `@lynx-js/devtool-connector/_internal/command`, `@lynx-js/devtool-mcp-server/_internal/{mcp,schema,tools,utils}`, and `@lynx-js/docs-mcp-server/_internal/{docs,mcp}`), and remove unused library/connector entrypoints from the MCP server packages.

### Patch Changes

- Updated dependency `dprint` to `^0.65.0`.
- Updated dependency `plist` to `^5.1.2`.
- Updated dependency `@rslib/core` to `^1.1.0`.
- Propagate abort signals across `sendCDPMessage`, `sendStream`, and snapshot CDP calls, detach setup signals after `DesktopTransport` and `Usbmux` connect, isolate positive `session_id` CDP envelopes on shared connections, and recognize `TimeoutError` in bounded CLI stream helpers.
- Pass optional `platform` (`Platform` enum) through `listAvailableApps` and `openApp`, reuse pooled daemon `DeviceConnection` transport mappings, and coalesce concurrent daemon `listClients` discovery requests to eliminate redundant `listDevices()` scans.
- Stabilize ReactLynx session lifecycle and DOM/component linking: isolate `PreactDevtools` idle timing from unrelated CDP chatter, guard initial tree capture with an outbound `Lynx.sendVMEvent` request-ID ACK barrier and a 15s capture ceiling across head-of-line `Debugger.scriptParsed` transfers, reset and re-initialize across background JS `Runtime.executionContext*` reloads (ignoring `Main`-thread target events), wait for `root-order` before settling `refresh`, walk snapshot `parentRef` ancestors for `nearest-component` linking, and use `root-order-page` FIFO sentinels (with a single follow-up probe when async Lepus `idToUniqueIdList` population lags `refresh`) so DOM/component lookups resolve deterministically without long timeouts.
- Remove pre-connect `waitFor` check in `AndroidTransport`.
- Use JPEG quality 80 for both capture and re-encoding in annotated screenshots to avoid oversized frames timing out over remote device connections.
- Forward --simulator-window-background-color to windowless Lynx Simulator windows, pass --legacy-peer-deps for prerelease --lynxtron-version installs, and document default Lynxtron host behavior.

## 0.19.2

### Patch Changes

- Use `pnpx` for one-shot agent-lynx commands in the documentation, bundled skills, and Connector CLI guidance. Use `npm_config_registry` for registry overrides so the examples work on pnpm 10 and 11.
- Updated dependency `@rslib/core` to `^1.0.7`.
- Updated dependency `ws` to `^8.23.0`.
- Add daemon-managed Lynx Simulator commands and JSON/JavaScript page environments, with public runtime packages installed on first use.
  
  Support windowless device pixel ratio and visible-window background color options in `agent-lynx open`.
  
  Include the Lynx Simulator Skill, page-environment examples, and extension guides in the CLI and standalone Skill distribution.
- Raise the `HDTTransport` output stream buffer `highWaterMark` so multi-chunk CDP bursts (such as `HeapProfiler.takeHeapSnapshot`) are not prematurely paused before the consumer drains them.
- Recommend `agent-lynx wait-for-client` when `list-clients` or default target resolution finds no active clients.
- Enable `TCP_NODELAY` (`setNoDelay(true)`) on `DesktopTransport` and `Usbmux` TCP sockets to avoid Nagle buffering delays on small Peertalk frames.
- Remove the nonexistent `--refresh` flag from the `reactlynx link` component-not-found recovery hint.
- Simplify `HDTTransport` client-list resolution, target routing, and registration hooks, and wait across transient `ClientList` reconnect gaps when resolving or routing to a stable `debugRouterId`.

## 0.19.1

### Patch Changes

- Updated dependency `plist` to `^5.1.1`.
- Updated dependency `ws` to `^8.22.2`.
- Close subscribed daemon WebSocket sessions when forwarding a message to `DeviceConnection` fails, and preserve the target `transportId` in `Connector` clean-EOF diagnostics.
- Skip corrupt or stale per-device entries in `~/bdc_config` when loading `iOSBDCTransport` routes so valid BDC endpoints remain discoverable.
- Keep Peertalk frame buffering amortized when messages arrive in small fragments.
- Avoid disposing underlying Peertalk connections when `writable.abort()` runs while no write is in flight.
- Enable TCP keepalive on direct and proxied `createProxySocket` connections so intermediate NAT/proxy idle timeouts do not drop long-lived BDC tunnels.
- Simplify `PeertalkToMessageTransformStream` frame buffering and remove the unused `MessageToPeertalkTransformStream` class.
- Simplify `connectWithPeertalk` writer lifecycle and promise chaining in `transport/base.ts`.

## 0.19.0

### Minor Changes

- Remove the built-in `agent-lynx --client headless:0` path, replaced by Lynx Simulator, including SpawnTransport and headless runtime preparation. EmbeddedLynx and NodeLynx test runtimes remain available.
- Include the transport ID in client IDs to route requests directly to the matching transport and isolate daemon connections across transports. Client IDs now use `transportId:deviceId:target`; rediscover clients instead of reusing IDs from older versions.

### Patch Changes

- Updated dependency `@yume-chan/adb-server-node-tcp` to `3.0.0-beta.5`.
- Updated dependency `@yume-chan/adb` to `3.0.0-beta.5`.
- Updated dependency `@yume-chan/stream-extra` to `3.0.0-beta.5`.
- Updated dependency `plist` to `^5.1.0`.
- Updated dependency `@rslib/core` to `^1.0.6`.
- Reuse a known target's transport when reconnecting after a disconnect, allowing its connection setup to wait for the device instead of failing on a temporarily empty device scan.
- Include the actual discovery path in empty `list-clients` errors, including responding HDT/Aiden endpoints and whether they bypassed direct device discovery. Preserve this information through the daemon and clarify that `--no-daemon` still prioritizes HDT/Aiden.
- Load the Inspector Preact DevTools plugin from the configured network mirror so the panel is reachable in restricted network environments.

## 0.18.8

No changes in this release.

## 0.18.7

### Patch Changes

- Updated dependency `semver` to `^7.8.6`.

## 0.18.6

No changes in this release.

## 0.18.5

No changes in this release.

## 0.18.4

### Patch Changes

- Updated dependency `@rslib/core` to `^1.0.5`.
- Updated dependency `ws` to `^8.22.1`.
- Schedule idle cleanup for unsubscribed daemon device connections discovered by `listClients` and use `readOnce` for daemon control responses.
- Keep an idle DevTool device connection open for 30 seconds after the last subscriber leaves.
- Remove `getAndroidTransportSpec` and delegate default Android ADB server configuration to `AdbServerNodeJsTcpConnector`. Direct mode now uses `ADB_SERVER_SOCKET` first, then `ANDROID_ADB_SERVER_ADDRESS` and `ANDROID_ADB_SERVER_PORT`, with the IPv4 loopback default (`127.0.0.1:5037`), because the ADB server always binds IPv4 loopback while `localhost` can resolve to ::1 first, and upstream errors for invalid ports instead of silently falling back. Replace the nonstandard `ADB_SERVER_HOST` / `ADB_SERVER_PORT` variables with the standard names.
  
  ADB configuration is read from `process.env` at transport construction, not the product entrypoint's injected `env` object. Explicit socket options still override the environment. Strip the standard ADB configuration variables from daemon child processes to retain direct/daemon isolation.

## 0.18.3

No changes in this release.

## 0.18.2

### Patch Changes

- Route requests through a sole daemon without requiring a fresh device scan, so it can reuse a healthy pooled connection and validate unknown targets itself.
- Add a daemon-managed Simulator with a lazily prepared Core/native host, window options, and JSON/JavaScript page environments on `open`.

## 0.18.1

### Patch Changes

- Include transport and request context when a connection ends before a response.
- Add sandbox apps open -S/--restart to stop the target app before launching its page through the shared Transport restart option.
- Use the open command's deadline while waiting for the page SessionList, while keeping the 10-second default for direct library calls.
- Preserve device transport error names, codes and messages in daemon WebSocket close reasons.
- Allow HDT client discovery three seconds to complete its handshake and fresh ClientList exchange.

## 0.18.0

### Minor Changes

- Add an optional `schema` to `Connector.openApp`, including daemon forwarding. Android opens the schema directly in the requested app, with shell-safe URL handling, instead of launching its default activity. Other transports ignore the option unless supported.

## 0.17.0

### Patch Changes

- Close aborted unary command responses during daemon shutdown so callers do not wait for their own timeout.
- Updated dependency `dprint` to `^0.64.3`.
- Updated dependency `@rslib/core` to `^1.0.4`.
- Scope HDT transport responses to the selected app for both direct and daemon connections, so another app's session list cannot close its streams or supply its CDP responses.
- Preserve the request timeout when its transport closes without a response instead of reporting a generic missing response.
- Wait for the runtime to confirm the screenshot frame acknowledgement before closing its connection, so the next capture is not blocked by an unprocessed acknowledgement.

## 0.16.6

No changes in this release.

## 0.16.5

### Patch Changes

- Refresh cached ref coordinates after unannotated screenshots change the host coordinate mode, preserving node identities and invalidating stale coordinates when capture fails.

## 0.16.4

### Patch Changes

- Updated dependency `dprint` to `^0.63.0`.

## 0.16.3

### Patch Changes

- Updated dependency `@yume-chan/adb-server-node-tcp` to `3.0.0-beta.4`.
- Updated dependency `@yume-chan/adb` to `3.0.0-beta.4`.
- Updated dependency `@yume-chan/stream-extra` to `3.0.0-beta.4`.
- Updated dependency `dprint` to `^0.62.0`.
- Updated dependency `@types/node` to `^24.19.2`.
- Updated dependency `ws` to `^8.22.0`.
- Use Node's stream read-result type in ReactLynx sessions to avoid declaration-build failures caused by mixing Node and DOM stream types. Runtime behavior is unchanged.
- Share the Connector, HDT transports, command engine and daemon lifecycle between the public and internal distributions. Align the public implementation with version 0.16.2 and allow cross-origin version discovery while retaining loopback control protections.
  
  Use the Connector namespace for the Android app icon helper, including its embedded DEX artifact.
  
  Keep host-specific protocol declarations in the internal facade while sharing the generic Customized response parser and request correlation logic.
  
  The `/transport` entry point no longer exports `wsStreams`, `WsWebSocketStream` or `createWebSocketReadable`. Keep the WebSocket implementation internal and bundled for daemon and HDT transports so consumers do not need `ws` types.

## 0.13.2

### Patch Changes

- 51e5de9: Remove the internal `xdb` protocol types from the public type surface.

  `XdbJsbRequest`, `XdbJsbResponse`, `XdbGlobalPropsRequest` and
  `XdbGlobalPropsResponse`, along with their `CustomizedResponseMap` and
  `Response` entries, described a ByteDance-internal DevTool protocol. The
  commands that spoke it are not part of the public CLI, so the types had no
  consumer here and only leaked internal protocol names into the published
  `.d.ts`.

## 0.9.5

### Patch Changes

- 1ff373d: Allow all available Android Apps.

## 0.9.4

### Patch Changes

- 6f4df9d: Add the Lynx DevTool packages: `@lynx-js/devtool-connector` (device transport layer with background daemon), `@lynx-js/devtool-mcp-server` (MCP server exposing DOM/CSS/Runtime/Performance and more tools), and an updated `@lynx-js/skill-lynx-devtool` skill with screenshot, console, heap snapshot, recorder, and ReactLynx inspection commands.
