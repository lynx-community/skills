# @lynx-js/skill-lynx-devtool

## 0.16.13

### Patch Changes

- Document `--serial` device filtering in `list-clients` and `wait-for-client` skill references.

## 0.16.12

No changes in this release.

## 0.16.11

No changes in this release.

## 0.16.10

No changes in this release.

## 0.16.9

### Patch Changes

- Use agent-lynx commands to record and validate Lynx traces, including memory data and category filters. The recording Skill no longer ships a separate recorder script, and the CLI no longer accepts obsolete GC and whole-VM snapshot controls.

## 0.16.8

### Patch Changes

- Skip UITree.getUIInfoForNode during iOS snapshot capture so editable <input> and <x-input> nodes do not block the Darwin main thread or mutate live text via UITextInput KVC reflection, and document the Darwin behavior.

## 0.16.7

No changes in this release.

## 0.16.6

### Patch Changes

- Update public Lynx Simulator defaults to @lynx-js/lynx-simulator-core@0.0.11 and @lynx-js/lynxtron@0.0.34, and adopt Core 0.0.11's jsbContext in page-env guidance and examples.

## 0.16.5

### Patch Changes

- Reuse openCDPSession across DOM queries and unwrap cdpSession.call results in the programmatic touch example.
- Document read-only client discovery and `openPage` default switch setup.
- Clip screenshot outlines and pixel bounds to the visible part of each target inside nested scroll containers while preserving snapshot layout coordinates.
- Update programmatic Connector and troubleshooting docs to use `listClients()` without `listDevices()`.
- Upgrade default public Lynx Simulator Lynxtron version to @lynx-js/lynxtron@0.0.33.
- Add `--with-debug-info` to `agent-lynx tasm decode` to fetch referenced `debugMetadataUrl` metadata and attach it as `debug-info` in `@lynx-js/debug-metadata` format.
- Expose `setTimeout`, `setInterval`, `clearTimeout`, `clearInterval`, `requestAnimationFrame`, `cancelAnimationFrame`, and `queueMicrotask` from `lynx` (with `globalThis` fallback) in background `agent-lynx evaluate` expressions.

## 0.16.4

### Patch Changes

- Support dynamic ADB server socket endpoints in daemon mode so `ADB_SERVER_SOCKET`, `ANDROID_ADB_SERVER_ADDRESS`, and `ANDROID_ADB_SERVER_PORT` work without `--no-daemon`.

## 0.16.3

### Patch Changes

- Use @lynx-js/lynx-simulator-core@0.0.10 and @lynx-js/lynxtron@0.0.32 in public Lynx Simulator, preserve page-env source context in fetchResource, and document per-window resource mocks.

## 0.16.2

No changes in this release.

## 0.16.1

No changes in this release.

## 0.16.0

### Patch Changes

- Forward --simulator-window-background-color to windowless Lynx Simulator windows, pass --legacy-peer-deps for prerelease --lynxtron-version installs, and document default Lynxtron host behavior.

## 0.15.2

### Patch Changes

- Use `pnpx` for one-shot agent-lynx commands in the documentation, bundled skills, and Connector CLI guidance. Use `npm_config_registry` for registry overrides so the examples work on pnpm 10 and 11.
- Add daemon-managed Lynx Simulator commands and JSON/JavaScript page environments, with public runtime packages installed on first use.
  
  Support windowless device pixel ratio and visible-window background color options in `agent-lynx open`.
  
  Include the Lynx Simulator Skill, page-environment examples, and extension guides in the CLI and standalone Skill distribution.
- Split `lynx-devtool` command references into per-subcommand `.md` files for progressive disclosure and align command and CDP workflow guidance.

## 0.15.1

No changes in this release.

## 0.15.0

No changes in this release.

## 0.14.29

No changes in this release.

## 0.14.28

### Patch Changes

- Finish `get-sources` on the successful second `Debugger.enable` response after collecting scripts, without requiring an option. Retain idle and overall timeout fallbacks.

## 0.14.27

### Patch Changes

- Use the `agent-lynx` name consistently in documentation.

## 0.14.26

No changes in this release.

## 0.14.25

### Patch Changes

- Schedule idle cleanup for unsubscribed daemon device connections discovered by `listClients` and use `readOnce` for daemon control responses.
- Keep an idle DevTool device connection open for 30 seconds after the last subscriber leaves.

## 0.14.24

No changes in this release.

## 0.14.23

No changes in this release.

## 0.14.22

### Patch Changes

- Add sandbox apps open -S/--restart to stop the target app before launching its page through the shared Transport restart option.

## 0.14.21

No changes in this release.

## 0.14.20

No changes in this release.

## 0.14.19

No changes in this release.

## 0.14.18

No changes in this release.

## 0.14.17

No changes in this release.

## 0.14.2

## 0.13.4

### Patch Changes

- 6f4df9d: Add the Lynx DevTool packages: `@lynx-js/devtool-connector` (device transport layer with background daemon), `@lynx-js/devtool-mcp-server` (MCP server exposing DOM/CSS/Runtime/Performance and more tools), and an updated `@lynx-js/skill-lynx-devtool` skill with screenshot, console, heap snapshot, recorder, and ReactLynx inspection commands.
- ec84a30: Include package.json in published files so the `#daemon-entry` subpath import resolves correctly after the skill is exported from the workspace.
- 4e9bb31: Bundle the connector daemon entry and inspector wrapper into the skill build so `DaemonTransport` can resolve `#daemon-entry` and the inspector UI assets are available at runtime.
