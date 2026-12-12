# Authoring `.lynxml` with UI Tags

Use this workflow only when the user explicitly asks to write the UI with tags. Otherwise, author [the SDK artifact](lynxml.md) directly with Element PAPI.

**The current Lynx engine cannot load `<page>` UI tags directly.** A `*.tags.lynxml` file is editable source, not a runnable artifact. [Convert it](#convert-and-deliver) before loading it in Lynx Host.

## Tag Source

Use the same doctype and `<lynx>` root as the SDK artifact. Inside the root, put an optional `<style>`, exactly one `<page>` wrapping all UI nodes, then an optional main script and optional background script. Omit the main script for static UI.

- Use lowercase Lynx element names, not HTML aliases. Standard elements such as `view`, `text`, `image`, `scroll-view`, and `frame` use dedicated Fiber constructors. Other names (for example `input`, `svg`, `overlay`, `viewpager-item`, or a host-registered element) are passed unchanged to `__CreateElement(tag, pageId)`. Conversion cannot tell whether a particular host implements a tag. The [Lynx element reference](https://lynxjs.org/api/elements/built-in/view.html) describes the supported attributes and children.
- Put visible text inside `text` or `inline-text`. Inline images, views, nested text runs, and `inline-truncation` can participate in rich text. Keep images and frames empty. For SVG, use `src` or an XML-escaped `content` attribute rather than an HTML/SVG subtree.
- A static `list` uses `__CreateList` with on-demand row callbacks. Its direct children must be `list-item` or `list-row`. Use a unique `item-key` per row (defaults to its zero-based position). Rows are mounted when requested, not during the initial render: do not rely on finding an offscreen row with a page query. Use direct Element PAPI for a changing data source or custom cell recycling.
- The `<page>` subtree must be well-formed XML with lowercase Lynx names and quoted, non-duplicate attributes. Write `&amp;` for a literal `&`, or use CDATA inside `text` for literal markup. `class`, `id`, `style`, and `data-*` map to their Fiber APIs; other ordinary attributes are passed as strings. Sibling CSS and JavaScript remain raw, not XML text.
- Tags describe the initial tree. Write conditional or repeated nodes, typed values, updates, and event bindings in main-thread JavaScript, not in JSX, template expressions, directives, or event attributes.

## Find and Update Nodes

Write ordinary statements directly in `<script thread="main">`. In tag mode the converter runs this block once, **after** it attaches the initial tree during the first `__RenderPage`. Do not wrap the script in a readiness callback or register another initial render listener.

Get the mounted Page with `const page = __GetPageElement();`. Give a node you need to update or listen to a unique `id`, then use `__QuerySelector(page, "#id", {})` to get its `ElementRef`. Guard against a missing match. Use `__QuerySelectorAll(page, ".class", {})` for all matches. IDs are not JavaScript variables or Page properties; do not use `node.someId` or browser DOM queries.

Compare the [editable counter tags](../assets/examples/tagged-counter.tags.lynxml) with the [converted SDK artifact](../assets/examples/tagged-counter.lynxml). The script queries the button and label once. The label contains one literal text run, so `__GetChildren(label)[0]` is the `RawText` handle updated on each tap.

Keep handles on the main thread and patch them in place; if you replace a subtree, query its new nodes after attaching it. The converter inlines `@lynx-js/lynx-runtime/iife/mts` for you. Register `LynxRuntime.onDestroy(cleanup)` to remove your node listeners; the runtime manages the Native destroy subscription. Use the returned unsubscribe function only to cancel the callback *before* page destruction. Call `LynxRuntime.flushElementTree()` once per later batch of page mutations; the SDK flushes the initial render. For work that must run *before* first render (such as installing a data processor), use the [direct Element PAPI format](lynxml.md) instead.

## Convert and Deliver

Keep the editable source and output paths distinct; shell redirection truncates the destination before the tool runs. `SKILL_DIR` is the directory containing `SKILL.md`.

```bash
node "$SKILL_DIR/scripts/check-lynxml.mjs" --convert-tags "$SKILL_DIR/assets/examples/tagged-counter.tags.lynxml" > tagged-counter.lynxml
```

Use `-` as the input path for stdin. The output contains the main-thread runtime and Fiber calls in place of `<page>`; it needs no runtime import or download. CSS, root config, and background source are preserved; the converter does not inject a background runtime. Errors go to stderr with no partial artifact. Deliver both files, but serve only the converted `.lynxml`.
