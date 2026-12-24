# Copyright 2026 Petr Mukhachev
# SPDX-License-Identifier: Apache-2.0

module SysmlPublisher
  module Macros
    # The block macro sysml-specials-of::[<element>][] (MC-36), replaced by
    # a nested bullet list of the elements that specialize the element the
    # target names, the page's element without one: every specialization
    # relationship any element of the model owns whose general is the
    # element contributes an item, whatever kind of specialization it is
    # — typing (a usage typed by the element), subsetting and reference
    # subsetting (a usage written :> it), redefinition (a usage written
    # :>> it), subclassification (a definition written :> it) and
    # specialization. The specialists of a specialist nest under it, so a
    # chain nests transitively; an element that reaches the element
    # through two specialists appears under each; the walk is cycle-safe.
    # The kind attribute narrows the relationships shown; the rep
    # attribute builds each item's text from a representation (MC-33).
    SpecialsOf = "sysml-specials-of"

    # SpecialsOfRole is the role of every level of the list, for styling.
    SpecialsOfRole = "sysml-specials-of"

    def self.register_specials_of(reg)
      Registry.register_block(reg.ad_registry, reg.env, SpecialsOf, ["rep"],
                              Specials.method(:written),
                              lambda do |c|
                                id = c.element.id
                                unless c.target.empty?
                                  id = c.resolve(c.target).id
                                end
                                kinds = Specials.kinds_of(c.attrs)
                                rep = Members::RepItems.new(c.attrs)
                                list = Specials.nested_list(c, rep, kinds, id, { id => true })
                                if (msg = rep.warning) != ""
                                  c.e.emit(Warning.of(c.page.qualified_name, c.macro, msg))
                                end
                                list
                              end)
    end

    # Specials is the macro's machinery: the kind table, the written form,
    # the nested list, and, in Env#specials (below), the reverse index the
    # list is built from. It shares the list items' machinery with
    # sysml-member-list (Members).
    module Specials
      module_function

      # SPECIALIZATION_KINDS are the metaclasses a specialization
      # relationship's metaclass names (MC-36), as OpenSysML exports them.
      # Others (a metaclass the API adds) show under their own name.
      SPECIALIZATION_KINDS = %w[
        FeatureTyping Subsetting ReferenceSubsetting Redefinition
        Subclassification Specialization
      ].freeze

      # KINDS maps a kind attribute's tokens, compared in any letter case,
      # to the metaclasses: each kind's word and the metaclass name
      # itself. "reference" is the word for ReferenceSubsetting, the
      # reference subsetting a chained reference writes (the API exports a
      # plain reference subsetting as Subsetting).
      KINDS = {
        "typing" => "FeatureTyping",
        "subsetting" => "Subsetting",
        "reference" => "ReferenceSubsetting",
        "referencesubsetting" => "ReferenceSubsetting",
        "redefinition" => "Redefinition",
        "subclassification" => "Subclassification",
        "specialization" => "Specialization",
        "featuretyping" => "FeatureTyping"
      }.freeze

      # kinds_of is the metaclasses the macro's kind attribute names, nil
      # when it has none (every kind shows). A value naming no kind fails
      # the macro (MC-19).
      def kinds_of(attrs)
        raw = (attrs["kind"] || "").to_s.strip
        return nil if raw.empty?

        raw.split(",").map do |tok|
          mc = KINDS[tok.strip.downcase]
          next mc unless mc.nil?

          # A metaclass spelled as itself is a kind; anything else fails.
          next tok.strip if SPECIALIZATION_KINDS.include?(tok.strip)

          raise Error,
                "unknown specialization kind #{tok.strip.inspect}; the kinds are " \
                "typing, subsetting, reference, redefinition, subclassification " \
                "and specialization"
        end.uniq
      end

      # written is the macro as written in warnings and placeholders: the
      # rep attribute named-style (MC-33), the kind with it.
      def written(name, sep, target, attrs)
        language = Members.attr_language(attrs, "rep")
        kind = (attrs["kind"] || "").to_s.strip
        parts = []
        parts << "rep=#{language}" unless language.empty?
        parts << "kind=#{kind}" unless kind.empty?
        attrs_text = parts.empty? ? "[]" : "[#{parts.join(', ')}]"
        "#{name}#{sep}#{target}#{attrs_text}"
      end

      # nested_list is the list of the element's specialists (MC-36): one
      # item per edge the index answers for the element, filtered to the
      # kinds the kind attribute names (all of them when it has none),
      # each linked to its page when it has one (MC-18), its own
      # specialists nested under it. path carries the ids on the branch
      # being built, the guard that keeps the walk cycle-safe (OpenSysML
      # rejects specialization cycles anyway); an element that reaches the
      # target through two specialists appears under each, so the walk is
      # not pruned across branches. An element with no specialists gives
      # no list; the top level's nil drops the macro line (MC-12).
      def nested_list(c, rep, kinds, id, path)
        kids = c.e.specials.children[id]
        kids = kids.select { |(_, mc)| kinds.nil? || kinds.include?(mc) }
        return nil if kids.empty?

        list = Asciidoctor::List.new(c.parent, :ulist)
        list.update_attributes("role" => SpecialsOfRole)
        kids.each do |(kid, _)|
          text = ""
          from_rep = false
          if rep.enabled?
            text = rep.text(c.e, kid)
            if text.empty?
              rep.missed
            else
              from_rep = true
            end
          end
          if text.empty?
            name = c.e.names.name(kid)
            text = c.e.link_to(c.parent, c.page.id, kid, Macros.escape(name))
            text = Macros.passthrough(text)
          end
          item = Members.add_item(list, kid, text, from_rep)
          unless path[kid]
            if (sub = nested_list(c, rep, kinds, kid, path.merge(kid => true)))
              item << sub
            end
          end
          list << item
        end
        list
      end
    end

    # Env#specials is the specializations index, built on first use
    # (specials).
    class Env
      def specials
        @specials ||= Specials::Index.build(self)
      end
    end

    module Specials
      # Index is the whole-model reverse index of specializations (MC-36):
      # children maps an element id to the elements that specialize it
      # directly, each as [id, metaclass], in declaration order, built on
      # first use and shared by every page (MC-3), the way the requirement
      # macros' index is (MC-28..MC-32). The edges come from the
      # specialization relationships elements own: each element's
      # ownedSpecialization read once (the same read the tree's
      # inheritance walk caches), each relationship's general read through
      # it, its kind the relationship's metaclass, which the reference
      # carries with no read of its own. The derived type answer is not
      # used: it cannot say which kind of specialization each type came
      # by, and the specializations semantic metadata implies export as no
      # relationship (§13, 20). Each edge once.
      class Index
        def initialize
          @children = Hash.new { |h, k| h[k] = [] }
        end

        attr_reader :children

        def self.build(env)
          idx = new
          m = env.m
          els = m.query(Client.query(where: Client.instance_of("Usage", "Definition")))
          els.each do |el|
            # The element the query names, in its element form: the model's
            # own ids (contains?, the links, the names) are the
            # ElementProperties answers, which this service spells
            # differently from the query's, so the read layer translates
            # every query id through a read (read_index does the same).
            p = m.props(el.id, "name", "ownedSpecialization")
            eid = p.element.id
            p.refs("ownedSpecialization").each do |s|
              begin
                sp = m.props(s.id, "general")
              rescue Model::NoSuchElementError
                next # a relationship that cannot be read (AGENTS.md §13, 12)
              end
              g = sp.ref("general").id
              next if g.empty? || g == eid

              edge = [eid, s.metaclass]
              kids = idx.children[g]
              kids << edge unless kids.include?(edge)
            end
          end
          idx
        end
      end
    end
  end
end
