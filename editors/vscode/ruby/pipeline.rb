# Copyright 2026 Petr Mukhachev
# SPDX-License-Identifier: Apache-2.0

# pipeline.rb — the WASM engine's publish loop, run inside the
# extension's Ruby VM (DS-5, EX-5): a model folder over the Connect
# client, a page tree, Asciidoctor, site files through WASI. The
# extension's Node side serves the site folder and watches the model;
# this side publishes and reports — every message one NDJSON record on
# stdout in the CLI's shape (CLI-6: level, time, msg, the keyword
# pairs), so the extension parses it with the parser it uses for the
# command line's runs.
#
# The workspace folder is preopened at /workspace; a run without the
# preopen (the plain Ruby one, driving this file by hand) works from
# the cwd. Paths below are workspace-relative, exactly as the command
# line's cwd-relative ones are, so the manifest's file entries and the
# diagnostics' locations resolve the same way. Settings arrive through
# ENV, one per value; a settings change is a restart (a fresh VM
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
# written (EX-6) — the state a skip and every publish keep across
# publishes is below. Only a report, never a raise: the VM lives across
# publishes, and the extension's failure state comes from the records.

$stdout.sync = true
$stderr.sync = true

# The pure path: no generated stubs, no native gems. The load paths are
# the extension's bundled assets (/app): the tool's lib and the two
# gems the pipeline needs (asciidoctor, connectrpc). The views render
# with the service's own answers where they can (EX-9): mermaid,
# plantuml and d2 are only RenderView calls; dot and drawio are posts
# to the extension host's renderer bridge (EX-10), which runs their
# programs, unless no bridge serves the run (a host without the
# settings' programs is the bridge's answers, the CLI's rules).
$LOAD_PATH.unshift "/app/lib"
$LOAD_PATH.unshift "/app"
Dir["/app/gems/*/lib"].each { |path| $LOAD_PATH.unshift path }

require "json"

%w[
  sysml_publisher/errors
  sysml_publisher/client
  sysml_publisher/connect_client
  sysml_publisher/log
  sysml_publisher/model
  sysml_publisher/model_folder
  sysml_publisher/tree
  sysml_publisher/icon
  sysml_publisher/macros
  sysml_publisher/render
  sysml_publisher/views
  sysml_publisher/site
].each { |file| require file }

# The bridge client (EX-10), the extension's own: the engine's procs
# for the program renders the host runs.
require "bridge"

Dir.chdir("/workspace") if Dir.exist?("/workspace")

module SysmlPreview
  API = ENV.fetch("SYSML_API")
  MODEL_DIR = ENV["SYSML_MODEL_DIR"].to_s
  SITE_DIR = ENV["SYSML_SITE_DIR"].to_s
  # The title the config file named, or the site's own default (CFG-4).
  TITLE = ENV["SYSML_TITLE"].to_s.empty? ? "Model documentation" : ENV["SYSML_TITLE"].to_s
  BASE_URL = ENV["SYSML_BASE_URL"].to_s
  PREVIEW_URL = ENV["SYSML_PREVIEW_URL"].to_s
  # The views' procs (EX-9, EX-10): the engine runs no programs, so
  # without a bridge dot's layout fails naming the way out and a drawio
  # rendering is its source; the service-written renderers (mermaid,
  # plantuml, d2) render through the service. With the extension host's
  # renderer bridge (its address by ENV), dot and drawio render through
  # it — the host runs their programs.
  VIEWS_PROCS = if ENV["SYSML_RENDER_BRIDGE"].to_s.empty?
                  SysmlPublisher::Views::NoPrograms.new
                else
                  SysmlPreview::Bridge.new(ENV.fetch("SYSML_RENDER_BRIDGE"))
                end
  # The workspace's plugins directory (EX-7): every .rb in it, sorted,
  # is a user macros file (CLI-10, MC-35), evaluated with the macros'
  # registry as its context; none when the directory is absent. A file
  # that raises fails the publish, named by the file (MC-35); a macro
  # that fails mid-render is a placeholder and a warning (MC-19).
  MACROS_DIR = ENV["SYSML_MACROS_DIR"].to_s
  # The verbose setting (CLI-6's -v): the engine's DEBUG records — the
  # preflight's `service ready`, the model's slow reads, the page and
  # stage durations — join the stream when it is set.
  VERBOSE = ENV["SYSML_VERBOSE"] == "1"
  # The run's logger (CLI-6): the CLI's JSON formatter over stdout, the
  # same record shape the driver's own log writes, so the packages'
  # records interleave with it — the `service ready` preflight record
  # at DEBUG (ER-1), the renderer's page durations, Asciidoctor's own
  # messages at their severity, which a nil logger dropped.
  LOGGER = SysmlPublisher::Log.new(
    $stdout,
    level: VERBOSE ? Logger::DEBUG : Logger::INFO,
    formatter: SysmlPublisher::Formatters::Json
  )

  # The state kept across publishes (EX-6, EX-11): the client the
  # publishes dial through, the watched contents the last attempt saw
  # (model files and macros plugins, by path — a skip's key), and the
  # pages array of the manifest the last full publish wrote (a page
  # publish refreshes its entry in it). The dynamic preview's build
  # keeps, beside them, the model it parsed (open: a page's render
  # reads it), the tree, the render context (the registry, the index,
  # the assigned titles — the shared rendering), the model hash the
  # versioning keys on, and the pages' rendered cache keyed by
  # qualified name. A restart forgets all of it: a fresh VM re-reads
  # everything, the way a restarted run does.
  STATE = { client: nil, contents: nil, pages: nil, model: nil, tree: nil,
            ctx: nil, hash: nil, page_cache: nil }

  module_function

  # log is one NDJSON record, the CLI's JSON formatter's shape (CLI-6):
  # the level, a UTC time, the message, and the keywords' values as they
  # are — the run logger's own, so the driver's records and the
  # packages' interleave on one stream in one shape.
  def log(level, msg, **keywords)
    LOGGER.public_send(level, msg, **keywords)
  end

  def duration(from)
    "#{((Process.clock_gettime(Process::CLOCK_MONOTONIC) - from) * 1000).round(2)}ms"
  end

  def started_at
    Process.clock_gettime(Process::CLOCK_MONOTONIC)
  end

  # macros_files is the plugins to load this publish: every .rb under
  # the plugins directory, sorted, so the run is deterministic (the
  # walk ModelFolder reads, CLI-2). The files are re-read every
  # publish, so a change to them is picked up the way a model change
  # is — the extension's watcher watches the plugins with the model.
  def macros_files
    return [] if MACROS_DIR.empty? || !File.directory?(MACROS_DIR)

    Dir[File.join(MACROS_DIR, "**", "*.rb")].sort
  end

  # ProgressLogger is the render's logger in the preview: the renderer's
  # per-page record (`page converted`, DEBUG in the CLI's run, CLI-6) is
  # the publish's progress here, so it is promoted to INFO — the pages
  # completing show without the verbose setting, and the extension
  # counts them against `page tree built`'s total. Every other record
  # passes at its own level; Asciidoctor's messages (never that
  # message) and the model's slow reads are untouched.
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
  # republish the watcher asked for: such a publish is skipped when the
  # watched contents are as the last attempt saw them (EX-6) — a first
  # publish, an explicit one (the update command, EX-11), and a page
  # publish are never skipped. page (EX-11) is the qualified name of the
  # one element whose page the publish generates (CLI-13's rules):
  # unknown is reported and the attempt failed; a pageless element warns
  # and writes nothing; otherwise the one page is merge-written into the
  # marked site folder and the manifest is rewritten complete — the
  # entry refreshed in the pages the last full publish wrote. It answers
  # "ok" (the publish ran), "unchanged" (skipped, EX-6), or "failed" —
  # the extension's republish loop reads that.
  def publish(n, auto = false, page = nil)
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
      dir: MODEL_DIR, api: API, logger: LOGGER,
      client: (STATE[:client] ||= SysmlPublisher::ConnectClient.new(API))
    ).load
    model.warnings.each { |w| log("warn", "model warning", diagnostic: w) }

    tree = SysmlPublisher::Tree.build(model: model)
    tree.warnings.each { |w| log("warn", w) }
    stage = started_at

    # The one page a page publish generates (EX-11), resolved against
    # the tree the way the command line's -page resolves (CLI-13): the
    # tree is built whole either way — the sidebar is every element's.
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

    # The render's total (EX-8's progress): the pages this publish is
    # about to convert, named before the first one starts — the whole
    # tree's pages, or the one a page publish converts.
    log("info", "page tree built", pages: only ? 1 : tree.pages.length,
        documented: tree.pages.count(&:documented?), duration: duration(stage))

    site = SysmlPublisher::Site.render(
      tree:, logger: ProgressLogger.new(LOGGER),
      views: SysmlPublisher::Views::InProcess.new(model:, procs: VIEWS_PROCS),
      options: SysmlPublisher::Site::Options.new(title: TITLE, base_url: BASE_URL, page: only),
      macros:
    )
    site.macro_warnings.each do |w|
      kw = { page: w.page, macro: w.macro }
      kw[:location] = w.location unless w.location.empty?
      log("warn", w.message, **kw)
    end
    site.write(SITE_DIR, merge: !only.nil?)
    if only
      # The manifest stays complete (EX-11, PT-7): the published page's
      # entry replaces its entry in the pages the last full publish
      # wrote, and the merged manifest is written over the one the
      # single-page layout laid down.
      refresh_manifest!(site, only)
    else
      STATE[:pages] = manifest_pages(site)
    end

    log("info", "preview served", address: PREVIEW_URL) if n == 1 && !PREVIEW_URL.empty?
    published = { pages: only ? 1 : tree.pages.length,
                  landing: File.join(SITE_DIR, "index.html"),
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
    # The model is re-read on every publish, so it is dropped here; the
    # state kept across publishes (STATE, above) outlives it. The
    # service keeps the model it parsed (DS-1); this side keeps the
    # contents it saw and the manifest it wrote.
    model&.close if defined?(model)
  end

  # build_index builds the dynamic preview's index (PLAN.md): the model
  # parsed, the tree built whole, the macros and the plugins on the
  # registry, the index and the payload read, and the site folder
  # written with the shell, the assets, index.json, the manifest and
  # the marker — the pages are never written; every page path is the
  # shell's and the bodies come from render_page. n is the attempt
  # number: 1 is the preview's first build, whose failure fails the
  # preview; every later one is a rebuild of a served index. auto marks
  # a rebuild the watcher asked for: such a build is skipped when the
  # watched contents are as the last attempt saw them (EX-6) — `index
  # unchanged`, nothing dialed, nothing written; a first build is never
  # skipped. The failure rules are the publish's (CLI-11): a first
  # failure fails the preview, a later one keeps the last good index —
  # whose model stays open, so the served pages still render — while it
  # reports. It answers "ok", "unchanged" (skipped, EX-6), or "failed",
  # the way publish does.
  def build_index(n, auto = false)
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
        dir: MODEL_DIR, api: API, logger: LOGGER,
        client: (STATE[:client] ||= SysmlPublisher::ConnectClient.new(API))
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
        SysmlPublisher::Render::Options.new(logger: LOGGER, pages: nil,
                                            views: SysmlPublisher::Views::InProcess.new(model:, procs: VIEWS_PROCS),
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

      site = SysmlPublisher::Site.dynamic_site(
        tree:, index: ctx.index, assigned: ctx.assigned,
        title: TITLE, base_url: BASE_URL, model_hash: model.model_hash
      )
      site.write(SITE_DIR)

      # The serving state swaps in complete: the model stays open (a
      # page's render reads it), the previous one is released. A failed
      # build leaves the last good state serving.
      previous = STATE[:model]
      STATE[:model] = model
      STATE[:tree] = tree
      STATE[:ctx] = ctx
      STATE[:hash] = model.model_hash
      STATE[:page_cache] = {}
      model = nil # the state owns it now
      previous&.close

      log("info", "preview served", address: PREVIEW_URL) if n == 1 && !PREVIEW_URL.empty?
      log("info", n == 1 ? "index built" : "index rebuilt", pages: tree.pages.length,
          landing: File.join(SITE_DIR, "index.html"),
          queries: STATE[:model].stats.queries, element_reads: STATE[:model].stats.reads,
          cache_hits: STATE[:model].stats.hits, duration: duration(started))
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
  # report, never a raise: a failing render keeps the served page (the
  # shell keeps showing what it showed).
  def render_page(page, v: nil, force: false)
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
    # The figure pages' asset (MC-25): written when a page's render asks
    # for it, once.
    SysmlPublisher::Site.write_mermaid(SITE_DIR) if pg.needs_mermaid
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
  def watched_contents
    files = begin
      SysmlPublisher::ModelFolder.model_files(MODEL_DIR)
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
  def manifest_pages(site)
    JSON.parse(site.files.fetch("site.json")).fetch("pages")
  end

  # refresh_manifest! rewrites the manifest complete after a page
  # publish (EX-11): the published page's entry — the fresh location
  # among them — replaces its entry in the pages the last full publish
  # wrote (appended when the element is new since it), and the merged
  # manifest is written over the one-page manifest the layout laid
  # down, so the manifest on disk still describes every page the site
  # serves (PT-7, EX-2). Without a full publish's pages held (no full
  # publish ran this session) the one-page manifest stands, the way the
  # command line's -page leaves it.
  def refresh_manifest!(site, only)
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
    File.write(File.join(SITE_DIR, "site.json"), merged, mode: "wb")
    STATE[:pages] = pages
  end
end
