// Copyright 2026 Petr Mukhachev | SPDX-License-Identifier: Apache-2.0
//
// Resizing the sidebar (SB-5): dragging the .sidebar-resize strip changes the
// sidebar's width for the page; the width is remembered in the browser and
// applied on every page of the site. The sidebar's page tree (SB-1..3): the
// server's markup is the page's own answer, and the Wunderbaum widget builds
// the same items over the data the page carries, with the collapsible
// branches (SB-6) remembered the width is and the filter box live
// (SB-10); the names knob (SB-11) switches the items' labels between
// the pages' generated titles and the elements' names.
// Hiding the sidebar (SB-9): a button on the sidebar hides it, a button at
// the page's left edge shows it again, and the choice is remembered the same
// way. Progressive enhancement like the table sorting (SB-4): a page whose
// script does not run keeps the default width, the server's open branches,
// and the markup itself, and the strip, inert, changes nothing.
(function () {
  "use strict";

  var MIN = 160, MAX = 640, STEP = 16; // px; keyboard steps, Shift for four
  var KEY = "sysml-publish:sidebar-width";
  var TREE_KEY = "sysml-publish:sidebar-open";
  var HIDDEN_KEY = "sysml-publish:sidebar-hidden";
  var NAMES_KEY = "sysml-publish:sidebar-names";

  var root = document.documentElement;
  var handle = document.querySelector(".sidebar-resize");
  var sidebar = document.querySelector(".sidebar");
  var nav = sidebar && sidebar.querySelector("nav");
  if (!handle || !sidebar) return;

  // Hiding (SB-9): the class on the root, remembered across the site's
  // pages the width and the branches are. The hide button sits on the
  // sidebar; the show button, at the page's left edge, is the layout's
  // to reveal — the class is the whole difference.
  var hideButton = document.querySelector(".sidebar-hide");
  var showButton = document.querySelector(".sidebar-show");
  function setHidden(hidden) {
    root.classList.toggle("sidebar-hidden", hidden);
    if (hideButton) hideButton.hidden = hidden;
    if (showButton) showButton.hidden = !hidden;
    try { localStorage.setItem(HIDDEN_KEY, hidden ? "1" : "0"); } catch (e) {}
  }
  var savedHidden = false;
  try { savedHidden = localStorage.getItem(HIDDEN_KEY) === "1"; } catch (e) {}
  if (savedHidden) setHidden(true);
  if (hideButton) hideButton.addEventListener("click", function () { setHidden(true); });
  if (showButton) showButton.addEventListener("click", function () { setHidden(false); });

  function clamp(px) {
    return Math.min(MAX, Math.max(MIN, px));
  }

  function setWidth(px) {
    root.style.setProperty("--sidebar-width", px + "px");
  }

  function store() {
    try { localStorage.setItem(KEY, String(width)); } catch (e) {}
  }

  function forget() {
    try { localStorage.removeItem(KEY); } catch (e) {}
  }

  // The default is the width the stylesheet gives before any change.
  var def = sidebar.getBoundingClientRect().width;

  // Restore the width the user chose on an earlier page of this site.
  var saved = NaN;
  try { saved = parseFloat(localStorage.getItem(KEY)); } catch (e) {}
  if (!isNaN(saved)) setWidth(clamp(saved));

  var width = clamp(isNaN(saved) ? def : saved);

  // Dragging: from the strip, the width follows the pointer until release.
  var startX = null, startW = 0;
  handle.addEventListener("pointerdown", function (e) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    handle.setPointerCapture(e.pointerId);
    startX = e.clientX;
    startW = width;
    root.classList.add("sidebar-resizing");
    e.preventDefault();
  });
  handle.addEventListener("pointermove", function (e) {
    if (startX === null) return;
    width = clamp(startW + e.clientX - startX);
    setWidth(width);
  });
  function endDrag() {
    if (startX === null) return;
    startX = null;
    root.classList.remove("sidebar-resizing");
    store();
  }
  handle.addEventListener("pointerup", endDrag);
  handle.addEventListener("pointercancel", endDrag);

  // Double-click restores the stylesheet's default.
  handle.addEventListener("dblclick", function () {
    root.style.removeProperty("--sidebar-width");
    width = def;
    forget();
  });

  // Keyboard: the strip is a separator; the arrows widen and narrow it.
  handle.addEventListener("keydown", function (e) {
    var d = e.shiftKey ? 4 * STEP : STEP;
    if (e.key === "ArrowLeft") width = clamp(width - d);
    else if (e.key === "ArrowRight") width = clamp(width + d);
    else return;
    setWidth(width);
    store();
    e.preventDefault();
  });

  // The collapsible branches (SB-6) and the filter box (SB-10). The
  // server's markup — the <details> tree in .sidebar-tree — is the
  // page's own answer; when the widget's file runs, it builds the same
  // items the page carries as data (SB-1..3), and the markup is
  // removed: the branches answer the keyboard, and the filter input
  // goes live — the items that do not match what the user typed are
  // removed, the ancestors of the matches stay, the matches are
  // highlighted (SB-10). The open states are remembered the width is,
  // keyed by the item's site path, the user's own choice over the
  // server default (the current page's path open); never while a
  // filter is applied — the widget expands what the matches need, and
  // that is not the user's choice. Without the script (or the widget's
  // file) the markup itself is the sidebar.
  if (!nav) return;
  var saved = {};
  try {
    var raw = JSON.parse(localStorage.getItem(TREE_KEY));
    if (raw && typeof raw === "object") saved = raw;
  } catch (e) {}

  var box = nav.querySelector(".sidebar-tree");
  var dataEl = document.getElementById("sysml-tree-data");
  var filterInput = nav.querySelector(".sidebar-filter");
  if (box && dataEl && filterInput && window.mar10 &&
      typeof mar10.Wunderbaum === "function") {
    var data;
    try { data = JSON.parse(dataEl.textContent); } catch (e) { data = null; }
    if (data) {
      root.classList.add("sidebar-js");
      // The names knob (SB-11): the sidebar's items carry both the page's
      // generated title and the element's name; the button switches which
      // one a row shows. The widget consumes an item's title into the
      // node itself at load — it is the label its rows draw and what the
      // filter matches (SB-10) — so the pristine title is stashed in the
      // item's payload (pageTitle), the widget's node titles are flipped
      // between the two forms, and an active filter is re-applied over
      // the new titles. The choice is remembered the width, the branches
      // and the hiding are. An item without a page has "" for its title;
      // its name shows in names mode, the empty title back in titles
      // mode. A single-page run (CLI-13) locks the sidebar to the names
      // (SB-12): the nav carries data-names-only, the button is not
      // there, and a choice remembered in the browser is ignored.
      var namesMode = false;
      var locked = nav.getAttribute("data-names-only") === "true";
      try { namesMode = !locked && localStorage.getItem(NAMES_KEY) === "1"; } catch (e) {}
      if (locked) namesMode = true; // SB-12: locked to the names
      var namesButton = nav.querySelector(".sidebar-names");
      // highlightLabel is the label with the query's case-insensitive
      // matches wrapped in a mark, the label's text escaped: model text
      // reaches the page only as text (SB-10).
      function escapeHtml(s) {
        return s.replace(/[&<>"']/g, function (c) {
          return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
        });
      }
      function highlightLabel(label, q) {
        var lower = label.toLowerCase(), ql = q.toLowerCase(), out = [], i = 0;
        if (!ql) return escapeHtml(label);
        while (true) {
          var p = lower.indexOf(ql, i);
          if (p < 0) break;
          out.push(escapeHtml(label.slice(i, p)), "<mark>", escapeHtml(label.slice(p, p + q.length)), "</mark>");
          i = p + q.length;
        }
        out.push(escapeHtml(label.slice(i)));
        return out.join("");
      }
      function applyNamesMode(items) {
        items.forEach(function (d) {
          d.pageTitle = d.title; // the widget consumes title into the node
          if (namesMode && d.name) d.title = d.name;
          if (d.children) applyNamesMode(d.children);
        });
      }
      applyNamesMode(data);
      function showNames(tree, on) {
        tree.visit(function (n) {
          var d = n.data;
          n.title = on ? (d.name || d.pageTitle) : d.pageTitle;
          n.update(); // only rows in the viewport have markup to redraw
        });
      }
      function namesButtonState(on) {
        if (!namesButton) return;
        namesButton.setAttribute("aria-pressed", on ? "true" : "false");
        namesButton.textContent = on ? "Show titles" : "Show names";
      }
      var widget = new mar10.Wunderbaum({
        element: nav.querySelector(".sidebar-wb"),
        header: false,
        quicksearch: false,
        // The tree's row pitch, 15% looser than the widget's 22px (SB-6).
        // The option, not the CSS variable: the widget's scroll math
        // steps by this number, and only when it differs from 22 does it
        // write --wb-row-outer/inner-height itself — outer 25.3px, inner
        // 23.3px, the padding 1px each side.
        rowHeightPx: 25.3,
        // Only the icons the model asked for, as the markup the site
        // draws them with everywhere else (SB-7, SB-8) — a span of the
        // icon's classes, with the glyph in its font, and the colour
        // and family the model named. The callback's HTML is what every
        // re-render of the row shows: an activation rebuilds the icon
        // element without firing the render event, so the callback, not
        // the render handler, owns the icon's markup. A span, not the
        // widget's <i class="wb-icon">: the active row's update replaces
        // that one — with the callback's markup — and only that one.
        icon: function (e) {
          var d = e.node.data;
          if (!d.glyph) return false;
          var st = d.iconStyle ? ' style="' + d.iconStyle + '"' : "";
          return '<span class="wb-icon ' + d.iconClass +
                 '" aria-hidden="true"' + st + ">" + d.glyph + "</span>";
        },
        source: data,
        filter: {
          mode: "hide",
          autoExpand: true,
          highlight: true,
          connect: { inputElem: filterInput },
        },
        // The item's link (SB-2): a real anchor — middle-click and
        // Ctrl-click work as on any link — with aria-current on the
        // current page's (SB-3). A filter match's title shows what the
        // user typed wrapped in a mark (SB-10): the widget stamps its
        // own highlight HTML into the title span, but this handler
        // replaces that span's content, so the anchor draws the
        // highlight itself — the label escaped, the query's
        // case-insensitive matches wrapped — never the widget's HTML,
        // which carries model text unescaped. The icon needs nothing
        // here: the icon callback owns its markup (see above).
        render: function (e) {
          var d = e.node.data;
          var a = document.createElement("a");
          a.href = d.href;
          if (d.active) a.setAttribute("aria-current", "page");
          var label = e.node.title, q = filterInput.value.trim();
          if (q && widget.isFilterActive() && e.node.match) {
            a.innerHTML = highlightLabel(label, q);
          } else {
            a.textContent = label;
          }
          var title = e.nodeElem.querySelector("span.wb-title");
          if (title) title.replaceChildren(a);
        },
        expand: function (e) {
          if (widget.isFilterActive()) return;
          saved[e.node.key] = e.node.expanded;
          try { localStorage.setItem(TREE_KEY, JSON.stringify(saved)); } catch (err) {}
        },
        init: function (e) {
          if (namesMode) {
            showNames(e.tree, true);
            namesButtonState(true);
          }          for (var key in saved) {
            var nd = e.tree.findKey(key);
            if (nd) nd.setExpanded(!!saved[key], { noEvents: true, noAnimation: true });
          }
          e.tree.visit(function (n) {
            if (n.data.active) {
              n.setActive(true, { noEvents: true });
              return false;
            }
          });
          if (box) box.remove(); // the server's markup is replaced
        },
      });
      if (namesButton) namesButton.addEventListener("click", function () {
        namesMode = !namesMode;
        showNames(widget, namesMode);
        namesButtonState(namesMode);
        try { localStorage.setItem(NAMES_KEY, namesMode ? "1" : "0"); } catch (e) {}
        // The filter matched the titles the rows showed; it answers for
        // what is shown now (SB-10).
        if (filterInput.value.trim()) widget.filterNodes(filterInput.value.trim());
      });
      // The dynamic preview's controller (preview.js, PLAN.md) asks for
      // the one item the page it rendered is of (SB-3): the flags move,
      // the rows redraw with the anchor's aria-current following. A
      // static page dispatches nothing; this is the shell's alone.
      document.addEventListener("sysml-publisher-active", function (e) {
        var key = e.detail && e.detail.key;
        widget.visit(function (n) {
          var now = key !== null && key !== undefined && n.key === key;
          if (!!n.data.active !== now) {
            n.data.active = now;
            n.update(); // the row's anchor redraws with the flag
          }
        });
        if (key !== null && key !== undefined) {
          var nd = widget.findKey(key);
          if (nd) nd.setActive(true, { noEvents: true });
        }
      });
    }
  }
})();
