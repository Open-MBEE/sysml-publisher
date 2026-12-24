# Copyright 2026 Petr Mukhachev
# SPDX-License-Identifier: Apache-2.0

# The sysml-specials-of macro through the real stack, over the fixture in
# testdata/specials; the expectations are its // notes.
require_relative "test_helper"

module SysmlPublisher
  module Macros
    class SpecialsTest < Minitest::Test
      def setup
        @model = ModelFolder.new(dir: File.join(Minitest::Test::FIXTURES, "specials"),
                                 api: Servicetest.api).load
        # The tree's page folders, as the site would lay them out: the
        # elements the tests' lists link to (MC-18).
        @pages = {}
        [["Model::Vehicle", "Model/Vehicle"], ["Model::Car", "Model/Car"],
         ["Model::SportsCar", "Model/Car/SportsCar"],
         ["Model::'x<y'", "Model/x_y"],
         ["Model::fleet::v", "Model/fleet/v"],
         ["Model::fleet::spare", "Model/fleet/spare"],
         ["Model::fleet::@2", "Model/fleet/@2"],
         ["Model::fleet::nested::nv", "Model/fleet/nested/nv"]].each do |qn, dir|
          @pages[id(qn)] = dir
        end
      end

      def teardown
        @model.close rescue nil
      end

      def id(qualified_name)
        @model.props(qualified_name).element.id
      end

      # convert runs the macro on the page of the element the qualified
      # name names, and answers [html, warnings].
      def convert(macro, page, pages: @pages)
        registry = Asciidoctor::Extensions.create
        warnings = []
        Macros.register(registry, model: @model, pages: Minitest::Test::MapPages.new(pages),
                        warn: ->(w) { warnings << w })
        html = Asciidoctor.convert(macro, backend: "html5", header_footer: false,
                                   safe: :secure,
                                   attributes: { Macros::AttrElement => id(page) },
                                   extension_registry: registry)
        [html, warnings]
      end

      # items is a role's list as a sequence: each top-level item's text,
      # and, when it has a nested list, that list's sequence after it,
      # recursively — ["Car", ["SportsCar", …], "v", ["spare", …]]. []
      # when the list is not in the HTML. Only the tags are read, never
      # Asciidoctor's whitespace (§8).
      def items(html, role)
        i = html.index(%Q{class="ulist #{role}"})
        return [] if i.nil?

        seq, = parse_list(html, html.index("<ul>", i))
        seq.flat_map { |text, nested| nested.empty? ? text : [text, nested] }
      end

      def parse_list(html, i)
        items = []
        pos = i + 4
        while (tag = next_tag(html, pos)) && tag[0] != "</ul>"
          raise "stray #{tag[0].inspect} in the list" unless tag[0] == "<li>"

          p_open = html.index("<p>", tag[1])
          p_close = html.index("</p>", p_open)
          text = html[(p_open + 3)...p_close]
          pos = p_close + 4
          nested = []
          while (t = next_tag(html, pos)) && t[0] == "<ul>"
            kids, pos = parse_list(html, t[1])
            nested.concat(kids.flat_map { |text_, sub| sub.empty? ? text_ : [text_, sub] })
          end
          items << [text, nested]
        end
        [items, tag ? tag[1] + 5 : pos]
      end

      def next_tag(html, pos)
        m = html.match(/<li>|<\/ul>|<ul>/, pos)
        m && [m[0], m.begin(0)]
      end

      def test_specials_of_the_page_s_own_element
        # Vehicle's specialists, nested: Car subclasses it, v is typed by
        # it; Car's own nest under Car, nv reaching it through Car and
        # through v both. The links lead from Vehicle's page (MC-18).
        html, = convert("sysml-specials-of::[]", "Model::Vehicle")
        assert_equal [%q{<a href="../Car/index.html">Car</a>},
                      [%q{<a href="../Car/SportsCar/index.html">SportsCar</a>},
                       %q{<a href="../x_y/index.html">x&lt;y</a>},
                       %q{<a href="../fleet/%402/index.html">Unnamed</a>},
                       %q{<a href="../fleet/nested/nv/index.html">nv</a>}],
                      %q{<a href="../fleet/v/index.html">v</a>},
                      [%q{<a href="../fleet/spare/index.html">spare</a>},
                       %q{<a href="../fleet/nested/nv/index.html">nv</a>}]],
                     items(html, "sysml-specials-of")
      end

      def test_specials_of_a_target_on_another_page
        # By qualified name, from Car's page: the same list, the page's
        # own element not linked (MC-18).
        html, = convert("sysml-specials-of::Model::Vehicle[]", "Model::Car")
        assert_equal ["Car",
                      [%q{<a href="SportsCar/index.html">SportsCar</a>},
                       %q{<a href="../x_y/index.html">x&lt;y</a>},
                       %q{<a href="../fleet/%402/index.html">Unnamed</a>},
                       %q{<a href="../fleet/nested/nv/index.html">nv</a>}],
                      %q{<a href="../fleet/v/index.html">v</a>},
                      [%q{<a href="../fleet/spare/index.html">spare</a>},
                       %q{<a href="../fleet/nested/nv/index.html">nv</a>}]],
                     items(html, "sysml-specials-of")
      end

      def test_specials_of_the_page_s_own_element_shows_text
        # The macro names the page's own element: its item is text, not
        # linked (MC-18). Car's specialists nest no further.
        html, = convert("sysml-specials-of::Model::Car[]", "Model::Car")
        assert_equal [%q{<a href="SportsCar/index.html">SportsCar</a>},
                      %q{<a href="../x_y/index.html">x&lt;y</a>},
                      %q{<a href="../fleet/%402/index.html">Unnamed</a>},
                      %q{<a href="../fleet/nested/nv/index.html">nv</a>}],
                     items(html, "sysml-specials-of")
      end

      def test_kind_narrows_the_relationships
        # Only the kinds named: a definition's :> is a subclassification,
        # a usage's type a typing, a usage's :> a subsetting. kind is
        # compared in any letter case.
        html, = convert("sysml-specials-of::[kind=subclassification]", "Model::Vehicle")
        assert_equal [%q{<a href="../Car/index.html">Car</a>},
                      [%q{<a href="../Car/SportsCar/index.html">SportsCar</a>},
                       %q{<a href="../x_y/index.html">x&lt;y</a>}]],
                     items(html, "sysml-specials-of")
        html, = convert("sysml-specials-of::[kind=Typing]", "Model::Vehicle")
        assert_equal [%q{<a href="../fleet/v/index.html">v</a>}], items(html, "sysml-specials-of")
        html, = convert("sysml-specials-of::[kind=subsetting]", "Model::Vehicle")
        assert_empty items(html, "sysml-specials-of")
        html, = convert("sysml-specials-of::[kind=redefinition]", "Model::Vehicle")
        assert_empty items(html, "sysml-specials-of")
        # Several kinds, comma-separated.
        html, = convert("sysml-specials-of::[kind=typing, subsetting]", "Model::Vehicle")
        assert_equal [%q{<a href="../fleet/v/index.html">v</a>}], items(html, "sysml-specials-of")
      end

      def test_the_metaclass_name_is_a_kind
        # A kind may be written as the metaclass name itself.
        html, = convert("sysml-specials-of::[kind=FeatureTyping]", "Model::Vehicle")
        assert_equal [%q{<a href="../fleet/v/index.html">v</a>}], items(html, "sysml-specials-of")
      end

      def test_an_unknown_kind_fails
        # A value naming no kind fails the macro (MC-19): the placeholder
        # and the warning, the run going on.
        html, warnings = convert("sysml-specials-of::[kind=bogus]", "Model::Vehicle")
        assert_includes html,
                        %q{<div class="sysml-failed"><p>sysml-specials-of::[kind=bogus]: unknown specialization kind &quot;bogus&quot;}
        assert_equal 1, warnings.length
        assert_equal "Model::Vehicle", warnings[0].page
        assert_equal "sysml-specials-of::[kind=bogus]", warnings[0].macro
      end

      def test_an_unknown_target_fails
        html, warnings = convert("sysml-specials-of::Nope[]", "Model::Car")
        assert_includes html,
                        %q{<div class="sysml-failed"><p>sysml-specials-of::Nope[]: the model has no element named &quot;Nope&quot;</p></div>}
        assert_equal 1, warnings.length
      end

      def test_an_element_with_no_specialists_drops_the_line
        # spare specializes nothing; the // note in the fixture's w rep
        # says so (MC-12).
        html, = convert("sysml-specials-of::fleet::spare[]", "Model::Vehicle")
        assert_empty items(html, "sysml-specials-of")
        assert_equal "", html.strip
      end

      def test_a_library_target_lists_the_model_s_elements
        # A target of the standard library (Real) is not listed as an
        # item — but the model's own elements that specialize it are:
        # the values fixture's attributes typed Real.
        m = ModelFolder.new(dir: File.join(Minitest::Test::FIXTURES, "values"),
                            api: Servicetest.api).load
        begin
          registry = Asciidoctor::Extensions.create
          warnings = []
          Macros.register(registry, model: m, pages: Minitest::Test::MapPages.new({}),
                          warn: ->(w) { warnings << w })
          html = Asciidoctor.convert("sysml-specials-of::ScalarValues::Real[]", backend: "html5",
                                     header_footer: false, safe: :secure,
                                     attributes: { Macros::AttrElement => m.props("Values::Pump").element.id },
                                     extension_registry: registry)
          assert_empty warnings
          names = items(html, "sysml-specials-of").map { |t| t.gsub(/<[^>]+>/, "") }
          # The attributes typed Real: Position's x and y, Pump's ratio
          # (mass is typed ISQ::MassValue, not Real).
          assert_equal ["x", "y", "ratio"], names
        ensure
          m.close rescue nil
        end
      end
    end
  end
end
