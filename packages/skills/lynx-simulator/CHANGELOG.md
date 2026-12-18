# @lynx-js/skill-lynx-simulator

## 0.0.6

### Patch Changes

- Use `agent-lynx` consistently in Skill references.

## 0.0.5

### Patch Changes

- Update public Lynx Simulator defaults to @lynx-js/lynx-simulator-core@0.0.11 and @lynx-js/lynxtron@0.0.34, and adopt Core 0.0.11's jsbContext in page-env guidance and examples.

## 0.0.4

### Patch Changes

- Upgrade default public Lynx Simulator Lynxtron version to @lynx-js/lynxtron@0.0.33.

## 0.0.3

### Patch Changes

- Replace the bundled `lynx-recorder-fixture` Python script (`fixture_tool.py`) with a zero-dependency Node.js ESM CLI (`fixture_tool.mjs`) that preserves >53-bit 64-bit integers in fixture payloads and `NaN`/`Infinity` values without requiring Python 3.
- Use @lynx-js/lynx-simulator-core@0.0.10 and @lynx-js/lynxtron@0.0.32 in public Lynx Simulator, preserve page-env source context in fetchResource, and document per-window resource mocks.

## 0.0.2

### Patch Changes

- Forward --simulator-window-background-color to windowless Lynx Simulator windows, pass --legacy-peer-deps for prerelease --lynxtron-version installs, and document default Lynxtron host behavior.

## 0.0.1

### Patch Changes

- Add daemon-managed Lynx Simulator commands and JSON/JavaScript page environments, with public runtime packages installed on first use.
  
  Support windowless device pixel ratio and visible-window background color options in `agent-lynx open`.
  
  Include the Lynx Simulator Skill, page-environment examples, and extension guides in the CLI and standalone Skill distribution.
