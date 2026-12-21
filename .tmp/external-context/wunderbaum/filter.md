---
source: Official user guide (tutorial_filter) + API types (FilterOptionsType, FilterNodesOptions, FilterConnectType)
library: Wunderbaum
package: wunderbaum
topic: filter extension API
fetched: 2026-12-21T00:00:00Z
official_docs: https://mar10.github.io/wunderbaum/tutorial/tutorial_filter/
---

## Tree option `filter` (FilterOptionsType)

```js
const tree = new mar10.Wunderbaum({
  ...
  filter: {
    autoApply: true,   // Re-apply last filter if lazy data is loaded (default true)
    autoExpand: false, // Expand branches that contain matches while filtered (default false)
    matchBranch: false,// Implicitly match all children of matched nodes (default false)
    connect: {         // Experimental (since 0.13); replaces old `connectInput`
      inputElem: "#filter-query",            // <input type="search"> (required when using connect)
      modeButton: "#filter-hide",            // toggles dim/hide mode (optional)
      nextButton: "#filter-next",            // jump to next match (optional)
      prevButton: "#filter-prev",            // jump to previous match (optional)
      matchInfoElem: "#filter-match-info",   // element receiving "n matches" info (optional)
    },
    fuzzy: false,        // Match single chars in order ('fb' matches 'FooBar') (default false)
    hideExpanders: false,// Hide expanders if all children are hidden (default false)
    highlight: true,     // Wrap matches in <mark> tags; NOT supported for filter callbacks (default true)
    leavesOnly: false,   // Match end nodes only (default false)
    mode: "dim",         // "dim" (default) | "hide" (remove unmatched rows) | "mark" (since 0.13: like dim, no graying)
    noData: true,        // 'no data' status node when result empty (default true)
  },
});
```

- `mode` type: `FilterModeType = "dim" | "hide" | "mark"`.
- Read/change at runtime: `tree.getOption("filter.mode")` / `tree.setOption("filter.mode", "hide")`; `tree.filterMode` property holds the current mode.
- Related CSS the default stylesheet ships: tree gets `wb-ext-filter-dim` / `wb-ext-filter-hide`; rows get `wb-match` (hit), `wb-submatch` (ancestor of a hit).

## `tree.filterNodes(filter, options?) -> number` (number of matches)

- `filter` = string (contains, case-insensitive vs title) | RegExp | `(node) => boolean`.
- A callback may also return `'skip'` (skip node + descendants) or `'branch'` (match node + all descendants). Highlighting (`<mark>`) does not work with callbacks.
- Per-call options override `tree.options.filter` (`FilterNodesOptions`: `autoExpand, fuzzy, hideExpanders, highlight, leavesOnly, matchBranch, mode, noData`).

```js
tree.filterNodes("Joe");                            // dim the rest
tree.filterNodes("Joe", { mode: "hide" });          // hide the rest
tree.filterNodes(/^jo[eh]/i);
tree.filterNodes((node) => node.data.price >= 99);
```

## Connect-to-input behavior

With `filter.connect.inputElem` set, the tree wires debounced input → `tree.filterNodes(value)`, empty value → `tree.clearFilter()`, mode button toggles `filter.mode` (dim/hide), prev/next jump between matches and update `matchInfoElem`. Marked **Experimental** in the API docs (since 0.13; breaking rename from `filter.connectInput`).

Manual wiring alternative:
```js
const input = document.querySelector("#filter-query");
input.addEventListener("input",
  mar10.Wunderbaum.util.debounce(() => tree.filterNodes(input.value.trim()), 700));
```

## Match-count badges (replaces old `filter.count` / `hideExpandedCounter` options, dropped in 0.9.0)

```js
iconBadge: (e) => {
  const n = e.node;
  if (n.children?.length > 0 && !n.expanded && n.subMatchCount > 0) {
    return { badge: n.subMatchCount,
             badgeTooltip: `${n.subMatchCount} matches`,
             badgeClass: "match-count" };
  }
},
```

## Related methods (exact names on `Wunderbaum`)

`filterNodes(filter, options?)`, `filterBranches(filter, options)` (**deprecated** → use `filterNodes` with `matchBranch: true`), `clearFilter()`, `isFilterActive()`, `countMatches()`, `updateFilter()`. Search helpers: `findFirst`, `findAll`, `findKey`, `findByRefKey`, `findNextNode`.
