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
    # title, and its converted representations — own, then the
    # inherited ones (PG-7). This is the shape the dynamic preview's
    # page endpoint answers and the B2 contract carries (PLAN.md);
    # as_json is that contract's JSON, whose fields grow additively
    # (the page's warnings join when the renderer reports them per
    # page). The static site's Layout reads the same fields.
    PageResult = Data.define(:element, :qualified_name, :title, :own, :inherited) do
      def as_json
        {
          "element" => element,
          "qualifiedName" => qualified_name,
          "title" => { "html" => title.html, "text" => title.text },
          "own" => own,
          "inherited" => inherited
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

    # tree converts the representations of every page of t, on every page
    # that shows them, since macros may render them differently per page
    # (MC-3), then titles the pages. A macro that fails leaves a
    # placeholder on its page and a warning, and rendering goes on
    # (MC-19); only a rendering bug raises.
    def self.tree(t, options)
      logger = options.logger
      pages = options.pages || t
      res = Result.new(t)
      sources = Sources.new(t.model.files)
      r = PageRenderer.new(t, pages, logger, sources)

      # One warning per page and macro (MC-7): a macro written twice on a
      # page, or shown there by two representations, warns once; every
      # page that shows it warns on its own. Macros warn while a
      # representation is converted, so the warning is placed in that one
      # (MC-19).
      seen = {}
      warn = lambda do |w|
        key = [w.page, w.macro]
        next if seen[key]

        seen[key] = true
        if r.current && w.location.empty?
          w = w.with(location: r.sources.locate(r.current, w.macro))
        end
        res.warnings << w
      end

      reg = Asciidoctor::Extensions.create
      registry = Macros.register(reg, model: t.model, pages:, warn:)
      # The user's macros file (CLI-10): evaluated with the registry as
      # its context, after the built-ins and before the views (MC-35).
      Array(options.macros).each { |path| Macros.load_file(path, registry) }
      # The host's view renderer renders the views sysml-view shows
      # (MC-21); nil leaves every sysml-view a failure.
      registry.set_views(options.views) if options.views
      r.registry = reg
      # Asciidoctor's own messages go to the rendering's logger as they
      # happen (CLI-6); the gem keeps one global logger behind
      # LoggerManager, so the caller's is put back when the render ends,
      # however it ends — an embedding host or a test keeps its own.
      previous_logger = Asciidoctor::LoggerManager.logger
      begin
        Asciidoctor::LoggerManager.logger = AsciidocLog.new(r, logger) if logger

        # The index first: every page's title and the representation
        # that gave it, and the pages' model locations (PT-7). The
        # header-only parse never parses a body, so the body's macros
        # never run for it; the titles come from it (PG-8), and the
        # title source decides which later representations show theirs
        # (PG-10). A single-page run (CLI-13) converts only its page's
        # bodies: the other pages' titles exist in the index all the
        # same, and their locations are the index's.
        index = Index.build(t, reg, sources, context: r)
        res.locations.replace(index.locations)

        bodies = {}
        t.pages.each do |n|
          next if options.page && !n.equal?(options.page)

          started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
          bodies[n] = r.body(n, index.title_sources[n])
          next unless logger

          logger.debug("page converted", element: n.qualified_name,
                       representations: n.own.length + n.inherited.length,
                       duration: PageRenderer.duration(started))
        end
        if options.page
          # The one page's title, from the index (PG-8): no sibling
          # group stands around it, so nothing to dedup against (PG-9).
          b = bodies[options.page]
          title = index.titles[options.page] || Title.plain("untitled-1")
          res.pages[options.page] = PageResult.new(element: options.page.id,
                                                   qualified_name: options.page.qualified_name,
                                                   title:, own: b ? b.own : [],
                                                   inherited: b ? b.inherited : [])
        else
          assign_titles(t.root, index, bodies, res.pages)
        end
        res
      ensure
        Asciidoctor::LoggerManager.logger = previous_logger
      end
    end

    # assign_titles makes the pages of the children of parent, then of
    # their children. A page takes the index's title for it, or
    # untitled-N when its representations have none (PG-8); an empty
    # ancestor page takes its element's name (PG-6). A title a sibling
    # already has gets a -N suffix (PG-9).
    def self.assign_titles(parent, index, bodies, pages)
      untitled = 0
      taken = {}
      parent.children.each do |c|
        b = bodies[c]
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
        pages[c] = PageResult.new(element: c.id, qualified_name: c.qualified_name,
                                  title:, own: b ? b.own : [], inherited: b ? b.inherited : [])
        assign_titles(c, index, bodies, pages)
      end
    end

    # Renderer converts one page tree's bodies, one page at a time: the
    # titles come from the index, so a body converts knowing only
    # whether an earlier representation gave the page its title (PG-10).
    class PageRenderer
      attr_reader :sources
      attr_accessor :registry, :current, :current_page

      def initialize(t, pages, logger, sources)
        @t = t
        @pages = pages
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
        owner = @t.by_id[rep.owner] || Struct.new(:qualified_name).new(rep.owner)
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
      def initialize(files)
        @files = files
        @lines = {}   # a file's lines, trimmed; nil when unreadable
        @start = {}   # by representation id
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

        @files.each do |f|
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
