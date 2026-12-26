# Copyright 2026 Petr Mukhachev
# SPDX-License-Identifier: Apache-2.0

require "asciidoctor"

module SysmlPublisher
  # Render converts the representations of a page tree with the original
  # Ruby Asciidoctor and titles its pages (PG-3, PG-8..10, MC-3): what
  # every output needs, whatever it writes the pages to. The HTML site
  # (Site) lays the result out as files; another output can take the same
  # result.
  module Render
    # Options are how the tree renders.
    Options = Data.define(:logger, :pages, :views, :macros, :page) do
      # logger receives debug records (page durations) and Asciidoctor's
      # own messages, with the page and model location; nil logs nothing.
      # pages decides the macros' links between pages (MC-18); nil uses
      # the tree's relative links (Tree::Tree#href), as in the HTML site.
      # views renders the views sysml-view shows (MC-21); nil leaves every
      # sysml-view a failure (MC-19). macros names the Ruby files of the
      # user's own macros (CLI-10), each evaluated with the macros'
      # registry as its context after the built-ins are registered (MC-35).
      # page is the one node whose page a single-page run generates
      # (CLI-13): only its representations convert, its title alone is
      # assigned, and no other page exists in the result; nil renders
      # every page.
      def self.defaults
        new(logger: nil, pages: nil, views: nil, macros: [], page: nil)
      end
    end

    # Title is a page title: HTML for the page heading, which may carry
    # inline markup, and text, without markup, for places that take plain
    # text (a browser tab, the sidebar). text is HTML-escaped already.
    Title = Data.define(:html, :text) do
      def suffixed(n)
        Title.new(html: "#{html}-#{n}", text: "#{text}-#{n}")
      end

      # plain_title is the title s, which has no markup.
      def self.plain(s)
        escaped = Macros.escape(s)
        new(html: escaped, text: escaped)
      end
    end

    # PageResult is a page's rendering, the answer one page's rendering
    # gives: the element the page is of (by id and qualified name), its
    # title, its converted representations — own, then the inherited
    # ones (PG-7) —, the warnings the page's render carried, and
    # whether the page shows a figure the browser draws (MC-25). This
    # is the shape the dynamic preview's page endpoint answers and the
    # B2 contract carries (PLAN.md); as_json is that contract's JSON,
    # whose fields grow additively. The static site's Layout reads the
    # same fields, and a whole-tree render's warnings are the Result's
    # (the per-page ones are the render-page answer's).
    PageResult = Data.define(:element, :qualified_name, :title, :own,
                             :inherited, :warnings, :needs_mermaid) do
      def as_json
        {
          "element" => element,
          "qualifiedName" => qualified_name,
          "title" => { "html" => title.html, "text" => title.text },
          "own" => own,
          "inherited" => inherited,
          "warnings" => warnings.map do |w|
            { "page" => w.page, "macro" => w.macro, "message" => w.message,
              "location" => w.location }
          end,
          "needsMermaid" => needs_mermaid
        }
      end
    end

    # Result is a rendered page tree.
    class Result
      attr_reader :tree, :pages, :warnings, :locations

      def initialize(tree)
        @tree = tree
        @pages = {} # node => PageResult; the root (the landing page, PT-5) has none
        @warnings = [] # the macros' warnings, each once per page and macro
        @locations = {} # node => [file, line], where the page's first representation is (PT-7)
      end
    end

    # Index is the index of a tree: every page's title and which
    # representation gave it (the position in own + inherited, the first
    # one with a document title, PG-8), and the model location of each
    # page's first representation (PT-7). The titles are extracted
    # without converting any body: per representation a header-only
    # parse reads the doctitle — the body's blocks are never parsed, so
    # the body's macros never run, but the title's own inline macros do
    # (the titles fixture's = Element: sysml-name:[] resolves to the
    # element of the page the title is read for, the page context MC-3
    # gives a representation), so the header-only load takes the same
    # macro registry and the page's sysml-element attribute the full
    # conversion would take. This is what the dynamic preview builds at
    # its start, and what the renderer reads its titles from.
    class Index
      attr_reader :titles, :title_sources, :locations, :sources

      # build computes the index of the tree t with the macro registry
      # registry, over the sources the caller shares with the page
      # renderer, and, when a context is given (the renderer the pages
      # will convert on), names the representation being read the
      # current one while its title is read — so a failing title macro
      # warns with the location and the page context the conversion
      # would have given it (MC-19, MC-3).
      def self.build(t, registry, sources, context: nil)
        index = new(t, registry, sources, context)
        index.compute
        index
      end

      def initialize(t, registry, sources, context)
        @t = t
        @registry = registry
        @sources = sources
        @context = context
        @titles = {}        # node => Title; absent when no representation has one
        @title_sources = {} # node => the title-giving representation's position
        @locations = {}     # node => [file, line]; absent when the body was not found
      end

      def compute
        @t.pages.each do |n|
          reps = n.own + n.inherited
          title = nil
          title_source = nil
          reps.each_with_index do |rep, i|
            next if title

            @context&.current = rep
            @context&.current_page = n
            candidate = header_title(n, rep)
            next unless candidate

            title = candidate
            title_source = i
          end
          @context&.current = nil
          @context&.current_page = nil
          @titles[n] = title if title
          @title_sources[n] = title_source unless title_source.nil?
          rep = reps.first
          next unless rep

          start = @sources.start_of(rep)
          @locations[n] = [start[:file], start[:line]] unless start[:line].zero?
        end
      end

      # header_title reads the document title rep's body opens with,
      # parsed as the page of n shows it: the title's inline macros run
      # on the page's element (MC-3), the body is never parsed.
      def header_title(n, rep)
        doc = Asciidoctor.load(rep.body, backend: "html5", header_footer: false,
                               safe: :secure, attributes: { Macros::AttrElement => n.id },
                               parse_header_only: true, extension_registry: @registry)
        return unless doc.header?

        html = doc.doctitle
        text = doc.doctitle(sanitize: :plain)
        return if text.to_s.strip.empty?

        Title.new(html:, text:)
      end
    end

    # Context is what one rendering shares: the index (every page's
    # title and the representation that gave it), the Sources the
    # locations and the warning locations read, the per-page renderer,
    # and the warning sink the macros' warnings route to. A whole-tree
    # render builds one and renders every page with it; the dynamic
    # preview builds one and renders pages on demand (PLAN.md). The
    # sink is the render's own — the context's is the index build's —
    # and emit routes to it.
    class Context
      attr_reader :sources, :renderer, :logger
      attr_accessor :sink, :index, :assigned

      def initialize(sources, renderer, logger)
        @sources = sources
        @renderer = renderer
        @logger = logger
      end

      def emit(warning)
        @sink&.call(warning)
      end
    end

    # assigned_titles applies the sibling-group rules to the index's
    # titles, once for the whole tree: a documented page takes the
    # index's title for it, or untitled-N numbered among its siblings
    # (PG-8); an empty ancestor page takes its element's name (PG-6); a
    # title a sibling already has gets a -N suffix (PG-9). The whole
    # tree is built before any page renders, so the sidebar's titles
    # and every page's — the static site's and the dynamic preview's
    # on-demand ones — agree. (A static single-page run is the
    # exception by its own rule, CLI-13: no sibling group stands
    # around it, which is why its sidebar shows the elements' names,
    # SB-12.)
    def self.assigned_titles(t, index)
      titles = {}
      walk_titles(t.root, index, titles)
      titles
    end

    # walk_titles assigns the children of parent, then their children's:
    # the untitled numbering and the taken titles are the sibling
    # group's own, reset at each level.
    def self.walk_titles(parent, index, titles)
      untitled = 0
      taken = {}
      parent.children.each do |c|
        title =
          if !c.documented?
            Title.plain(c.name)
          elsif (t = index.titles[c])
            t
          else
            untitled += 1
            Title.plain("untitled-#{untitled}")
          end
        if taken[title.text]
          i = 2
          i += 1 while taken[title.suffixed(i).text]
          title = title.suffixed(i)
        end
        taken[title.text] = true
        titles[c] = title
        walk_titles(c, index, titles)
      end
    end
    private_class_method :assigned_titles, :walk_titles

    # context is what a rendering shares, built once: the registry the
    # macros and the plugins are on (MC-4, MC-35), the index (PG-8,
    # PT-7 — its title macros run now, so the plugins must be on the
    # registry first), the assigned titles (PG-8, PG-9 over the whole
    # tree), the shared Sources, the renderer. The index build's
    # warnings go to into — the render's aggregate; page (below) swaps
    # the sink per page render. Asciidoctor's own messages during the
    # index build go to the logger as they would during a conversion
    # (CLI-6).
    def self.context(t, options, into)
      logger = options.logger
      pages = options.pages || t
      sources = Sources.new(t.model.files)
      renderer = PageRenderer.new(t.by_id, logger, sources)
      ctx = Context.new(sources, renderer, logger)
      ctx.sink = sink(ctx, into)

      reg = Asciidoctor::Extensions.create
      registry = Macros.register(reg, model: t.model, pages:, warn: ->(w) { ctx.emit(w) })
      # The user's macros file (CLI-10): evaluated with the registry as
      # its context, after the built-ins and before the views (MC-35).
      Array(options.macros).each { |path| Macros.load_file(path, registry) }
      # The host's view renderer renders the views sysml-view shows
      # (MC-21); nil leaves every sysml-view a failure.
      registry.set_views(options.views) if options.views
      renderer.registry = reg
      ctx.index = with_log(renderer, logger) { Index.build(t, reg, sources, context: renderer) }
      ctx.assigned = assigned_titles(t, ctx.index)
      ctx
    end

    # page_result builds a page's PageResult: the node's identity, the
    # title, the bodies and the warnings it carries, and whether any
    # body shows a figure the browser draws (MC-25 — the marker is the
    # pre the sysml-fig macro writes, which no other part of a body is).
    def self.page_result(node, title, own, inherited, warnings)
      bodies = own + inherited
      PageResult.new(element: node.id, qualified_name: node.qualified_name,
                     title:, own:, inherited:, warnings:,
                     needs_mermaid: bodies.any? { |b| b.include?('<pre class="mermaid">') })
    end

    # warnings_of is the page's own warnings, the aggregate's for its
    # page: the dedup keys by the page's qualified name (MC-7), so the
    # filter is exact, and a whole-tree render's PageResult carries the
    # page's own share of the Result's warnings.
    def self.warnings_of(aggregate, node)
      aggregate.select { |w| w.page == node.qualified_name }
    end

    # tree converts the representations of every page of t, on every page
    # that shows them, since macros may render them differently per page
    # (MC-3), then titles the pages. A macro that fails leaves a
    # placeholder on its page and a warning, and rendering goes on
    # (MC-19); only a rendering bug raises.
    def self.tree(t, options)
      res = Result.new(t)
      ctx = context(t, options, res.warnings)
      res.locations.replace(ctx.index.locations)
      with_log(ctx.renderer, options.logger) do
        bodies = {}
        t.pages.each do |n|
          next if options.page && !n.equal?(options.page)

          started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
          bodies[n] = ctx.renderer.body(n, ctx.index.title_sources[n])
          next unless options.logger

          options.logger.debug("page converted", element: n.qualified_name,
                               representations: n.own.length + n.inherited.length,
                               duration: PageRenderer.duration(started))
        end
        if options.page
          # The one page's title, from the index (PG-8): no sibling
          # group stands around it, so nothing to dedup against (PG-9) —
          # the static single-page run's own rule (CLI-13), whose
          # sidebar shows the elements' names for it (SB-12). The
          # dynamic preview's page render is not this run: its tree is
          # whole, and its title is the assigned one (page, below).
          b = bodies[options.page]
          title = ctx.index.titles[options.page] || Title.plain("untitled-1")
          res.pages[options.page] = page_result(options.page, title,
                                                b ? b.own : [], b ? b.inherited : [],
                                                warnings_of(res.warnings, options.page))
        else
          # The assigned titles (PG-8, PG-9 over the whole tree) become
          # the pages', in tree order.
          t.pages.each do |n|
            b = bodies[n]
            res.pages[n] = page_result(n, ctx.assigned[n],
                                       b ? b.own : [], b ? b.inherited : [],
                                       warnings_of(res.warnings, n))
          end
        end
      end
      res
    end

    # page is one page's rendering on the context, the dynamic
    # preview's on-demand answer (PLAN.md): the PageResult with the
    # page's own warnings — deduped per render (MC-7), located at the
    # representation being converted (MC-19). The title is the assigned
    # one, so the page agrees with the sidebar the whole tree's titles
    # built. The context's index, registry and sources serve it; the
    # sink is this render's own, so a page rendered again starts its
    # warnings fresh.
    def self.page(ctx, node)
      warnings = []
      ctx.sink = sink(ctx, warnings)
      with_log(ctx.renderer, ctx.logger) do
        b = ctx.renderer.body(node, ctx.index.title_sources[node])
        page_result(node, ctx.assigned[node], b.own, b.inherited, warnings)
      end
    end

    # sink is the warning sink of a render: one warning per page and
    # macro (MC-7), an unlocated warning placed in the representation
    # being converted (MC-19), every warning into the render's own
    # list.
    def self.sink(ctx, into)
      seen = {}
      lambda do |w|
        key = [w.page, w.macro]
        next if seen[key]

        seen[key] = true
        if ctx.renderer.current && w.location.empty?
          w = w.with(location: ctx.sources.locate(ctx.renderer.current, w.macro))
        end
        into << w
      end
    end

    # with_log routes Asciidoctor's own messages to the rendering's
    # logger while the block runs (CLI-6); the gem keeps one global
    # logger behind LoggerManager, so the caller's is put back after,
    # however the block ends.
    def self.with_log(renderer, logger)
      previous = Asciidoctor::LoggerManager.logger
      Asciidoctor::LoggerManager.logger = AsciidocLog.new(renderer, logger) if logger
      yield
    ensure
      Asciidoctor::LoggerManager.logger = previous
    end
    private_class_method :sink, :with_log

    # PageRenderer converts one page tree's bodies, one page at a time: the
    # titles come from the index, so a body converts knowing only
    # whether an earlier representation gave the page its title (PG-10).
    class PageRenderer
      attr_reader :sources
      attr_accessor :registry, :current, :current_page

      # by_id is the tree's pages by element id, for an error message's
      # owner; sources are the model files' lines the warning locations
      # read (MC-19). Nothing else of the tree or the pages: the
      # renderer serves a whole-tree render and the dynamic preview's
      # on-demand page renders alike (PLAN.md).
      def initialize(by_id, logger, sources)
        @by_id = by_id
        @logger = logger
        @sources = sources
        @current = nil    # the representation being converted
        @current_page = nil # the page it is converted for
        @registry = nil
      end

      # body is a page's converted representations: own, then the
      # inherited ones. title_source is the position of the
      # representation that gave the page its title (the index's,
      # PG-8); the representations after it show their own titles
      # (PG-10), the title-giving one and the titleless ones do not.
      class Body
        attr_reader :own, :inherited

        def initialize
          @own = []
          @inherited = []
        end
      end

      def body(n, title_source = nil)
        b = Body.new
        n.own.each_with_index do |rep, i|
          b.own << convert(n, rep, show?(title_source, i))
        end
        n.inherited.each_with_index do |rep, j|
          b.inherited << convert(n, rep, show?(title_source, n.own.length + j))
        end
        b
      end

      # convert converts rep as shown on the page of n, which macros may
      # refer to. The index already holds the page's title: a
      # representation that is not the title-giving one, but follows
      # one, shows its title in its body (PG-10).
      def convert(n, rep, show_title)
        attrs = { Macros::AttrElement => n.id }
        attrs["showtitle"] = "" if show_title
        @current = rep
        @current_page = n
        # The body as the model has it: a line written directly under the
        # document title is Asciidoctor's header metadata and is swallowed
        # silently — the limitation PG-11 used to work around, dropped
        # (see the README's limitations).
        doc = Asciidoctor.load(rep.body, backend: "html5", header_footer: false,
                               safe: :secure, attributes: attrs, extension_registry: @registry)
        out = doc.convert
        @current = nil
        @current_page = nil
        out
      rescue StandardError => e
        owner = @by_id[rep.owner] || Struct.new(:qualified_name).new(rep.owner)
        raise Error, "converting the representation of #{owner.qualified_name} on the page of #{n.qualified_name}: #{e.message}"
      end

      def self.duration(from)
        d = Process.clock_gettime(Process::CLOCK_MONOTONIC) - from
        "#{(d * 1000).round(2)}ms"
      end

      private

      # show? is whether the representation at position i of the page's
      # own + inherited shows its title: an earlier representation gave
      # the page its title (PG-10).
      def show?(title_source, i)
        !title_source.nil? && i > title_source
      end
    end

    # AsciidocLog routes Asciidoctor's own messages to the run's logger
    # (CLI-6): without it, Asciidoctor writes raw lines to stderr, outside
    # the log's format. The record goes to the logger at the message's
    # severity, as "asciidoc: <message>" with the page's element and,
    # when the message carries a line, the model's file:line — Asciidoctor
    # counts the body's lines, which OpenSysML keeps, so the line maps
    # through Sources#line_of. An inherited representation's message is
    # logged on each page that shows it. They are not Result#warnings.
    #
    # Asciidoctor logs through Ruby's Logger shape — a message hash as the
    # progname argument, the location inside the hash — so this logger has
    # no log device and routes each record in add itself. (A device is no
    # good here anyway: Ruby 3.4's Logger gives @logdev nil for IO::NULL,
    # which drops every message.)
    class AsciidocLog < Logger
      def initialize(renderer, run_logger)
        @renderer = renderer
        @run_logger = run_logger
        super(nil)
      end

      def add(severity, message = nil, progname = nil, &block)
        return true if severity < level

        # Asciidoctor logs many of its messages in block form (every
        # message_with_context call, the reference notices): the message is
        # in the block, and message and progname arrive nil. Take the
        # block's value as the record, so its text and location survive.
        hash = message || progname || (block.call if block)
        text = hash.is_a?(Hash) ? (hash[:text] || hash["text"] || "").to_s : hash.to_s
        kw = {}
        kw[:element] = @renderer.current_page.qualified_name if @renderer.current_page
        if hash.is_a?(Hash) && (sl = (hash[:source_location] || hash["source_location"]))
          line = sl.respond_to?(:lineno) ? sl.lineno : (sl[:line] || sl["line"])
          location = renderer_line(line)
          kw[:location] = location unless location.empty?
        end
        @run_logger.public_send((Logger::SEV_LABEL[severity] || "ANY").downcase,
                                "asciidoc: #{text}", **kw)
        true
      end

      private

      # renderer_line is where line n (1-based) of the representation
      # being converted is in the model, file:line; empty when the
      # representation is not found or n is outside the body.
      def renderer_line(n)
        return "" unless @renderer.current && n

        @renderer.sources.line_of(@renderer.current, n)
      end
    end

    # Sources finds where representations and the macros in them are
    # written in the model files, for warnings (MC-19). The model gives no
    # source positions (AGENTS.md §13, 15), so a representation is found
    # by its text: the first place in the files, in parse order, where
    # its lines appear in sequence. OpenSysML strips a body's
    # indentation, so lines are compared without the whitespace around
    # them.
    class Sources
      # files is the model files' paths, whose lines the locations read
      # from disk lazily — or, when a Hash is given, their contents by
      # path, already read: the browser renderer's (B2, PLAN.md) — the
      # worker fetches the model files from the served workspace, there
      # is no filesystem to read them from. Hash values are split into
      # lines here.
      def initialize(files)
        @files = files
        @lines = {}   # a file's lines, trimmed; nil when unreadable
        @start = {}   # by representation id
        return unless files.is_a?(Hash)

        files.each do |path, content|
          @lines[path] = begin
            content.split("\n", -1).map(&:strip)
          rescue StandardError
            []
          end
        end
      end

      # locate is where the macro written as macro is in rep, file:line:
      # the line of its first use in the body, or the body's first line
      # when the macro is not in it (a macro in a doc that sysml-doc
      # inserted). It is empty when the representation is not found.
      def locate(rep, macro)
        start = start_of(rep)
        return "" if start[:line].zero?

        line = start[:line]
        # The macro as written up to its attributes: its name and target.
        prefix = macro
        if (i = prefix.rindex("["))
          prefix = prefix[0..i]
        end
        body_lines(rep.body).each_with_index do |l, i|
          if l.include?(prefix)
            line += i
            break
          end
        end
        "#{start[:file]}:#{line}"
      end

      # line_of is where line n (1-based) of rep's body, as Asciidoctor
      # counts the body's lines, is in the model, file:line; empty when
      # the representation is not found or n is outside the body.
      def line_of(rep, n)
        start = start_of(rep)
        # Asciidoctor counts the body's leading blank lines; take them
        # out to land on the body's line in the model.
        n -= leading_blank_lines(rep.body)
        return "" if start[:line].zero? || n < 1 || n > body_lines(rep.body).length

        "#{start[:file]}:#{start[:line] + n - 1}"
      end

      # leading_blank_lines counts the blank lines before body's first
      # non-blank one.
      def leading_blank_lines(body)
        n = 0
        body.split("\n", -1).each do |l|
          break if l.strip != ""

          n += 1
        end
        n
      end

      # start_of is where rep's body starts in the model files, found
      # once.
      def start_of(rep)
        @start[rep.id] ||= find(rep.body)
      end

      # find is where body starts in the model files.
      def find(body)
        want = body_lines(body)
        return { file: "", line: 0 } if want.empty?

        @files.each do |f, _content|
          lines = @lines[f]
          if lines.nil?
            lines = begin
              File.readlines(f, chomp: true).map(&:strip)
            rescue StandardError
              []
            end
            @lines[f] = lines
          end
          lines.each_index do |i|
            return { file: f, line: i + 1 } if matches?(lines, i, want)
          end
        end
        { file: "", line: 0 }
      end

      # body_lines are the lines of a representation body, trimmed, from
      # its first non-blank line.
      def body_lines(body)
        lines = body.sub(/\s+\z/, "").split("\n", -1)
        lines.shift while !lines.empty? && lines[0].strip.empty?
        lines.map(&:strip)
      end

      # matches? reports whether the body lines are the comment body
      # written at src[i:]: the body opens right after a /* (on its first
      # line, or ending the last non-blank line before it), closes right
      # before a */ (on its last line, or starting the next non-blank
      # line), and every line between is the body's, whitespace aside.
      # Text elsewhere, such as a // note quoting a macro, is not a body.
      def matches?(src, i, body)
        return false if i + body.length > src.length

        last = body.length - 1
        body.each_with_index do |want, j|
          line = src[i + j]
          if j.zero?
            if (k = line.index("/*"))
              line = line[(k + 2)..].strip
            elsif !non_blank(src, i, -1).end_with?("/*")
              return false
            end
          end
          if j == last
            if (k = line.rindex("*/"))
              line = line[0...k].strip
            elsif !non_blank(src, i + j, 1).start_with?("*/")
              return false
            end
          end
          return false if line != want
        end
        true
      end

      # non_blank is the first non-blank line of src from i in direction
      # step (-1 before, +1 after), not counting src[i]; empty when there
      # is none.
      def non_blank(src, i, step)
        k = i + step
        while k >= 0 && k < src.length
          return src[k] if src[k] != ""

          k += step
        end
        ""
      end
    end
  end
end
