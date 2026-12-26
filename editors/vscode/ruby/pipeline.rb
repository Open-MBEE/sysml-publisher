# Copyright 2026 Petr Mukhachev
# SPDX-License-Identifier: Apache-2.0

# pipeline.rb — the extension host's WASM engine (DS-5, EX-5): the
# publish loop the extension's Node side drives — every publish one
# evalAsync, every message one NDJSON record on stdout in the CLI's
# shape (CLI-6). The loop itself is Core's (pipeline_shared.rb), the
# same code the browser worker's engine runs; this boot writes the site
# folder (the CLI-11 rules, the marker, the staged swap).
#
# The load paths are the extension's bundled assets (/app): the tool's
# lib and the two gems the pipeline needs (asciidoctor, connectrpc).
# Settings arrive through ENV, one per value; a settings change is a
# restart (a fresh VM re-reads them), the way a restarted run re-reads
# its config file.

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

# The loop both drivers run: Core's (pipeline_shared.rb, beside this
# file on /app), this boot's write_site true.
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

# The bridge client (EX-10), the extension's own: the engine's procs
# for the two program renders — the extension host's renderer bridge
# runs dot and draw.io's export where the engine cannot (no fork, no
# exec). The client posts the rendering's source and reads the SVG
# back, over the same transport the ConnectClient dials the service
# through: a fetch under WASM (ConnectWasm::Fetch), Net::HTTP
# elsewhere — an explicit transport wins, which is how the tests drive
# one.
require "bridge"

Dir.chdir("/workspace") if Dir.exist?("/workspace")

module SysmlPreview
  Core.init(ENV, write_site: true)

  # STATE is the kept state, Core's own (the tests reach it here).
  STATE = Core::STATE

  module_function

  def log(level, msg, **keywords)
    Core.log(level, msg, **keywords)
  end

  def publish(n, auto = false, page = nil)
    Core.publish(n, auto, page)
  end

  def build_index(n, auto = false)
    Core.build_index(n, auto)
  end

  def render_page(page, v: nil, force: false)
    Core.render_page(page, v:, force:)
  end
end
