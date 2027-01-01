# agent-lynx

## 0.16.13

### Patch Changes

- Add stateless `agent-lynx examples` (alias `example`) subcommands (`list`, `get`, `preview`, `init`) to browse `@lynx-example/*` packages, read files or bundle preview URLs from unpkg, and extract standalone starter projects without cloning git repositories.
- Updated dependency `@rslib/core` to `^1.1.5`.
- Refuse blind ref actions on cold-start `no-snapshot` errors while automatically capturing, caching, and attaching a fresh snapshot in the error response.
- Support reading bundled skill resource files via `agent-lynx skills get <name> <path>`.
- Expand bundled `agent-lynx skills` discovery with `lynx-api-docs`, `lynx-check-css-support`, `lynx-debug-info-remapping`, `lynx-typescript`, `lynx-ui`, `reactlynx-best-practices`, `rspeedy-bundle-size`, and `vanilla-lynx`, and include top-level and custom-directory skill resources in `skills get`.
- Add `--serial <serial>` filtering to `list-clients` and `wait-for-client`.
- Updated dependencies
  - @lynx-js/devtool-connector@0.21.8

## 0.16.12

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.21.7

## 0.16.11

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.21.6

## 0.16.10

### Patch Changes

- Updated dependency `@lynx-js/skill-lynx-trace-analysis` to `0.0.14`.
- Updated dependency `@rslib/core` to `^1.1.4`.
- Updated dependencies
  - @lynx-js/devtool-connector@0.21.5

## 0.16.9

### Patch Changes

- Updated dependency `@microsoft/api-extractor` to `^7.61.2`.
- Updated dependency `typescript` to `^7.1.2`.
- Harden tasm decode --with-debug-info metadata fetches by requiring HTTPS, blocking private and local targets including DNS-resolved IPs, validating redirect hops manually, and capping response payload size.
- Use agent-lynx commands to record and validate Lynx traces, including memory data and category filters. The recording Skill no longer ships a separate recorder script, and the CLI no longer accepts obsolete GC and whole-VM snapshot controls.
- Updated dependencies
  - @lynx-js/devtool-connector@0.21.4

## 0.16.8

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.21.3

## 0.16.7

### Patch Changes

- Use `agent-lynx` consistently in Skill references.
- Updated dependency `@rslib/core` to `^1.1.3`.
- Updated dependencies
  - @lynx-js/devtool-connector@0.21.2

## 0.16.6

### Patch Changes

- Update the default `@lynx-js/tasm` codec in `agent-lynx tasm` to `0.0.55`, including decoded `main-thread-script.chunks` and lossless `background-thread-script` `bytecode` arrays.
- Update public Lynx Simulator defaults to @lynx-js/lynx-simulator-core@0.0.11 and @lynx-js/lynxtron@0.0.34, and adopt Core 0.0.11's jsbContext in page-env guidance and examples.
- Updated dependencies
  - @lynx-js/devtool-connector@0.21.1

## 0.16.5

### Patch Changes

- Fix `takeContentScreenshot` timeout error mapping when `AbortSignal.timeout` fires slightly ahead of `Date.now()`.
- Updated dependency `@microsoft/api-extractor` to `^7.61.0`.
- Updated dependency `@types/node` to `^26.6.12`.
- Reuse one `CDPSession` in background `evaluateExpression` and across `takeContentScreenshot` polling and cleanup.
- Reuse a single openCDPSession across Recording.end and IO.read chunks in recorder end.
- Reuse openCDPSession across DOM queries and unwrap cdpSession.call results in the programmatic touch example.
- Enforce default 30s and deadline-scoped timeouts across evaluate, content screenshot, and MCP CDP sessions, share listGlobalSwitches, and remove legacy non-session fallbacks.
- Correlate `GetGlobalSwitch`/`SetGlobalSwitch` requests and reuse one `ClientSession` in client setup and `global-switch list` / `App_listGlobalSwitch`.
- Reuse one `ClientSession` across debug-mode switch setup and start RPCs in `recorder start` and `trace start`.
- Raise minimum Node.js engine requirement to `>=22.16.0`.
- Upgrade default public Lynx Simulator Lynxtron version to @lynx-js/lynxtron@0.0.33.
- Consolidate heap-snapshot, script-listing, and console session workflows across the connector, CLI, and MCP server.
- Add `--with-debug-info` to `agent-lynx tasm decode` to fetch referenced `debugMetadataUrl` metadata and attach it as `debug-info` in `@lynx-js/debug-metadata` format.
- Expose `setTimeout`, `setInterval`, `clearTimeout`, `clearInterval`, `requestAnimationFrame`, `cancelAnimationFrame`, and `queueMicrotask` from `lynx` (with `globalThis` fallback) in background `agent-lynx evaluate` expressions.
- Updated dependencies
  - @lynx-js/devtool-connector@0.21.0

## 0.16.4

### Patch Changes

- Support dynamic ADB server socket endpoints in daemon mode so `ADB_SERVER_SOCKET`, `ANDROID_ADB_SERVER_ADDRESS`, and `ANDROID_ADB_SERVER_PORT` work without `--no-daemon`.
- Updated dependencies
  - @lynx-js/devtool-connector@0.20.4

## 0.16.3

### Patch Changes

- Updated dependency `@rslib/core` to `^1.1.1`.
- Replace the bundled `lynx-recorder-fixture` Python script (`fixture_tool.py`) with a zero-dependency Node.js ESM CLI (`fixture_tool.mjs`) that preserves >53-bit 64-bit integers in fixture payloads and `NaN`/`Infinity` values without requiring Python 3.
- Use @lynx-js/lynx-simulator-core@0.0.10 and @lynx-js/lynxtron@0.0.32 in public Lynx Simulator, preserve page-env source context in fetchResource, and document per-window resource mocks.
- Updated dependencies
  - @lynx-js/devtool-connector@0.20.3

## 0.16.2

### Patch Changes

- Prevent unhandled request failures after cancellation in DevTool connections and trace or recording downloads.
- Updated dependencies
  - @lynx-js/devtool-connector@0.20.2

## 0.16.1

### Patch Changes

- Updated dependency `@microsoft/api-extractor` to `^7.60.2`.
- Updated dependency `@types/node` to `^24.19.4`.
- Updated dependency `obug` to `^3.0.0`.
- Updated dependencies
  - @lynx-js/devtool-connector@0.20.1

## 0.16.0

### Minor Changes

- Move internal-only package exports under `_internal/*` (`agent-lynx/_internal/cli`, `@lynx-js/devtool-connector/_internal/command`, `@lynx-js/devtool-mcp-server/_internal/{mcp,schema,tools,utils}`, and `@lynx-js/docs-mcp-server/_internal/{docs,mcp}`), and remove unused library/connector entrypoints from the MCP server packages.

### Patch Changes

- Updated dependency `@rslib/core` to `^1.1.0`.
- Propagate abort signals across `sendCDPMessage`, `sendStream`, and snapshot CDP calls, detach setup signals after `DesktopTransport` and `Usbmux` connect, isolate positive `session_id` CDP envelopes on shared connections, and recognize `TimeoutError` in bounded CLI stream helpers.
- Increase the `get-sources` collection timeout from 5s to 15s (keeping the 2s idle timeout and barrier early-exit) so large `Debugger.scriptParsed` payloads with inline source maps are not truncated on high-latency links.
- Increase the total heap snapshot streaming timeout budget from 60s to 180s while keeping the 15s idle stall timeout so large snapshots finish transferring over high-latency connections.
- Share the Lynx documentation crawler and fetcher core in `@lynx-js/docs-mcp-server`, reject SPA HTML fallbacks, rewrite mirrored `lynxjs.org` links to the configured base URL, and add `agent-lynx docs` for listing and reading official Lynx documentation.
  
  Keep `api/llms.txt` in the MCP resource list without enumerating its indexed pages. Those pages remain readable by URI through a resource template; the CLI retains its complete listing and filters.
- Forward --simulator-window-background-color to windowless Lynx Simulator windows, pass --legacy-peer-deps for prerelease --lynxtron-version installs, and document default Lynxtron host behavior.
- Updated dependencies
  - @lynx-js/devtool-connector@0.20.0

## 0.15.2

### Patch Changes

- Use `pnpx` for one-shot agent-lynx commands in the documentation, bundled skills, and Connector CLI guidance. Use `npm_config_registry` for registry overrides so the examples work on pnpm 10 and 11.
- Updated dependency `@rslib/core` to `^1.0.7`.
- Add daemon-managed Lynx Simulator commands and JSON/JavaScript page environments, with public runtime packages installed on first use.
  
  Support windowless device pixel ratio and visible-window background color options in `agent-lynx open`.
  
  Include the Lynx Simulator Skill, page-environment examples, and extension guides in the CLI and standalone Skill distribution.
- Support `--json` on `agent-lynx get-source-info` for both `@eN` refs and numeric `nodeId` targets.
- Avoid sending redundant `Debugger.enable` requests during `get-console` so console capture and `--watch` streaming are not stalled by full script-parse bursts.
- Updated dependencies
  - @lynx-js/devtool-connector@0.19.2

## 0.15.1

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.19.1

## 0.15.0

### Patch Changes

- Updated dependency `@rslib/core` to `^1.0.6`.
- Wait for the Debugger.enable collection barrier before ending get-sources on idle, so earlier acknowledgements and pauses between script events do not return an empty or incomplete source list.
- Updated dependencies
  - @lynx-js/devtool-connector@0.19.0

## 0.14.29

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.18.8

## 0.14.28

### Patch Changes

- Finish `get-sources` on the successful second `Debugger.enable` response after collecting scripts, without requiring an option. Retain idle and overall timeout fallbacks.
- Updated dependencies
  - @lynx-js/devtool-connector@0.18.7

## 0.14.27

### Patch Changes

- Use the `agent-lynx` name consistently in documentation.
- Ship built-in Agent Skills directly under `skills/<name>/SKILL.md` in the `agent-lynx` npm packages without runtime dependencies on skill packages.
- Add `--compact` to snapshot and mutating ref commands to opt into single-line JSON while preserving the full result envelope, default JSON indentation, text output, and `--snapshot` refresh behavior.
- Add `agent-lynx tasm encode/decode` backed by a TASM package downloaded and cached at runtime with integrity verification. Run the codec in process, identify its npm package in help, and route the TASM Skill through the managed subcommand. Distribute the TASM Skill through agent-lynx, the Marketplace and the debug Plugin.
- Updated dependencies
  - @lynx-js/devtool-connector@0.18.6

## 0.14.26

### Patch Changes

- Wait for `Runtime.enable` acknowledgment before applying the one-shot idle timeout in `get-console`.
- Updated dependencies
  - @lynx-js/skill-lynx-devtool@0.14.26
  - @lynx-js/devtool-connector@0.18.5

## 0.14.25

### Patch Changes

- Updated dependency `@microsoft/api-extractor` to `^7.60.1`.
- Updated dependency `@rslib/core` to `^1.0.5`.
- Schedule idle cleanup for unsubscribed daemon device connections discovered by `listClients` and use `readOnce` for daemon control responses.
- Keep an idle DevTool device connection open for 30 seconds after the last subscriber leaves.
- Reset `Runtime` before enabling console capture so V8 Inspector replays cached console events on persistent connections.
- Remove `getAndroidTransportSpec` and delegate default Android ADB server configuration to `AdbServerNodeJsTcpConnector`. Direct mode now uses `ADB_SERVER_SOCKET` first, then `ANDROID_ADB_SERVER_ADDRESS` and `ANDROID_ADB_SERVER_PORT`, with the IPv4 loopback default (`127.0.0.1:5037`), because the ADB server always binds IPv4 loopback while `localhost` can resolve to ::1 first, and upstream errors for invalid ports instead of silently falling back. Replace the nonstandard `ADB_SERVER_HOST` / `ADB_SERVER_PORT` variables with the standard names.
  
  ADB configuration is read from `process.env` at transport construction, not the product entrypoint's injected `env` object. Explicit socket options still override the environment. Strip the standard ADB configuration variables from daemon child processes to retain direct/daemon isolation.
- Updated dependencies
  - @lynx-js/devtool-connector@0.18.4
  - @lynx-js/skill-lynx-devtool@0.14.25

## 0.14.24

### Patch Changes

- Updated dependencies
  - @lynx-js/skill-lynx-devtool@0.14.24
  - @lynx-js/devtool-connector@0.18.3

## 0.14.23

### Patch Changes

- Updated dependency `@microsoft/api-extractor` to `^7.60.0`.
- Export independently maintained public recorder and fixture Skills, with public CLI instructions, portable fixture editing tools, and synthetic examples. Expose both Skills through agent-lynx skill discovery.
- Updated dependencies
  - @lynx-js/devtool-connector@0.18.2
  - @lynx-js/skill-lynx-recorder@0.2.0
  - @lynx-js/skill-lynx-recorder-fixture@0.2.0
  - @lynx-js/skill-lynx-devtool@0.14.23

## 0.14.22

### Patch Changes

- Add sandbox apps open -S/--restart to stop the target app before launching its page through the shared Transport restart option.
- Updated dependencies
  - @lynx-js/devtool-connector@0.18.1
  - @lynx-js/skill-lynx-devtool@0.14.22

## 0.14.21

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.18.0
  - @lynx-js/skill-lynx-devtool@0.14.21

## 0.14.20

### Patch Changes

- Updated dependency `core-js` to `^3.51.0`.
- Updated dependency `@rslib/core` to `^1.0.4`.
- Updated dependencies
  - @lynx-js/devtool-connector@0.17.0
  - @lynx-js/skill-lynx-devtool@0.14.20

## 0.14.19

### Patch Changes

- Updated dependencies
  - @lynx-js/skill-lynx-devtool@0.14.19
  - @lynx-js/devtool-connector@0.16.6

## 0.14.18

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.16.5
  - @lynx-js/skill-lynx-devtool@0.14.18

## 0.14.17

### Patch Changes

- Share the CLI command core and align the public Agent with the current Connector. Preserve product-specific defaults and independent Skill payloads; keep product-only runtime helpers and notices in internal adapters.
  
  Bundle Commander runtime and CLI declarations instead of requiring a runtime installation. Include the existing public DevTool, trace-analysis, and trace-record Skills without exporting new internal Skill payloads.
- Updated dependencies
  - @lynx-js/devtool-connector@0.16.4
  - @lynx-js/skill-lynx-devtool@0.14.17

## 0.14.16

### Patch Changes

- Share the current CLI command implementation, including source-info, JSON preferences, direct-mode command execution, and daemon lifecycle commands.
- Expose a composable CLI API with invocation-scoped optional telemetry and configurable skill roots.

## 0.14.2

### Patch Changes

- Updated dependencies [51e5de9]
  - @lynx-js/devtool-connector@0.13.2
  - @lynx-js/skill-lynx-devtool@0.14.2
