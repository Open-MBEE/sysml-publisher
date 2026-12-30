# Plans

The first version of this file planned the Ruby rewrite of the Go
implementation; that port is complete (stages 0–7, suite green, the Go
tree removed — the full plan text is in git history), and the running
architecture it produced is documented in AGENTS.md. This file now
holds the plans in progress and their investigations.

## Status (December 2026)

- **The port is done**: every requirement has a test over the real
  stack, `docs/example` is regenerated and linked from the README, and
  the macro reference (`docs/macros.adoc`) is current.
- Since the December coverage audit: the structured observability work
  (CLI-6 — read totals, slow-read records, the service-ready record,
  macro warnings as records), the Docker image, and the live preview
  (`-serve PORT`, CLI-11) are implemented, tested, and committed
  (`0084006`).
- Suite at tip: 184 runs, 1473 assertions, 0 failures, 0 errors,
  0 skips.

## Upstream quirks met in the port (candidates for AGENTS.md §13)

- **A textual representation owned by an unnamed element is not in the
  `instanceOf(TextualRepresentation)` query** (v0.13.0 service,
  December 2026). A model with `part { rep language "adoc" /* … */ }`
  answers the query without that representation; the Go tool shows the
  same behavior, so both tools give the anonymous part no page. Not yet
  investigated whether the rep is exported under another shape.

## VS Code extension (planned)

A thin VS Code extension around the existing pipeline — `-serve` (CLI-11)
is the preview engine; the extension is a launcher, a sync layer, and a
diagnostics surface. Agreed decisions (December 2026):

- **Embedded webview panel** (an `<iframe>` on the local preview server,
  as the Live Preview extension does — the site's relative links,
  `sort.js`/`sidebar.js`/Mermaid and localStorage-persisted sidebar state
  just work), not the Simple Browser tab.
- **Editor→preview sync**, via a machine-readable manifest (Phase 0
  below), not a thin wrapper.
- **Diagnostics in the Problems panel**, parsed from `-log-format json`
  records.
- **Home: `editors/vscode/` in this repo**, published separately; and —
  per amendment — **no Marketplace publishing for now** (local install /
  unpacked; `vsce package` stays as a build step).

Architecture:

```
editors/vscode/
  ├─ PipelineManager  spawns bin/sysml-publish -api local -serve PORT -log-format json
  │                   owns the process tree, picks a free port, parses NDJSON records
  ├─ PreviewPanel     webview (retainContextWhenHidden), <iframe src="http://localhost:PORT/">
  │                   sync = point the iframe at the active document's page
  ├─ Diagnostics      log records → DiagnosticCollection on the .sysml files
  └─ StatusBar        starting → serving → republishing → error; stop/restart
```

Commands: `SysML: Preview Site`, `SysML: Stop Preview`, `SysML: Restart
Preview`, `SysML: Reveal Current Page`. Settings: `sysml-publisher.publishPath`
(default: workspace `bin/sysml-publish`, else PATH), `sysml-publisher.api`
(default `local`), `sysml-publisher.port` (0 = auto — the extension binds a
socket to find a free port and passes the concrete number, so CLI-11's
port-0 refusal stays). Activation is lazy (`workspaceContains:
sysml-publish.toml`, `workspaceContains: bin/sysml-publish`, `onCommand`).

Phases:

0. **Ruby side: the site manifest** *(done, December 2026, PT-7)* — a
   successful publish writes `site.json` beside the marker:
   `{generatedAt, landing, pages: [{element, name, href, file, line}]}`,
   `file`/`line` from the same `Sources` machinery that locates macro
   warnings (MC-19), present only when the body was found. Tested over
   the real stack (`site_test`).
1. **Scaffold** *(done, December 2026)* — `editors/vscode/`, TypeScript
   + esbuild (`npm run build`, `npm run typecheck`); the four commands
   and the three settings above; lazy activation
   (`workspaceContains`, `onCommand`).
2. **Pipeline manager** *(done, December 2026)* — `src/pipeline.ts`
   spawns `bin/sysml-publish … -serve PORT -log-format json` (a port the
   manager binds to find, so CLI-11's port-0 refusal stays); stop kills
   the process tree (detached group on POSIX, `taskkill /T` on
   Windows), so the `-api local` service dies with the run; status-bar
   state (starting → serving → failed); NDJSON records → typed events
   (`onState`, `onPublished` on `site published`/`site republished`,
   `onRecords` for diagnostics).
3. **Preview panel + sync** *(done, December 2026)* — webview with
   `retainContextWhenHidden`; an iframe on the served URL (as Live
   Preview does — the site's relative links and scripts work inside
   it); sync = the active editor's document + caret resolved through
   the manifest (`resolvePage`: the greatest representation line at or
   before the caret in the same file, first in tree order among
   equals — several pages share a location when they show one
   inherited representation); the panel re-syncs after each `site
   published`/`site republished` (a cache-busting reload). Caret-level
   scroll inside a page needs a site-side hook, deferred.
4. **Diagnostics** *(done, December 2026)* — `src/diagnostics.ts`
   maps the run's records onto the model documents: `model error`
   (error) and `model warning`/macro warnings (warnings) at their
   `file:line` (`location` for macro warnings, the service's
   `file:line:col:` text for diagnostics), resolved against the
   workspace. A successful publish replaces the shown warnings with
   its own; a failed republish adds its model errors and keeps the
   last good publish's warnings — the same rule the site follows (the
   published site stays). A warning with no location (MC-19's
   unlocatable macro) is left off: no document to put it on.
5. **Tests** *(done, December 2026)* — unit tests in plain node
   (`test/unit/`, mocha, bundled by `esbuild.test.mjs`) for the log
   parser and the manifest resolver; integration over the real stack
   (`test/extension.test.js` via `@vscode/test-cli`, against the
   committed `test-workspace` and the repo's launcher): preview
   publishes and serves and stop takes the process tree down
   (`-api local`'s service with it), and a broken model adds its
   errors to Problems while the published site stays. A run without
   anything to obtain skips naming the reason (the `Servicetest.api`
   rule); the JSON reporter writes `test-results.json`, since this
   host swallows the spec output. Tests found two CLI bugs, fixed
   with their pinning tests: `-log-format` never parsed (hyphenated
   flag names did not normalize to their underscore keys), and the
   JSON formatter double-inspected string keywords, so every string
   keyword's value carried literal quote marks.
6. **Docs & packaging** *(done, December 2026)* — README section, the
   extension's own README, AGENTS.md §3/§5.6, requirements EX-1..4,
   and `npm run package` (vsce, `--no-dependencies`; the `.vscodeignore`
   keeps the sources and tests out) — a local `.vsix` only, no
   marketplace (EX-4).

Known constraints: users need Ruby 3.4 + `bundle install` (or the
Docker image) unless the WASM route below is pursued; diagnostic
locations are text-matched (OpenSysML gives no positions, §13); the
extension re-reads the manifest after each `site published`/`site
republished` record, never caches.

## WASM spikes (December 2026)

Question: can the publisher ship embedded in WASM so users need no Ruby
at all? (OpenSysML stays external — a native binary or the user's own
service.) Two spikes, both passed; everything ran in scratch folders,
the repo untouched.

**Spike 1 — Connect wire semantics (the decision gate): passed.** The
blocker for WASM Ruby is the two native gems (`grpc`, `google-protobuf`).
The escape: the service also serves **Connect** (AGENTS.md §2), plain
HTTP + JSON — which is what the *original Go client* spoke, so a Connect
twin is a return to the Go design, not a novelty. A probe client built
on **`connectrpc-ruby`** (unofficial, MIT, v0.5.1, active; core gem has
**zero runtime dependencies**, pure-stdlib Net::HTTP client, and two
pluggable seams — a *binding* for message encode/decode and a
*transport* — was diffed against the repo's real gRPC client over the
same model: **21/22 probes byte-identical** (ParseSources/diagnostic
spans, Query all+filtered, ElementProperties incl. two-docs and
positional ids, Evaluate int/rational/quantity/string/bool/errors,
RenderView diagram+table forms, capabilities); the one diff was probe
error-wording, not the wire — `client.rb`'s
`error.include?("not found")` rule matches the Connect error text too.
A hash-based binding (messages as plain Ruby hashes, no protobuf) works
against the live service. Confirmed protojson rules for the twin:
int64 arrives as **JSON strings** (`int_value`, `instance_id`,
`int_magnitude`); empty/unset strings are **omitted → `nil`** (normalize
with `.to_s`); oneof by field name; enums as full names;
`map<string,string>` → object; `10 [km/h] * 2` fails identically on both
wires. Search result: no official Ruby Connect implementation exists
(open discussion only); the unofficial gem is the one usable library.

**Spike 2 — Ruby in WASM: passed, with sizes.** The prebuilt ruby.wasm
3.4 module boots under wasmtime, Asciidoctor converts, and the
connectrpc client require-chain loads fully — `client.rb` requires its
Net::HTTP transport lazily, so a custom fetch transport (the WASM plan)
never touches `socket`, which the module lacks. Measured sizes:

| Component | Raw | Gzipped |
|---|---|---|
| ruby.wasm full module (Ruby 3.4.1) | 34 MB | 11.0 MB |
| ruby.wasm minimal profile | 24 MB | 9.0 MB |
| asciidoctor lib | 708 KB | 179 KB |
| connectrpc core lib | 323 KB | 82 KB |
| app `lib/` code | ~350 KB | ~100 KB |
| `assets/` (mermaid + fonts; site payload, not executed) | 9.4 MB | ~5.5 MB |
| **Extension payload, code only** | — | **≈ 11.4 MB** |
| **Extension payload, with site assets** | — | ≈ 17 MB |

Build obstacles (understood, non-blocking): the custom trimmed build
compiles Ruby 3.4.1 from source and fails in the openssl ext against a
newer host OpenSSL (`ASN1_BIT_STRING` opacity — an upstream pinning
quirk); the minimal profile drops too much (`monitor`, `socket`) and
saves only ~2 MB gzipped — the Ruby core (~9 MB gz) is the floor.

**Verdict:** feasible at ~11–12 MB gzipped extension payload with zero
Ruby for users — my earlier ~4–5 MB estimate was optimistic (that band
needs stdlib trimming the current builder cannot produce). Both
load-bearing risks are retired: Connect semantics and the WASM runtime.

**Open items (awaiting a decision):**
- The Connect `client.rb` twin (same six-call interface over
  connectrpc-ruby core + hash binding; Net::HTTP on CRuby, fetch
  transport in WASM). Spike 1's probe is most of the code; the native
  CRuby path could adopt it too, dropping both native gems everywhere.
- The fetch transport under Node's `@ruby/wasm-wasi` (spikes ran under
  wasmtime; Node 26 is the extension host's runtime).

## WASM pipeline (in progress, December 2026)

Decision (December 2026): the extension runs the pipeline in-process
under WASM Ruby; the sysml-grpc service stays external — the user names
it by address. Both spike open items are now built and proven:

- **The Connect client twin** (`connect_client.rb`, DS-5) — committed:
  the same six RPCs with Client's interface and answers, hash binding,
  compared answer for answer against the gRPC client over the fixtures
  (test/connect_client_test.rb). Refusals surface as one class
  (`Client::CallError`), the read layer's rescues retargeted. The CRuby
  path could adopt it and drop both native gems (not done — the CLI
  keeps gRPC as its default).
- **The fetch transport** under Node's `@ruby/3.4-wasm-wasi` —
  committed, proven by a scratch harness (Node 26, the extension host's
  runtime) driving all six RPCs through it against a real service, and
  then a **full publish** (model → tree → Asciidoctor → site files
  through WASI): byte-identical to the CRuby publish of the same
  fixture, `site.json` apart from its timestamp. 7 pages in 0.75–1.3 s.
  The interop rules the harness pinned are written into the transport's
  head (evalAsync for awaits; `JS.eval` for constructors; the options
  object crosses as one JSON document through a globalThis bridge — a
  JS::Object property value does not survive, which silently dropped
  Headers, 415 on the wire).

WASM load requirements the harness exposed (all fixed in the code):
`client.rb` carries no top-level `require "grpc"` (the generated stubs
carry it; its `Sysml::` calls are all inside stub-calling methods);
`connect_client` requires the gem's client chain, not the umbrella
(the umbrella's server side needs socket); `connect_client` requires
`client.rb`, and `client.rb` requires `errors.rb` — both were missing
and only full loads masked them. The WASM module is the npm package's
own `ruby+stdlib.wasm` (34 MB raw, ~11 MB gz, matched ABI, the `js` gem
included); the spike's ruby_full.wasm mismatches the current package's
ABI. Ruby's stdout under `vm.eval` is buffered until exit — the
extension's record capture must read a `$stdout.sync` stream or plumb
its own write handler.

Remaining for the extension (W2): the in-process pipeline behind the
existing State/events surface (records as NDJSON in the CLI-6 shape,
captured from the WASI stdout), a Node static server for the site
folder (replacing WEBrick's `-serve` role), the mtime/size watcher, and
the universal `.vsix` packaging (ruby.wasm + asciidoctor + connectrpc +
`lib/`).

## The extension's WASM engine (December 2026)

W2 is built and proven over the real stack (EX-5, EX-6): the extension
runs the publish loop in-process — `ruby/pipeline.rb` (the driver,
holding the CLI-11 publish rules and the CLI-6 record vocabulary),
`src/wasm.ts` (one VM per start, `/workspace` and `/app` preopened,
settings by ENV, records captured through a records file Node's WASI
stdout fd writes to, tailed by the manager), `src/serve.ts` (the
static server), and the manager's watcher (the CLI's mtime+size
snapshot, 2 s). `npm run assets` assembles `ruby/` (the npm package's
own wasm — 29 MB, matched ABI; the gems from `vendor/bundle`; the
tool's `lib/`); the packaged `.vsix` carries it. The integration test
runs it in a real VS Code: publish → serve → manifest → landing and
page 200 → stop closes the server while the external service and the
site stay; a broken model lands in Problems while the published site
stays. Both tests pass in ~13 s.

Lessons pinned (AGENTS.md §5.6):
- **Node's WASI takes fd numbers for stdout** — capture goes through a
  temp records file the manager tails. A `consolePrinter` overlay
  cannot work: Ruby writes to stdio during boot, before the overlay
  can learn the instance's memory.
- **The extension host's `fetch` is Electron's**, and its proxy
  handling ends the host on a refused connection. The service is
  preflighted with plain `node:http` before the boot and before every
  republish; the integration test's probes use `node:http` too.
- The trap in the tests' service helper may only `exit`: the stop
  lambda cannot run inside a trap context, and `Service.start`'s
  at_exit does the stop.
- The preopen set is load-bearing: `/workspace` (the model) and `/app`
  (the extension's bundled lib and gems, the driver's load paths).

What remains (W3/W4): the `.vsix` size check with the full payload,
and the docs pass (the extension README's settings section, the root
README's editor section).

## The packaged artifact (December 2026)

W3 is verified: `npm run package` builds, assembles the Ruby side, and
writes `sysml-publisher-0.2.0.vsix` — 166 files, 14.56 MB compressed
(the WASM module 30.6 MB raw among them, Asciidoctor, Connect, the
tool's `lib/` with the site assets it writes, the driver, the built
`dist/`). The `.vscodeignore` keeps the sources, tests and development
machinery out. The artifact is under test, not just the dev source:
`SYSML_PREVIEW_VSIX=… npx vscode-test` installs the `.vsix` into the
downloaded VS Code and runs the same integration tests against it —
both pass (~12 s), so the self-contained package previews a model with
nothing installed but the package itself and the external service.

## The workspace's plugins, and the title's blank line (December 2026)

W4 closes with EX-7: the engine loads the workspace's own Ruby macros.
The driver reads every `.rb` under `SYSML_MACROS_DIR` (the
`sysml-publisher.macrosDir` setting, default `macros`), sorted, and hands
the files to `Site.render(macros:)` — the same machinery the CLI's
`-macros` runs (CLI-10, MC-35), so a plugin's `block`/`inline`
registration behaves like a built-in's: a failure mid-render is a
placeholder and a warning (MC-19), a file that raises fails the publish
named by the file. The watcher watches the plugins with the model
(mtime+size snapshot), a plugin change republishes, and a failed
republish keeps the served site with a warning toast. Each publish
logs a `macros loaded` record with the file count.

The integration suite's third test pins it: a plugin's macro renders on
the Wheel page, a broken plugin fails the republish while the site
stays, removing it rebuilds. All three pass in ~25 s.

While bringing it up, a pre-existing data-loss bug surfaced (PG-11) —
found because the plugin test's model writes the macro directly under
the rep's `= Wheel page` line, and the page rendered the macro away
silently, in CRuby and WASM alike (it was never engine-specific; the
bare `Asciidoctor.convert` checks that "worked" had no title line).
Asciidoctor's header parse reads the line after a doctitle as the
header's author metadata — its own revision check matches nearly every
line, so it could not be spared — and swallowed a macro or paragraph
written there. The renderer now inserts the blank line the header
needs (`Renderer#body_of`), and `Sources#inserted` moves the warning
lines back so locations stay exact (MC-19). (Dropped later — see the
changelog of December 2026: the requirement is gone, the renderer
inserts nothing, and a line directly under the title is Asciidoctor
header metadata again.)

Lessons pinned:
- **A plugin macro's `call.element` is `Macros::Element(id,
  qualified_name)`** — no `.name`; a plugin reads
  `call.element.qualified_name` (the positional name for an unnamed
  element). The integration test's plugin uses the block form:
  `block("greeting") do |call| Asciidoctor::Block.new(call.parent,
  :paragraph, source: …) end`.
- **`copy-assets` copies the whole `lib/`** — the top-level
  `lib/sysml_publisher.rb` (the full loader) was missing from the
  extension's `ruby/lib`, which a plugin that requires it would hit.
- **The integration tests run `dist/extension.js`** — the esbuild
  bundle, and `test:integration` did not rebuild it. A change to
  `src/` alone ran stale code, which cost an afternoon of "the
  extension behaves differently from the repro". `test:integration`
  now runs `npm run build` before `vscode-test`.

## Dynamic preview: index first, pages on demand — A then B2 (in progress, December 2026)

Status: **M0–M4 done** (December 2026). M0's five commits: the golden
pins, the Index, the migration, the PageResult contract; M1's: the
render context, the index payload, the dynamic mode's Ruby side and
its extension side; M2's: the seams, the browser engine, the parity —
and the wiring proven twice over: headlessly (the probes) and in the
real webview. M3's: the mermaid asset shipping with the index
(`da85034`), the client records safely named (`4953470`), `auto` as a
setting value with the one-restart rule (`3580821`), **the parity
corpus gate green — 31 fixtures, 166 pages, no mismatches, the
browser worker's render the server's field by field (`6c08054`) — and
the default flipped to `auto`** (`9c497f5`). **The integration suite
is 7 tests green in 63 s with the default in place (every test's
panel booting its worker); the Ruby suite 280 runs; the unit suite
61.** M4's requirements and docs landed with it (`aeb859c`: the DP
rules, the EX amendments, DS-6/DS-7, both READMEs, AGENTS.md). The
decision this
section records: the preview becomes dynamic — a preview start builds
only the index (the tree, the titles, the icons, the manifest) and
serves a shell whose body is empty; page bodies are produced on
demand as one serializable `PageResult`, first by the extension host's
WASM engine (A), then by the same Ruby renderer running in the
browser under WASM Ruby (B2), which dials the sysml-grpc service
itself over Connect — through a same-origin proxy, so no REST layer
is added and no CORS is asked of the service. The static publish (the
CLI, docs/example) is untouched, and the server-side rendering stays
as the fallback.

The one seam that makes the two one plan: the shell never knows where
a `PageResult` came from. Render splits into an IndexBuilder (the
tree, the titles without converting the bodies, the icons, the rep
locations) and a PageRenderer (one page: the model client, the pages
map, the views, the macro registry and the warning sink in; the
`PageResult` out — the element, its qualified name, the title's html
and text, the own and the inherited bodies, the warnings with their
fields apart, the assets the page needs), and there are **two JSON
contracts**: the `PageResult` (one page's rendering) and the index
payload (the tree as the sidebar reads it, the titles, the hrefs, the
locations, and every page's representations — the bodies included).
The renderer holds no host I/O: no stdout, no disk, no Node or WASI
assumption. MC-3 (a representation converts on every page that shows
it) and MC-7 (one warning per page and macro) live inside the
PageRenderer, wherever it runs.

Milestones, each ending with the suite green:

- **M0 — the split, no behaviour change (done, see the lessons and
  the measurement below).** `Render.tree` and `Site.render` are the
  composition of the Index and the PageRenderer; the static site's
  output stayed byte-identical (the golden pins, and a regenerating
  docs/example run whose only diff was the manifest's timestamp).
  Titles are extracted without converting bodies — by the
  full-parse-with-no-convert read the lessons below record, not the
  header-only parse this plan first bet on — and the `PageResult`
  JSON is pinned as B2's contract.
- **M1 — the dynamic preview in the extension (A), three strides.**
  *The context* (still no behaviour change): `Render.tree`'s middle —
  the registry with the macros and the plugins on it, the index, the
  shared Sources — becomes `Render.context(t, options)`, and
  `Render.page(ctx, node)` answers one page's `PageResult` with that
  page's warnings alone (the warning sink and its dedup are per
  render; the registry and the index are the context's, shared
  across a preview's page renders); `Render.tree` is the context plus
  every page, its output unchanged — the golden pins hold. The
  PageRenderer's tree dependency narrows to the by-id lookup its
  error messages use. *The payload*: the index answers its JSON —
  the tree as the sidebar reads it (title, name, key, href from the
  site root, icon, the empty-page class) with every page's manifest
  fields (element, qualified name, file/line — PT-7) and its
  representations (the own and the inherited bodies, with their ids
  and owners) — one snapshot, pinned by a contract test as the
  PageResult is. The bodies ride the payload by decision: the
  browser renderer (B2) then needs no Tree.build, no inheritance
  walk, no structure query — the payload beside the model client is
  the whole input — and the extension engine's own `render_page`
  reads its in-memory tree either way. A page is asked for by
  qualified name, the manifest's and CLI-13's key. *The dynamic
  mode*: the driver gains `build_index(n, auto)` (parse, Tree.build,
  the registry with the plugins, the index, the payload) and
  `render_page(qualified_name)` (CLI-13's rules: an unknown name is
  reported and the attempt failed; a pageless element warns and
  answers nothing) beside `publish`; STATE keeps the client, the open
  model, the tree, the index, the context and a `PageResult` cache
  keyed by model hash and element. `build_index` writes the site
  folder's shell, the assets, `index.json` (the payload), `site.json`
  (the manifest — the extension's sync reads it as today, PT-7) and
  the marker; the pages are never written. The failure rules are
  CLI-11's: a first index failure fails the preview, a later one
  keeps the last good index and its pages while it reports; a plugin
  that raises fails the index build (EX-7). serve.ts serves the shell
  at `/` and at any path that is neither a file nor an API (deep
  links), `/index.json` (no-cache, the read-fresh rule),
  `/page/<qualified name>?v=<hash>` (the `PageResult`, its as_json
  grown additively with the page's warnings and its mermaid need; a
  hash mismatch answers 409 so the shell refetches the index) and
  `/warnings` (the page's warnings posted to the manager).
  `preview.js` fetches the index on load, builds the sidebar over the
  payload, intercepts the site's links, fetches the page, swaps the
  main content, updates the title, the active item and the URL, draws
  the mermaid the page asks for, posts the warnings, and re-fetches
  the index on a browser reload. The manager's start builds the index
  alone (a fast first paint, an empty body); the watcher rebuilds the
  index on a change and the panel reloads — the shell's index refetch
  is the tree-cache update on refresh; Update Current Page drops the
  resolved page's cache and refetches it (no merge write, no SB-12
  names-lock — the index has every title; the static single-page
  machinery stays the CLI's); the diagnostics feed from the index's
  warnings (replaced wholesale) and each page's posted ones (that
  page's replaced) — EX-3's rule with two sources now.
- **M2 — the B2 spike (done, as the lessons below record).** The
  engine is served to the page, same origin, no cache: the wasm
  module, the gems, the tool's lib, the plugins, and the model files'
  contents. Sources gains an injection seam — a files map, path to
  contents — so the browser VM locates macro warnings without a
  filesystem. serve.ts gains the same-origin proxy — `POST
  /api/sysml.SysMLService/<Method>` forwarded to the service's
  Connect endpoint, `/bridge/dot` and `/bridge/drawio` to the
  renderer bridge — which replaces CORS entirely, works for any
  service (a remote `-api` one too) and keeps the service's address
  private; `ConnectWasm::Fetch` already rides the host's fetch, so
  the browser's works unchanged. A Web Worker inside the preview
  iframe boots @ruby/wasm-wasi over the browser WASI shim — the
  engine's files seeded as `/app`, the workspace's as `/workspace` —
  and runs **the same driver the extension host runs**: the shared
  Core (`pipeline_shared.rb`) parses the model through the proxy,
  builds the index and renders pages, booted with `write_site` false
  (the site is the extension's server's). The payload-fed driver the
  plan first sketched — the page's representations as a lightweight
  node, the tree as a Pages adapter — was the design the shared Core
  replaced: one engine code, parity by construction, the warm-up
  render stored for the harness. A parity harness compares the
  worker's answer against the server's `PageResult`; the learnings
  gate M3.
- **M3 — B2 productized, five strides (all done).**
  The driver exists (M2's `page_renderer.rb`, the shared Core booted
  with `write_site` false); what M3 added is the default, the
  hardening and the gate:
  1. **The mermaid asset in the payload's own terms (done,
     `da85034`).** `dynamic_site` writes `mermaid.min.js` when any
     page's representations carry a figure — closing the one known
     functional divergence: in browser mode the worker never wrote
     the asset (`write_mermaid` is the site-writing boot's), so a
     figure page rendered there drew nothing. The payload's bodies
     are the raw representations, so the markers are the raw text's:
     the fig macro, and the view macro's mermaid renderer. The
     converted `<pre class="mermaid">` the static layout knows is a
     conversion's output; no conversion happens at index time.
     Pinned by a unit test.
  2. **The client records, safely named (done, `4953470`).** The
     worker's POSTs the manager already stores become DEBUG records
     with message names that never trigger the panel reload —
     `client engine booted` (with its duration), `client page
     rendered` (with its duration and element) — so EX-8 carries the
     client side without the boot loop the store's route was cut off
     to avoid. The function is pure (`log.ts`'s `clientRecord`) and
     unit-tested.
  3. **`auto`, not yet the default (done, `3580821`).** The setting
     becomes `server | browser | auto`: `auto` boots the worker
     eagerly and renders there first, falling back to the endpoint
     per navigation; a failed worker (`onerror` or a failed boot) is
     dropped for the shell's life — one restart attempt, no repeated
     boots burning 4 s per click. The first navigation's grace is
     decided against: the endpoint answers the first click, the
     eager boot usually having finished before it; a grace await is
     added only if the UX says so.
  4. **The parity gate, over the corpus (done, `6c08054` — green).**
     A headless harness (`scripts/parity.mjs`, the wiring probe's
     shape) renders every documented page of every parsing
     `testdata/` fixture twice — worker (one Chromium boot, all
     pages) and server (the Ruby driver, one process per fixture,
     the workspace as its cwd and the model relative — the
     document-names invariant's shape) — and compares `doc.page`
     field by field; the tolerated nondeterminism is none within a
     page. Both engines' program renders fail identically
     (NoPrograms: the manifest carries `renderBridge`, empty in a
     harness, `/bridge` in the product). The gate's answer: 31
     fixtures, 166 pages, 0 mismatches; syntaxerror fails its build
     by design and undocumented has no pages, both skipped naming
     why.
  5. **The default flips to `auto` (done, `9c497f5`).** The corpus
     green, the integration suite green with the default in place —
     every test's panel booting its worker — and the webview test
     the `auto` test: boot, warm-up render, the render matched
     against the endpoint's answer.
  Two rules the strides keep: **the document-names invariant** — the
  model hash covers the parse's file paths, so every engine parses
  the same workspace-relative names from the same `modelDir`, or the
  versioning 409s silently (M2 measured three hashes for one model
  under three paths; M3 pins it with a test); and **the staleness
  path stays the reload's** — the watcher rebuilds the index, the
  panel reloads, the worker re-boots. A `rebuild` message over the
  panel's existing postMessage voice would turn a 4 s reload into a
  ~0.5 s rebuild, but it is added only if edits feel sluggish with
  the reload — measure, then decide.
- **M4 — requirements and docs.** requirements.org gains the DP-*
  requirements (the index-only start, the lazy pages, the two
  contracts — the `PageResult` and the index payload —, the
  versioning by model hash and the document-names rule it rests on,
  the cache and refresh rules, the client renderer with `auto` and
  its fallback, the same-origin proxy, the warnings channel, the
  panel's and the page's voices) and amends the EX rules the dynamic
  mode moves: EX-2 (the
  panel refresh is the shell's index refetch), EX-3 (the two warning
  sources — the index's, replaced wholesale, and the page's posted
  ones, that page's replaced), EX-6 (the watcher rebuilds the index;
  the pages are lazy), EX-8 (no batch conversion to count — the
  progress bar carries the index build and shows a page's conversion
  transiently), EX-11 (the update command is a cache-drop refetch;
  the static merge-write machinery and SB-12's names-lock stay the
  CLI's own). The decisions are recorded (DS-6 the split and the two
  contracts, DS-7 the browser renderer, the proxy and the fallback).
  AGENTS.md §3/§5.6, the extension's README and the root README's
  preview section follow; the spike harness is removed, and
  docs/example is regenerated only if the static templates changed
  (they should not).

Ordering: M0 → M1 → M2 → M3 → M4; M2's asset serving and its proxy
can start beside a late M1.

The refactoring discipline this plan runs by (reviewed December 2026 —
Fowler's small behaviour-preserving steps, the parallel change
(expand–migrate–contract) and strangler patterns, and this repo's own
rules: §6's invariants, §8's testing conventions, the lessons pinned
above):

- **Refactor and rework are different commits.** M0 is a pure
  refactoring: behaviour preserved, the pins prove it, no requirement
  moves. M1 on are migrations that change behaviour, and each carries
  its requirements.org update in the same commit — never a structural
  move and a behaviour change mixed, and a bug found on the way is
  fixed in its own commit, not folded into the move.
- **The safety net comes first.** Before code moves: the static
  site's output pinned byte-identical (a golden test over a fixture,
  and `git diff docs/example` empty after a regenerating run); the
  new contracts pinned as tests the moment they are invented (the
  PageResult JSON, the index payload); the known test gaps inside the
  blast radius closed first — §8's between-pages cancellation check
  and inheritance-cycle safety sit exactly where M0 cuts. After a
  pinning test is written, the rule is broken once in the code to see
  the test fail (§8's convention).
- **Small strides, each one green.** One refactoring per commit, the
  suite passing, the tree runnable end to end; no long-lived
  branches — small stacked changes merged often, the way the repo's
  per-requirement history already reads. When a stride goes red it is
  reverted and a smaller one taken — the leaves of the split first
  (the Title handling, the PageResult struct, the PageRenderer, the
  IndexBuilder, then the re-composition), never one big cut patched
  forward under pressure.
- **Branch by abstraction, change in parallel.** The seam lands under
  the old signature first: `Render.tree` keeps its interface while it
  becomes the composition, the callers move to the new entries, and
  the old path is deleted last, when nothing dials it. The server
  renderer stays as the fallback the whole way, and the fallback is
  exercised by a test at every milestone — an untested fallback is a
  liability, not a safety net.
- **The invariants are the fence.** §6's list is the review checklist
  of every milestone (per-page conversion MC-3, the one-warning rule
  MC-7, the marked-folder rule, a failing macro never stopping a
  run); every new model→HTML and model→JSON boundary states and tests
  its escaping rule — the tree data's `<` → \u003c rule reused for
  anything embedded in a script element, the warnings' text included.
  The contracts are additive within a milestone; the shell and the
  engine ship together, so parity tests, not version negotiation,
  keep the pair honest.
- **Parity is a gate, not an aspiration.** A fixture page rendered by
  the server and by the browser must answer the same PageResult (the
  defined nondeterminism aside — durations, timestamps) over the
  whole testdata corpus before M3 flips the default to auto.
- **Host I/O stays at the edges.** The render path gains no host
  calls — the transport seam and the bridge are the existing edges,
  the same-origin proxy is an edge of serve.ts; what differs per host
  lives in the drivers (pipeline.rb, page_renderer.rb), and an
  interop lesson found under one host is pinned in this file as it is
  found. A behaviour that differs between hosts is fixed in the
  shared code, not patched around in one host.
- **Measure, then decide.** The title extraction's cost, the browser
  boot, the per-page render times: the numbers are recorded in this
  section at the milestone that measured them, nothing is optimized
  on feel, and the CLI-6 records stay the field observation.
- **The docs move with the code, and the new modules are shaped for
  the seam.** requirements.org, AGENTS.md and the READMEs change in
  the commit that changes the behaviour; the integration tests run a
  freshly built dist/extension.js (the lesson above); each milestone
  updates this section's status line and appends its lessons;
  `git diff docs/example` stays empty unless the change meant it. The
  IndexBuilder and the PageRenderer are explicit-input,
  explicit-output modules — a function that is hard to test is
  reshaped before it is reused (the house golden rule).

**M0 is done.** The index (`Render::Index`) builds a tree's titles, the
title-giving representations and the locations without converting any
body — 142.7 ms for the UAV model's 75 pages, 3% of the 4686.5 ms full
render — and `Render.tree` composes it with the per-page
`PageRenderer`, whose answer is the `PageResult` contract the
milestones share (`as_json` pinned field by field). The static site's
output is unchanged: the golden copies held through every step, and
the regenerated docs/example differs only in the manifest's
timestamp. Lessons pinned:

- **The title read is a header-only parse — the plan first bet
  against it, wrongly.** The doctitle's substitutions are lazy: they
  run when the title is read, under whatever registry the load
  carried, so a header-only parse reads the same title a full one
  does — the title's inline macros included. The first red run of
  this work was misread as the header-only parse's fault (commit
  0ce47fa's message repeats that misreading; the parse never
  changed), and a probe after the green run corrected it: full parse
  and header-only answer the same doctitle. The header-only parse
  still wins: the body is never parsed (its blocks are none — and
  block macros are convert-time besides), so the body's macros never
  run at index time.
- **`Macros.register` returns the Macros::Registry wrapper, not the
  Asciidoctor registry** — the real red run. The wrapper is not an
  extension registry; handing it to Asciidoctor registers nothing,
  and the formatting substitutions keep working while the macros stay
  literal (the titles fixture's `= Element: sysml-name:[]` went out
  raw) — a failure only the fixtures' exact titles and the golden
  copies caught. The index takes `reg`, the Asciidoctor registry,
  like the page renderer does.
- **The golden test was the safety net the discipline promised.** The
  first red run of the migration was found by it (the raw titles
  above), not by hand; the byte-for-byte site pins are why this split
  could move fast.

**M1 is done.** The render context (`Render.context` +
`Render.page`), the index payload (`Site.index_payload`, the tree,
the manifest fields and the representations in one document), and the
dynamic mode end to end: the driver's `build_index` and `render_page`
under WASM, the shell whose sidebar is the payload's tree and whose
pages are never written, the controller (preview.js) fetching each
page from the endpoint, and the extension's routes beside the static
files. A preview start builds the index in ~1.4 s for the test
workspace (3 pages) and serves immediately; the bodies answer on
demand. The integration suite over the real VS Code is green (6
tests, 61 s), the unit suites green (the Ruby 276 runs, the
extension's 51). Lessons pinned:

- **The engine serves one call at a time.** A page asked while an
  index build is in flight is answered 404 by the server (the
  late-bound bridge refuses to queue a second evalAsync), and the
  asking shell shows its not-found face and retries on the next
  navigation — the integration test's first pageDoc hit exactly that,
  fetching the instant the manifest appeared (the manifest is written
  before the build's records land). A pageDoc that polls, re-reading
  the served hash each attempt, is the suite's answer.
- **The record vocabulary grew by three, and the ledger's two
  sources fell out of it.** `index built`/`index rebuilt` are full
  verdicts whose pages' macro warnings clear; `page rendered` and the
  shell's posted batch are that page's verdicts; the model's warnings
  are the index build's own, for a page render parses nothing. The
  first draft of the page verdict copied the model buffer — which a
  page render leaves empty, wiping the shown model warnings — the
  ledger's unit test caught it.
- **WASI answers ENOSYS for what it does not implement.** The atomic
  site write stages in a sibling folder the swap renames into place —
  under WASI the staging folder cannot even be created, and the swap's
  rescue list had no ENOSYS, so the preview died instead of falling
  back to the in-place write. ENOSYS joined both rescues; the
  in-place write is the December-proven path under WASM.
- **A driver test with an empty `base_url` misses the canonical-link
  branch.** The bare `escape` bug survived the driver test because
  the ternary short-circuited before the branch; the site test with a
  base URL set is its pin now (`test_the_shell_carries_the_canonical_link_when_a_base_url_is_set`).
- **Test the decoded body, never the JSON text.** The first mermaid
  wait grepped `JSON.stringify(view.page)` for `<pre class="mermaid">`
  — the JSON escapes the quotes, so the pre was there and the grep
  could not see it. The bodies, joined and searched, are the thing.

**M2 is done — the spike passed.** The boot probe
(`editors/vscode/scripts/boot-probe.mjs`) answers the plan's questions
headlessly, no VS Code window: the worker boots the engine in real
Chromium — the manifest, the engine's files (173), the wasm module
compiled (0.8 s), the VM instantiated (2.1 s), the drivers loaded
(2.9 s), the index built through the same-origin proxy (4.3 s total) —
and the worker's render of `P::Wheel` is the extension host's render,
byte for byte (`client-render-stored.json` against the Ruby driver's
own). The worker's boot phases are POSTed to the parity store as they
happen, so a boot that hangs or fails is answered by its last phase —
the window the spike's debugging needed and M3's keep. Lessons pinned:

- **The mounts' order is load-bearing: the longest prefix wins.** The
  workspace's mount lives inside /engine/'s; matched outer-first, the
  model files 404'd and the boot failed at its first fetch. `startServer`
  sorts the mounts by prefix length, descending.
- **The proxy strips its mount's prefix.** Forwarding `/api/**`'s full
  path sent the service `/api/sysml.SysMLService/…`, which it answers
  404 — the service and the bridge serve their endpoints at their
  roots; the prefix is the preview's, not theirs.
- **The engine seed is everything under ruby/ but the wasm module and
  the built worker script** — the lib reads its data at require time
  (the icon fonts' ligature tables) and its templates too (the site's
  ERB, at Site's load); an .rb-only seed fails the require chain at
  `Icon`'s load, an .rb-and-.txt one at `Site`'s.
- **The worker runs the index build itself** — the boot's job, the
  same `build_index(1)` the manager runs server-side; a boot that only
  loads the drivers answers every render "no index is serving". And
  `pipeline_shared.rb` is evaluated once: a direct eval beside the
  driver's own require re-initializes `STATE` (the "already
  initialized constant" warning the records caught).
- **WASI's browser shim wraps the seed itself**: `PreopenDirectory`
  takes the entries Map and builds its own Directory — a seed that
  pre-builds a Directory and descends its `.contents` is the walk that
  works.
- **The boot's timings, recorded** (the plan's measure-then-decide):
  files-fetched ~0.7 s (173 files), wasm-compiled ~0.8 s,
  vm-instantiated ~2.1 s, drivers-loaded ~2.9 s, index-built ~4.3 s —
  through the proxy, the model parsed (143 ms), the tree built and the
  index read. A page render is 5–9 ms after the boot. The webview's
  worker is a second VM beside the extension host's: the memory and
  the CPU are the boot's cost, M3's `clientRenderer: auto` weighs them
  against the instant first page.
- **The data island sat inside the tree box, and the widget's cleanup
  took it.** sidebar.js replaces `.sidebar-tree`'s markup with the
  widget (SB-6), and the controller read the shell's tree data from
  the element inside that box — gone with it, and the controller's
  guard returned silently, so the worker never booted and nothing
  said why. The island is data, not markup: it sits beside the box
  now, and the guard warns (to the console and the store). The
  wiring probe (`scripts/wiring-probe.mjs`) walked to it — the real
  shell, headless Chromium, every actor reporting through the store
  with its own key — and the same probe caught the fix's own bug:
  an ERB comment written to end in `#>` instead of `%>` swallows
  everything to the next `%>` — the box, the element and the
  expression whole.
- **The model hash covers the documents' names.** The same bytes
  parse to different hashes under different paths — relative,
  absolute, /workspace: three values, measured. The engines agree
  because both parse workspace-relative names from the same
  `modelDir`; a probe that built the server side from an absolute
  path answered every render stale. The invariant is M3's to pin.
- **The store keeps the last record per key, and "booted" must be
  one of them.** The worker's final `booted` rode only the page's
  message channel; the store's last phase stayed `index-built`, and
  the harness timed out on a boot that had fully succeeded. The
  completion is a stored phase now, like the others.
- **Every layer has a voice, permanently.** The panel's: postMessage
  (the one channel a webview's CSP cannot take) — its boot, the
  iframe's load, its errors — one DEBUG record each in the manager's
  stream. The page's: a window-error hook in the shell and the
  controller's own failures, POSTing to the store's
  `/client-render/_page-error`. The harness's: a wait that times out
  carries the voices with it, naming what it saw. And the render
  document's own records are a flush race from empty — the stdout
  lines arrive as the VM writes, the doc is composed when the eval
  answers — so they ride when they arrive, and the boot phases carry
  the reliable ones.

**M3 is done.** The client renderer is the default, and the gate that
let it be is the corpus harness (`scripts/parity.mjs`,
`npm run test:parity`): 31 fixtures, 166 pages, the browser worker's
render the server's field by field. The harness's own lessons:

- **A service writes ~27 KB of log per parse, and a stderr pipe
  nobody drains blocks it at 64 KB.** The first corpus run hung every
  build after the second — the shared service, stopped mid-write on
  its own log. The harness ignores the service's stderr and drains
  its stdout past the address; the extension's own service.ts has
  drained its service's log all along.
- **The worker served stale.** A source change (renderBridge) with no
  rebuild booted the old bundle, whose hardcoded `/bridge` answered
  404s the new code never would — the mismatch was the failing
  macro's message, and the mismatch dump's diff pointed at the exact
  sentence. Build before a parity run, like any golden.
- **The document-names invariant held for real**: the harness's
  server side builds with the workspace as its cwd and the model
  relative — the product's shape — and not one page answered stale.

Open decisions, and where this refinement leaves them:

1. Unvisited pages' macro warnings — **decided: accepted.** The index
   build's warnings (parse, tree, titles, icons) replace wholesale
   and are always fresh; a page's body warnings appear with its first
   rendering and replace that page's — EX-3's rule with two sources.
   No background full render: the cost it reintroduces is the one the
   dynamic preview exists to avoid, and the CLI's full publish
   remains the eager report.
2. Warning locations without the model files — **decided for M2:**
   Sources takes an injected files map, and the model files are
   served read-only to the browser VM — their lines are the location
   machinery's input, the same text the payload's locations come
   from.
3. What the dynamic preview writes — **decided:** the shell, the
   assets, `index.json`, `site.json` and the marker; the pages are
   never written. The full static publish stays the CLI's; an
   extension command that publishes the whole site statically is a
   later optional phase, not this plan's.
4. The model hash's lifetime — **half answered by M2's
   measurement:** the hash is stable across parses and service
   instances for identical document names (the names are part of what
   it covers), so the versioning holds as long as the
   document-names invariant does. What remains open is eviction — a
   service that drops an old parsed model answers a page request with
   a miss; the 409 path refetches the index. Verify the eviction
   behaviour against the real service before the page cache relies
   on it.
5. Scope — **unchanged:** the extension first; a dynamic `-serve` in
   the CLI is a later, optional phase.
6. M3's two judgment calls, both measure-then-decide: the first
   navigation's grace — **decided against for now:** the endpoint
   answers the first click, the eager boot usually having finished
   before it; a grace await is added only if the UX says so. And the
   `rebuild` message: the reload path is correct and costs a ~4 s
   worker boot per model edit in client mode; the message would make
   it ~0.5 s, and is added only if edits feel sluggish with the
   reload.

The risks the plan carries: the browser WASM cost (the ~11 MB
gzipped payload and the boot per tab — the worker reuse mitigates, M2
measures before M3 commits to the default), and the plugins that need
native code, which fail in the browser VM exactly as they fail in the
extension host's today (EX-7's rule).
