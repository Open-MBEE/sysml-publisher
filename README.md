# sysml-publisher

## Concept

`sysml-publish` turns a SysML v2 textual model into a static HTML website. You
write the documentation inside the model, as AsciiDoc textual representations
(`rep language "asciidoc"`), and the tool gives every documented element a page.

Representations can be owned or inherited, thus you can template your documentation
for general objects. Subclassed or typed objects will follow the same
template via sysml's semantics. Small `sysml-*` macros pull live data from the model into
the text: names, `doc` comments, member lists, metadata tables, evaluated
attribute values with their units, and the relationships of a requirement.

The pages are arranged as the model's containment tree, with that tree as a navigation
sidebar on every page.

The tool does not parse the model itself and does not hold one in memory: it
sends the files' text to a [sysml-grpc](https://github.com/Open-MBEE/OpenSysML)
service, which parses the model, holds it, and answers the tool's reads over
the SysML v2 API surface it serves. Thus this tool could be compatible with any sysmlv2 service.

The AsciiDoc is rendered by the original
[Ruby Asciidoctor](https://asciidoctor.org), which the tool embeds as a gem.
The output is plain HTML and CSS that opens straight from disk.

## Quick start

### VS Code plugin

The release assets carry `sysml-publisher-<version>.vsix`, built by CI from
[editors/vscode/](editors/vscode/). Install it from the Extensions view
(⌘⇧X → "…" → *Install from VSIX*) or:

```sh
code --install-extension sysml-publisher-0.8.2.vsix
```

In a workspace with a model, its commands are in the Command Palette
(`Ctrl+Shift+P`, `⌘⇧P` on macOS) under the `Sysml-Publisher:` prefix:
*Preview Site*, *Stop Preview*, *Restart Preview*, *Reveal Current Page*
and *Update Current Page* — the preview panel, its restart, and keeping
the panel and the caret in step with the page you are editing. The
preview is dynamic: a start builds only the index and serves a shell
whose body is empty, the pages render on demand — in the panel's own
worker by default, falling back to the page endpoint — and the sidebar
follows the model on save (see [editors/vscode/](editors/vscode/)).

### Building the site with a Docker image

The [Dockerfile](Dockerfile) builds an image that carries both binaries the
run needs: the tool's Ruby launcher with its gems, and a sysml-grpc on
`PATH`, so the entrypoint's default `--api local` starts a service of its
own for the run and stops it after. Graphviz's `dot` is on `PATH` for
`sysml-view` diagrams.

```sh
docker build -t sysml-publisher .
docker run --rm -v "$PWD/model:/model:ro" -v "$PWD/site:/site" sysml-publisher
```

The run mounts the model at `/model` (read-only) and writes the site to
`/site`; extra flags can be appended and override the defaults — with
`--serve`, the same image previews a mounted model in a mounted site folder:

```sh
docker run --rm -p 8080:8080 -v "$PWD/model:/model:ro" -v "$PWD/site:/site" \
  sysml-publisher --api local --model /model --out /site --serve 8080
```

## Model examples and output

### Simple case

```sysml
package Demo {
    private import SI::*;
    private import Views::*;

    part Pump {
        attribute flowRate default 50 [L/min];
        doc /* Moves coolant through the loop. */
        part impeller;
        part casing;
        view pumpTree {
            expose Pump::*;
            filter @SysML::PartUsage and not @SysML::ViewUsage;
            render Views::asTreeDiagram;
        }
        rep language "asciidoc"
            /*
            = sysml-name:[]

            sysml-doc::[]

            Flow rate:: sysml-value:flowRate[]

            .Containment tree

            sysml-view::pumpTree[]

            == Parts

            sysml-member-list::[filter="@SysML::PartUsage"]

            == Members

            sysml-member-list::[]
            */
    }
}
```

![The example in the VS Code extension: the model, the SysML Publisher
panel with the tree sidebar, and the page of `Pump`](docs/simple-example.png)

The body between `/*` and `*/` is ordinary
[AsciiDoc](https://docs.asciidoctor.org/asciidoc/latest/) — headings, lists,
tables, admonitions, source blocks — with `sysml-*` macros in it that are
replaced by data from the model. Run the tool over it:

```sh
bin/sysml-publish --api local --model demo --out site
```

and you get one page per documented element plus the empty package
ancestors, arranged as the model's containment tree, the whole tree as a
sidebar on every page:

- `site/Demo/index.html` — the package's page: only its name, so the tree
  has no gaps.
- `site/Demo/Pump/index.html`, titled "Pump": the doc comment, "Flow rate:
  50 L/min" (the value with its unit, evaluated by the service), the parts
  — the member list with `filter="@SysML::PartUsage"`, which admits the
  members the filter expression judges a part of: `impeller`, `casing` —
  and the unfiltered member list: those two parts and the `flowRate`
  attribute. The containment tree is a `sysml-view` of the view
  `pumpTree`, which `expose Pump` fills with the pump's containment and
  `render Views::asTreeDiagram` draws as a tree — an SVG picture embedded
  in the page.
- `site/Demo/myPump/index.html` — the same page about `myPump`: a part
  inherits the representations of its type, so the skeleton describes the
  part that carries it, with its own values and members.

A `doc` comment is not a page on its own: it is the element's description,
which a representation includes with `sysml-doc::[]` (doc comments are
AsciiDoc too). Representations in other languages
(`rep language "markdown"`, ...) are skipped with a warning.

### Templating

The `#adoc` documentation library turns the inheritance into page templates.
Annotating a part, action, requirement or interface with `#adoc` gives it
the library's page skeleton for its kind — the element's name and doc, a
table of its attributes and values, its members, its interfaces — so an
element documents itself without writing any representation, and
subsetting passes the skeleton on:

```sysml
#adoc part powerPack;              // the annotation alone gives it the skeleton
#adoc part battery :> powerPack;   // and subsetting passes it on
```

The example in this repository is a fixed-wing UAV model in five files plus
`libraries/Adoc.sysml`, the `#adoc` library ([`model/`](model/)). Every part,
interface and requirement in it is annotated `#adoc`; only the system and
the air vehicle add a bespoke representation of their own on top of the
inherited skeleton:

```sysml
package UavDefinitions {
    private import ScalarValues::*;
    private import SI::*;
    private import Adoc::*;

    abstract #adoc part <up> UavPart : Adoc::AdocPart {
        attribute mass : ISQ::MassValue default 0.1 [kg];
        attribute power : ISQ::PowerValue default 0 [W];
    }

    abstract #adoc part Battery :> UavPart {
        doc /*
        The flight battery stores the energy for the electric motor and the
        avionics.
        */
        attribute :>> mass = 8 [kg];
        attribute capacity : ISQ::ElectricChargeValue default 22 [A*h];
        attribute voltage : ISQ::ElectricPotentialValue default 50.4 [V];
        port powerOut : UavLinks::PowerPort;
    }
}
```

`UavPart` names `AdocPart` explicitly because this OpenSysML build does not
export the annotation's implied specialization for a definition or a typed
usage; the `#adoc` keyword still marks every part. The system wires the
parts with `#adoc interface … connect …`, states requirements with
`#adoc requirement` — and the requirement macros fill in what satisfies
them, what they assume and what they derive from.

[`docs/example/`](docs/example/) holds the site generated from the full
model, committed so you can look before building anything — the
[landing page](docs/example/index.html),
[UavPart](docs/example/UavDefinitions/UavPart/index.html) (the abstract
part whose skeleton every part inherits),
[uav](docs/example/System/uavSystem/uav/index.html) (its own representation
first, then the inherited skeleton, with its 12 internal interfaces and
avionics diagram), the
[battery](docs/example/System/uavSystem/uav/battery/index.html) (the
skeleton with the battery's technical data) and the
[commandLink](docs/example/System/uavSystem/commandLink/index.html)
interface figure among them. Open them from a clone in a browser
(`xdg-open docs/example/index.html`): a repository browser such as GitHub
shows HTML files as source, not as pages. After changing the model or the
tool, regenerate them with:

```sh
bin/sysml-publish --api local --model model --out docs/example   # in a clone
```

## Available macros

### Bundled with this project

Macros are written in the representation's AsciiDoc and are replaced by data
from the model. They always describe the **page's element**: on a page that
shows an inherited representation, they speak about that page's element, not
the element that owns the representation.

| Macro | Kind | Replaced by |
|---|---|---|
| `sysml-name:[<element>]` | inline | the element's name |
| `sysml-name:@<metadata>::<attribute>[]` | inline | the name of metadata on the element, or of its attribute |
| `sysml-qualified-name:[<element>]` | inline | its qualified name, `System::uavSystem::uav::wing` |
| `sysml-short-name:[<element>]` | inline | its short name, the `<W>` in `part def <W> Wheel` |
| `sysml-rep:[<element>][<language>]` | inline | the body of the element's representation in another language, read as inline AsciiDoc |
| `sysml-rep::[<element>][<language>]` | block | the body of the element's representation in that language, read as AsciiDoc: its markup renders and the macros in it run and describe the page's element |
| `sysml-value:<attribute>[]` | inline | the attribute's value with its unit, `8 kg`; also another element's attribute (`System::uavSystem::uav::battery`) by a qualified or relative name, a feature chain (`battery.voltage`), or a metadata attribute (`@m::owner`) |
| `sysml-doc::[<element>][]` | block | the element's `doc` comments |
| `sysml-member-list::[]` | block | a list of the element's members with their types (the page's element without a target) |
| `sysml-member-list::<element>[filter=<expression>]` | block | the element's members the element-filter expression admits, as `expose` judges one: `@SysML::PartUsage` for the part usages (`@T` is conformance), `@tag` for the members carrying that metadata (`filter` is also the second positional attribute) |
| `sysml-derived-from::[<requirement>][]` | block | the requirements a requirement derives from |
| `sysml-derives::[<requirement>][]` | block | the requirements derived from it |
| `sysml-satisfied-by::[<requirement>][]` | block | what satisfies it: each `satisfy`'s `by` feature, else the part the satisfy belongs to |
| `sysml-satisfies::[<element>][]` | block | the reverse: the requirements the element satisfies, each with its documentation (`doc=false` hides it) |
| `sysml-assumptions::[<requirement>][]` | block | its `assume constraint` members, as `name: doc` |
| `sysml-catalog::[]` | block | on a view's page, a table of the elements the view exposes that carry the view's filter metadata: a Name column and one per metadata attribute |
| `sysml-iface-ends::[<interface>][depth=<n>\|all][name=short\|long]` | block | the ends of an interface or connection, source first: `engine.air`; `depth` shows the last n segments of the port's qualified path, `name=long` names each segment by its name |
| `sysml-ifaces::[<element>][name=short\|long]` | block | the interfaces and connections the element's ports are on: `i1 -> y`, or `i3 -> y, z` for the other parts |
| `sysml-metadata-table::<metadata def>[]` | block | a table of that metadata's attributes on the element, its own usages first, then the ones it inherits — one table per usage |
| `sysml-value-table::[<element>][filter=<expression>]` | block | a table of the element's attributes and their values, its own first then those it inherits (the page's element without a target) |
| `sysml-view::[<view>][renderer=dot\|mermaid\|plantuml\|d2\|drawio]` | block | the view as OpenSysML renders it, in the renderer named: `dot` (the default) as an SVG picture laid out by Graphviz, `mermaid` drawn in the browser, `plantuml` and `d2` as a listing of their source, `drawio` as an SVG picture drawn by draw.io's export. A table view is shown as a table by `dot` only |
| `sysml-fig::[<element>][]` | block | a Mermaid figure of an interface or a part: an interface's ends' common ancestor as the frame, or a part with its ports — owned and inherited — and the connections they are on |

Inline macros go anywhere in text; block macros go on a line of their own.
Without a target, `sysml-name`, `sysml-qualified-name`, `sysml-short-name`,
`sysml-doc`, `sysml-rep`, `sysml-value-table` and the four requirement
macros describe the page's element. Where a macro takes an element, name it
as SysML would: by qualified name, by a name relative to the page's
element, or by a name only one element has; short names work in every part
of a name (`UavDefinitions::up` for `UavDefinitions::UavPart`). The eight
list macros also take a `rep` attribute (first positional), which makes
each list item's text the item element's representation in that language.

A macro that cannot do what it was asked leaves a placeholder on the page
and a warning in the log naming file, line, page and macro — the run
carries on.

### Custom project-specific

The `--macros FILE` flag (or `macros.file` in the configuration file, a
string or an array of them) names Ruby files that are evaluated once per
run with the macros' registry as their context, so they register macros
with `inline` and `block` and they render on the site's pages like the
built-ins. Any name is allowed — `sysml-*` included — except one the
tool's macros already use; each file must exist, and an error in one
fails the run.

```ruby
macros.inline("my-mass") { |c|
  id = c.target.empty? ? c.element.id : c.name_target
  v = c.evaluate("mass")                        # evaluated with the page's element as the subject
  c.link_to(id, CGI.escapeHTML(SysmlPublisher::Macros::Values.format_value(v).first))
}
```

The macros are plain Ruby with no internal dependencies, so another Ruby
tool can use them too: it loads the model through the same packages the
CLI uses and tells the macros where its pages are, for links. The full
story, with a runnable example, is in
[docs/reference.adoc](docs/reference.adoc) —
*Using the macros in another Ruby program*.

## Installation and building

You need Ruby 3.4 or newer, [Bundler](https://bundler.io) and a running
sysml-grpc service. The gems — Asciidoctor, the gRPC client — are installed
by `bundle install`; the sysml-grpc service itself is a Go program from the
OpenSysML repository.

Run the tool from a clone:

```sh
git clone https://github.com/rolling-robot/sysml-publisher.git
cd sysml-publisher
bundle install            # the gems, into vendor/bundle
bundle exec rake test     # optional: starts a sysml-grpc and runs the fixtures through it
```

`bin/sysml-publish` is a launcher that puts `lib/` on Ruby's load path;
it needs no installation step.

Put a model in `./model` — every `*.sysml` and `*.kerml` file in it, searched
recursively, is read as one model — and run:

```sh
bin/sysml-publish --api local
```

`--api local` brings up the sysml-grpc service of the run itself — found on
your `PATH`, or built from the OpenSysML repository — and stops it after.
Or start a service yourself, from the OpenSysML repository, and name it:

```sh
git clone https://github.com/Open-MBEE/OpenSysML && cd OpenSysML
go run ./cmd/sysml-grpc        # serves localhost:50051 until you stop it

sysml-publish --api localhost:50051    # reads ./model, writes ./site
```

The tool reports progress and warnings as log records on stderr; a first
version writes `site.json` beside the site so tools can sync an editor
with a page.

While you write the model, keep the site live:

```sh
bin/sysml-publish --api local --serve 8080    # then http://localhost:8080/
```

It publishes once, serves the site folder, and republishes whenever a model
file changes. A model that stops parsing keeps the last good site until the
model parses again.

### Renderers' dependencies (optional)

Everything renders without extra programs but the two that need one, and
those degrade exactly as documented: a missing `dot` fails that macro's
rendering, a missing draw.io shows the rendering's source instead of an
image.

- **Graphviz `dot`** — needed by `sysml-view`'s default renderer (the
  diagram and every table view). Debian/Ubuntu:
  `sudo apt install graphviz`; macOS: `brew install graphviz`.
  On Ubuntu the layout plugins are split out of the base package, and
  OpenSysML's view DOT asks for the `neato` layout, so a view that works
  everywhere else can fail here with
  `dot: Error: Layout type: "neato" not recognized` — install the plugin
  beside the base package: `sudo apt install libgvplugin-neato-layout8`.
  Other distributions usually ship the plugins with `graphviz` itself.
- **draw.io's export** — needed only by `renderer=drawio`. Install the
  [draw.io desktop application](https://github.com/jgraph/drawio-desktop/releases)
  (its export command is what runs). On a display-less server the export
  needs a virtual display: wrap it, as in a two-line script
  `#!/bin/sh\nexec xvfb-run -a drawio "$@"`, and name the script with
  `--drawio CMD` (the extension's `drawioPath`).
- **`mermaid`, `plantuml`, `d2`** — nothing to install: mermaid is drawn
  in the browser by the site's own `mermaid.js`, plantuml and d2 are
  shown as their source.

## Detailed documentation

- [docs/macros.adoc](docs/macros.adoc) — the full macro reference: every
  option, rule and example, and the sidebar icons (`@Publisher` metadata).
- [docs/reference.adoc](docs/reference.adoc) — the detailed usage:
  configuration file, command line, live preview, one-page runs, the
  macros' Ruby API, errors and warnings, limitations, and the third-party
  assets the site carries.
- [requirements.org](requirements.org) — the requirements, decisions and
  open questions, with the IDs (`PG-*`, `MC-*`, ...) the code, tests and
  docs refer to.
- [docs/example/](docs/example/) — the generated site of the example model.
- [editors/vscode/README.md](editors/vscode/README.md) — the VS Code
  extension's commands, settings and packaging.
- [AGENTS.md](AGENTS.md) — how the program is built, for anyone changing it.
