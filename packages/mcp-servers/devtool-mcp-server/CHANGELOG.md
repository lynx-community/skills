# @lynx-js/devtool-mcp-server

## 0.19.8

### Patch Changes

- Update `ajv` from 8.20.0 to 8.21.0 (and transitive `fast-deep-equal` from 3.1.3 to 3.1.5) in bundled MCP server dists and embedded TTML dev-tools.
- Updated dependency `@rslib/core` to `^1.1.5`.
- Updated dependencies
  - @lynx-js/devtool-connector@0.21.8

## 0.19.7

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.21.7

## 0.19.6

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.21.6

## 0.19.5

### Patch Changes

- Updated dependency `@rslib/core` to `^1.1.4`.
- Updated dependencies
  - @lynx-js/devtool-connector@0.21.5

## 0.19.4

### Patch Changes

- Updated dependency `@modelcontextprotocol/sdk` to `^1.32.3`.
- Updated dependency `typescript` to `^7.1.2`.
- Updated dependencies
  - @lynx-js/devtool-connector@0.21.4

## 0.19.3

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.21.3

## 0.19.2

### Patch Changes

- Updated dependency `@rslib/core` to `^1.1.3`.
- Updated dependencies
  - @lynx-js/devtool-connector@0.21.2

## 0.19.1

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.21.1

## 0.19.0

### Minor Changes

- Default setupCoreServer() to an exclusive DaemonTransport instead of mixing direct transports with DaemonTransport.
- Remove the `Device_listDevices` MCP tool and route discovery guidance through `Device_listClients` and `Device_listSessions`.

### Patch Changes

- Updated dependency `@types/node` to `^26.6.12`.
- Raise minimum Node.js engine requirement to `>=22.16.0` and drop the `core-js` `Promise.withResolvers` polyfill.
- Enforce default 30s and deadline-scoped timeouts across evaluate, content screenshot, and MCP CDP sessions, share listGlobalSwitches, and remove legacy non-session fallbacks.
- Correlate `GetGlobalSwitch`/`SetGlobalSwitch` requests and reuse one `ClientSession` in client setup and `global-switch list` / `App_listGlobalSwitch`.
- Migrate CDP stream-based MCP tools to Connector.openCDPSession.
- Reuse one `CDPSession` across multi-call DOM, UITree, and Runtime MCP tools.
- Consolidate heap-snapshot, script-listing, and console session workflows across the connector, CLI, and MCP server.
- Updated dependencies
  - @lynx-js/devtool-connector@0.21.0

## 0.18.4

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.20.4

## 0.18.3

### Patch Changes

- Updated dependency `@rslib/core` to `^1.1.1`.
- Updated dependencies
  - @lynx-js/devtool-connector@0.20.3

## 0.18.2

### Patch Changes

- Pin Zod to 4.6.7 for reproducible builds.
- Updated dependencies
  - @lynx-js/devtool-connector@0.20.2

## 0.18.1

### Patch Changes

- Updated dependency `@types/node` to `^24.19.4`.
- Updated dependency `typescript` to `^7.0.2`.
- Decompress zlib-compressed CDP responses for DOM and UITree methods and enable compression by default.
- Updated dependencies
  - @lynx-js/devtool-connector@0.20.1

## 0.18.0

### Minor Changes

- Move internal-only package exports under `_internal/*` (`agent-lynx/_internal/cli`, `@lynx-js/devtool-connector/_internal/command`, `@lynx-js/devtool-mcp-server/_internal/{mcp,schema,tools,utils}`, and `@lynx-js/docs-mcp-server/_internal/{docs,mcp}`), and remove unused library/connector entrypoints from the MCP server packages.

### Patch Changes

- Updated dependency `@rslib/core` to `^1.1.0`.
- Pass optional `platform` (`Platform` enum) through `listAvailableApps` and `openApp`, reuse pooled daemon `DeviceConnection` transport mappings, and coalesce concurrent daemon `listClients` discovery requests to eliminate redundant `listDevices()` scans.
- Increase the total heap snapshot streaming timeout budget from 60s to 180s while keeping the 15s idle stall timeout so large snapshots finish transferring over high-latency connections.
- Updated dependencies
  - @lynx-js/devtool-connector@0.20.0

## 0.17.2

### Patch Changes

- Updated dependency `@rslib/core` to `^1.0.7`.
- Updated dependencies
  - @lynx-js/devtool-connector@0.19.2

## 0.17.1

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.19.1

## 0.17.0

### Minor Changes

- Remove the built-in `agent-lynx --client headless:0` path, replaced by Lynx Simulator, including SpawnTransport and headless runtime preparation. EmbeddedLynx and NodeLynx test runtimes remain available.

### Patch Changes

- Updated dependency `@yume-chan/adb-server-node-tcp` to `3.0.0-beta.5`.
- Updated dependency `@rslib/core` to `^1.0.6`.
- Updated dependencies
  - @lynx-js/devtool-connector@0.19.0

## 0.16.15

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.18.8

## 0.16.14

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.18.7

## 0.16.13

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.18.6

## 0.16.12

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.18.5

## 0.16.11

### Patch Changes

- Parse `tcp:` socket specs with `parseTcpSocketSpec` from `@yume-chan/adb-server-node-tcp`, so ADB server specs get strict port validation and bare IPv6 hosts. Host-less specs (`tcp:` and `tcp::<port>`) are now rejected; `tcp:<port>` falls back to `127.0.0.1`, and host-only specs fall back to port `5037`.
- Updated dependency `@rslib/core` to `^1.0.5`.
- Reset `Runtime` before enabling console capture so V8 Inspector replays cached console events on persistent connections.
- Updated dependencies
  - @lynx-js/devtool-connector@0.18.4

## 0.16.10

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.18.3

## 0.16.9

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.18.2

## 0.16.8

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.18.1

## 0.16.7

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.18.0

## 0.16.6

### Patch Changes

- Updated dependency `core-js` to `^3.51.0`.
- Updated dependency `@modelcontextprotocol/sdk` to `^1.32.2`.
- Updated dependency `@rslib/core` to `^1.0.4`.
- Updated dependencies
  - @lynx-js/devtool-connector@0.17.0

## 0.16.5

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.16.6

## 0.16.4

### Patch Changes

- Updated dependencies
  - @lynx-js/devtool-connector@0.16.5

## 0.16.3

### Patch Changes

- Updated dependency `zod` to `4.6.7`.
  Updated dependency `zod` to `^4.6.7`.
- Share MCP tool definitions, request execution, response formatting, schemas and stream helpers between the public and internal distributions. Align the public implementation with version 0.16.2 and expose a tool-context factory for distribution-specific integrations.
  
  Preserve existing tool names, schemas, results and command-line behavior in the internal distribution while keeping product-specific tools and infrastructure out of the public package.
- Preserve concrete tool schemas when registering a custom context, and correct the public Cursor installation link.
- Updated dependencies
  - @lynx-js/devtool-connector@0.16.4

## 0.13.15

### Patch Changes

- Updated dependencies [51e5de9]
  - @lynx-js/devtool-connector@0.13.2

## 0.13.5

### Patch Changes

- Updated dependencies [1ff373d]
  - @lynx-js/devtool-connector@0.9.5

## 0.13.4

### Patch Changes

- 6f4df9d: Add the Lynx DevTool packages: `@lynx-js/devtool-connector` (device transport layer with background daemon), `@lynx-js/devtool-mcp-server` (MCP server exposing DOM/CSS/Runtime/Performance and more tools), and an updated `@lynx-js/skill-lynx-devtool` skill with screenshot, console, heap snapshot, recorder, and ReactLynx inspection commands.
- Updated dependencies [6f4df9d]
  - @lynx-js/devtool-connector@0.9.4
