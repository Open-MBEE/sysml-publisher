---
source: Official user guide (tutorial_styling, tutorial_render, quick_start) + src/wunderbaum.scss notes
library: Wunderbaum
package: wunderbaum
topic: styling, CSS variables, icons (custom font), node classes
fetched: 2026-12-21T00:00:00Z
official_docs: https://mar10.github.io/wunderbaum/tutorial/tutorial_styling/
---

## Stylesheet

- One file: **`dist/wunderbaum.css`** (24.4 KiB in 0.15.0; source `src/wunderbaum.scss`). Load it plus your icon-font CSS. The default look is sane standalone (Bootstrap-Icons based, 22 px rows `rowHeightPx`, header optional for plain trees: `header: false` to hide).
- Markup is `<div>`-based: `div.wunderbaum > div.wb-list-container > div.wb-node-list > div.wb-row > span.wb-node.wb-col > (i.wb-indent, i.wb-expander, i.wb-icon.<classes>, span.wb-title)`; grid adds `span.wb-col` cells per column.

## Override / theme

- Just add CSS rules after it, keyed on the automatic/feature classes. Safe to ship `wunderbaum.css` + one layout.css.
- **CSS custom properties** (all named `--wb-*`, see `wunderbaum.scss` for the full list). Since v0.15.0 a theme only sets *base* colors; derived colors (hover, active, active cell, drop target, dimmed, grayscale) are computed by the browser via `color-mix()` — can be set explicitly to override. Variables work on `:root` or on the tree element:

```css
div.wunderbaum {
  --wb-node-text-color: #d4d4d4;
  --wb-border-color: #d4d4d4;
  --wb-background-color: #1e1e1e;
  --wb-alternate-row-color: #252526;
  --wb-header-color: #333333;
  --wb-bg-highlight-color: #3794ff;
  --wb-focus-border-color: #3794ff;
  --wb-error-color: #f48771;
  --wb-grid-color: #3c3c3c;
}
/* also usable from JS:
   document.querySelector("#tree").style.setProperty("--wb-font-stack", "monospace"); */
```
- Caveat (0.15.0 change note): derived variables like `--wb-hover-color` are no longer declared on `:root`; reading them via `getComputedStyle()` returns nothing unless set explicitly. Browsers without `color-mix()` (pre-2023) fall back to static defaults.
- Suggested hack for focus look: `div.wunderbaum:focus-visible { outline-style: none; }` (tree draws its own `wb-focus` row border).

## Feature classes (put on the container div)

`wb-alternate` (zebra rows), `wb-fade-expander` (expander only on hover), `wb-checkbox-auto-hide`, `wb-no-select`, `wb-rainbow` (color per depth), `wb-rtl`, `wb-initializing` (auto-removed when ready), `wb-skeleton` (glowing placeholder rows while loading).

## Automatic row classes (for CSS hooks)

`wb-active` (active node), `wb-selected`, `wb-match` / `wb-submatch` (filter hits / ancestors), `wb-loading`, `wb-busy`, `wb-error`, `wb-invalid`, `wb-focus`, `wb-status-*`. Columns: `wb-active`, helper classes `wb-helper-start|center|end|link|hidden|disabled|invalid|lazy-expander`.

## Node classes / `extraClasses` equivalent

- Fancytree's `extraClasses` → Wunderbaum: **`classes`** in node data; added to `<div class="wb-row">`, survives re-render (`node.classes` Set). API: `node.setClass("cls", flag)`, `node.hasClass("cls")`. `types[type].classes` gives shared styling per node type.
- No "extra classes on the title span" equivalent — style via row classes or CSS descendant selectors (`div.wb-row.my-class span.wb-title`).

## Icons (Material Icons ligatures as `<span class="icon icon-font">settings</span>`)

Two supported paths; both render inside `<i class="wb-icon …">` before `span.wb-title`:

1. **Class-based (recommended for icon fonts):** set `icon` on the node/type/`icon` callback to the ligature text and style it with the font family:
```js
const tree = new mar10.Wunderbaum({
  iconMap: Object.assign(mar10.Wunderbaum.iconMaps.bootstrap, {
    doc: "icon icon-font",          // class name(s) rendered into <i class="wb-icon icon icon-font">
  }),
  icon: (e) => e.node.data.icon || undefined,   // per-node: ligature text as content
});
```
   - `iconMap` values containing a `<` are inserted as HTML; plain values become CSS classes. Image URLs (contain `.` or `/`) become background images via CSSOM (0.16.0 hardening).
   - Per-node ligature text: the node's `icon` value replaces the iconMap entry's *class*; to get the ligature text as content with a custom font family, the cleanest route is the **`render` event**: prepend your own `<span class="icon icon-font">settings</span>` span before `span.wb-title` (or set `node.data.icon` and build it there).
   - `DynamicIconOption`: `icon: (e) => e.node.data.critical ? "foo-icon-class" : undefined` (returning nothing continues default processing).
2. **HTML icons:** `iconMap: { doc: "<i class='wb-icon icon icon-font'>settings</i>" }` — allowed in `iconMap` (trusted config); HTML in node data / types / `icon` callback is ignored unless `allowHtmlIcons: true` (XSS protection; 0.16.0 behavior — on 0.15.0 HTML icons from these sources were allowed by default, the `allowHtmlIcons` restriction arrives with 0.16).
- Built-in `iconMap` presets: `mar10.Wunderbaum.iconMaps.bootstrap` (default) and `.fontawesome6`; keys include `error, loading, noData, expanderExpanded, expanderCollapsed, expanderLazy, checkChecked, checkUnchecked, checkUnknown, radioChecked, radioUnchecked, radioUnknown, folder, folderOpen, folderLazy, doc, colSortable, colSortAsc, colSortDesc, colFilter, colFilterActive, colMenu`.
- No `renderNode` option — the hook is the **`render` event** (`e.nodeElem`, `e.isNew`); badges via `iconBadge(e)`.
