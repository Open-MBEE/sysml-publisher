# Copyright 2026 Petr Mukhachev
# SPDX-License-Identifier: Apache-2.0

# The dynamic preview's driver (PLAN.md): build_index and render_page,
# the entry points beside publish — the index built whole and served
# with the shell (the pages never written), one page rendered on demand
# over the context the index build shares, the failure rules the
# publish's (CLI-11: a first failure fails the preview, a later one
# keeps the last good index — whose model stays open, so the served
# pages still render). The driver runs here under real Ruby against the
# real service, the plain-Ruby path the WASM engine's own.
require_relative "test_helper"

module SysmlPublisher
  class PreviewDriverTest < Minitest::Test
    DRIVER = File.expand_path("../editors/vscode/ruby/pipeline.rb", __dir__)
    VSCODE_RUBY = File.expand_path("../editors/vscode/ruby", __dir__)

    # The driver reads its settings from ENV once, at require. The
    # records go to the stdout the driver's logger took — a StringIO the
    # tests read, in place of the console.
    def self.load_driver_once
      return if @loaded

      @site = Dir.mktmpdir("preview-driver-site")
      @model = Dir.mktmpdir("preview-driver-model")
      ENV["SYSML_API"] = Servicetest.api
      ENV["SYSML_MODEL_DIR"] = @model
      ENV["SYSML_SITE_DIR"] = @site
      ENV["SYSML_TITLE"] = ""
      ENV["SYSML_BASE_URL"] = ""
      ENV["SYSML_PREVIEW_URL"] = ""
      ENV["SYSML_MACROS_DIR"] = ""
      ENV["SYSML_VERBOSE"] = ""
      @records = StringIO.new
      $LOAD_PATH.unshift(VSCODE_RUBY) unless $LOAD_PATH.include?(VSCODE_RUBY)
      orig = $stdout
      $stdout = @records
      require DRIVER
      $stdout = orig
      @loaded = true
    end

    class << self
      attr_reader :site, :model, :records
    end

    def setup
      self.class.load_driver_once
      reset_state
      fresh_model
      fresh_site
      # The extension host's boot: a previous test's browser boot (M2's
      # parity, write_site false) must not leak — Core is the module
      # state both boots share.
      host_boot
    end

    def teardown
      # a broken model a test wrote is taken back, whatever it did
      File.delete(File.join(self.class.model, "bad.sysml")) if File.exist?(File.join(self.class.model, "bad.sysml"))
    end

    # reset_state is a restart's forgetting (EX-6): the serving state
    # goes, the client stays.
    def reset_state
      st = SysmlPreview::STATE
      st[:model]&.close
      st.update(model: nil, tree: nil, ctx: nil, hash: nil, page_cache: nil,
                contents: nil, pages: nil)
    end

    # fresh_model copies the titles fixture into the driver's model
    # folder, whatever a previous test left there.
    def fresh_model
      dir = self.class.model
      FileUtils.rm_r(dir)
      FileUtils.mkdir_p(dir)
      Dir.children(File.join(FIXTURES, "titles")).each do |f|
        FileUtils.cp(File.join(FIXTURES, "titles", f), dir)
      end
    end

    def fresh_site
      dir = self.class.site
      FileUtils.rm_r(dir) if Dir.exist?(dir)
    end

    def records_since(mark)
      self.class.records.string[mark..]
    end

    def mark
      self.class.records.string.length
    end

    def build(n, auto = false)
      SysmlPreview.build_index(n, auto)
    end

    def page(qn, v: nil, force: false)
      JSON.parse(SysmlPreview.render_page(qn, v:, force:))
    end

    # The shell's site: the landing page is the shell, the assets carry
    # the controller, the payload is index.json, the manifest is
    # site.json, the marker is there — and the pages are never written:
    # every page path is the shell's (PLAN.md).
    # host_boot re-inits Core the extension host's boot does —
    # write_site true — with the run's records capture as the logger's
    # stdout, which Core.init takes at boot.
    def host_boot
      with_records_stdout do
        SysmlPreview::Core.init(driver_env, write_site: true)
      end
    end

    # browser_boot re-inits Core the worker's boot does — write_site
    # false — with the run's records capture as the logger's stdout,
    # which Core.init takes at boot.
    def browser_boot
      with_records_stdout do
        SysmlPreview::Core.init(driver_env, write_site: false)
      end
    end

    def with_records_stdout
      orig = $stdout
      $stdout = self.class.records
      begin
        yield
      ensure
        $stdout = orig
      end
    end

    # driver_env is the settings hash the browser's boot init reads —
    # the same values the extension host's ENV carries.
    def driver_env
      {
        "SYSML_API" => Servicetest.api,
        "SYSML_MODEL_DIR" => self.class.model,
        "SYSML_SITE_DIR" => self.class.site,
        "SYSML_TITLE" => "",
        "SYSML_BASE_URL" => "",
        "SYSML_PREVIEW_URL" => "",
        "SYSML_MACROS_DIR" => "",
        "SYSML_VERBOSE" => ""
      }
    end

    def test_the_index_build_writes_the_shell_and_not_the_pages
      assert_equal "ok", build(1)
      files = Dir.glob(File.join(self.class.site, "**", "*"), File::FNM_DOTMATCH)
                 .select { |p| File.file?(p) }.map { |p| p.delete_prefix("#{self.class.site}/") }
                 .reject { |p| p.start_with?("assets/") }.sort
      assert_equal [".sysml-publish", "index.html", "index.json", "site.json"], files
      assert File.file?(File.join(self.class.site, "assets", "preview.js"))
      refute Dir.exist?(File.join(self.class.site, "T")), "the pages are never written"

      # the shell: the model hash for the page endpoint's versioning, the
      # tree data with the hrefs from the site root absolute
      html = File.read(File.join(self.class.site, "index.html"))
      hash = JSON.parse(File.read(File.join(self.class.site, "index.json")))["modelHash"]
      assert_includes html, %(data-model-hash="#{hash}")
      assert_includes html, "/T/u/index.html"
      assert_includes html, "<title>Model documentation</title>"

      # the manifest (PT-7): one entry per page in tree order, located
      manifest = JSON.parse(File.read(File.join(self.class.site, "site.json")))
      assert_equal "index.html", manifest.fetch("landing")
      assert_equal 9, manifest.fetch("pages").length
      u = manifest.fetch("pages").find { |p| p["element"] == "T::u" }
      assert_equal "T/u/index.html", u.fetch("href")
      assert_equal File.join(self.class.model, "titles.sysml"), u.fetch("file")

      # the payload: the model hash, the tree, the usage's inherited body
      payload = JSON.parse(File.read(File.join(self.class.site, "index.json")))
      u_node = payload["tree"][0]["children"].find { |n| n["key"] == "T/u" }
      assert_equal "T::u", u_node["element"]
      assert_empty u_node["own"]
      assert_equal "= Element: sysml-name:[]\n\nTitled body.\n", u_node["inherited"][0]["body"]
    end

    # EX-6's skip, the index build's own: a watcher trigger whose watched
    # contents are as the last attempt saw them is `index unchanged`.
    def test_a_watcher_rebuild_with_unchanged_contents_is_skipped
      assert_equal "ok", build(1)
      assert_equal "unchanged", build(2, true)
    end

    # One page rendered on demand over the context the index build
    # shares: the answer the whole render's page is (the assigned title,
    # the inherited representation's body, the page's own warnings) —
    # rendered once, cached, re-rendered on the update command's word.
    def test_a_page_is_rendered_on_demand_and_cached
      assert_equal "ok", build(1)
      answer = page("T::u")
      assert_equal "ok", answer.fetch("status")
      pg = answer.fetch("page")
      assert_equal "T::u", pg.fetch("qualifiedName")
      assert_equal "Element: u", pg.fetch("title").fetch("text")
      assert_empty pg.fetch("own")
      assert_includes pg.fetch("inherited")[0], "Titled body."
      before = mark
      assert_equal "ok", page("T::u").fetch("status")
      refute_includes records_since(before), "page rendered", "the cache answered"
      assert_equal "ok", page("T::u", force: true).fetch("status")
      assert_includes records_since(before), "page rendered"
    end

    # CLI-13's rules, the page render's: an unknown name is reported and
    # the attempt failed; a pageless element warns and answers no page.
    def test_an_unknown_name_and_a_pageless_element_are_reported
      assert_equal "ok", build(1)
      before = mark
      answer = page("T::Nope")
      assert_equal "failed", answer.fetch("status")
      assert_includes records_since(before), "page update failed"
      before = mark
      answer = page("T")
      assert_equal "noPage", answer.fetch("status")
      assert_includes records_since(before), "no page generated"
    end

    # The versioning: a shell whose hash is not the served one is stale;
    # the answer says so and the shell reloads, the index as it now is.
    def test_a_stale_shell_is_answered_stale
      assert_equal "ok", build(1)
      assert_equal "stale", page("T::u", v: "old").fetch("status")
      assert_equal "ok", page("T::u", v: SysmlPreview::STATE[:hash]).fetch("status")
    end

    # PLAN.md's parity gate, the Ruby half: the browser's boot —
    # write_site false, the same model and settings — renders the same
    # page the site-writing boot's does. The two boots run the same
    # Core; the deep equality is what the spike's browser run has to
    # reproduce.
    def test_the_browser_boot_renders_the_same_page
      assert_equal "ok", build(1)
      served = page("T::u")
      served_doc = served.fetch("page")
      browser_boot
      assert_equal "ok", build(1)
      browser = page("T::u")
      assert_equal served.fetch("status"), browser.fetch("status")
      assert_equal served_doc, browser.fetch("page")
    end

    # MC-25: the figure pages' asset is written when a page's render
    # asks for it, once — the titles fixture shows no figure, and the
    # mermaid.min.js is not among the site's files until one does.
    def test_the_mermaid_asset_is_written_when_a_page_asks
      assert_equal "ok", build(1)
      refute File.file?(File.join(self.class.site, "assets", "mermaid.min.js")),
             "no figure, no mermaid"
      # a figure page: the fixture's model gains one through the
      # metadata's own? No — the figs fixture is a different model; the
      # driver's model folder is the driver's to change.
      FileUtils.cp(File.join(FIXTURES, "figs", "figs.sysml"), self.class.model)
      assert_equal "ok", build(2, false)
      answer = nil
      Dir.children(self.class.model).each do |f|
        next unless File.basename(f, ".sysml") == "figs"

        # the figs fixture's figure page's qualified name, resolved from
        # the payload rather than assumed
        payload = JSON.parse(File.read(File.join(self.class.site, "index.json")))
        figure = payload["tree"].flat_map do |n|
          [n, *(n["children"] || [])]
        end.find { |n| n["own"].any? { |r| r["body"].include?("sysml-fig") } }
        answer = page(figure["element"]) if figure
      end
      assert_equal "ok", answer.fetch("status"), "the figure page rendered"
      assert File.file?(File.join(self.class.site, "assets", "mermaid.min.js")),
             "the figure page's render wrote the asset"
    end

    # CLI-11: a failed rebuild keeps the last good index — the site's
    # files as they were, and the served pages still rendering (the
    # model of the last good build stays open).
    def test_a_failed_rebuild_keeps_the_served_index
      assert_equal "ok", build(1)
      shell = File.read(File.join(self.class.site, "index.html"))
      File.write(File.join(self.class.model, "bad.sysml"), "package B { part = }")
      before = mark
      assert_equal "failed", build(2, false)
      assert_includes records_since(before), "model error"
      assert_includes records_since(before), "republishing failed"
      assert_equal shell, File.read(File.join(self.class.site, "index.html"))
      assert_equal "ok", page("T::u").fetch("status")
    end

    # The first build's failure fails the preview: nothing written (the
    # CLI-11 rule the dynamic preview's index follows).
    def test_a_failed_first_build_writes_nothing
      File.write(File.join(self.class.model, "bad.sysml"), "package B { part = }")
      before = mark
      assert_equal "failed", build(1)
      assert_includes records_since(before), "publishing failed"
      refute Dir.exist?(self.class.site), "nothing was written"
    end
  end
end
