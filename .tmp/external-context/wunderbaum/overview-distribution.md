---
source: Official docs + GitHub releases + jsDelivr API
library: Wunderbaum (mar10/wunderbaum)
package: wunderbaum (npm)
topic: version, distribution, UMD build, license
fetched: 2026-12-21T00:00:00Z
official_docs: https://mar10.github.io/wunderbaum/
---

## Version (as of Dec 2026)

- Latest stable release tag: **v0.15.0** (released 24 Oct 2025, commit `b4fefeb`). Latest GitHub release = v0.15.0.
- `main` branch `package.json` is at **0.15.1-0** (pre-release toward 0.15.1; CHANGELOG has an unreleased `1.0.0` heading and a "Beta-Changes since v0.2.0" section listing v0.16.0 items — those are NOT published yet).
- Status: **beta**. Docs banner: "Wunderbaum has beta status: API, Markup, Stylesheet, etc. are still subject to change."
- `Wunderbaum.version` static property exists ("MAJOR.MINOR.PATCH").

## Distribution

npm package `wunderbaum`; npm `exports`:
- `require`/`main`: `./dist/wunderbaum.umd.js`
- `import`/`module`: `./dist/wunderbaum.esm.js`
- `types`: `./dist/wunderbaum.d.ts`
- `./dist/` is exported as a path

File sizes in v0.15.0 (jsDelivr, exact byte counts):
- `/dist/wunderbaum.umd.min.js` — **106,836 bytes (~104 KiB)** ← the single-file UMD build for plain `<script>` globals (jsDelivr's default file for the package)
- `/dist/wunderbaum.umd.js` — 384,931 bytes
- `/dist/wunderbaum.esm.min.js` — 111,149 bytes
- `/dist/wunderbaum.css` — 24,438 bytes (single stylesheet; source is `src/wunderbaum.scss`)
- `/dist/wunderbaum.d.ts` — 161,793 bytes
- No bundled icon font: the default `iconMap` is `"bootstrap"` → you must load Bootstrap Icons CSS separately (or override `iconMap` for your own font).

## Plain-global loading (no module)

```html
<link rel="stylesheet"
      href="https://cdn.jsdelivr.net/npm/bootstrap-icons@1.10.0/font/bootstrap-icons.css" />
<link rel="stylesheet"
      href="https://cdn.jsdelivr.net/npm/wunderbaum@0/dist/wunderbaum.min.css" />
<script defer
      src="https://cdn.jsdelivr.net/npm/wunderbaum@0/dist/wunderbaum.umd.min.js"></script>
<script>
  document.addEventListener("DOMContentLoaded", () => {
    const tree = new mar10.Wunderbaum({ element: document.getElementById("demo-tree"), source: data });
  });
</script>
```

- Global namespace: **`mar10.Wunderbaum`** (the UMD build exposes `mar10.Wunderbaum`, `mar10.Wunderbaum.getNode(event)`, `mar10.Wunderbaum.getTree(id)`, `mar10.Wunderbaum.util`, `mar10.Wunderbaum.iconMaps`).
- ESM alternative: `import { Wunderbaum } from "https://cdn.jsdelivr.net/npm/wunderbaum@0/+esm";`
- `defer` works because init is done on `DOMContentLoaded`.
- Target: a `<div>`; typical container classes `wb-skeleton wb-initializing wb-fade-expander` (`wb-initializing` is auto-removed when init finished).

## License (file `LICENSE`, 1074 bytes in the package; repo root `LICENSE`)

Exact content of https://raw.githubusercontent.com/mar10/wunderbaum/main/LICENSE (MIT, copyright Martin Wendt; the same text is at `src/*.ts` headers as "Copyright (c) 2021-2025, Martin Wendt. Released under the MIT license."):

```
MIT License

Copyright (c) 2021-2025 Martin Wendt

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

Note: repo root files are `LICENSE` (not `LICENSE.txt` / `LICENSE.md` — both 404). npm `package.json`: `"license": "MIT"`, licenses url points to `LICENSE.txt` (stale).
