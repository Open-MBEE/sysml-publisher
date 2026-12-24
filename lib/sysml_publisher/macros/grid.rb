# Copyright 2026 Petr Mukhachev
# SPDX-License-Identifier: Apache-2.0

module SysmlPublisher
  module Macros
    # Grid is the block processor sysml-grid: the block
    # attribute line [sysml-grid, <view>] over a table, replaced by
    # a table of the view's exposed elements built from the content's
    # template (MC-37). The content is a table whose first row is the
    # resulting table's header, as written, and whose single following row
    # is the row template. The rows are the exposed elements that carry
    # the view's filter metadata, as sysml-catalog's are (MC-24), in
    # exposure order; the template row is processed in each one's context
    # (MC-2, MC-5), so the sysml-* macros of a cell describe the element
    # the row is for and their links lead from the page's element (MC-18).
    Grid = "sysml-grid"

    # GridRole is the role of the table a grid builds, for
    # styling.
    GridRole = "sysml-grid"

    def self.register_grid(reg)
      Registry.register_custom_block(reg.ad_registry, reg.env, Grid,
                                     ["view"],
                                     GridTable.method(:grid_written),
                                     GridTable.method(:grid))
    end

    module GridTable
      module_function

      # grid_written is the written form of sysml-grid: the block
      # attribute line as written, the view its first attribute.
      def grid_written(name, _sep, _target, attrs)
        %([#{name},#{attrs["view"] || ""}])
      end

      # grid is the custom block's body: the table of the view's exposed
      # elements. c is the Call; reader the Reader of the content, the
      # content table's cells between the |=== (the block is registered
      # over tables). A view with no exposed element carrying the filter
      # metadata gives nil: the macro line is dropped (MC-12).
      def grid(c, reader)
        v = view_of(c)
        ex = CatalogTable.exposure(c.model, v.id)
        filter = CatalogTable.filter(c.model, v.id)
        exposed = CatalogTable.exposed(c.e, ex)
        rows = exposed.select do |el|
          !c.e.md.usages(el.id, filter.id).empty?
        end
        return nil if rows.empty? # nothing to show; the line is dropped (MC-12)

        head, template, tbl = template_of(c, reader.readlines, table_attrs(c.attrs))
        unless template.length == head.length
          raise Error, "the template row has #{template.length} #{template.length == 1 ? 'cell' : 'cells'}; the header has #{head.length}"
        end

        table_of(c, tbl, rows.map { |el| cells_of(c, el, template) })
      end

      # table_attrs are the invocation's table-specific attributes, the
      # content table's own: everything but the macro's own (the style
      # and its positionals, the view the first), the parser's
      # cloaked-context, the id — the returned table's, re-attached after
      # the parse so the parser registers it once — and the header
      # options, which the macro decides itself (the first row is the
      # header, MC-37).
      def table_attrs(attrs)
        attrs.reject do |k, _|
          k.is_a?(Integer) || %w[view cloaked-context id header-option noheader-option].include?(k)
        end
      end

      # view_of is the view the macro's first attribute names, read as
      # sysml-catalog reads its target (MC-15): a view typed by the
      # library's GridView (MC-24). Without the attribute the element
      # whose context the macro runs in is the view (MC-2), as a block
      # macro's no-target default is; an element that is not such a view
      # fails the macro (MC-19).
      def view_of(c)
        CatalogTable.view_of_target(c.attrs["view"] || "", c.element, c.e, "a grid")
      end

      # template_of is the content table's header row and template row,
      # each cell's text as written: the content parsed as a psv table of
      # its own carrying the invocation's table-specific attributes
      # (parse_table), its first body row the header, its second the
      # template, the parsed table itself for table_of to turn into the
      # resulting one. A table without two rows, or with a third, fails
      # the macro (MC-19); a row shorter than the header's columns is
      # dropped by the parser as incomplete, so a short template row
      # fails as the missing row it left.
      def template_of(c, lines, table_attrs)
        tbl = parse_table(c, lines, table_attrs)
        rows = tbl.rows.body
        raise Error, "the content table has no header row: its first row is the header, its second the template row" if rows.empty?
        if rows.length < 2
          raise Error, "the content table has no template row: its second row is the template row, one cell per column of the header; " \
                       "a shorter row is dropped as incomplete"
        end
        if rows.length > 2
          raise Error, "the content table has #{rows.length} rows; a grid's template is one row: the header, then the template row"
        end

        [rows[0].map(&:source), rows[1].map(&:source), tbl]
      end

      # parse_table parses the content lines as a psv table of their own,
      # carrying the invocation's table-specific attributes: wrapped back
      # into |===, with no header assumed — the parser's implicit header
      # takes a blank line after the first row, and MC-37 makes the first
      # row the header whatever the layout — and parsed into a holder
      # under the macro's parent, so nothing of the parse reaches the
      # page's tree.
      def parse_table(c, lines, table_attrs)
        holder = Asciidoctor::Block.new(c.parent, :open, {})
        Macros.parse_content(holder, ["|==="] + lines + ["|==="],
                             table_attrs.merge("noheader-option" => ""))
        holder.blocks.find { |b| Asciidoctor::Table === b } ||
          raise(Error, "the macro's content is not a table; a grid's content is a table with a header row and one template row")
      end

      # cells_of is the template row's cells converted for one element:
      # each cell read as inline AsciiDoc with the normal substitutions,
      # the reading sysml-rep reads a body with (MC-16). The node carries
      # the element's id as the context attribute, so the sysml-* macros
      # of the cell describe that element (MC-2, MC-5) and their links
      # lead from the page's element (MC-18). Read once per element per
      # page (MC-3).
      def cells_of(c, element, template)
        template.map do |text|
          n = Asciidoctor::Inline.new(c.parent, :quoted, text, attributes: {})
          # The node carries the element's id, so the macros in the cell
          # describe that element, not the page's (MC-5, MC-16's way).
          n.set_attr(AttrElement, element.id, true)
          # The substitutions run with the node as their receiver, so an
          # inline macro in the cell sees the node as its parent — the
          # context flows through the attribute (MC-5).
          n.apply_subs(text, Asciidoctor::Substitutors::NORMAL_SUBS)
        end
      end

      # table_of turns the parsed content table into the resulting table,
      # in place: its attributes and columns the content table's own —
      # the cols spec the column widths and alignments, the frame, the
      # grid, the id and the title, a role the user's beside the macro's
      # — its header row the first row's cells, then one body row per
      # element, its cells the converted HTML put through as a
      # passthrough, so MC-18's links and the model's text in them are
      # written verbatim. The id is the invocation's, re-attached here:
      # the parser registers it once, when the block is taken into the
      # document.
      def table_of(c, tbl, rows)
        cols = tbl.columns
        tbl.rows.body.delete_at 1 # the template row leaves the table
        rows.each do |cells|
          tbl.rows.body << cells.each_with_index.map do |html, j|
            Asciidoctor::Table::Cell.new(cols[j], html.empty? ? "" : Macros.passthrough(html), {})
          end
        end
        tbl.attributes.delete "noheader-option"
        tbl.add_role GridRole
        tbl.id = c.attrs["id"] if c.attrs["id"]
        tbl.has_header_option = true
        tbl.send :partition_header_footer, {}
        tbl
      end
    end
  end
end
