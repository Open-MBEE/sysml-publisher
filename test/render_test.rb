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
                     ]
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
    end
  end
end
