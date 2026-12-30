# Copyright 2026 Petr Mukhachev
# SPDX-License-Identifier: Apache-2.0

# The golden site: a fixture's whole site, every generated file byte for
# byte against a committed copy (the site as the requirements describe
# it: the pages and their folders PT-1..7, the sidebar SB-1..3, the
# marker CLI-4), so a change that moves the output shows as the diff it
# is. The safety net the dynamic-preview discipline in PLAN.md requires
# before the Render split moves any code — and §8's closed gap (the
# golden-file test of a rendered site).
#
# The shipped assets are not golden: they are verbatim copies of the
# tool's own, so each is asserted against its source in
# lib/sysml_publisher/assets instead. The manifest's generatedAt is the
# run's own time; it is normalized to a fixed token before the
# comparison, its structure pinned by the manifest tests.
#
# To regenerate after a deliberate output change: with the fixtures
# service available, run the suite as
#   REGENERATE_GOLDEN=1 bundle exec ruby -Ilib -Itest test/golden_test.rb
# and review the diff — a golden change is a template or renderer
# change, never a stray one.
require_relative "test_helper"

module SysmlPublisher
  class GoldenTest < Minitest::Test
    # assets is the folder the site's verbatim files are copied from.
    ASSETS = File.expand_path("../lib/sysml_publisher/assets", __dir__)
    GOLDEN = File.expand_path("golden", __dir__)

    def test_the_rendered_smoke_site_matches_the_golden_copy
      assert_golden("smoke")
    end

    # The titles fixture is the one the dynamic-preview split touches
    # hardest — titles with macros, markup, sibling dedup, an
    # inherited title, untitled pages — so its site is golden too.
    def test_the_rendered_titles_site_matches_the_golden_copy
      assert_golden("titles")
    end

    private

    def assert_golden(name)
      s = render_fixture(name)
      if ENV["REGENERATE_GOLDEN"]
        regenerate(name, s)
        return
      end

      golden_files = {}
      Dir.glob(File.join(GOLDEN, name, "**", "*"), File::FNM_DOTMATCH).each do |p|
        next unless File.file?(p)

        golden_files[p.delete_prefix("#{GOLDEN}/#{name}/")] = File.read(p)
      end
      refute_empty golden_files, "no golden copy for #{name}"

      # The verbatim assets, against the tool's own.
      s.files.each do |path, data|
        next unless path.start_with?("assets/")

        source = File.join(ASSETS, File.basename(path))
        assert File.file?(source), "#{path} is not the copy of a tool asset"
        assert_equal File.read(source), data, "the shipped asset #{path} is not verbatim"
      end

      # The generated files, against the golden copies. The key sets
      # must agree in both directions, so no file is unexamined.
      generated = s.files.keys.reject { |p| p.start_with?("assets/") }
      assert_equal golden_files.keys.sort, generated.sort,
                   "the site's files and the golden copies differ"
      generated.each do |path|
        assert_equal golden_files[path], normalize(name, path, s.files[path]),
                     "the generated #{path} is not its golden copy"
      end
    end

    # normalize gives site.json its golden form: the manifest's
    # generatedAt is the run's own time, as a fixed token, and the
    # manifest's file entries carry the model files' paths as the run
    # was given them — absolute, machine-specific — so the repo's own
    # root becomes a fixed token too.
    def normalize(name, path, text)
      return text unless path == "site.json"

      text.sub(/"generatedAt":"[^"]*"/, '"generatedAt":"<the run\'s time>"')
          .gsub(File.expand_path("..", __dir__), "<the repo>")
    end

    # regenerate writes the generated files' golden copies (the assets
    # are asserted against their source, never golden).
    def regenerate(name, s)
      out = File.join(GOLDEN, name)
      FileUtils.mkdir_p(out)
      n = 0
      s.files.each do |path, data|
        next if path.start_with?("assets/")

        p = File.join(out, path)
        FileUtils.mkdir_p(File.dirname(p))
        File.write(p, normalize(name, path, data), mode: "wb")
        n += 1
      end
      puts "regenerated #{n} golden files under test/golden/#{name}"
    end
  end
end
