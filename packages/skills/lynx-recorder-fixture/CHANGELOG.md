# @lynx-js/skill-lynx-recorder-fixture

## 0.2.2

### Patch Changes

- Replace the bundled `lynx-recorder-fixture` Python script (`fixture_tool.py`) with a zero-dependency Node.js ESM CLI (`fixture_tool.mjs`) that preserves >53-bit 64-bit integers in fixture payloads and `NaN`/`Infinity` values without requiring Python 3.

## 0.2.1

### Patch Changes

- Use `pnpx` for one-shot agent-lynx commands in the documentation, bundled skills, and Connector CLI guidance. Use `npm_config_registry` for registry overrides so the examples work on pnpm 10 and 11.

## 0.2.0

### Minor Changes

- Export independently maintained public recorder and fixture Skills, with public CLI instructions, portable fixture editing tools, and synthetic examples. Expose both Skills through agent-lynx skill discovery.
