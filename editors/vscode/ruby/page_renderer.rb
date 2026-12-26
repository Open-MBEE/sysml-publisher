# Copyright 2026 Petr Mukhachev
# SPDX-License-Identifier: Apache-2.0

# page_renderer.rb — the browser worker's engine (M2's spike, PLAN.md):
# the same publish loop Core carries, booted inside the preview's
# webview worker over a filesystem the worker seeded from the served
# engine files — the bundled Ruby at /app (the same paths this file's
# requires resolve by), the workspace's model and plugin files at
# /workspace. The worker answers its boot with the model parsed, the
# tree built whole and the index read; a page renders on demand over
# the context the build shares, exactly as the extension host's engine
# renders it — the parity the spike measures. This boot does not write
# the site folder: the site is the extension's server's (the shell, the
# assets, the manifest the manager's routes serve), and the pages'
# bodies answer here and ride the worker's message to the shell.
#
# The records go to stdout in the CLI's shape (CLI-6) — the worker's
# captured stdout, carried beside the renders for the spike's timings,
# never the extension's own stream: a client render is not a site
# event, and feeding its records to the manager would reload the panel
# the worker rides in (the boot loop).

$stdout.sync = true
$stderr.sync = true

# The pure path, the same load paths the extension host's engine uses:
# the bundled assets at /app. The WASI filesystem is the worker's seed.
$LOAD_PATH.unshift "/app/lib"
$LOAD_PATH.unshift "/app"
Dir["/app/gems/*/lib"].each { |path| $LOAD_PATH.unshift path }

require "json"

# The loop both drivers run: Core's (pipeline_shared.rb, beside this
# file on /app). This boot writes no site: the pages' bodies answer
# here and ride the worker's message to the shell.
require "pipeline_shared"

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

# The bridge client (EX-10): the engine's procs for the two program
# renders — in the browser, posts to the preview's same-origin proxy at
# /bridge (the address the worker's ENV carries), whose other end runs
# the programs the settings name. A drawio that cannot run or fails is
# its source, a dot that fails fails its macro (MC-21, MC-19).
require "bridge"

Dir.chdir("/workspace") if Dir.exist?("/workspace")

module SysmlPreview
  Core.init(ENV, write_site: false)

  STATE = Core::STATE

  module_function

  def log(level, msg, **keywords)
    Core.log(level, msg, **keywords)
  end

  def build_index(n, auto = false)
    Core.build_index(n, auto)
  end

  def render_page(page, v: nil, force: false)
    Core.render_page(page, v:, force:)
  end
end
