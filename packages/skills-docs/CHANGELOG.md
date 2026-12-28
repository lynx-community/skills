# @lynx-js/skills-docs

## 0.6.9

### Patch Changes

- Updated dependency `remark-cjk-friendly` to `2.3.6`.
- Updated dependency `@rspress/core` to `2.2.1`.

## 0.6.8

### Patch Changes

- Updated dependency `lucide-react` to `1.96.0`.

## 0.6.7

### Patch Changes

- Updated dependency `lucide-react` to `1.94.0`.
- Updated dependency `remark-cjk-friendly` to `2.3.5`.
- Updated dependency `@rsbuild/plugin-less` to `^2.2.1`.
- Updated dependency `typescript` to `^7.1.2`.
- Use agent-lynx commands to record and validate Lynx traces, including memory data and category filters. The recording Skill no longer ships a separate recorder script, and the CLI no longer accepts obsolete GC and whole-VM snapshot controls.

## 0.6.6

### Patch Changes

- Updated dependency `lucide-react` to `1.92.0`.
- Updated dependency `@types/react` to `19.3.4`.

## 0.6.5

### Patch Changes

- Updated dependency `lucide-react` to `1.91.0`.

## 0.6.4

### Patch Changes

- Update programmatic Connector examples to use Connector.openCDPSession.
- Updated dependency `lucide-react` to `1.90.0`.
- Updated dependency `@types/node` to `^26.6.12`.
- Updated dependency `@rspress/core` to `2.2.0`.
- Remove `extractStr` recommendations and references from the `rspeedy-bundle-size` skill, its evals, internal overlay, and docs.

## 0.6.3

### Patch Changes

- Updated dependency `lucide-react` to `1.88.0`.

## 0.6.2

### Patch Changes

- Updated dependency `lucide-react` to `1.87.0`.
- Updated dependency `@rspress/core` to `2.1.6`.
- Replace the bundled `lynx-recorder-fixture` Python script (`fixture_tool.py`) with a zero-dependency Node.js ESM CLI (`fixture_tool.mjs`) that preserves >53-bit 64-bit integers in fixture payloads and `NaN`/`Infinity` values without requiring Python 3.
- Use @lynx-js/lynx-simulator-core@0.0.10 and @lynx-js/lynxtron@0.0.32 in public Lynx Simulator, preserve page-env source context in fetchResource, and document per-window resource mocks.

## 0.6.1

### Patch Changes

- Updated dependency `@rsbuild/plugin-less` to `^2.2.0`.

## 0.6.0

### Patch Changes

- Updated dependency `lucide-react` to `1.84.0`.
- Updated dependency `lucide-react` to `1.79.0`.
- Updated dependency `@rsbuild/plugin-less` to `^2.0.1`.
- Updated dependency `@types/node` to `^24.19.4`.
- Updated dependency `@types/react` to `19.3.3`.
- Updated dependency `@rspress/core` to `2.1.5`.
- Updated dependency `@rsbuild/plugin-less` to `^2.1.0`.

## 0.5.1

### Patch Changes

- Updated dependency `@rspress/core` to `2.1.4`.
- Expose Lynx Simulator in the agent-lynx and Skills guides, navigation, and CLI/Skill diagram. Add a complete page-env file preview to the BankCards illustration, using a shared component that follows the website's primary and secondary colors. Document startup options, extension packages, per-page extension data, runtime commands, and rendering options.
- Forward --simulator-window-background-color to windowless Lynx Simulator windows, pass --legacy-peer-deps for prerelease --lynxtron-version installs, and document default Lynxtron host behavior.
- Fix extra indentation in example conversation code blocks and keep their spacing consistent while syntax highlighting loads.

## 0.5.0

### Minor Changes

- Leave Skills navigation to the consuming website: `content/{en,zh}/ai/skills` no longer includes `_meta.json`. Website synchronizers must copy the guides without requiring package-supplied Skills navigation. The complete agent-lynx chapter retains its navigation.

### Patch Changes

- Keep the Skills architecture component compatible with ES2020 website type checking and use the active Rspress theme entry for CSS support prompts.

## 0.4.0

### Minor Changes

- Leave API docs, UI and trace introductions with the website, while publishing the complete agent-lynx chapter and guides maintained in this repository. Consumers must use the website's updated synchronization script to retain website-owned pages alongside package content. The package supplies content, resources and manifest metadata with document edit sources.

### Patch Changes

- Use `pnpx` for one-shot agent-lynx commands in the documentation, bundled skills, and Connector CLI guidance. Use `npm_config_registry` for registry overrides so the examples work on pnpm 10 and 11.
- Updated dependency `@rspress/core` to `2.1.3`.
- Fix the Skills diagram card thickness by connecting the right and bottom side faces to the front of each card.
- Add an interactive CLI and companion Skills diagram to the agent-lynx introduction, with the public catalog, dependency highlighting, zoom, and accessible Markdown output.
- Update the Android and Simulator examples to use the client IDs returned by current agent-lynx transports.
- Render reusable agent instructions as copyable Rspress Prompt cards in the getting-started, API docs, and CSS compatibility guides.
- Match interactive examples to the documentation theme, highlight conversation code, and improve the annotated screenshot layout.
- Organize app connections by platform and simplify Getting Started to the four commands for discovering and inspecting a page.
- Keep links between packaged guides on the current site and route links to other Lynx documentation to the corresponding site for each distribution.

## 0.3.0

### Minor Changes

- Remove the A2UI and OpenUI guides from the shared documentation package so the external website can own those pages independently.

## 0.2.0

No changes in this release.
