# Copyright 2026 Petr Mukhachev
# SPDX-License-Identifier: Apache-2.0

# pipeline_shared.rb — the publish and render loop both drivers run
# (PLAN.md): the extension host's WASM engine (pipeline.rb) and the
# webview worker's browser engine (page_renderer.rb) are the same code
# over different boots. Core.init reads the settings from an ENV-like
# hash the boot passes — the WASI environment in either host — and the
# write_site flag says whether the site folder is written: the
# extension host's engine writes it (the CLI-11 rules, the marker, the
# staged swap), the browser's does not (the pages answer from the
# extension's server; the browser renders pages, it does not serve
# them). Every message one NDJSON record on stdout in the CLI's shape
# (CLI-6), so the extension parses both hosts' output with the parser
# it uses for the command line's runs.
#
# The workspace folder is preopened at /workspace; paths below are
# workspace-relative, exactly as the command line's cwd-relative ones
# are, so the manifest's file entries and the diagnostics' locations
# resolve the same way. A settings change is a restart (a fresh boot
# re-reads them), the way a restarted run re-reads its config file.
#
# Publish rules (EX-6) are the CLI's own (CLI-11): a successful publish
# writes the site and reports `site published` (first) or `site
# republished` (after); a failed republish writes nothing and keeps the
# published site, reporting its model errors as `model error` records
# and `republishing failed`; a first publish that fails reports
# `publishing failed` and the site is never shown as served. A
# watcher-triggered republish whose watched contents are as the last
# attempt saw them is skipped: `site unchanged`, nothing dialed, nothing
# written (EX-6). Only a report, never a raise: the VM lives across
# publishes, and the extension's failure state comes from the records.

require "json"

module SysmlPreview
  module Core
    class << self
      attr_reader :api, :model_dir, :site_dir, :title, :base_url, :preview_url,
                  :macros_dir, :verbose, :logger, :write_site, :client_renderer
    end

    # init reads the settings from env (the WASI environment, either
    # host's), builds the logger and the views' procs, and resets the
    # state a restart forgets. write_site is the extension host's to
    # set true; the browser's boot sets it false (the site is the
    # extension's server's, PLAN.md).
    def self.init(env, write_site: true)
      @api = env.fetch("SYSML_API")
      @model_dir = env["SYSML_MODEL_DIR"].to_s
      @site_dir = env["SYSML_SITE_DIR"].to_s
      # The title the config file named, or the site's own default (CFG-4).
      @title = env["SYSML_TITLE"].to_s.empty? ? "Model documentation" : env["SYSML_TITLE"].to_s
      @base_url = env["SYSML_BASE_URL"].to_s
      @preview_url = env["SYSML_PREVIEW_URL"].to_s
      # The views' procs (EX-9, EX-10): the engine runs no programs, so
      # without a bridge dot's layout fails naming the way out and a
      # drawio rendering is its source; the service-written renderers
      # (mermaid, plantuml, d2) render through the service. With the
      # bridge (its address by ENV — the extension host's loopback
      # server, or the browser's same-origin proxy at /bridge), dot and
      # drawio render through it.
      @views_procs = if env["SYSML_RENDER_BRIDGE"].to_s.empty?
                       SysmlPublisher::Views::NoPrograms.new
                     else
                       SysmlPreview::Bridge.new(env.fetch("SYSML_RENDER_BRIDGE"))
                     end
      # The workspace's plugins directory (EX-7): every .rb in it,
      # sorted, is a user macros file (CLI-10, MC-35); none when the
      # directory is absent.
      @macros_dir = env["SYSML_MACROS_DIR"].to_s
      # The verbose setting (CLI-6's -v): the engine's DEBUG records
      # join the stream when it is set.
      @verbose = env["SYSML_VERBOSE"] == "1"
      # The run's logger (CLI-6): the JSON formatter over stdout, the
      # same record shape the driver's own log writes, so the packages'
      # records interleave with it.
      @logger = SysmlPublisher::Log.new(
        $stdout,
        level: @verbose ? Logger::DEBUG : Logger::INFO,
        formatter: SysmlPublisher::Formatters::Json
      )
      @write_site = write_site
      # The client renderer's flag (M2, PLAN.md): what the shell's
      # controller reads — "browser" boots the worker and renders there,
      # anything else fetches from the page endpoint.
      @client_renderer = env["SYSML_CLIENT_RENDERER"].to_s
      STATE.clear
      STATE.update(client: nil, contents: nil, pages: nil, model: nil,
                   tree: nil, ctx: nil, hash: nil, page_cache: nil)
    end

    # The state kept across publishes and page renders (EX-6, EX-11;
    # the VM lives, so module-level state does too): the client the
    # publishes dial through, the watched contents the last attempt saw
    # (a skip's key), the pages array of the manifest the last full
    # publish wrote (the static path's), and — the dynamic mode's
    # (PLAN.md) — the open model (a page's render reads it), the tree,
    # the render context, the model hash the versioning keys on, and
    # the pages' rendered cache. A restart forgets all of it.
    STATE = { client: nil, contents: nil, pages: nil, model: nil, tree: nil,
              ctx: nil, hash: nil, page_cache: nil }

    # log is one NDJSON record (CLI-6): the level, a UTC time, the
    # message, and the keywords' values as they are — the run logger's
    # own, so the driver's records and the packages' interleave on one
    # stream in one shape.
    def self.log(level, msg, **keywords)
      @logger.public_send(level, msg, **keywords)
    end

    def self.duration(from)
      "#{((Process.clock_gettime(Process::CLOCK_MONOTONIC) - from) * 1000).round(2)}ms"
    end

    def self.started_at
      Process.clock_gettime(Process::CLOCK_MONOTONIC)
    end

    # macros_files is the plugins to load this publish: every .rb under
    # the plugins directory, sorted, so the run is deterministic (the
    # walk ModelFolder reads, CLI-2). The files are re-read every
    # publish, so a change to them is picked up the way a model change
    # is — the extension's watcher watches the plugins with the model.
    def self.macros_files
      return [] if @macros_dir.empty? || !File.directory?(@macros_dir)

      Dir[File.join(@macros_dir, "**", "*.rb")].sort
    end

    # ProgressLogger is the render's logger in the static publish: the
    # renderer's per-page record (`page converted`, DEBUG in the CLI's
    # run, CLI-6) is the publish's progress here, so it is promoted to
    # INFO — the pages completing show without the verbose setting.
    class ProgressLogger
      def initialize(to)
        @to = to
      end

      def debug(message = nil, **keywords, &block)
        return @to.info(message, **keywords, &block) if message == "page converted"

        @to.debug(message, **keywords, &block)
      end

      %i[info warn error].each do |level|
        define_method(level) do |message = nil, **keywords, &block|
          @to.public_send(level, message, **keywords, &block)
        end
      end
    end

    # publish publishes the model once and reports it. n is the attempt
    # number: 1 is the preview's first publish, whose success may serve;
    # every later one is a republish of a served site. auto marks a
    # republish the watcher asked for: such a publish is skipped when
    # the watched contents are as the last attempt saw them (EX-6). page
    # (EX-11) is the qualified name of the one element whose page the
    # publish generates (CLI-13's rules). It answers "ok" (the publish
    # ran), "unchanged" (skipped, EX-6), or "failed".
    def self.publish(n, auto = false, page = nil)
      stamps = watched_contents
      if auto && page.nil? && n > 1 && stamps && stamps == STATE[:contents]
        log("info", "site unchanged")
        return "unchanged"
      end
      STATE[:contents] = stamps if stamps

      started = started_at
      macros = macros_files
      log("info", "macros loaded", files: macros.length)
      model = SysmlPublisher::ModelFolder.new(
        dir: @model_dir, api: @api, logger: @logger,
        client: (STATE[:client] ||= SysmlPublisher::ConnectClient.new(@api))
      ).load
      model.warnings.each { |w| log("warn", "model warning", diagnostic: w) }

      tree = SysmlPublisher::Tree.build(model: model)
      tree.warnings.each { |w| log("warn", w) }
      stage = started_at

      only = nil
      if page
        only = tree.pages.find { |node| node.qualified_name == page }
        unless only
          log("warn", "page update failed", page: page,
              error: "no element of the model has this qualified name")
          return "failed"
        end
        unless only.documented?
          log("warn", "no page generated", element: page,
              reason: "the element has no AsciiDoc representation to show")
          return "ok"
        end
      end

      log("info", "page tree built", pages: only ? 1 : tree.pages.length,
          documented: tree.pages.count(&:documented?), duration: duration(stage))

      site = SysmlPublisher::Site.render(
        tree:, logger: ProgressLogger.new(@logger),
        views: SysmlPublisher::Views::InProcess.new(model:, procs: @views_procs),
        options: SysmlPublisher::Site::Options.new(title: @title, base_url: @base_url, page: only),
        macros:
      )
      site.macro_warnings.each do |w|
        kw = { page: w.page, macro: w.macro }
        kw[:location] = w.location unless w.location.empty?
        log("warn", w.message, **kw)
      end
      site.write(@site_dir, merge: !only.nil?)
      if only
        refresh_manifest!(site, only)
      else
        STATE[:pages] = manifest_pages(site)
      end

      log("info", "preview served", address: @preview_url) if n == 1 && !@preview_url.empty?
      published = { pages: only ? 1 : tree.pages.length,
                    landing: File.join(@site_dir, "index.html"),
                    queries: model.stats.queries, element_reads: model.stats.reads,
                    cache_hits: model.stats.hits, duration: duration(started) }
      published[:page] = only.qualified_name if only
      log("info", n == 1 ? "site published" : "site republished", **published)
      "ok"
    rescue SysmlPublisher::DiagnosticsError => e
      e.errors.each { |d| log("error", "model error", diagnostic: d) }
      if n == 1
        log("error", "publishing failed: the model has errors; nothing written", errors: e.errors.length)
      else
        log("warn", "republishing failed: the model has errors; the published site stays (CLI-11)",
            errors: e.errors.length)
      end
      "failed"
    rescue StandardError => e
      if n == 1
        log("error", "publishing failed; nothing written", error: e.message)
      else
        log("warn", "republishing failed; the published site stays (CLI-11)", error: e.message)
      end
      "failed"
    ensure
      model&.close if defined?(model)
    end

    # build_index builds the dynamic preview's index (PLAN.md): the model
    # parsed, the tree built whole, the macros and the plugins on the
    # registry, the index and the payload read, and — where write_site,
    # the extension host's — the site folder written with the shell, the
    # assets, index.json, the manifest and the marker; the pages are
    # never written. The browser's boot sets write_site false: the site
    # is the extension's server's, and the browser renders pages over
    # the context it builds here. n is the attempt number: 1 is the
    # preview's first build, whose failure fails the preview; auto marks
    # a watcher-triggered rebuild, skipped like a publish's (EX-6). The
    # failure rules are the publish's (CLI-11): a first failure fails
    # the preview, a later one keeps the last good index — whose model
    # stays open, so the served pages still render — while it reports.
    # It answers "ok", "unchanged" (skipped, EX-6), or "failed".
    def self.build_index(n, auto = false)
      stamps = watched_contents
      if auto && n > 1 && stamps && stamps == STATE[:contents]
        log("info", "index unchanged")
        return "unchanged"
      end
      STATE[:contents] = stamps if stamps

      started = started_at
      macros = macros_files
      log("info", "macros loaded", files: macros.length)
      model = nil
      begin
        model = SysmlPublisher::ModelFolder.new(
          dir: @model_dir, api: @api, logger: @logger,
          client: (STATE[:client] ||= SysmlPublisher::ConnectClient.new(@api))
        ).load
        model.warnings.each { |w| log("warn", "model warning", diagnostic: w) }

        tree = SysmlPublisher::Tree.build(model: model)
        tree.warnings.each { |w| log("warn", w) }
        stage = started_at

        # The context is the rendering the page renders share: the
        # registry with the macros and the plugins on it, the index (its
        # title macros run now — the plugins were loaded first), the
        # assigned titles, the Sources. The index build's warnings — a
        # failing title macro's, MC-19 — are this build's own, logged
        # with their fields apart (CLI-6); the diagnostics feed from
        # them.
        index_warnings = []
        ctx = SysmlPublisher::Render.context(
          tree,
          SysmlPublisher::Render::Options.new(logger: @logger, pages: nil,
                                              views: SysmlPublisher::Views::InProcess.new(model:, procs: @views_procs),
                                              macros:, page: nil),
          index_warnings
        )
        log("info", "page tree built", pages: tree.pages.length,
            documented: tree.pages.count(&:documented?), duration: duration(stage))
        index_warnings.each do |w|
          kw = { page: w.page, macro: w.macro }
          kw[:location] = w.location unless w.location.empty?
          log("warn", w.message, **kw)
        end

        if @write_site
          site = SysmlPublisher::Site.dynamic_site(
            tree:, index: ctx.index, assigned: ctx.assigned,
            title: @title, base_url: @base_url, model_hash: model.model_hash,
            client_renderer: @client_renderer
          )
          site.write(@site_dir)
        end

        # The serving state swaps in complete: the model stays open (a
        # page's render reads it), the previous one is released. A
        # failed build leaves the last good state serving.
        previous = STATE[:model]
        STATE[:model] = model
        STATE[:tree] = tree
        STATE[:ctx] = ctx
        STATE[:hash] = model.model_hash
        STATE[:page_cache] = {}
        model = nil # the state owns it now
        previous&.close

        log("info", "preview served", address: @preview_url) if n == 1 && !@preview_url.empty?
        log("info", n == 1 ? "index built" : "index rebuilt", pages: tree.pages.length,
            landing: File.join(@site_dir, "index.html"),
            queries: STATE[:model].stats.queries, element_reads: STATE[:model].stats.reads,
            cache_hits: STATE[:model].stats.hits, duration: duration(started))
        "ok"
      rescue SysmlPublisher::DiagnosticsError => e
        e.errors.each { |d| log("error", "model error", diagnostic: d) }
        if n == 1
          log("error", "publishing failed: the model has errors; nothing written", errors: e.errors.length)
        else
          log("warn", "republishing failed: the model has errors; the served index stays (CLI-11)",
              errors: e.errors.length)
        end
        "failed"
      rescue StandardError => e
        if n == 1
          log("error", "publishing failed; nothing written", error: e.message)
        else
          log("warn", "republishing failed; the served index stays (CLI-11)", error: e.message)
        end
        "failed"
      ensure
        model&.close # the attempt's own, when it failed before the state took it
      end
    end

    # render_page renders one page on demand (PLAN.md): the qualified
    # name resolved against the whole tree (CLI-13's rules — an unknown
    # name is reported and the attempt failed; a pageless element warns
    # and answers no page), the page rendered on the context the index
    # build shares, its PageResult the JSON the page endpoint answers.
    # v is the hash the asking shell carried: not the served one, the
    # shell is stale, and the answer says so (the shell reloads, the
    # index as it now is). force (the update command) drops the page's
    # cached rendering first. The answer is a JSON document:
    # {"status":"ok","page":...} | {"status":"stale"} |
    # {"status":"noPage"} | {"status":"failed","error":...}. Only a
    # report, never a raise: a failing render keeps the served page.
    def self.render_page(page, v: nil, force: false)
      return JSON.generate(status: "stale") if v && STATE[:hash] && v != STATE[:hash]

      tree = STATE[:tree]
      ctx = STATE[:ctx]
      unless tree && ctx
        log("warn", "page update failed", page: page, error: "no index is serving")
        return JSON.generate(status: "failed", error: "no index is serving")
      end
      node = tree.pages.find { |n| n.qualified_name == page }
      unless node
        log("warn", "page update failed", page: page,
            error: "no element of the model has this qualified name")
        return JSON.generate(status: "failed",
                             error: "no element of the model has this qualified name")
      end
      unless node.documented?
        log("warn", "no page generated", element: page,
            reason: "the element has no AsciiDoc representation to show")
        return JSON.generate(status: "noPage")
      end

      cache = STATE[:page_cache] ||= {}
      unless force
        cached = cache[page]
        return JSON.generate(status: "ok", page: cached) if cached
      end

      started = started_at
      pg = SysmlPublisher::Render.page(ctx, node)
      cache[page] = pg.as_json
      # The figure pages' asset (MC-25): written when a page's render
      # asks for it, once — where write_site; the browser has no site
      # folder, the shell draws the figures it fetches.
      SysmlPublisher::Site.write_mermaid(@site_dir) if @write_site && pg.needs_mermaid
      log("info", "page rendered", page: page, element: page, duration: duration(started))
      JSON.generate(status: "ok", page: pg.as_json)
    rescue StandardError => e
      log("warn", "rendering failed; the served page stays", element: page, error: e.message)
      JSON.generate(status: "failed", error: e.message)
    end

    # watched_contents is what the publishes watch (EX-6): the model
    # files' and the macros plugins' contents, by path — the same walks
    # the load reads (CLI-2's rules; the plugins EX-7's). Contents, not
    # stamps: a save that changes nothing skips, whatever the editor did
    # to the file's times. A folder that cannot be read answers nil, and
    # the caller publishes (the load will say why).
    def self.watched_contents
      files = begin
        SysmlPublisher::ModelFolder.model_files(@model_dir)
      rescue StandardError
        return nil
      end
      contents = {}
      files.each do |path|
        contents[path] = File.binread(path)
      rescue StandardError
        return nil
      end
      macros_files.each do |path|
        contents[path] = File.binread(path)
      rescue StandardError
        return nil
      end
      contents
    end

    # manifest_pages is the pages array of the manifest a publish wrote.
    def self.manifest_pages(site)
      JSON.parse(site.files.fetch("site.json")).fetch("pages")
    end

    # refresh_manifest! rewrites the manifest complete after a page
    # publish (EX-11): the published page's entry — the fresh location
    # among them — replaces its entry in the pages the last full publish
    # wrote (appended when the element is new since it), and the merged
    # manifest is written over the one-page manifest the layout laid
    # down, so the manifest on disk still describes every page the site
    # serves (PT-7, EX-2). Without a full publish's pages held (no full
    # publish ran this session) the one-page manifest stands, the way
    # the command line's -page leaves it.
    def self.refresh_manifest!(site, only)
      fresh = JSON.parse(site.files.fetch("site.json"))
      entry = fresh.fetch("pages").find { |p| p["element"] == only.qualified_name }
      return if entry.nil? || STATE[:pages].nil?

      pages = STATE[:pages].dup
      if (i = pages.index { |p| p["element"] == entry["element"] })
        pages[i] = entry
      else
        pages << entry
      end
      merged = JSON.generate(generatedAt: fresh.fetch("generatedAt"),
                             landing: fresh.fetch("landing"), pages: pages)
      File.write(File.join(@site_dir, "site.json"), merged, mode: "wb")
      STATE[:pages] = pages
    end
  end
end
