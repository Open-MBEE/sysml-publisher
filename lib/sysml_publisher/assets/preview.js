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
  if (!dataEl) {
    // The shell's data island is this controller's input; its absence
    // is a broken shell, not a quiet exit — say so, to the console and
    // to the preview's store (the page's voice: the layer the failure
    // sits in is what the diagnostics and the harness read).
    console.warn("sysml preview: the shell's tree data is missing; the pages answer from the endpoint only");
    try {
      fetch("/client-render/_page-error", { method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ element: "_page-error",
          message: "the shell's tree data is missing" }) });
    } catch (e) {}
    return;
  }
  var siteTitle = document.title;
  var modelHash = content.getAttribute("data-model-hash") || "";
  var clientRenderer = content.getAttribute("data-client-renderer") || "";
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
      document.dispatchEvent(new CustomEvent("sysml-publisher-active", { detail: { key: key } }));
    } catch (e) {}
  }

  var navigating = false;
  // The client renderer (M3's PLAN.md): when the shell says browser or
  // auto, the worker boots the engine in this webview and renders the
  // pages here — the same driver over the seeded filesystem — and its
  // answer is the page endpoint's shape, rendered identically. The
  // boot's warm-up renders the tree's first documented page, whose
  // stored answer the parity harness compares against the endpoint's;
  // a worker that fails is dropped for this shell's life — one boot
  // attempt, the endpoint answering every navigation after.
  var worker = null;
  var workerReady = false;
  var workerDead = false;
  var warmupDone = false;
  var pendingRenders = {};
  var renderSeq = 0;

  function bootWorker() {
    if (workerDead || worker) {
      return; // one boot attempt per shell; a failed worker stays failed
    }
    try {
      worker = new Worker("/engine/client-engine.js");
    } catch (e) {
      workerDead = true;
      worker = null;
      navigating = false; // the flag must not outlive the worker
      return;
    }
    worker.onerror = function (e) {
      console.log("sysml preview: the client engine's worker failed", e.message || e);
      try {
        fetch("/client-render/_page-error", { method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ element: "_page-error",
            message: "the client engine's worker failed: " + (e.message || e) }) });
      } catch (err) {}
      workerDead = true;
      worker = null; // the endpoint answers the next navigation
      navigating = false; // the flag must not outlive the worker
    };
    // The boot: the worker's engine loads and builds the index when
    // the message arrives — the eager boot's whole point.
    worker.postMessage({ type: "boot" });
    worker.onmessage = function (e) {
      var msg = e.data;
      if (msg.type === "failed") {
        try {
          fetch("/client-render/_page-error", { method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ element: "_page-error",
              message: "the client engine's boot failed: " + (msg.error || "?") }) });
        } catch (err) {}
      }
      if (msg.type === "booted") {
        workerReady = true;
        // The warm-up: the tree's first documented page in tree order,
        // rendered into the harness's store — the shell stays on its
        // landing.
        var first = (function pick(nodes) {
          for (var i = 0; i < nodes.length; i++) {
            if (nodes[i].classes !== "empty") return nodes[i];
            var c = nodes[i].children && pick(nodes[i].children);
            if (c) return c;
          }
          return null;
        })(tree);
        if (first) {
          worker.postMessage({ type: "render", element: first.element, hash: modelHash, warmup: true });
        }
        return;
      }
      if (msg.type === "failed") {
        workerDead = true;
        worker = null;
        workerReady = false;
        navigating = false; // the flag must not outlive the worker
        return;
      }
      if (msg.type === "rendered" && msg.element) {
        var waiter = pendingRenders[msg.element];
        if (msg.warmup || !waiter) {
          return; // the warm-up's answer is the store's; nothing to show
        }
        delete pendingRenders[msg.element];
        var doc = typeof msg.doc === "string" ? JSON.parse(msg.doc) : msg.doc;
        waiter.done(doc, waiter.node);
      }
    };
  }

  function clientRender(node, done) {
    if (workerDead) {
      return false; // one boot attempt per shell; the endpoint answers
    }
    if (!worker) {
      bootWorker();
    }
    if (worker && workerReady) {
      renderSeq++;
      pendingRenders[node.element] = { done: done, node: node };
      worker.postMessage({ type: "render", element: node.element, hash: modelHash });
      return true;
    }
    return false; // still booting: the endpoint answers this navigation
  }

  // reportHref tells the panel's webview parent where the shell is:
  // the panel tracks the page the user is on and a rebuild reloads
  // THAT page, not the landing's empty shell. The parent is another
  // origin (the webview document), so the target is "*" and the
  // payload one string the panel validates; outside a panel (the
  // plain browser, the probes) there is no parent and this is silent.
  function reportHref() {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ sysmlPublisherHref: location.pathname }, "*");
      }
    } catch (e) {}
  }

  function navigate(key, push) {
    if (navigating) return;
    var node = byKey[key];
    if (key !== "" && !node) {
      renderNotFound(key);
      if (push) history.pushState(null, "", "/" + key + "/");
      reportHref();
      return;
    }
    if (key === "" || !node) {
      landing();
      if (push) history.pushState(null, "", "/");
      reportHref();
      return;
    }
    if (node.classes === "empty") {
      // The shell knows the page has no representation; no call at all.
      renderEmpty(node);
      if (push) history.pushState(null, "", "/" + node.key + "/");
      reportHref();
      return;
    }
    var route = function (doc, shownNode) {
      navigating = false;
      if (doc.status === "ok") {
        render(doc.page, shownNode);
        if (push) history.pushState(null, "", "/" + shownNode.key + "/");
      } else {
        renderNotFound(shownNode.key);
      }
      reportHref();
    };
    if ((clientRenderer === "browser" || clientRenderer === "auto") && clientRender(node, route)) {
      navigating = true;
      return;
    }
    navigating = true;
    var url = "/page/" + encodeURIComponent(node.element) +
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
      route(answer, node);
    }).catch(function () {
      navigating = false;
      renderNotFound(node.key);
      reportHref();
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
  // The client renderer's boot (M2's spike, PLAN.md): eager, so the
  // engine is up and the warm-up rendered while the landing shows —
  // a worker that fails falls back to the endpoint's pages.
  if (clientRenderer === "browser" || clientRenderer === "auto") {
    bootWorker();
  }
})();
