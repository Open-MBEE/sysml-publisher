# Copyright 2026 Petr Mukhachev
# SPDX-License-Identifier: Apache-2.0

require "cgi"
require "erb"
require "fileutils"
require "json"
require "tmpdir"

module SysmlPublisher
  # Site lays a rendered page tree (Render) out as a static HTML site and
  # writes it to the site folder (PT-1, PT-5, SB-1..8, CLI-4). The
  # template takes fully-prepared values: every plain field arrives
  # HTML-escaped (Go's html/template escaped them at execution), and the
  # trusted markup — the title's HTML, the page bodies, the sidebar — is
  # written as it is, since it came from Asciidoctor's secure mode.
  module Site
    # Marker is the file a generated site folder carries, so a later run
    # knows it may replace the folder (CLI-4) without risking a folder the
    # user made.
    Marker = ".sysml-publish"

    # LandingTitle is the site title when none is configured (CFG-4),
    # shown on the landing page, in the sidebar and after the page title
    # in the tab.
    LandingTitle = "Model documentation"

    # Options are the site's settings from the config file: the title
    # (CFG-4) and the URL the site is published under (CFG-5), both
    # optional. page is the one node whose page a single-page run
    # generates (CLI-13), the --page flag's qualified name resolved by the
    # CLI against the tree; nil generates every page.
    Options = Data.define(:title, :base_url, :page) do
      def self.empty
        new(title: "", base_url: "", page: nil)
      end
    end

    # Template is the page layout, read once.
    Template = ERB.new(File.read(File.expand_path("templates/page.html.erb", __dir__)))

    # ShellTemplate is the dynamic preview's shell (PLAN.md), read once:
    # the landing page whose body the controller fills, the sidebar's
    # tree data embedded.
    ShellTemplate = ERB.new(File.read(File.expand_path("templates/shell.html.erb", __dir__)))

    # Site is a rendered site: file contents by slash-separated path
    # relative to the site folder.
    class S
      # warnings are the macro warnings as their reported lines
      # ("<location>: <page>: <macro>: <message>"); macro_warnings are the
      # same warnings with their fields kept apart (MC-7), for a receiver
      # that logs or groups them without parsing. dirs are the site's
      # folder paths, created by write with no files in them when a
      # single-page run writes the site's skeleton (CLI-13).
      attr_reader :files, :warnings, :macro_warnings, :dirs

      def initialize
        @files = {}
        @dirs = []
        @warnings = []
        @macro_warnings = []
      end

      # write replaces the contents of the site folder dir with the site
      # (CLI-4). An existing folder is replaced only when it is empty or
      # carries Marker from a previous run. A full run stages the whole
      # site in a sibling temp folder first and swaps it into place, so a
      # failure while writing leaves the previous site exactly as it was
      # (CLI-4, but no partial site on a crash or a full disk). Where a
      # swap would replace the folder itself — a mount point (cannot be
      # unlinked) or a symlink — it falls back to clearing the folder's
      # contents and writing there, preserving the folder inode and the
      # operator's permissions on it. merge (a single-page run, CLI-13)
      # clears nothing: the run adds its page to the folder a previous
      # run wrote, so a full site can be built by --page runs one after
      # another.
      def write(dir, merge: false)
        abs = File.expand_path(dir)
        entries = self.class.check_replaceable(abs)
        if merge
          write_in_place(abs, entries, merge: true)
        else
          write_swapped(abs, entries)
        end
      rescue SystemCallError => e
        raise Error, "writing the site: #{e.message}"
      end

      # check_replaceable answers the entries of a folder dir this tool
      # may replace (CLI-4): one that does not exist, is empty, or carries
      # Marker from a previous run; [] when there is nothing to clear.
      def self.check_replaceable(dir)
        if File.exist?(dir) && !Dir.exist?(dir)
          raise Error, "refusing to replace #{dir}: not a folder"
        end
        unless Dir.exist?(dir)
          return []
        end
        entries = Dir.children(dir)
        return [] if entries.empty?

        if File.file?(File.join(dir, Marker))
          entries
        else
          raise Error, "refusing to replace a folder this tool did not create: #{dir} is not empty and has no #{Marker} file"
        end
      end

      private

      # write_swapped stages the site beside dir and swaps it in; if the
      # folder cannot be renamed aside (a mount point, a symlink), it
      # writes into the folder in place, clearing the entries recorded by
      # check_replaceable.
      def write_swapped(abs, entries)
        parent = File.dirname(abs)
        staging = nil
        begin
          begin
            FileUtils.mkdir_p(parent)
            staging = Dir.mktmpdir(".sysml-publish-", parent)
          rescue Errno::EACCES, Errno::EPERM, Errno::EROFS, Errno::EBUSY, Errno::EXDEV,
                 Errno::ENOSYS
            # A mount point's parent can be read-only (a container's /),
            # and WASI's filesystem answers ENOSYS for what it does not
            # implement: writing beside the folder is impossible, so
            # write in it.
            write_in_place(abs, entries, merge: false)
            return
          end
          populate(staging)
          if swap_in(staging, abs)
            staging = nil # renamed away
          else
            write_in_place(abs, entries, merge: false)
          end
        ensure
          FileUtils.rm_rf(staging) if staging && File.exist?(staging)
        end
      end

      # swap_in renames staging to abs, moving an existing folder aside and
      # restoring it when the swap fails. It returns false when abs cannot
      # be swapped (a mount point or a symlink), leaving staging in place
      # for the caller's in-place write; true when abs holds the new site.
      def swap_in(staging, abs)
        restore_mode(staging, abs)
        unless Dir.exist?(abs)
          File.rename(staging, abs)
          return true
        end
        return false if File.symlink?(abs)

        backup = "#{abs}.sysml-publish-old-#{Process.pid}-#{rand(1_000_000)}"
        File.rename(abs, backup)
        begin
          File.rename(staging, abs)
        rescue SystemCallError
          File.rename(backup, abs)
          raise
        end
        FileUtils.rm_rf(backup)
        true
      rescue Errno::EBUSY, Errno::EXDEV, Errno::EACCES, Errno::EPERM, Errno::ENOSYS
        false
      end

      # restore_mode gives staging the folder's permissions when abs is an
      # existing folder, or the default mode for a new one.
      def restore_mode(staging, abs)
        if Dir.exist?(abs) && !File.symlink?(abs)
          stat = File.stat(abs)
          File.chmod(stat.mode & 0o7777, staging)
          begin
            File.chown(stat.uid, stat.gid, staging)
          rescue SystemCallError
            # ownership is the caller's where it cannot be given
          end
        else
          File.chmod(0o755, staging)
        end
      end

      # write_in_place writes the site straight into dir, clearing its
      # entries first unless merge (the single-page run's addition).
      def write_in_place(abs, entries, merge:)
        FileUtils.mkdir_p(abs, mode: 0o755)
        unless merge
          entries.each do |e|
            FileUtils.rm_rf(File.join(abs, e))
          rescue StandardError => e
            raise Error, "clearing the previous site: #{e.message}"
          end
        end
        populate(abs)
        nil
      end

      # populate writes the folder skeleton and every file into dir.
      def populate(dir)
        @dirs.each do |d|
          FileUtils.mkdir_p(File.join(dir, d), mode: 0o755)
        end
        @files.each do |name, data|
          p = File.join(dir, name)
          FileUtils.mkdir_p(File.dirname(p), mode: 0o755)
          File.write(p, data, mode: "wb")
        end
      end
    end

    module_function

    # render renders t (Render.tree) and lays it out as a site (layout).
    # logger and views are Render::Options' logger and views.
    def render(tree:, logger: nil, views: nil, options:, macros: [])
      res = Render.tree(tree, Render::Options.new(logger:, pages: nil, views:, macros:,
                                                  page: options.page))
      layout(res, options)
    end

    # layout lays out res as a site: a page per page of the tree in its
    # folder (PT-1), with the tree as a sidebar on every page (SB-1..3),
    # the landing page (PT-5), the stylesheets, the table-sorting script
    # (SB-4) and Marker. Links between pages are the tree's relative
    # ones, so res must be rendered with pages nil. o gives the site's
    # title (CFG-4) and base URL (CFG-5). A single-page run (CLI-13)
    # writes only the landing and o.page — the links to the pages not
    # written stand, though they are broken — and the site's folder
    # skeleton, so iterating --page runs fills the site in; the sidebar
    # shows the elements' names, the knob locked to them (SB-12).
    def layout(res, o)
      only = o.page
      names_only = !only.nil?
      title = o.title.empty? ? LandingTitle : o.title
      s = S.new
      res.warnings.each do |w|
        s.warnings << w.to_s
        s.macro_warnings << w
      end
      l = Layout.new(res.tree, res.pages, title, o.base_url, names_only:)
      l.page(s, res.tree.root)
      if only
        l.page(s, only)
        res.tree.pages.each { |n| s.dirs << n.dir unless n.dir.empty? }
      else
        res.tree.pages.each { |n| l.page(s, n) }
      end
      assets = File.expand_path("assets", __dir__)
      %w[asciidoctor.css layout.css sort.js sidebar.js].each do |name|
        s.files["assets/#{name}"] = File.read(File.join(assets, name))
      end
      # The tree widget (SB-6, SB-10) goes with the site always: the tree
      # is on every page (SB-1). Its licence sits beside it, and the font
      # its expander chevrons are drawn in (SB-6).
      %w[wunderbaum.umd.min.js wunderbaum.css wunderbaum.LICENSE
         bootstrap-icons.woff2 bootstrap-icons.LICENSE].each do |name|
        s.files["assets/#{name}"] = File.read(File.join(assets, name))
      end
      # The mermaid.js asset goes with the site only when a page shows a
      # figure (MC-25); a site without figures carries no megabytes.
      s.files["assets/mermaid.min.js"] = File.read(File.join(assets, "mermaid.min.js")) if l.mermaid
      # The icon fonts go with the site only when an element shows a
      # sidebar icon in them (SB-7, SB-8), with their licence beside them.
      # Material Icons is the default the fallback names, so a site with
      # any icon carries it; Material Symbols only when a page shows one.
      if l.icons
        %w[material-icons.woff2 material-icons.LICENSE].each do |name|
          s.files["assets/#{name}"] = File.read(File.join(assets, name))
        end
      end
      if l.symbols
        %w[material-symbols.woff2 material-symbols.LICENSE].each do |name|
          s.files["assets/#{name}"] = File.read(File.join(assets, name))
        end
      end
      s.files[Marker] = "Generated by sysml-publish; this folder is replaced on every run.\n"
      s.files["site.json"] = manifest(res, only)
      s
    end

    # manifest is the site's machine-readable description (PT-7), for a
    # host that syncs an editor with the preview: the landing page's
    # path, and one entry per page in tree order, each with the page's
    # element (qualified or positional name), its element name, its URL
    # path from the site root (href), and — when the body was found in
    # the model files — the location (file, line) of its first
    # representation, by the machinery that places macro warnings
    # (MC-19). Segments of href are escaped the way the pages' links
    # escape theirs, so href is the path a web server serves the page
    # at under the site's root. A single-page run (CLI-13) lists the
    # landing and the one page — the site as written.
    def manifest(res, only = nil)
      pages = manifest_entries(only ? [only] : res.tree.pages, res.locations)
      JSON.generate(generatedAt: Time.now.utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
                    landing: "index.html", pages: pages)
    end

    # manifest_entries is the manifest's pages array: one entry per node
    # given, in the order given, the locations' file and line when the
    # node has one. The static site's manifest and the dynamic preview's
    # (the index build's) are the same shape (PT-7).
    def manifest_entries(nodes, locations)
      nodes.map do |n|
        e = { element: n.qualified_name, name: n.name, href: href_of(n) }
        if (loc = locations[n])
          e[:file] = loc[0]
          e[:line] = loc[1]
        end
        e
      end
    end

    # href_of is a page's URL path from the site root: its folder's
    # segments, escaped as the pages' links escape theirs, and
    # index.html.
    def href_of(n)
      segs = n.dir.split("/").map { |s| Tree::Tree.escape_segment(s) }
      segs.empty? ? "index.html" : "#{segs.join('/')}/index.html"
    end

    # index_payload is the dynamic preview's index (PLAN.md): one JSON
    # document the shell, the page endpoint and the browser renderer
    # (B2) all read — the tree as the sidebar shows it (the assigned
    # titles, the icons, the site-root hrefs), every page's manifest
    # fields (element, PT-7's file/line), and every page's
    # representations with their bodies — the render inputs, so a page
    # renders from the payload and the model client alone. index is the
    # tree's index (the raw titles and the locations); assigned are the
    # sibling-group titles over it (PG-8, PG-9), the same ones every
    # page's render answers with. A title arrives as plain text: the
    # browser writes it as text, as the pages' embedded tree data does.
    def index_payload(tree:, index:, assigned:, title:, model_hash:)
      {
        modelHash: model_hash,
        title:,
        landing: "index.html",
        tree: tree.root.children.map { |c| index_node(c, assigned, index) }
      }
    end

    # index_node is one payload node: the sidebar item's fields and the
    # page's render inputs together. The children ride the node, so one
    # walk of the payload answers both the sidebar and a page lookup.
    def index_node(n, assigned, index)
      d = {
        title: CGI.unescapeHTML(assigned.fetch(n).text),
        name: n.name,
        key: n.dir,
        href: href_of(n),
        element: n.qualified_name,
        id: n.id
      }
      d[:classes] = "empty" unless n.documented?
      if n.icon
        d[:glyph] = n.icon.glyph
        d[:iconClass] = Layout.icon_class(n.icon)
        style = Layout.icon_style(n.icon)
        d[:iconStyle] = style unless style.empty?
      end
      if (loc = index.locations[n])
        d[:file] = loc[0]
        d[:line] = loc[1]
      end
      d[:own] = n.own.map { |r| { id: r.id, owner: r.owner, body: r.body } }
      d[:inherited] = n.inherited.map { |r| { id: r.id, owner: r.owner, body: r.body } }
      d[:children] = n.children.map { |c| index_node(c, assigned, index) } unless n.children.empty?
      d
    end

    # dynamic_site lays the dynamic preview's site out (PLAN.md): the
    # shell — the landing page whose body is empty, the sidebar's tree
    # data embedded (the payload's, the representations and the
    # locations stripped — the page endpoint and the payload serve
    # those; the shell only shows the tree — and the hrefs from the
    # site root absolute, the shell being served at every page path) —,
    # the stylesheets and scripts, the controller (preview.js) among
    # them, the icon fonts the tree's pages show (SB-7, SB-8 — the tree
    # knows, no conversion needed), the payload as index.json, the
    # manifest as site.json (PT-7) and the marker. The pages are never
    # written: every page path is the shell's, the bodies come from the
    # page endpoint, and mermaid.min.js ships with the index when a
    # page's representations carry a figure (MC-25 — the raw markers;
    # the conversion has not happened, and may never on this shell).
    def dynamic_site(tree:, index:, assigned:, title:, base_url: "", model_hash:, client_renderer: "")
      title = title.empty? ? LandingTitle : title
      s = S.new
      payload = index_payload(tree:, index:, assigned:, title:, model_hash:)
      s.files["index.json"] = JSON.generate(payload)
      v = {
        site_title: Layout.escape(title),
        canonical_link: Layout.canonical(base_url, "").empty? ? "" :
                          "<link rel=\"canonical\" href=\"#{Layout.escape(Layout.canonical(base_url, ''))}\">\n",
        tree_data_json: JSON.generate(payload[:tree].map { |n| abs_node(n) }).gsub("<", '\u003c'),
        model_hash: Layout.escape(model_hash.to_s),
        client_renderer: Layout.escape(client_renderer)
      }
      s.files["index.html"] = ShellTemplate.result_with_hash(v: v)
      assets = File.expand_path("assets", __dir__)
      %w[asciidoctor.css layout.css sort.js sidebar.js wunderbaum.umd.min.js
         wunderbaum.css wunderbaum.LICENSE bootstrap-icons.woff2
         bootstrap-icons.LICENSE preview.js].each do |name|
        s.files["assets/#{name}"] = File.read(File.join(assets, name))
      end
      icons = false
      symbols = false
      figures = false
      tree.pages.each do |n|
        # The figure pages' asset (MC-25): the payload's bodies are the
        # raw representations, so the markers are the raw text's — the
        # fig macro, whose figure the browser's mermaid.js draws, and
        # the view macro's mermaid renderer. The converted
        # <pre class="mermaid"> the static layout knows is a
        # conversion's output; no conversion happens at index time, and
        # a page may never be rendered before the shell draws it.
        figures ||= (n.own + n.inherited).any? do |r|
          r.body.include?("sysml-fig::") ||
            (r.body.include?("sysml-view") && r.body.include?("renderer=mermaid"))
        end
        next unless n.icon

        icons = true
        symbols = true if n.icon.font == Icon::MaterialSymbolsFont
      end
      if figures
        %w[mermaid.min.js].each do |name|
          s.files["assets/#{name}"] = File.read(File.join(assets, name))
        end
      end
      if icons
        %w[material-icons.woff2 material-icons.LICENSE].each do |name|
          s.files["assets/#{name}"] = File.read(File.join(assets, name))
        end
      end
      if symbols
        %w[material-symbols.woff2 material-symbols.LICENSE].each do |name|
          s.files["assets/#{name}"] = File.read(File.join(assets, name))
        end
      end
      s.files[Marker] = "Generated by sysml-publish; this folder is replaced on every run.\n"
      s.files["site.json"] = JSON.generate(
        generatedAt: Time.now.utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
        landing: "index.html", pages: manifest_entries(tree.pages, index.locations))
      s
    end

    # abs_node is a payload node as the shell's sidebar reads it: the
    # representations and the location stripped (the page endpoint and
    # the payload serve those; the shell only shows the tree), the href
    # from the site root absolute.
    def abs_node(n)
      d = n.reject { |k, _| %i[own inherited file line].include?(k) }
      d[:href] = "/#{d[:href]}"
      d[:children] = n[:children].map { |c| abs_node(c) } if n[:children]
      d
    end

    # write_mermaid writes the mermaid asset beside the site's files, at
    # dir/assets — the site-writing boot's belt behind the index rule
    # (MC-25): the index ships the asset when a page's representations
    # carry a figure's markers, and this covers a figure the markers
    # missed, at the page's render. Once, whatever pages ask after.
    def write_mermaid(dir)
      p = File.join(dir, "assets", "mermaid.min.js")
      return if File.file?(p)

      FileUtils.mkdir_p(File.dirname(p), mode: 0o755)
      File.write(p, File.read(File.expand_path("assets/mermaid.min.js", __dir__)), mode: "wb")
    end

    # Layout writes the pages of a rendered tree.
    class Layout
      attr_reader :mermaid, :icons, :symbols

      def initialize(t, pages, title, base_url, names_only: false)
        @t = t
        @pages = pages
        @title = title
        @base_url = base_url
        @names_only = names_only
        @mermaid = false # whether any page so far shows a figure (MC-25)
        @icons = false   # whether any sidebar item shows an icon (SB-7)
        @symbols = false # whether any shows an icon in Material Symbols (SB-8)
      end

      # file is where node n's page is written.
      def self.file(n)
        n.dir.empty? ? "index.html" : "#{n.dir}/index.html"
      end

      # canonical is a page's absolute URL under base_url (CFG-5): the
      # base URL with the page's folder appended. Its segments are escaped
      # the way the pages' links escape theirs, so the URL is the one a
      # web server serves the page at.
      def self.canonical(base_url, dir)
        return "" if base_url.empty?

        u = base_url.delete_suffix("/")
        unless dir.empty?
          dir.split("/").each do |seg|
            u += "/" + Tree::Tree.escape_segment(seg)
          end
        end
        "#{u}/"
      end

      # page renders node n's page into s.
      def page(s, n)
        root = @t.root
        # The path from the current page up to the root: the branches on
        # it are the sidebar's open ones (SB-6).
        on_path = {}
        p = n
        while p
          on_path[p] = true
          p = p.parent
        end
        v = {}
        v[:assets_href] = Tree::Tree.href(n, root).sub(/index\.html\z/, "") + "assets/"
        v[:home_href] = Tree::Tree.href(n, root)
        v[:current_attr] = n.equal?(root) ? ' aria-current="page"' : ""
        v[:site_title] = escape(@title)
        # The names knob (SB-11) is the template's button; a single-page
        # run (CLI-13) locks the sidebar to the elements' names (SB-12):
        # no button, and the script reads the nav's data-names-only.
        v[:names_attr] = @names_only ? ' data-names-only="true"' : ""
        v[:names_button] = @names_only ? "" :
          "<button class=\"sidebar-names\" type=\"button\" aria-pressed=\"false\" title=\"Show the tree's items by element name instead of page title\">Show names</button>"
        v[:names_only] = @names_only
        v[:nav_html] = nav(n, on_path, root.children)
        v[:tree_data_json] = tree_data_json(n, on_path, root.children)
        if n.equal?(root)
          t = Render::Title.plain(@title)
          v[:title_html] = t.html
          v[:title_tab] = escape(@title)
          v[:landing_p] = "      <p>Select an element in the page tree.</p>\n"
        else
          pg = @pages[n]
          raise Error, "#{n.qualified_name} was not rendered" if pg.nil?

          v[:title_html] = pg.title.html
          v[:title_tab] = "#{pg.title.text} — #{escape(@title)}"
          v[:landing_p] = ""
          v[:own_html] = pg.own
          v[:inherited_html] = pg.inherited
        end
        v[:canonical_link] = canonical_link(n)
        v[:mermaid_script] = mermaid_script(n)
        v[:qualified_name_p] = qualified_name_p(n)
        v[:empty_p] = empty_p(n)
        v[:own_html] ||= []
        v[:inherited_html] ||= []
        s.files[self.class.file(n)] = Template.result_with_hash(v: v)
        v # for tests to inspect
      end

      def canonical_link(n)
        c = self.class.canonical(@base_url, n.dir)
        c.empty? ? "" : "<link rel=\"canonical\" href=\"#{escape(c)}\">\n"
      end

      def mermaid_script(n)
        if mermaid_page?(n)
          @mermaid = true
          href = Tree::Tree.href(n, @t.root).sub(/index\.html\z/, "")
          "<script src=\"#{href}assets/mermaid.min.js\" defer></script>\n"
        else
          ""
        end
      end

      def qualified_name_p(n)
        (!n.equal?(@t.root) && !n.unnamed) ? "      <p class=\"qualified-name\">#{escape(n.qualified_name)}</p>\n" : ""
      end

      def empty_p(n)
        (!n.equal?(@t.root) && !n.documented?) ?
          "      <p class=\"empty-page\">This element has no AsciiDoc representation. See the pages below it in the tree.</p>\n" : ""
      end

      # mermaid_page? is whether the page shows a figure (MC-25): one of
      # its representations carries one; the marker is the pre the macro
      # writes, which no other part of a page's text is.
      def mermaid_page?(n)
        pg = @pages[n]
        return false if pg.nil?

        (pg.own + pg.inherited).any? { |body| body.include?('<pre class="mermaid">') }
      end

      # nav is the sidebar items of the children of nodes, as HTML. An
      # item shows its page's icon before the title (SB-7, SB-8); a
      # branch — an item with children — is collapsible (SB-6), its
      # server default open when it holds the current page's path, and
      # its site path is the key the browser remembers the state by. A
      # single-page run (CLI-13) labels every item by its element name
      # (SB-12): the pages' titles are not available, the one page's own
      # excepted.
      def nav(current, on_path, nodes)
        return "" if nodes.empty?

        out = +"<ul>\n"
        nodes.each do |c|
          pg = @pages[c]
          title = @names_only ? escape(c.name) : (pg ? pg.title.text : "")
          cls = c.documented? ? "" : ' class="empty"'
          icon_html = icon_html(c)
          if c.children.empty?
            out << "<li#{cls}>#{anchor(current, c, icon_html, title)}\n"
            out << nav(current, on_path, c.children)
            out << "</li>\n"
          else
            out << "<li#{cls}><details data-branch=\"#{escape(c.dir)}\"#{' open' if on_path[c]}><summary>"
            out << anchor(current, c, icon_html, title)
            out << "</summary>\n"
            out << nav(current, on_path, c.children)
            out << "</details></li>\n"
          end
          if c.icon
            @icons = true
            @symbols = true if c.icon.font == Icon::MaterialSymbolsFont
          end
        end
        out << "</ul>\n"
        out
      end

      # tree_data is the sidebar tree as data for the browser's tree
      # widget (SB-6, SB-10): the same items nav draws, one object per
      # item — the title, the element's name (SB-11, what the names
      # toggle shows), the item's site path as the key the branch
      # state is remembered by, the page link, whether it marks the
      # current page, and its icon (SB-7, SB-8) — nested as the tree is,
      # with the server default open on the current page's path. The
      # widget's own fields (title, key, expanded, classes) carry the
      # tree's shape; the rest are the item's payload, which the widget
      # keeps as the node's data. A title is the title's plain text: the
      # browser writes it as text, so it arrives unescaped.
      def tree_data(current, on_path, nodes)
        nodes.map do |c|
          pg = @pages[c]
          d = { title: @names_only ? c.name : (pg ? CGI.unescapeHTML(pg.title.text) : ""),
                name: c.name,
                key: c.dir,
                href: Tree::Tree.href(current, c),
                active: c.equal?(current) }
          d[:classes] = "empty" unless c.documented?
          if c.icon
            d[:glyph] = c.icon.glyph
            d[:iconClass] = self.class.icon_class(c.icon)
            style = self.class.icon_style(c.icon)
            d[:iconStyle] = style unless style.empty?
          end
          unless c.children.empty?
            d[:expanded] = true if on_path[c]
            d[:children] = tree_data(current, on_path, c.children)
          end
          d
        end
      end

      # tree_data_json is the tree data as one JSON document for a
      # script element: `<` is escaped as \u003c, so a title cannot end
      # the element the document is read from.
      def tree_data_json(current, on_path, nodes)
        JSON.generate(tree_data(current, on_path, nodes)).gsub("<", '\u003c')
      end

      # anchor is one sidebar item's link, its icon and title inside. The
      # title text is escaped already (it is Title#text).
      def anchor(current, c, icon_html, title)
        out = +"<a href=\"#{Tree::Tree.href(current, c)}\""
        out << ' aria-current="page"' if c.equal?(current)
        out << ">#{icon_html}#{title}</a>"
        out
      end

      # icon_html is a nav item's icon: a span of the icon's classes, in
      # the font family and colour the tree checked, or the fallback
      # glyph, aria-hidden because the title follows (SB-7, SB-8).
      def icon_html(c)
        return "" unless c.icon

        style = self.class.icon_style(c.icon)
        "<span class=\"#{self.class.icon_class(c.icon)}\" aria-hidden=\"true\"#{style.empty? ? "" : " style=\"#{escape(style)}\""}>#{c.icon.glyph}</span>"
      end

      # icon_class is a nav item's icon's classes: the icon font the
      # glyph is shown in — Material Icons (the stylesheet's default for
      # icon-font), Material Symbols, or a family the model names — or
      # the fallback's, in no icon font (SB-7, SB-8).
      def self.icon_class(icon)
        case icon.font
        when Icon::MaterialSymbolsFont then "icon icon-symbols"
        when "" then "icon icon-fallback"
        else "icon icon-font"
        end
      end

      # icon_style is a nav item's icon as a style attribute value: the
      # font family the model named, when the site does not ship it, and
      # the colour, both checked by the tree so they cannot leave their
      # declarations (SB-7, SB-8); "" when the icon needs no style of its
      # own.
      def self.icon_style(icon)
        decls = []
        decls << "font-family: #{icon.font}" if icon.font != "" && !Icon.shipped?(icon.font)
        decls << "color: #{icon.color}" unless icon.color.empty?
        decls.join("; ")
      end

      # escape is the HTML escaping of a plain value; the markup the
      # renderer produced (Title#html, the bodies, the sidebar HTML built
      # here) is written as it is.
      def self.escape(s)
        Macros.escape(s)
      end

      def escape(s)
        self.class.escape(s)
      end
    end
  end
end
