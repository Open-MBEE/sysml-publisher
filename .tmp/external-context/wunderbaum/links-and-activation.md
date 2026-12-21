---
source: Official user guide (tutorial_events, tutorial_render, tutorial_initialize) + API docs
library: Wunderbaum
package: wunderbaum
topic: links, activation, keyboard navigation
fetched: 2026-12-21T00:00:00Z
official_docs: https://mar10.github.io/wunderbaum/tutorial/tutorial_events/
---

## There is NO built-in link/anchor support

Verified against v0.15.0 API + source:

- `WbNodeData` (types.ts) has **no `href` property**; the reserved `NODE_PROPS` set in `wb_node.ts` contains no `href`.
- A `href` value in node data would simply land in `node.data.href`.
- Titles always render as `<span class="wb-title">…</span>` inside `<span class="wb-node wb-col">` — **no `<a>` element is produced**, and no `aria-current` is set anywhere.
- The v0.15.0 ARIA work sets `aria-level`, `aria-expanded`, `aria-selected`, `aria-activedescendant` (on the tree container, pointing at the focused row) — not `aria-current`.

So links are done by the application:

1. **`activate` event + navigation** (recommended; also handles keyboard — Enter):
```js
new mar10.Wunderbaum({
  ...
  activate: (e) => {                    // e.node was activated (click or Enter)
    const href = e.node.data.href;
    if (href) location.assign(href);
  },
});
```
2. **`render` event to inject a real anchor** into the title cell (markup exists but is not yet in the DOM; `e.nodeElem` is the `<span class="wb-node wb-col">` wrapper):
```js
render: (e) => {
  if (e.node.data.href) {
    const a = document.createElement("a");
    a.href = e.node.data.href;
    a.textContent = e.node.title;
    e.nodeElem.querySelector("span.wb-title").replaceChildren(a);
  }
},
```
   (Plain-tree single-column case; for treegrids, cell content is filled in `render` per column.)
   Titles come pre-escaped; `render` can add trusted DOM freely.

## Activation API and events

- `node.setActive(true, { colIdx, edit, focusTree, event })` — activates; `focusTree: true` also moves keyboard focus. `tree.getActiveNode()` / `tree.activeNode` getter. Active row gets class **`wb-active`** on `div.wb-row` (and the active cell span in cell-nav mode).
- `node.navigate("down"|"up"|"left"|"right"|"first"|"last"|"parent", { activate })` — also accepts `event.key` strings (`"ArrowLeft"` …). Expands parents and calls `setActive` by default; `node.setFocus()` only moves focus (no re-render, no `render` event).
- Events (all take a single `e` object: `e.type, e.tree, e.node, e.event, e.flag, e.error, ...`):
  - **`beforeActivate(e)`** — node event; **return `false`** to prevent activation.
  - **`activate(e)`** — node event.
  - **`deactivate(e)`** — node event; return `false` to prevent deactivation.
  - **`click(e)`** / **`dblclick(e)`** — return `false` to suppress default behavior (activation, expand).
  - **`keydown(e)`** — tree event; return `false` to prevent default navigation.
  - Also: `beforeExpand`, `expand`, `select`, `focus`, `init`, `load`, `receive`, `lazyLoad`, `error`, `render`, `renderStatusNode`, `update`, `discard`, `modifyChild`, `buttonClick`, `change`, `clickPaging`, `iconBadge`.
- Quicksearch: typing characters jumps to matching titles; `quicksearch: false` disables. Space extends the term if a title matches (0.15.0).
- Custom events via delegation: `mar10.Wunderbaum.getNode(event)` finds the node for a DOM event on a row.
