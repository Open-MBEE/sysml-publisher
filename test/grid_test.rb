# Copyright 2026 Petr Mukhachev
# SPDX-License-Identifier: Apache-2.0

# sysml-grid through the real stack, over the catalog fixture
# (testdata/catalog/); the expectations are its // notes and tests. The
# macro is a block processor, [sysml-grid,<view>] over a table:
# the first row the resulting table's header, the second the template,
# processed in each exposed element's context (MC-37).
require_relative "test_helper"

module SysmlPublisher
  module Macros
    class GridTest < Minitest::Test
      def setup
        @model = ModelFolder.new(dir: File.join(Minitest::Test::FIXTURES, "catalog"),
                                 api: Servicetest.api).load
        # The pages the fixture's elements have: the package Catalog, tcp,
        # and the views.
        @pages = { id("Catalog") => "Catalog",
                   id("Catalog::Protocols::tcp") => "Catalog/Protocols/tcp" }
        %w[protocolCatalog protocolCatalogDeep emptyCatalog noExpose noFilter
           notAView subCatalog otherCatalog mixedCatalog vendorCatalog].each do |name|
          @pages[id("Catalog::#{name}")] = "Catalog/#{name}"
        end
      end

      def teardown
        @model.close rescue nil
      end

      def id(qualified_name)
        @model.props(qualified_name).element.id
      end

      # convert converts src on the page at the qualified name, answering
      # [html, warnings].
      def convert(src, page)
        ad_registry = Asciidoctor::Extensions.create
        warnings = []
        Macros.register(ad_registry, model: @model,
                        pages: Minitest::Test::MapPages.new(@pages), warn: ->(w) { warnings << w })
        html = Asciidoctor.convert(src, backend: "html5", header_footer: false, safe: :secure,
                                   attributes: { Macros::AttrElement => id(page) },
                                   extension_registry: ad_registry)
        [html, warnings]
      end

      TH_RX = %r{<th class="tableblock[^"]*">(.*?)</th>}.freeze
      TD_RX = %r{<td class="tableblock[^"]*">(.*?)</td>}.freeze

      # cell_text strips the inner <p> and <span> wrappers and link markup
      # to the visible text of a table cell.
      def cell_text(s)
        s = s.sub(%r{<p class="tableblock">}, "")
        s = s.sub(%r{(<span class="no-value">)(.*?)(</span>)}, '\2')
        s = s.sub(%r{<a href="[^"]*">(.*?)</a>}, '\1')
        s.gsub("</p>", "")
      end

      # grid_of is the table the macro put in on the page's page as a
      # header row and data rows; nil when the macro was dropped.
      def grid_of(src, page)
        html, warnings = convert(src, page)
        return [nil, nil, warnings] unless html.include?('<table class="tableblock')

        ths = html.scan(TH_RX)
        h = ths.map { |(t)| cell_text(t).strip }
        cells = html.scan(TD_RX)
        cols = h.length
        rows = []
        (0...cells.length).step(cols) do |i|
          rows << (0...cols).map { |j| cell_text(cells[i + j][0]).strip }
        end
        [h, rows, warnings]
      end

      # The grid on the view's page and from another page: the header as
      # written, one row per exposed element carrying the filter metadata,
      # each row's cells read in that element's context — sysml-name:[]
      # its name, sysml-value:@m::attribute its metadata values (MC-37).
      def test_the_grid
        src = <<~ADOC
          [sysml-grid,protocolCatalog]
          |===
          | Name | priority | Description
          | sysml-name:[] | sysml-value:@LogicalProtocolMetadata::priority[] | sysml-value:@LogicalProtocolMetadata::description[]
          |===
        ADOC
        header = ["Name", "priority", "Description"]
        rows = [["tcp", "1", "alpha"], ["udp", "(no value)", "none"]]
        [["the view's own page", "Catalog::protocolCatalog"],
         ["another page", "Catalog::notAView"]].each do |(name, page)|
          h, r, warnings = grid_of(src, page)
          assert_empty warnings, name
          assert_equal header, h, name
          assert_equal rows, r, name
        end
      end

      # Without the first attribute the element whose context the macro
      # runs in is the view (MC-2, as a block macro's no-target default
      # is): on the view's page the same grid as with the attribute.
      def test_the_no_attribute_default
        src = <<~ADOC
          [sysml-grid]
          |===
          | Name | priority
          | sysml-name:[] | sysml-value:@LogicalProtocolMetadata::priority[]
          |===
        ADOC
        h, r, warnings = grid_of(src, "Catalog::protocolCatalog")
        assert_empty warnings
        assert_equal ["Name", "priority"], h
        assert_equal [["tcp", "1"], ["udp", "(no value)"]], r
      end

      # The template row is one row however the rows are separated: with a
      # blank line between the header and it, too (the parser's implicit
      # header takes the blank line; MC-37 makes the first row the header
      # whatever the layout).
      def test_the_blank_separated_rows
        src = <<~ADOC
          [sysml-grid,protocolCatalog]
          |===
          | Name | priority

          | sysml-name:[] | sysml-value:@LogicalProtocolMetadata::priority[]
          |===
        ADOC
        h, r, warnings = grid_of(src, "Catalog::protocolCatalog")
        assert_empty warnings
        assert_equal ["Name", "priority"], h
        assert_equal [["tcp", "1"], ["udp", "(no value)"]], r
      end

      # A ** expose reaches the whole subtree: one row per element, each
      # once, in exposure order (MC-24's exposure, MC-37's rows).
      def test_the_deep_grid
        src = <<~ADOC
          [sysml-grid,protocolCatalogDeep]
          |===
          | Name
          | sysml-name:[]
          |===
        ADOC
        h, r, warnings = grid_of(src, "Catalog::protocolCatalogDeep")
        assert_empty warnings
        assert_equal ["Name"], h
        assert_equal [["tcp"], ["udp"], ["inner"]], r
      end

      # A cell's sysml-name:[] links the row's element's page from the
      # page the grid is on (MC-18); the page's own element's page is not
      # linked, and an element without a page is not linked.
      def test_the_links
        src = <<~ADOC
          [sysml-grid,protocolCatalog]
          |===
          | Name
          | sysml-name:[]
          |===
        ADOC
        html, warnings = convert(src, "Catalog::protocolCatalog")
        assert_empty warnings
        assert_includes html, %(<a href="../Protocols/tcp/index.html">tcp</a>)
        udp_cell = html.scan(TD_RX).map(&:first).find { |t| cell_text(t).include?("udp") }
        assert udp_cell
        refute_includes udp_cell, "<a "
        # On tcp's own page tcp's cell is not linked: the link would lead
        # back to the same page (MC-18).
        html, warnings = convert(src, "Catalog::Protocols::tcp")
        assert_empty warnings
        tcp_cell = html.scan(TD_RX).map(&:first).find { |t| cell_text(t).include?("tcp") }
        assert tcp_cell
        refute_includes tcp_cell, "<a "
      end

      # The header is the content table's first row as written (MC-37):
      # its markup is processed as any table header's is, once, in the
      # page's context.
      def test_the_header_as_written
        src = <<~ADOC
          [sysml-grid,protocolCatalog]
          |===
          | *Name* | a<b
          | sysml-name:[] | sysml-name:[]
          |===
        ADOC
        html, warnings = convert(src, "Catalog::protocolCatalog")
        assert_empty warnings
        assert_includes html, "<th class=\"tableblock halign-left valign-top\"><strong>Name</strong></th>"
        assert_includes html, "<th class=\"tableblock halign-left valign-top\">a&lt;b</th>"
      end

      # A template cell is AsciiDoc read per element (MC-37): its markup
      # is processed, and the model's text in it — the macros' output —
      # stays escaped.
      def test_the_cell_is_asciidoc
        src = <<~ADOC
          [sysml-grid,protocolCatalog]
          |===
          | markup | escaped
          | *bold* | a<b
          |===
        ADOC
        html, warnings = convert(src, "Catalog::protocolCatalog")
        assert_empty warnings
        assert_includes html, "<strong>bold</strong>"
        assert_includes html, "<td class=\"tableblock halign-left valign-top\"><p class=\"tableblock\">a&lt;b</p></td>"
      end

      # An exposure that yields no element carrying the filter metadata
      # drops the macro (MC-12, MC-37).
      def test_the_empty_view_drops
        src = <<~ADOC
          [sysml-grid,emptyCatalog]
          |===
          | Name
          | sysml-name:[]
          |===
        ADOC
        html, warnings = convert(src, "Catalog::emptyCatalog")
        assert_empty warnings
        refute_includes html, '<table class="tableblock'
      end

      # A view typed through a specializing view definition is a grid's
      # view too (MC-24's check).
      def test_the_typed_through_definition
        src = <<~ADOC
          [sysml-grid,subCatalog]
          |===
          | Name
          | sysml-name:[]
          |===
        ADOC
        h, r, warnings = grid_of(src, "Catalog::notAView")
        assert_empty warnings
        assert_equal ["Name"], h
        assert_equal [["tcp"], ["udp"]], r
      end

      # The content table's own attributes are the resulting table's: a
      # cols spec its column widths, the frame, the grid, the title, and
      # a role the user's beside the macro's (MC-37).
      def test_the_table_attributes
        src = <<~ADOC
          .Masses
          [sysml-grid,protocolCatalog]
          [cols="2,1"]
          [frame=none]
          [role=fancy]
          |===
          | Name | priority
          | sysml-name:[] | sysml-value:@LogicalProtocolMetadata::priority[]
          |===
        ADOC
        html, warnings = convert(src, "Catalog::protocolCatalog")
        assert_empty warnings
        assert_includes html, 'class="tableblock frame-none grid-all stretch fancy sysml-grid"'
        assert_includes html, '<col style="width: 66.6666%;">'
        assert_includes html, '<col style="width: 33.3334%;">'
        assert_includes html, "<caption class=\"title\">Table 1. Masses</caption>"
      end

      # The content table's id is the resulting table's, registered once
      # (MC-37): no "id already in use" comes back.
      def test_the_table_id
        src = <<~ADOC
          [sysml-grid,protocolCatalog,id=gridid]
          |===
          | Name
          | sysml-name:[]
          |===
        ADOC
        html, warnings = convert(src, "Catalog::protocolCatalog")
        assert_empty warnings
        assert_includes html, '<table id="gridid" class="tableblock'
      end

      # The failure cases (MC-19): a missing view attribute, a name
      # nothing answers to, a name that is not a view, a view GridView
      # does not type, a view with no expose and one with no filter each
      # leave a placeholder and one warning naming the page and the macro
      # as written.
      def test_the_errors
        not_typed = "the view Catalog::otherCatalog is not typed by #{GRID_VIEW_DEF}; " \
                    "a grid is a GridView's exposed elements"
        not_a_view = "the element Catalog::notAView is a PartUsage, not a view; " \
                     "a grid is a view's exposed elements"
        table = "|===\n| Name\n| sysml-name:[]\n|===\n"
        cases = [
          ["no attribute, the page's element not a view", "Catalog::notAView", "[sysml-grid]\n#{table}",
           "Catalog::notAView: [sysml-grid,]: #{not_a_view}"],
          ["names no element", "Catalog::notAView", "[sysml-grid,nosuch]\n#{table}",
           'Catalog::notAView: [sysml-grid,nosuch]: the model has no element named "nosuch"'],
          ["names a part", "Catalog::notAView", "[sysml-grid,tcp]\n#{table}",
           "Catalog::notAView: [sysml-grid,tcp]: Catalog::Protocols::tcp is a PartUsage, not a view"],
          ["a view GridView does not type", "Catalog::notAView", "[sysml-grid,otherCatalog]\n#{table}",
           "Catalog::notAView: [sysml-grid,otherCatalog]: #{not_typed}"],
          ["the page's view GridView does not type", "Catalog::otherCatalog", "[sysml-grid]\n#{table}",
           "Catalog::otherCatalog: [sysml-grid,]: #{not_typed}"],
          ["no expose", "Catalog::notAView", "[sysml-grid,noExpose]\n#{table}",
           "Catalog::notAView: [sysml-grid,noExpose]: this view exposes nothing"],
          ["no filter", "Catalog::notAView", "[sysml-grid,noFilter]\n#{table}",
           "Catalog::notAView: [sysml-grid,noFilter]: this view has no element filter"]
        ]
        cases.each do |(name, page, src, want)|
          html, warnings = convert(src, page)
          assert_equal 1, warnings.length, name
          assert_equal want, warnings[0].to_s, name
          assert_includes html, '<div class="sysml-failed">', name
        end
      end

      # The content's failure cases (MC-19): a content table without a
      # template row, with a third row, and a template row shorter than
      # the header's columns — the parser drops it as incomplete, so the
      # failure names the row that is missing.
      def test_the_content_errors
        cases = [
          ["no template row", "Catalog::notAView",
           "[sysml-grid,protocolCatalog]\n|===\n| Name | priority\n|===\n",
           "Catalog::notAView: [sysml-grid,protocolCatalog]: the content table has no template row: " \
           "its second row is the template row, one cell per column of the header; a shorter row is dropped as incomplete"],
          ["three rows", "Catalog::notAView",
           "[sysml-grid,protocolCatalog]\n|===\n| A | B\n\n| x | y\n\n| z | w\n|===\n",
           "Catalog::notAView: [sysml-grid,protocolCatalog]: the content table has 3 rows; a grid's template is one row: the header, then the template row"],
          ["cell count differs", "Catalog::notAView",
           "[sysml-grid,protocolCatalog]\n|===\n| A | B\n| x\n|===\n",
           "Catalog::notAView: [sysml-grid,protocolCatalog]: the content table has no template row: " \
           "its second row is the template row, one cell per column of the header; a shorter row is dropped as incomplete"]
        ]
        cases.each do |(name, page, src, want)|
          html, warnings = convert(src, page)
          assert_equal 1, warnings.length, name
          assert_equal want, warnings[0].to_s, name
          assert_includes html, '<div class="sysml-failed">', name
        end
      end
    end
  end
end
