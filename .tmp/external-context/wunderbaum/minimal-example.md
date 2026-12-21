---
source: Synthesized from the fetched official docs (quick_start, tutorial_filter, tutorial_styling, tutorial_events)
library: Wunderbaum
package: wunderbaum
topic: minimal working example — data init + filter-connect + links + active styling
fetched: 2026-12-21T00:00:00Z
official_docs: https://mar10.github.io/wunderbaum/
---

Minimal working example (plain global script, v0.15.0): tree from nested data, filter connected to an input, node links via `activate` (no built-in anchors), active-node styling via `wb-active`, expansion state in localStorage.

```html
<!-- 1. vendor two files: dist/wunderbaum.umd.min.js (~104 KiB) + dist/wunderbaum.css (24 KiB). No jQuery. -->
<link rel="stylesheet" href="assets/wunderbaum.css">
<style>
  /* Material Icons ligatures; ship material-icons.woff2 + its @font-face */
  @font-face {
    font-family: "Material Icons";
    src: url("assets/material-icons.woff2") format("woff2");
  }
  .icon { font-family: "Material Icons"; font-size: 16px; line-height: 22px;
          font-weight: normal; font-style: normal; display: inline-block; }
  .icon-font { font-family: "Material Icons"; }
  /* active node styling (also settable via --wb-* variables) */
  div.wunderbaum div.wb-row.wb-active { background: #eef3fb; }
  div.wunderbaum div.wb-row.wb-active span.wb-title { font-weight: 600; }
  mark { background: #ffe58f; }
</style>

<input id="filter-query" type="search" placeholder="Filter…" autofocus>

<!-- 2. No-JS fallback: Wunderbaum renders 100% client-side (div/span markup),
        so keep the server-rendered <details>/<a> markup and remove it after init. -->
<nav id="sidebar">
  <div class="wb-tree-fallback"><!-- server-side <details> tree, links, icons --></div>
  <div id="demo-tree" class="wb-fade-expander"></div>
</nav>

<script defer src="assets/wunderbaum.umd.min.js"></script>
<script>
document.addEventListener("DOMContentLoaded", () => {
  const fallback = document.querySelector(".wb-tree-fallback");

  const tree = new mar10.Wunderbaum({
    element: document.getElementById("demo-tree"),
    id: "sidebar",
    header: false,
    quicksearch: true,
    // stable keys when source nodes have no explicit key (0.14.0+)
    autoKeys: true,
    source: [
      { title: "Model", expanded: true, classes: "uav-root", icon: "icon icon-font settings",
        data: { href: "model.html" },
        children: [
          { title: "Part: Wing", data: { href: "model/wing.html" } },
          { title: "Part: Pump", data: { href: "model/pump.html" } },
        ]},
    ],
    filter: {
      mode: "dim",            // or "hide"; "mark" since 0.13
      autoExpand: true,       // show branches containing matches
      highlight: true,        // wrap matched title parts in <mark> (not for callbacks)
      leavesOnly: false,
      fuzzy: false,
      hideExpanders: false,
      noData: true,
      connect: {              // Experimental (0.13+): wires input + optional buttons
        inputElem: "#filter-query",
      },
    },
    // links: Wunderbaum has NO href node field and renders no <a>;
    // navigate on activation (click or Enter) ourselves:
    activate: (e) => {
      const href = e.node.data.href;
      if (href) location.assign(href);
    },
    // state persistence: no built-in persist option — remember open branches ourselves
    expand: (e) => {
      const keys = tree.getState({ expandedKeys: true }).expandedKeys ?? [];
      localStorage.setItem("sidebar:" + location.pathname, JSON.stringify(keys));
    },
    init: (e) => {
      const keys = JSON.parse(localStorage.getItem("sidebar:" + location.pathname) || "[]");
      for (const k of keys) e.tree.findKey(k)?.setExpanded(true, { noEvents: true, noAnimation: true });
      e.tree.setFocus();
      fallback.remove();            // tree is live: drop the server-rendered markup
    },
    // optional: per-node Material icon with the ligature text, and match-count badges
    icon: (e) => e.node.data.icon || undefined,
    iconBadge: (e) => {
      const n = e.node;
      if (n.children?.length && !n.expanded && n.subMatchCount > 0) {
        return { badge: n.subMatchCount, badgeClass: "match-count" };
      }
    },
  });
});
</script>
```

Notes on this example:
- `data: { href }` is arbitrary payload (→ `node.data.href`); `classes: "uav-root"` ends up on the row `div.wb-row`; the `icon` string renders into `<i class="wb-icon">` — the ligature text + CSS font family gives `<i class="wb-icon icon icon-font">settings</i>` (visually our `span.icon.icon-font` form).
- With `filter.connect.inputElem`, typing filters (debounced) and clearing the input calls `tree.clearFilter()`. Manual equivalent: `tree.filterNodes(q)` / `tree.clearFilter()` on `input` events (e.g. wrapped in `mar10.Wunderbaum.util.debounce`).
- `deactivate`, `beforeActivate` (return `false` to veto) are available for link-guarding.
