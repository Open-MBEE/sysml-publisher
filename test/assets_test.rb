# Copyright 2026 Petr Mukhachev
# SPDX-License-Identifier: Apache-2.0

# The vendored browser assets' versions of record is the root
# package.json: Dependabot bumps it, and the test fails until the files
# in lib/sysml_publisher/assets are re-vendored to match
# (scripts/update-assets). The needles are the packages' own version
# banners, not strings that could occur by coincidence.
require_relative "test_helper"
require "json"

module SysmlPublisher
  class AssetsTest < Minitest::Test
    ROOT = File.expand_path("..", __dir__)
    ASSETS = File.join(ROOT, "lib", "sysml_publisher", "assets")

    def manifest
      JSON.parse(File.read(File.join(ROOT, "package.json")))
    end

    def test_manifest_records_exactly_the_vendored_packages
      assert_equal %w[mermaid wunderbaum], manifest.fetch("dependencies").keys.sort
    end

    def test_wunderbaum_is_the_manifests_version
      version = manifest.fetch("dependencies").fetch("wunderbaum")
      banner = File.read(File.join(ASSETS, "wunderbaum.umd.min.js"))
      assert_includes banner, %(version="v#{version}")
    end

    def test_mermaid_is_the_manifests_version
      version = manifest.fetch("dependencies").fetch("mermaid")
      banner = File.read(File.join(ASSETS, "mermaid.min.js"))
      assert_includes banner, %(version:"#{version})
    end
  end
end
