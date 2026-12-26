// Copyright 2026 Petr Mukhachev | SPDX-License-Identifier: Apache-2.0
//
// preview.js is the dynamic preview's controller (PLAN.md): the shell's
// body is empty, and this script answers the navigations — the
// sidebar's and the pages' links are real anchors, and a click on one
// fetches the page from the preview's page endpoint and swaps the
// content in, no full page load. The tree cache is the shell's own: the
// sidebar is built from the tree data the shell carries (sidebar.js,
// over the same data the static pages embed), and a browser reload
// refetches the shell, which carries the index as it now is. A page
// without a representation is rendered on the spot — the shell knows it
// is empty (the tree data's class), no endpoint call. A figure page's
// mermaid.min.js is loaded on the first one that needs it and the
// figures drawn then (MC-25: the asset is written when a page shows a
// figure). The page's warnings are posted to the preview's warnings
// endpoint, where the editor's Problems take them (EX-3). A page whose
// hash is not the served one is answered 409: the shell is stale, and a
// reload fetches the index as it now is.
(function () {
  "use strict";

  var content = document.getElementById("content");
  if (!content) return;
  var dataEl = document.getElementById("sysml-tree-data");
  if (!dataEl) return;
  var siteTitle = document.title;
  var modelHash = content.getAttribute("data-model-hash") || "";
  var tree = [];
  var byKey = {};
  try {
    tree = JSON.parse(dataEl.textContent) || [];
  } catch (e) {
    tree = [];
  }
  (function index(nodes) {
    nodes.forEach(function (n) {
      byKey[n.key] = n;
      if (n.children) index(n.children);
    });
  })(tree);

  // keyOfPath is the site path a URL names: the served page paths are
  // the pages' folders ("/T/u/") and the landing is "/", the key the
  // tree data carries.
  function keyOfPath(pathname) {
    var p = decodeURIComponent(pathname);
    if (p === "/" || p === "") return "";
    return p.replace(/\/index\.html$/, "").replace(/^\/+/, "").replace(/\/+$/, "");
  }

  function landing() {
    document.title = siteTitle;
    var h1 = document.createElement("h1");
    h1.textContent = siteTitle;
    var p = document.createElement("p");
    p.textContent = "Select an element in the page tree.";
    content.replaceChildren(h1, p);
    active(null);
  }

  function renderEmpty(node) {
    document.title = node.title + " — " + siteTitle;
    var h1 = document.createElement("h1");
    h1.textContent = node.title;
    var qualified = document.createElement("p");
    qualified.className = "qualified-name";
    qualified.textContent = node.element;
    var empty = document.createElement("p");
    empty.className = "empty-page";
    empty.textContent =
      "This element has no AsciiDoc representation. See the pages below it in the tree.";
    content.replaceChildren(h1, qualified, empty);
    active(node.key);
  }

  function renderNotFound(key) {
    document.title = siteTitle;
    var h1 = document.createElement("h1");
    h1.textContent = "No page here";
    var p = document.createElement("p");
    p.textContent = "The site has no page at " + key + ".";
    content.replaceChildren(h1, p);
    active(null);
  }

  function sections(pg) {
    var frag = document.createDocumentFragment();
    var h1 = document.createElement("h1");
    h1.innerHTML = pg.title.html; // the renderer's trusted markup
    frag.appendChild(h1);
    var qualified = document.createElement("p");
    qualified.className = "qualified-name";
    qualified.textContent = pg.qualifiedName;
    frag.appendChild(qualified);
    [["own", "rep"], ["inherited", "rep inherited"]].forEach(function (kind) {
      pg[kind[0]].forEach(function (body) {
        var section = document.createElement("section");
        section.className = kind[1];
        var div = document.createElement("div");
        div.innerHTML = body; // the renderer's trusted markup
        while (div.firstChild) section.appendChild(div.firstChild);
        frag.appendChild(section);
      });
    });
    return frag;
  }

  var mermaidLoading = false;
  function drawMermaid() {
    if (window.mermaid && window.mermaid.run) {
      window.mermaid.run({ nodes: content.querySelectorAll("pre.mermaid") });
      return;
    }
    if (mermaidLoading) return;
    mermaidLoading = true;
    var s = document.createElement("script");
    s.src = "/assets/mermaid.min.js";
    s.addEventListener("load", function () {
      if (window.mermaid && window.mermaid.run) {
        window.mermaid.run({ nodes: content.querySelectorAll("pre.mermaid") });
      }
    });
    document.head.appendChild(s);
  }

  function report(warnings) {
    if (!warnings || !warnings.length) return;
    try {
      fetch("/warnings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ hash: modelHash, warnings: warnings }),
      });
    } catch (e) {
      // the preview serves; the warnings endpoint failing is no page failure
    }
  }

  function render(pg, node) {
    document.title = pg.title.text + " — " + siteTitle;
    content.replaceChildren();
    content.appendChild(sections(pg));
    active(node.key);
    if (pg.needsMermaid) drawMermaid();
    if (window.sysmlSort) window.sysmlSort(); // the page's new tables (SB-4)
    report(pg.warnings);
  }

  function active(key) {
    // The sidebar's widget owns its rows (sidebar.js); the event asks it
    // to mark the one item this page is of (SB-3).
    try {
      document.dispatchEvent(new CustomEvent("sysml-preview-active", { detail: { key: key } }));
    } catch (e) {}
  }

  var navigating = false;
  function navigate(key, push) {
    if (navigating) return;
    var node = byKey[key];
    if (key !== "" && !node) {
      renderNotFound(key);
      if (push) history.pushState(null, "", "/" + key + "/");
      return;
    }
    if (key === "" || !node) {
      landing();
      if (push) history.pushState(null, "", "/");
      return;
    }
    if (node.classes === "empty") {
      // The shell knows the page has no representation; no endpoint call.
      renderEmpty(node);
      if (push) history.pushState(null, "", "/" + node.key + "/");
      return;
    }
    navigating = true;
    var url = "page/" + encodeURIComponent(node.element) +
      (modelHash ? "?v=" + encodeURIComponent(modelHash) : "");
    fetch(url).then(function (r) {
      if (r.status === 409) {
        // The shell's index is stale: a reload carries it as it now is.
        location.reload();
        return null;
      }
      if (!r.ok) throw new Error("the page endpoint answered " + r.status);
      return r.json();
    }).then(function (answer) {
      navigating = false;
      if (!answer) return;
      if (answer.status === "ok") {
        render(answer.page, node);
        if (push) history.pushState(null, "", "/" + node.key + "/");
      } else {
        renderNotFound(node.key);
      }
    }).catch(function () {
      navigating = false;
      renderNotFound(node.key);
    });
  }

  document.addEventListener("click", function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey ||
        e.shiftKey || e.altKey) return;
    var a = e.target && e.target.closest ? e.target.closest("a") : null;
    if (!a || !a.href) return;
    var url = new URL(a.href, location.href);
    if (url.origin !== location.origin) return;
    // The site's page paths only: the landing and the pages' folders —
    // anything else (an anchor, an asset) loads as it would.
    if (url.pathname !== "/" && !/\/index\.html$/.test(url.pathname)) return;
    if (url.search || url.hash) return;
    e.preventDefault();
    navigate(keyOfPath(url.pathname), true);
  });
  window.addEventListener("popstate", function () {
    navigate(keyOfPath(location.pathname), false);
  });

  navigate(keyOfPath(location.pathname), false);
})();
