# Copyright 2026 Petr Mukhachev
# SPDX-License-Identifier: Apache-2.0

# The rendered page result (Render::PageResult): one page's rendering —
# the element by id and qualified name, the title's html and text
# forms, and the own and inherited bodies. Its JSON is the B2 contract
# the dynamic preview's page endpoint answers (PLAN.md), pinned field
# by field, so a browser renderer and the server renderer answer the
# same shape.
require_relative "test_helper"

module SysmlPublisher
  class RenderTest < Minitest::Test
    # B2's contract (PLAN.md): the page result's JSON, exact over the
    # titles fixture — the usage's page, whose representation is the
    # inherited one (MC-3: rendered on the usage's page, its title
    # resolved there).
    def test_the_page_result_json_contract
      m = load_fixture("titles")
      t = Tree.build(model: m)
      res = Render.tree(t, Render::Options.defaults)
      n = t.pages.find { |p| p.dir == "T/u" }
      assert_equal({
                     "element" => n.id,
                     "qualifiedName" => "T::u",
                     "title" => { "html" => "Element: u", "text" => "Element: u" },
                     "own" => [],
                     "inherited" => [
                       "<div class=\"paragraph\">\n<p>Titled body.</p>\n</div>"
                     ],
                     "warnings" => [],
                     "needsMermaid" => false
                   }, res.pages.fetch(n).as_json)
    end

    # Every page's result carries the page's identity: the element id
    # and the qualified name — the positional name for an unnamed
    # element (PG-5).
    def test_every_page_result_names_its_element
      m = load_fixture("smoke")
      t = Tree.build(model: m)
      res = Render.tree(t, Render::Options.defaults)
      n = t.pages.find { |p| p.dir == "Model/pd" }
      pg = res.pages.fetch(n)
      assert_equal n.id, pg.element
      assert_equal "Model::pd", pg.qualified_name
      assert_equal "Element: pd", pg.title.text
      assert_equal n.own.length, pg.own.length
      assert_empty pg.inherited
      assert_empty pg.warnings
      refute pg.needs_mermaid
    end

    # MC-7: each page's PageResult carries its own warnings — the
    # aggregate's share for its page — what the dynamic preview's
    # render-page answer reports and the diagnostics feed from
    # (PLAN.md). The // notes in the warnings fixture state the
    # expected pairs, in page order.
    def test_the_page_result_carries_its_own_warnings
      m = load_fixture("warnings")
      t = Tree.build(model: m)
      res = Render.tree(t, Render::Options.defaults)
      expected = [
        [%w[W::Pump sysml-value:position[]], %w[W::Pump sysml-value:home[]]],
        [%w[W::Tagged sysml-value:position[]], %w[W::Tagged sysml-value:home[]]],
        [%w[W::a sysml-value:position[]], %w[W::a sysml-value:home[]]],
        [%w[W::b sysml-value:position[]], %w[W::b sysml-value:home[]]]
      ]
      # the aggregate, in page order, each page position then home
      assert_equal expected.flatten(1), res.warnings.map { |w| [w.page, w.macro] }
      # each page's own share; an empty ancestor page (PG-6) carries none
      res.pages.each do |n, pg|
        page_expected = expected.find { |pairs| pairs.first.first == pg.qualified_name }
        if page_expected
          assert_equal page_expected, pg.warnings.map { |w| [w.page, w.macro] }, n.dir
        else
          assert_empty pg.warnings, n.dir
        end
      end
    end

    # MC-25: the page result knows its figure — the dynamic shell loads
    # mermaid.min.js for a page that shows one without reading the
    # bodies again; a page without a figure knows it has none.
    def test_the_page_result_knows_its_mermaid
      m = load_fixture("figs")
      t = Tree.build(model: m)
      res = Render.tree(t, Render::Options.defaults)
      figure = res.pages.values.find(&:needs_mermaid)
      assert figure, "the fixture's figure page knows it shows a figure"
      assert_equal true, figure.as_json.fetch("needsMermaid")
      plain = res.pages.values.find { |pg| !pg.needs_mermaid }
      assert plain, "the fixture has a page without a figure"
      assert_equal false, plain.as_json.fetch("needsMermaid")
    end

    # PLAN.md: the on-demand page render answers what the whole-tree
    # render answered — the same title, the same bodies, the same
    # warnings — so the dynamic preview's page endpoint serves the
    # static site's page. The context is built once; the page render's
    # warnings start fresh and land where the whole render's did.
    def test_the_on_demand_page_render_answers_the_whole_render
      m = load_fixture("warnings")
      t = Tree.build(model: m)
      res = Render.tree(t, Render::Options.defaults)
      ctx = Render.context(t, Render::Options.defaults, [])
      n = t.pages.find { |p| p.dir == "W/Tagged" }
      pg = Render.page(ctx, n)
      whole = res.pages.fetch(n)
      assert_equal whole.title, pg.title
      assert_equal whole.own, pg.own
      assert_equal whole.inherited, pg.inherited
      assert_equal whole.warnings, pg.warnings
      assert_equal whole.as_json, pg.as_json
    end
  end
end
