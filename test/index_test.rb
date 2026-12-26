# Copyright 2026 Petr Mukhachev
# SPDX-License-Identifier: Apache-2.0

# The index (Render::Index): the titles, the title-giving
# representations and the locations the renderer reads, built without
# converting any body (a header-only parse reads the doctitle; the
# body's macros never run, the title's own do). The expectations are
# the fixtures' own — the // notes in testdata/titles state the titles,
# the smoke fixture's locations are the manifest test's (PT-7). Pins
# the dynamic-preview plan's index (PLAN.md) and PG-8's first-title
# rule.
require_relative "test_helper"

module SysmlPublisher
  class IndexTest < Minitest::Test
    # The fixtures that are not sites: their models do not parse (or
    # hold none), and the index is about rendered pages.
    NOT_A_SITE = %w[syntaxerror empty].freeze

    # index_of builds the tree and the index of a fixture's model, with
    # the registry the pages' conversion would use.
    def index_of(name)
      m = load_fixture(name)
      t = Tree.build(model: m)
      reg = Asciidoctor::Extensions.create
      Macros.register(reg, model: m, pages: t, warn: nil)
      [t, Render::Index.build(t, reg, Render::Sources.new(m.files))]
    end

    # PT-7: the locations read from provided contents — the browser
    # renderer's (B2, PLAN.md) — locate exactly as the disk's do: the
    # titles fixture's pages, the same values the file-backed Sources
    # answers.
    def test_the_locations_read_from_provided_contents
      m = load_fixture("titles")
      t = Tree.build(model: m)
      contents = m.files.to_h { |f| [f, File.read(f)] }
      reg = Asciidoctor::Extensions.create
      Macros.register(reg, model: m, pages: t, warn: nil)
      index = Render::Index.build(t, reg, Render::Sources.new(contents))
      file = File.join(FIXTURES, "titles", "titles.sysml")
      pages = by_dir(t)
      assert_equal [file, 5], index.locations.fetch(pages.fetch("T/titled"))
      assert_equal [file, 5], index.locations.fetch(pages.fetch("T/u"))
      refute index.locations.key?(pages.fetch("T")), "the empty ancestor page"
    end

    def by_dir(t)
      t.pages.group_by(&:dir).transform_values(&:first)
    end

    # PG-8: a page's title is the first representation's document
    # title, its inline macros resolved on the page whose element it is
    # read for (MC-3 — the usage's page, not the owner's); a page whose
    # representations have none has none. The title_source is that
    # representation's position in own + inherited, what PG-10's
    # showtitle rule reads.
    def test_the_titles_fixture_titles
      t, index = index_of("titles")
      cases = [
        ["T/titled", "Element: titled", "Element: titled", 0],
        ["T/plain1", nil, nil, nil],
        ["T/plain2", nil, nil, nil],
        ["T/dupA", "Same", "Same", 0],
        ["T/dupB", "Same", "Same", 0],
        # the first representation has no title; the second gives it
        ["T/two", "Second", "Second", 1],
        # inherited: the title is resolved on the usage's page
        ["T/u", "Element: u", "Element: u", 0],
        # the heading keeps the inline markup; the text does not
        ["T/markup", "A <strong>bold</strong> &lt;thing&gt;", "A bold &lt;thing&gt;", 0]
      ]
      pages = by_dir(t)
      cases.each do |(dir, html, text, source)|
        n = pages.fetch(dir)
        if html.nil?
          refute index.titles.key?(n), dir
          refute index.title_sources.key?(n), dir
        else
          title = index.titles.fetch(n)
          assert_equal html, title.html, dir
          assert_equal text, title.text, dir
          assert_equal source, index.title_sources.fetch(n), dir
        end
      end
    end

    # PT-7: the location is where the page's first representation's
    # body sits in the model files — the inherited representation's
    # when the element owns none; an empty ancestor page (PG-6) has
    # none.
    def test_the_titles_fixture_locations
      t, index = index_of("titles")
      file = File.join(FIXTURES, "titles", "titles.sysml")
      expected = {
        "T/titled" => 5, "T/plain1" => 12, "T/plain2" => 16,
        "T/dupA" => 21, "T/dupB" => 29, "T/two" => 36,
        "T/u" => 5, "T/markup" => 54
      }
      pages = by_dir(t)
      expected.each do |dir, line|
        assert_equal [file, line], index.locations.fetch(pages.fetch(dir)), dir
      end
      refute index.locations.key?(pages.fetch("T")), "the empty package page has no location"
    end

    # PT-7: the smoke fixture's locations — pd's representation is
    # located at its own body, and the two usages inherit it, so their
    # pages locate at the same body; the package page (PG-6) has none.
    def test_the_smoke_fixture_locations
      t, index = index_of("smoke")
      file = File.join(FIXTURES, "smoke", "smoke.sysml")
      pages = by_dir(t)
      assert_equal [file, 8], index.locations.fetch(pages.fetch("Model/pd"))
      assert_equal [file, 8], index.locations.fetch(pages.fetch("Model/aaaa"))
      assert_equal [file, 8], index.locations.fetch(pages.fetch("Model/bbb"))
      refute index.locations.key?(pages.fetch("Model")), "the empty package page"
    end

    # Every fixture that parses: the index agrees with the tree — a
    # title always names its source representation, a source always has
    # its title, and the locations are file-and-line where present.
    def test_the_index_of_every_fixture
      Dir.children(FIXTURES).sort.each do |name|
        next if NOT_A_SITE.include?(name)

        t, index = index_of(name)
        t.pages.each do |n|
          reps = n.own + n.inherited
          if index.titles.key?(n)
            source = index.title_sources.fetch(n)
            assert source < reps.length, "#{n.dir}: the source is one of the page's representations"
            assert_instance_of Render::Title, index.titles.fetch(n)
          else
            refute index.title_sources.key?(n), "#{n.dir}: no title, no source"
          end
          if index.locations.key?(n)
            file, line = index.locations.fetch(n)
            assert_instance_of String, file
            assert_instance_of Integer, line
            assert line.positive?, "#{n.dir}: the line is 1-based"
          end
        end
      end
    end
  end
end
