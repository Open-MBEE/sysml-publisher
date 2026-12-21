---
source: Official docs (tutorial/migrate, API class + types) + CHANGELOG
library: Wunderbaum
package: wunderbaum
topic: state persistence (expand/active/selected)
fetched: 2026-12-21T00:00:00Z
official_docs: https://mar10.github.io/wunderbaum/api/interfaces/types.TreeStateDefinition.html
---

## No built-in persistence

- The migration page ("Missing Features (as of today)") still lists **Persistence**.
- `WunderbaumOptions` (v0.15.0) has **no `persist`/storage option**.
- CHANGELOG says v0.13.0 "Add `tree.saveState()` and `tree.restoreState()` methods (experimental)", but those methods are **not present in the v0.15.0 API reference** (method index lists `getState`, `setState`, `reload` — no saveState/restoreState); they appear to have been dropped/renamed. Do not rely on them on 0.15.0.

## What v0.15.0 offers instead (all Experimental)

```ts
interface TreeStateDefinition {
  activeColIdx: null | number;
  activeKey: null | string;
  expandedKeys?: string[];   // absent unless requested
  selectedKeys?: string[];   // absent unless requested
}
interface GetStateOptions { activeKey?: boolean /*default true*/;
                            expandedKeys?: boolean /*default false*/;
                            selectedKeys?: boolean /*default false*/; }
tree.getState(options?) -> TreeStateDefinition
tree.setState(state, options?)      // (check exact second-arg on the pinned version)
tree.reload(options?)               // "Reload the tree and optionally restore state";
                                    // restoring the active node requires stable keys
```
- `reload()` restores the previous state from the same tree; nothing is written to storage by any of these.

## Recommended wiring (matches the current site's own localStorage approach, SB-6)

Wire the `expand` event yourself; `autoKeys: true` gives stable keys even without explicit `key` fields:

```js
const tree = new mar10.Wunderbaum({
  autoKeys: true,               // stable keys from refKey/title+parent (0.14.0+)
  expand: (e) => {              // e.flag === true | false
    const state = tree.getState({ expandedKeys: true });
    localStorage.setItem("sidebar:" + location.pathname, JSON.stringify(state.expandedKeys));
  },
  init: (e) => {
    const keys = JSON.parse(localStorage.getItem("sidebar:" + location.pathname) || "[]");
    for (const k of keys) e.tree.findKey(k)?.setExpanded(true, { noEvents: true, noAnimation: true });
  },
});
```
(Alternatively keep `expanded: true`/`false` in the generated source data per node and let init handle it; `tree.getState()` is the convenience to serialize.)
