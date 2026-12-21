---
source: Official user guide (tutorial_initialize, tutorial_source) + src/wb_node.ts
library: Wunderbaum
package: wunderbaum
topic: init from nested data; node fields; expanded
fetched: 2026-12-21T00:00:00Z
official_docs: https://mar10.github.io/wunderbaum/tutorial/tutorial_source/
---

## The `source` option

`new mar10.Wunderbaum({ element, source })` — `source` accepts:
- a URL string (GET),
- `{ url, params, body, options }` (body → POST by default),
- a Promise / callback,
- **a plain array or object of nested node data** (no fetch at all).

```js
const tree = new mar10.Wunderbaum({
  element: document.getElementById("tree"),
  id: "sidebar",                  // used by Wunderbaum.getTree(id)
  source: [ /* nested node data */ ],
  init: (e) => { ... },           // fires when markup created + data loaded (also on init errors, check e.error)
  activate: (e) => { ... },
});
```

Object format (extra info besides children): `{ types: {...}, columns: [...], children: [...] }`. `source.types` / `source.columns` are applied to the tree. Unknown top-level keys land in `tree.data`.

## Node fields honored (WbNodeData / `NODE_PROPS` in wb_node.ts)

Reserved node properties (NOT stored under `node.data`):
`checkbox`, `classes`, `colspan`, `expanded`, `icon`, `iconTooltip`, `key`, `lazy`, `radiogroup`, `refKey`, `selected`, `statusNodeType`, `title`, `tooltip`, `type`, `unselectable` (`classes` → row element; `colspan` grid only).

- **`title`** (mandatory, the only one) — always HTML-escaped on render (XSS-safe).
- **`key`** — unique per tree; defaults to a sequence number. `autoKeys: true` generates *stable* keys by hashing refKey (or title) + parent (useful for persisting state without explicit keys).
- **`children`** — array of nested nodes; `[]` = leaf; absent/null + `lazy: true` = lazy.
- **`expanded`** — read in the node constructor (`this.expanded = !!data.expanded`); `true` renders the branch open on init. Tree option `minExpandLevel: N` additionally forces the first N levels expanded (expander hidden there). `1`/`0` are accepted for `true`/`false` in sources (v0.11.1).
- **`classes`** — extra class names added to that node's `<div class="wb-row">` (kept across re-renders via `node.classes`; API: `node.setClass("a b", flag)`, `node.hasClass()`).
- **`icon`** — IconOption: class name(s) (e.g. `"bi bi-book"`), image URL (contains `.` or `/`), `false` to hide, or a callback value. HTML markup in node-data icons is **ignored by default** (v0.16.0 change; before that `allowHtmlIcons: true` was needed — as of 0.15.0 the changelog records that HTML icons from node data/types/`icon` callbacks are ignored unless `allowHtmlIcons: true`; `iconMap` entries are always trusted).
- **`selected`**, **`checkbox`** (`true|false|"radio"`), **`radiogroup`**, **`unselectable`**, **`lazy`**, **`refKey`** (clones; duplicates allowed), **`tooltip`** (`true` = title), **`iconTooltip`**, **`statusNodeType`** (system rows).
- Everything else → `node.data.NAME` (e.g. `node.data.price`).

## Shared type definitions

```js
const tree = new mar10.Wunderbaum({
  types: { folder: { icon: "bi bi-folder", classes: "bold-style" },
           book:   { icon: "bi bi-book" } },
  ...
});
// node: { title: "Books", type: "folder", expanded: true, children: [...] }
```
Type defs can also come inside `source.types`. A node's own property overrides its type's.

## Compact/flat formats (optional)

- `_keyMap` (short→long key names; v0.7.0+ syntax: `{"title": "t"}`), `_valueMap` (e.g. `{"type": ["folder","person"]}`), `_format: "nested"`.
- Flat parent-referencing list: `_format: "flat"`, `_positional: ["title","key","type"]`, entries `[parentIdOrIndex, ...positional, {kv}]`.

## `expanded` vs. init in practice

Data-set `expanded: true` is applied when nodes are constructed, before first render — no extra API call needed. After data load you can still steer: `init` event → `tree.findFirst(...)?.setActive(true, { focusTree: true })`, `tree.setFocus()`, `node.setExpanded(bool, opts)`, `tree.expandAll(flag, {depth, deep, resetLazy, collapseOthers, loadLazy})`.
