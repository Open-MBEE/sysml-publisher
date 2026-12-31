# Copyright 2026 Petr Mukhachev
# SPDX-License-Identifier: Apache-2.0

# The site (stage 4): the rendered pages' HTML, the warnings as lines,
# and the marked-folder write rule (CLI-4).
require_relative "test_helper"

module SysmlPublisher
  class SiteTest < Minitest::Test
    MODEL = <<~'SYSML'
      package S {
        part def Wheel {
          doc /* = Wheel
          A wheel.
          */
          rep language "adoc" /* = Wheel page
          Wheels roll.
          */
        }
        part def Bike {
          doc /* = Bike
          Two {sysml-name:Wheel}s.
          */
          rep language "adoc" /* = Bike page

          sysml-doc::[]

          sysml-member-list::[]
          */
          part front : Wheel {
            doc /* The front wheel. */
          }
        }
      }
    SYSML

    def setup
      @dir = Dir.mktmpdir("site-test")
      File.write(File.join(@dir, "s.sysml"), MODEL)
      @out = File.join(@dir, "out")
    end

    def teardown
      FileUtils.remove_entry(@dir)
    end

    def publish(argv = [])
      quiet_cli(["--api", Servicetest.api, "--model", @dir, "--out", @out] + argv)
    end

    def assert_contains(s, file, *frags, absent: [])
      text = s.files[file]
      flunk("no file #{file}; have #{s.files.keys.grep(/index\.html\z/).sort.inspect}") unless text
      frags.each { |f| assert_includes text, f, file }
      absent.each { |f| refute_includes text, f, file }
    end

    def test_the_site_is_a_page_tree_with_assets_and_marker
      assert_equal CLI::ExitOK, publish
      files = Dir.glob(File.join(@out, "**", "*"), File::FNM_DOTMATCH)
                 .select { |p| File.file?(p) }.map { |p| p.delete_prefix("#{@out}/") }
      assert_includes files, "index.html"
      assert_includes files, "S/Bike/index.html"
      assert_includes files, "S/Bike/front/index.html"
      assert_includes files, "assets/layout.css"
      assert_includes files, "assets/sort.js"
      assert_includes files, ".sysml-publish"
    end

    def test_the_page_shows_the_title_the_doc_and_the_member_list
      publish
      bike = File.read(File.join(@out, "S", "Bike", "index.html"))
      assert_includes bike, "<h1>Bike page</h1>"
      assert_includes bike, "Two"
      assert_includes bike, %(<a href="front/index.html">front</a> (Wheel))
      assert_includes bike, "qualified-name"
      # the sidebar links the other pages
      assert_includes bike, %(href="../Wheel/index.html")
    end

    # PG-12: every page begins with its doctype — text before it (the
    # template's old copyright lines) puts browsers in quirks mode —
    # and carries the copyright notice as a footer the stylesheet
    # fixes to the viewport's bottom right, semi-transparent.
    def test_the_page_starts_with_its_doctype_and_carries_the_copyright
      publish
      bike = File.read(File.join(@out, "S", "Bike", "index.html"))
      assert_equal "<!DOCTYPE html>", bike.lines.first.chomp
      assert_includes bike, %(<footer class="copyright">© 2026 Petr Mukhachev</footer>)
      landing = File.read(File.join(@out, "index.html"))
      assert_equal "<!DOCTYPE html>", landing.lines.first.chomp
      assert_includes landing, %(<footer class="copyright">© 2026 Petr Mukhachev</footer>)
    end

    # SB-9: the sidebar carries a hide button, and the page a show
    # button the layout reveals when it is hidden — the script's
    # class on the root the whole difference. The stylesheet's rules
    # ship with the site, so the written asset carries them.
    def test_the_sidebar_hides_and_shows_itself
      publish
      bike = File.read(File.join(@out, "S", "Bike", "index.html"))
      assert_includes bike, %(<button class="sidebar-hide" aria-label="Hide the sidebar")
      assert_includes bike, %(<button class="sidebar-show" aria-label="Show the sidebar")
      css = File.read(File.join(@out, "assets", "layout.css"))
      assert_includes css, ".sidebar-hidden .layout"
      assert_includes css, ".sidebar-hidden .sidebar"
      js = File.read(File.join(@out, "assets", "sidebar.js"))
      assert_includes js, "sidebar-hidden"
    end

    # PT-7: a successful publish writes site.json beside the marker: the
    # landing page, one entry per page in tree order, and the model
    # location of each page's first representation. front's page shows
    # the representation it inherits from Wheel (PG-7), so its location
    # is Wheel's body; the empty package page carries no location.
    def test_the_manifest_describes_the_site
      assert_equal CLI::ExitOK, publish
      json = JSON.parse(File.read(File.join(@out, "site.json")))
      assert_match(/\A\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\z/, json.fetch("generatedAt"))
      assert_equal("index.html", json.fetch("landing"))
      assert_equal [
        { "element" => "S", "name" => "S", "href" => "S/index.html" },
        { "element" => "S::Wheel", "name" => "Wheel", "href" => "S/Wheel/index.html",
          "file" => File.join(@dir, "s.sysml"), "line" => 6 },
        { "element" => "S::Bike", "name" => "Bike", "href" => "S/Bike/index.html",
          "file" => File.join(@dir, "s.sysml"), "line" => 14 },
        { "element" => "S::Bike::front", "name" => "front", "href" => "S/Bike/front/index.html",
          "file" => File.join(@dir, "s.sysml"), "line" => 6 }
      ], json.fetch("pages")
    end

    # PT-7: an unnamed element's entry names it by its positional name,
    # its page is unnamed-N (PT-6), and its location is the inherited
    # representation's; a href's segments are escaped the way the pages'
    # links escape theirs (a space as %20), while the element name is not.
    def test_the_manifest_names_unnamed_pages_and_escapes_hrefs
      File.delete(File.join(@dir, "s.sysml"))
      File.write(File.join(@dir, "u.sysml"), <<~'SYSML')
        package U {
          part def Wheel {
            rep language "adoc" /* = Wheel page
            Wheels roll.
            */
          }
          part : Wheel;
          part 'A B' : Wheel;
        }
      SYSML
      assert_equal CLI::ExitOK, publish
      json = JSON.parse(File.read(File.join(@out, "site.json")))
      assert_equal [
        { "element" => "U", "name" => "U", "href" => "U/index.html" },
        { "element" => "U::Wheel", "name" => "Wheel", "href" => "U/Wheel/index.html",
          "file" => File.join(@dir, "u.sysml"), "line" => 3 },
        { "element" => "U::@1", "name" => "Unnamed", "href" => "U/unnamed-1/index.html",
          "file" => File.join(@dir, "u.sysml"), "line" => 3 },
        { "element" => "U::'A B'", "name" => "A B", "href" => "U/A%20B/index.html",
          "file" => File.join(@dir, "u.sysml"), "line" => 3 }
      ], json.fetch("pages")
      # The on-disk folders the hrefs point at.
      assert File.file?(File.join(@out, "U", "unnamed-1", "index.html"))
      assert File.file?(File.join(@out, "U", "A B", "index.html"))
    end

    # PT-7, CLI-6: the manifest's write is a debug record with its path.
    def test_the_manifest_write_is_logged
      code, log = cli_log(["--api", Servicetest.api, "--model", @dir, "--out", @out, "-v"])
      assert_equal CLI::ExitOK, code
      assert_includes log, %(msg="manifest written" path="#{File.join(@out, "site.json")}")
    end

    # CLI-6: Render.tree routes Asciidoctor's messages through the run's
    # logger and puts the caller's Asciidoctor logger back when it ends,
    # so an embedding host keeps its own.
    def test_render_restores_the_asciidoctor_logger
      previous = Asciidoctor::LoggerManager.logger
      ours = Asciidoctor::MemoryLogger.new
      Asciidoctor::LoggerManager.logger = ours
      m = load_fixture("smoke")
      t = Tree.build(model: m)
      log = Log.new(StringIO.new, level: Logger::WARN, formatter: Formatters::Text)
      Render.tree(t, Render::Options.new(logger: log, pages: nil, views: nil, macros: [], page: nil))
      assert_same ours, Asciidoctor::LoggerManager.logger
    ensure
      Asciidoctor::LoggerManager.logger = previous
    end

    def test_empty_ancestor_pages_say_so
      publish
      pkg = File.read(File.join(@out, "S", "index.html"))
      assert_includes pkg, "empty-page"
      assert_includes pkg, "<h1>S</h1>"
    end

    def test_writing_refuses_an_unmarked_folder
      FileUtils.mkdir_p(@out)
      File.write(File.join(@out, "keep.txt"), "user content")
      code, log = cli_log(["--api", Servicetest.api, "--model", @dir, "--out", @out])
      assert_equal CLI::ExitFailure, code
      assert_match(/refusing to replace a folder/, log)
      assert File.file?(File.join(@out, "keep.txt"))
    end

    # CLI-4: an existing empty folder is replaced (it has nothing to lose).
    def test_writing_into_an_existing_empty_folder
      FileUtils.mkdir_p(@out)
      assert_equal CLI::ExitOK, publish
      assert File.file?(File.join(@out, Site::Marker))
      assert File.file?(File.join(@out, "index.html"))
    end

    # CLI-4: a site path that is a file, not a folder, is refused and left
    # as it was.
    def test_writing_onto_a_file_is_refused
      File.write(@out, "not a folder")
      code, log = cli_log(["--api", Servicetest.api, "--model", @dir, "--out", @out])
      assert_equal CLI::ExitFailure, code
      assert_match(/refusing to replace .*not a folder/, log)
      assert_equal "not a folder", File.read(@out)
    end

    # CLI-4: a failed write leaves the previous site as it was — the site
    # is staged beside the folder and swapped only when complete.
    def test_a_failed_write_leaves_the_previous_site
      publish
      before = File.read(File.join(@out, "index.html"))
      s = Site::S.new
      s.dirs << "clash"
      s.files["clash"] = "data" # a file where the skeleton made a folder
      err = assert_raises(SysmlPublisher::Error) { s.write(@out) }
      assert_match(/writing the site/, err.message)
      assert_equal before, File.read(File.join(@out, "index.html"))
      assert File.file?(File.join(@out, Site::Marker))
      assert_empty Dir.children(@dir).grep(/\.sysml-publish-/), "the staging folder is cleaned up"
    end

    # CLI-4: a symlinked site folder is written through, not replaced.
    def test_writing_through_a_symlinked_site_folder
      real = File.join(@dir, "real-site")
      FileUtils.mkdir_p(real)
      File.symlink(real, @out)
      assert_equal CLI::ExitOK, publish
      assert File.symlink?(@out)
      assert File.file?(File.join(real, Site::Marker))
      assert File.file?(File.join(real, "index.html"))
    end

    # CLI-4: the swap keeps the site folder's permissions.
    def test_writing_keeps_the_site_folder_permissions
      FileUtils.mkdir_p(@out)
      File.chmod(0o775, @out)
      assert_equal CLI::ExitOK, publish
      assert_equal 0o775, File.stat(@out).mode & 0o7777
    end

    def test_writing_replaces_a_marked_folder
      publish
      # A stale file the previous run wrote goes away on the next run.
      File.write(File.join(@out, "stale.txt"), "x")
      File.write(File.join(@out, "S", "Bike", "stale.html"), "x")
      assert_equal CLI::ExitOK, publish
      refute File.exist?(File.join(@out, "stale.txt"))
      refute File.exist?(File.join(@out, "S", "Bike", "stale.html"))
      assert File.file?(File.join(@out, "S", "Bike", "index.html"))
    end

    def test_a_model_with_errors_writes_nothing
      File.write(File.join(@dir, "bad.sysml"), "package B { part = }")
      code, log = cli_log(["--api", Servicetest.api, "--model", @dir, "--out", @out])
      assert_equal CLI::ExitFailure, code
      # each error is its own record, as file:line:col message (ER-2);
      # the diagnostics name the file as it was given
      assert_equal 2, log.scan(/msg="model error" diagnostic="/).length
      assert_match(%r{msg="model error" diagnostic="[^"]*bad\.sysml:1:\d+: error: }, log)
      assert_match(/nothing written/, log)
      refute File.exist?(File.join(@out, "index.html"))
      File.delete(File.join(@dir, "bad.sysml"))
    end

    # MC-19: a failing macro leaves a placeholder on every page that
    # shows it, and a warning with the file and line where the macro is
    # written, and the run goes on, so every failing page is reported in
    # one run. The // notes in the fixture state the expected lines.
    def test_macro_failures_are_warnings_with_their_location
      dir = File.join(FIXTURES, "macroerror")
      skip("the fixture macroerror is not there") unless Dir.exist?(dir)
      Dir.mktmpdir do |tmp|
        out = File.join(tmp, "site")
        code, log = cli_log(["--api", Servicetest.api, "--model", dir, "--out", out])
        assert_equal CLI::ExitOK, code, log
        file = File.join(dir, "macroerror.sysml")
        # The location, page and macro are ours; the message is the
        # service's or the macro's, not pinned. The record carries the
        # fields apart: msg the message, page, macro, location (CLI-6).
        lines = log.lines.grep(/sysml-value:mas\[\]|sysml-doc::Nothing\[\]/).map(&:strip)
        assert_equal 3, lines.length
        lines.each do |line|
          assert_match(%r{level=WARN msg=".+" page="M::a" macro="sysml-value:mas\[\]" location="#{Regexp.escape(file)}:21"}, line) if line.include?("M::a")
          assert_match(%r{level=WARN msg=".+" page="M::pd" macro="sysml-value:mas\[\]" location="#{Regexp.escape(file)}:21"}, line) if line.include?("M::pd")
          assert_match(%r{level=WARN msg=".+" page="M::b" macro="sysml-doc::Nothing\[\]" location="#{Regexp.escape(file)}:26"}, line) if line.include?("M::b")
        end
        # the placeholders are on the pages, the run succeeded
        a_page = File.read(File.join(out, "M", "a", "index.html"))
        assert_includes a_page, "sysml-failed"
        assert File.file?(File.join(out, "M", "b", "index.html"))
      end
    end

    # PG-8, PG-9, PG-10, PG-6: a documented page's title is the document
    # title of the first representation that has one; pages without one
    # are untitled-N numbered among their siblings; a title a sibling
    # already has gets -N; the title-giving representation does not
    # repeat it in its body while the later ones keep theirs; an empty
    # ancestor page keeps the element's name. The title is used for the
    # heading, the tab and the sidebar.
    def test_the_page_titles
      s = render_fixture("titles")
      cases = [
        ["T/titled", "Element: titled", "Element: titled"],
        ["T/plain1", "untitled-1", "untitled-1"],
        ["T/plain2", "untitled-2", "untitled-2"],
        ["T/dupA", "Same", "Same"],
        ["T/dupB", "Same-2", "Same-2"],
        # the first representation has no title; the second gives it
        ["T/two", "Second", "Second"],
        # inherited: the title is resolved on the usage's page
        ["T/u", "Element: u", "Element: u"],
        # the heading keeps inline markup; the tab and sidebar do not
        ["T/markup", "A <strong>bold</strong> &lt;thing&gt;", "A bold &lt;thing&gt;"]
      ]
      cases.each do |(dir, h1, tab)|
        assert_contains(s, "#{dir}/index.html",
                        "<h1>#{h1}</h1>", "<title>#{tab} — #{Site::LandingTitle}</title>")
        assert_contains(s, "index.html", ">#{tab}</a>")
      end
      # titles after the one that names the page stay in their bodies
      # (PG-10): the title-giving representation shows no title of its
      # own, a later one keeps its document title.
      two = s.files["T/two/index.html"].split('<section class="rep">')
      assert_equal 4, two.length, "the page has three representations"
      refute_includes two[2], "<h1>", "the title-giving representation repeats its title"
      assert_includes two[2], "Second body."
      assert_includes two[3], "<h1>Third</h1>"
      # the empty package page keeps the element name (PG-6)
      assert_contains(s, "T/index.html", "<h1>T</h1>")
    end

    # PG-8, PG-9: a representation body's AsciiDoc header is the page's
    # title — the title resolved on the usage's page when the
    # representation is inherited (the // notes in the fixture state the
    # expectations).
    def test_rep_headers_are_the_page_titles      m = load_fixture("repheader")
      t = Tree.build(model: m)
      res = Render.tree(t, Render::Options.defaults)
      cases = [
        ["H::Parts::Wheel", "Round wheel, &lt; 4 kg"],
        ["H::Parts::w", "Round wheel, &lt; 4 kg-2"], # a sibling with the same title (PG-9)
        ["H::Parts::Cap", "A cap"],
        ["H::Parts::Bolt", "untitled-1"], # no header: the untitled name (PG-8)
        ["H::Iface::Box::p", "The port"],
        ["H::Iface::i1", "The main interface"]
      ]
      cases.each do |(qualified_name, want)|
        n = t.pages.find { |n| n.qualified_name == qualified_name }
        flunk("no page for #{qualified_name}") unless n
        assert_equal want, res.pages[n].title.text, qualified_name
      end
    end

    # DP-3's payload contract (the index payload, DS-6): the tree as the
    # sidebar reads it — the assigned titles (PG-8, PG-9) as plain
    # text, the icons, the site-root hrefs — with every page's manifest
    # fields (element, PT-7's file/line) and its representations'
    # bodies, the render inputs. The wire form is pinned for one page,
    # the usage's: its representation is the inherited one (MC-3).
    def test_the_index_payload
      m = load_fixture("titles")
      t = Tree.build(model: m)
      ctx = Render.context(t, Render::Options.defaults, [])
      payload = Site.index_payload(tree: t, index: ctx.index, assigned: ctx.assigned,
                                   title: Site::LandingTitle, model_hash: m.model_hash)
      assert_equal m.model_hash, payload[:modelHash]
      assert_equal Site::LandingTitle, payload[:title]
      assert_equal "index.html", payload[:landing]
      # the tree: the package page, then its children in tree order
      assert_equal ["T"], payload[:tree].map { |n| n[:key] }
      root = payload[:tree].first
      assert_equal "T", root[:name]
      assert_equal "T", root[:element]
      assert_equal "T/index.html", root[:href]
      assert_equal "empty", root[:classes]
      assert_empty root[:own]
      refute root.key?(:file), "the empty ancestor page has no location (PT-7)"
      kids = root[:children]
      assert_equal %w[T/titled T/plain1 T/plain2 T/dupA T/dupB T/two T/u T/markup],
                   kids.map { |n| n[:key] }
      # the assigned titles, plain text
      assert_equal "Element: titled", kids[0][:title]
      assert_equal "untitled-1", kids[1][:title]
      assert_equal "Same", kids[3][:title]
      assert_equal "Same-2", kids[4][:title]
      assert_equal "Second", kids[5][:title]
      assert_equal "Element: u", kids[6][:title]
      assert_equal "A bold <thing>", kids[7][:title]
      # the manifest fields (PT-7): the file and the line of the page's
      # first representation
      assert_equal [File.join(FIXTURES, "titles", "titles.sysml"), 5], [kids[0][:file], kids[0][:line]]
      assert_equal [File.join(FIXTURES, "titles", "titles.sysml"), 5], [kids[6][:file], kids[6][:line]]
      # no icons on these pages
      kids.each { |n| refute n.key?(:glyph), n[:key] }

      # the wire contract, one page: the usage's, whose representation
      # is the inherited one
      u = kids[6]
      titled = kids[0]
      wire = JSON.parse(JSON.generate(payload))
      assert_equal({
                     "title" => "Element: u",
                     "name" => "u",
                     "key" => "T/u",
                     "href" => "T/u/index.html",
                     "element" => "T::u",
                     "id" => u[:id],
                     "file" => File.join(FIXTURES, "titles", "titles.sysml"),
                     "line" => 5,
                     "own" => [],
                     "inherited" => [
                       { "id" => u[:inherited][0][:id], "owner" => titled[:id],
                         "body" => "= Element: sysml-name:[]\n\nTitled body.\n" }
                     ]
                   }, wire["tree"][0]["children"][6])
    end

    # The dynamic preview's shell: the canonical link (CFG-5) when a
    # base URL is set — the branch a bare call once missed (the escape
    # bug the driver test's empty base_url never reached).
    def test_the_shell_carries_the_canonical_link_when_a_base_url_is_set
      m = load_fixture("smoke")
      t = Tree.build(model: m)
      ctx = Render.context(t, Render::Options.defaults, [])
      site = Site.dynamic_site(tree: t, index: ctx.index, assigned: ctx.assigned,
                               title: "", base_url: "https://example.com/docs",
                               model_hash: m.model_hash)
      html = site.files.fetch("index.html")
      assert_includes html, '<link rel="canonical" href="https://example.com/docs/">'
      assert_includes html, "<title>Model documentation</title>"
    end

    # MC-25: the figure pages' asset ships with the index — the
    # payload's bodies are the raw representations, and the markers are
    # the raw text's: the fig macro, and the view macro's mermaid
    # renderer. A site whose pages carry no figure writes none; the
    # figs fixture's pages do, and the asset is among the files before
    # any page renders (the shell may draw a figure the endpoint never
    # rendered).
    def test_the_index_payload_ships_mermaid_when_a_page_carries_a_figure
      m = load_fixture("figs")
      t = Tree.build(model: m)
      ctx = Render.context(t, Render::Options.defaults, [])
      site = Site.dynamic_site(tree: t, index: ctx.index, assigned: ctx.assigned,
                               title: "", base_url: "", model_hash: m.model_hash)
      assert site.files.key?("assets/mermaid.min.js"), "the figs fixture's figure pages ship the asset"

      m2 = load_fixture("titles")
      t2 = Tree.build(model: m2)
      ctx2 = Render.context(t2, Render::Options.defaults, [])
      site2 = Site.dynamic_site(tree: t2, index: ctx2.index, assigned: ctx2.assigned,
                                title: "", base_url: "", model_hash: m2.model_hash)
      refute site2.files.key?("assets/mermaid.min.js"), "no figure, no asset"
    end

    # CFG-5: canonical joins the base URL and a page's folder, escaping
    # its segments as the pages' links do; no base URL, no canonical.
    def test_canonical
      cases = [
        ["https://example.com", "", "https://example.com/"],
        ["https://example.com/", "", "https://example.com/"],
        ["https://example.com/docs", "Model/pd", "https://example.com/docs/Model/pd/"],
        ["https://example.com/docs/", "Model/pd", "https://example.com/docs/Model/pd/"],
        ["https://example.com", "A/b c", "https://example.com/A/b%20c/"]
      ]
      cases.each do |(base, dir, want)|
        assert_equal want, Site::Layout.canonical(base, dir)
      end
      assert_equal "", Site::Layout.canonical("", "A")
    end

    # CFG-4, CFG-5: the site's title is the landing page's heading and
    # every tab's suffix; the base URL puts a canonical link on every
    # page, and links between pages stay relative.
    def test_options_title_and_canonical
      options = Site::Options.new(title: "Model docs", base_url: "https://example.com/docs/", page: nil)
      s = render_fixture("smoke", options:)
      assert_contains(s, "index.html",
                      "<h1>Model docs</h1>",
                      '<a class="home" href="index.html" aria-current="page">Model docs</a>',
                      '<link rel="canonical" href="https://example.com/docs/">')
      assert_contains(s, "Model/aaaa/index.html",
                      "<title>Element: aaaa — Model docs</title>",
                      '<link rel="canonical" href="https://example.com/docs/Model/aaaa/">')
      # links between pages stay relative (PT-1, CFG-5)
      assert_includes s.files["Model/aaaa/index.html"], 'href="../index.html"'
      # without a base URL no page carries a canonical link
      s = render_fixture("smoke")
      s.files.each_key do |file|
        next unless file.end_with?("index.html")

        refute_includes s.files[file], "canonical", file
      end
    end

    # SB-2, SB-3, SB-6: the sidebar shows the whole tree, every element
    # linking to its page; the current page is marked; a branch is a
    # details whose summary carries the link, open on the current page's
    # path by default and closed elsewhere; a leaf is a plain link.
    def test_the_sidebar_branches
      s = render_fixture("smoke")
      assert_contains(s, "Model/aaaa/index.html",
                      # the branch the page is on is open
                      %(<details data-branch="Model" open><summary><a href="../index.html">Model</a>),
                      # the current page's link is marked
                      %(<li><a href="index.html" aria-current="page">Element: aaaa</a>))
      assert_contains(s, "Model/index.html",
                      %(<details data-branch="Model" open><summary><a href="index.html" aria-current="page">Model</a>))
      # the landing page: the branch is there, closed
      assert_contains(s, "index.html", '<details data-branch="Model"><summary>')
      # a leaf is no branch of its own
      refute_includes s.files["Model/aaaa/index.html"], 'data-branch="Model/aaaa"'
      # the sorting script (SB-4) and the resize strip (SB-5) are on
      # every page
      assert_contains(s, "Model/aaaa/index.html",
                      "<script src=\"../../assets/sort.js\" defer></script>",
                      'class="sidebar-resize"')
    end

    # SB-6, SB-10: the page carries its tree as data for the browser's
    # tree widget beside the markup, the filter input for it (hidden
    # without the script), and the widget's script and stylesheet; the
    # widget's files go with every site — the tree is on every page.
    def test_the_page_carries_the_tree_data_and_the_widget
      s = render_fixture("smoke")
      assert_contains(s, "Model/aaaa/index.html",
                      %(<input class="sidebar-filter" type="search" placeholder="Filter…" aria-label="Filter the page tree">),
                      %(<script type="application/json" id="sysml-tree-data">),
                      %(<script src="../../assets/wunderbaum.umd.min.js" defer></script>),
                      %(<link rel="stylesheet" href="../../assets/wunderbaum.css">))
      %w[wunderbaum.umd.min.js wunderbaum.css wunderbaum.LICENSE
         bootstrap-icons.woff2 bootstrap-icons.LICENSE].each do |name|
        assert s.files.key?("assets/#{name}"), "assets/#{name} is not shipped"
      end
      css = s.files["assets/layout.css"]
      assert_includes css, ".sidebar-js .sidebar-filter"
      assert_includes css, ".sidebar-js .sidebar-names" # the names knob (SB-11)
      assert_includes css, "bootstrap-icons" # the expander chevrons' font (SB-6)
      js = s.files["assets/sidebar.js"]
      assert_includes js, "new mar10.Wunderbaum"
      assert_includes js, "isFilterActive"
      assert_includes js, "sidebar-names" # the knob's key and button (SB-11)
      assert_includes js, "highlightLabel" # the match highlight, escaped (SB-10)
    end

    # SB-1..3, SB-6: the tree data is the markup's same items — the
    # title (plain text: the browser writes it as text, so it arrives
    # unescaped), the item's site path as key — the state the browser
    # remembers the branches by — the page's link, the current page
    # marked, the server default open on the current page's path — and
    # an empty ancestor carries the empty class the markup's li does.
    def test_the_tree_data_describes_the_tree
      s = render_fixture("smoke")
      doc = JSON.parse(tree_data_of(s, "Model/aaaa/index.html"))
      model = doc.find { |n| n["key"] == "Model" }
      assert_equal "Model", model["title"]
      assert model["expanded"]
      assert_equal "empty", model["classes"]
      refute model["active"]
      aaaa = model["children"].find { |n| n["key"] == "Model/aaaa" }
      assert_equal "Element: aaaa", aaaa["title"]
      assert_equal "aaaa", aaaa["name"] # SB-11: the names knob's label
      assert aaaa["active"]
      assert_equal "index.html", aaaa["href"]
      refute aaaa.key?("expanded") # a leaf is no branch of its own
    end

    # SB-11: the tree data carries each item's element name beside the
    # title — what the names toggle shows — and an unnamed element its
    # Unnamed fallback; the server's markup (the no-JS form) keeps the
    # titles.
    def test_the_tree_data_carries_the_element_names
      s = render_fixture("smoke")
      doc = JSON.parse(tree_data_of(s, "Model/aaaa/index.html"))
      nodes = tree_data_nodes(doc)
      assert nodes.all? { |n| n.key?("name") }, "an item carries no name"
      model = nodes.find { |n| n["key"] == "Model" }
      assert_equal "Model", model["name"]
      aaaa = nodes.find { |n| n["key"] == "Model/aaaa" }
      assert_equal "aaaa", aaaa["name"]
      # The no-JS markup shows the titles, not the names: the knob is
      # the script's to work.
      page = s.files.fetch("Model/aaaa/index.html")
      assert_includes page, ">Element: aaaa</a>"
      refute_includes page, "<button class=\"sidebar-names\" type=\"button\" aria-pressed=\"false\">aaaa</button>"
      assert_includes page,
                      '<button class="sidebar-names" type="button" aria-pressed="false" title="Show the tree\'s items by element name instead of page title">Show names</button>'
    end

    # A title's `<` is escaped as \u003c in the JSON document, so a
    # title cannot end the script element the data is read from; the
    # parsed title is the title's plain text.
    def test_the_tree_data_escapes_lt_and_unescapes_the_title
      File.write(File.join(@dir, "lt.sysml"), <<~'SYSML')
        package LT {
          part def W {
            rep language "adoc" /* = A<B & C
            Wheels.
            */
          }
        }
      SYSML
      publish
      json = tree_data_text(File.read(File.join(@out, "LT", "W", "index.html")))
      assert_includes json, '\u003c'
      w = tree_data_nodes(JSON.parse(json)).find { |n| n["key"] == "LT/W" }
      assert_equal "A<B & C", w["title"]
    end

    # tree_data_nodes is a tree data document's nodes, depth first.
    def tree_data_nodes(doc)
      doc.flat_map { |n| [n, *tree_data_nodes(n.fetch("children", []))] }
    end

    def tree_data_of(s, file)
      tree_data_text(s.files.fetch(file))
    end

    def tree_data_text(page)
      page[/id="sysml-tree-data">(.*?)<\/script>/m, 1]
    end

    # SB-7, SB-8: the sidebar shows a page's Publisher icon before its
    # title — the ligature name in the font the model named, with its
    # colour, or the fallback glyph — and the icon fonts, with their
    # licences, go with the site only when a page shows an icon in them.
    def test_the_sidebar_icons
      s = render_fixture("icons")
      assert_contains(s, "Icons/Wheel/index.html",
                      # the current page's own icon, with its colour
                      '<a href="index.html" aria-current="page"><span class="icon icon-font" aria-hidden="true" style="color: #0f62fe">settings</span>Wheels</a>',
                      # an inherited one, on a page that does not own the annotation
                      '<a href="../front/index.html"><span class="icon icon-font" aria-hidden="true" style="color: #0f62fe">settings</span>Wheels-2</a>',
                      # a name another icon font has, in that family
                      '<a href="../custom/index.html"><span class="icon icon-font" aria-hidden="true" style="font-family: Font Awesome 6 Free">fa-house</span>Wheels',
                      # the fallback glyph, in no icon font
                      '<a href="../broken/index.html"><span class="icon icon-fallback" aria-hidden="true">💩</span>Wheels',
                      # a Material Symbols name, in the font the site ships for it (SB-8)
                      '<a href="../Building/index.html"><span class="icon icon-symbols" aria-hidden="true" style="color: #0f62fe">brick</span>Buildings',
                      # a page with no Publisher has no icon before its title
                      '<a href="../index.html">Icons</a>')
      # the icon fonts go with a site that shows an icon, with their licences
      assert s.files["assets/material-icons.woff2"], "the icons font is missing"
      assert s.files["assets/material-icons.LICENSE"], "the icons licence is missing"
      assert s.files["assets/material-symbols.woff2"], "the symbols font is missing"
      assert s.files["assets/material-symbols.LICENSE"], "the symbols licence is missing"
      # a site with only Material Icons icons carries that font and not
      # the Symbols one
      legacy = render_fixture("icons-legacy")
      assert legacy.files["assets/material-icons.woff2"], "a site with Material Icons icons carries no icons font"
      refute legacy.files["assets/material-symbols.woff2"], "a site without a symbols icon carries the symbols font"
    end

    # MC-25: a page whose representation shows a figure loads the site's
    # mermaid.min.js, which draws it; pages without a figure, and the
    # landing page, load nothing, and the site carries the asset only
    # when a figure needs it.
    def test_mermaid_loads_on_figure_pages
      s = render_fixture("figs")
      assert s.files["assets/mermaid.min.js"], "the site carries no mermaid.min.js though a page shows a figure"
      assert_contains(s, "F/vehicle/index.html", '<script src="../../assets/mermaid.min.js" defer></script>')
      refute_includes s.files["index.html"], "mermaid.min.js", "the landing page loads mermaid"
      refute_includes s.files["F/index.html"], "mermaid.min.js", "a page without a figure loads mermaid"
    end
  end
end
