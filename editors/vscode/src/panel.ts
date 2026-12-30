// Copyright 2026 Petr Mukhachev | SPDX-License-Identifier: Apache-2.0
// The preview panel (PLAN.md's Phase 3): a webview whose content is an
// iframe on the local preview server (CLI-11), the way the Live
// Preview extension shows its server. The site's relative links, its
// scripts (sorting, the sidebar) and Mermaid work inside the iframe as
// on any server; the panel keeps its context when hidden, so the
// sidebar state and the scroll position survive a switch to the
// editor. Sync (page-level, v1) is navigation: the extension resolves
// the active editor's document through the site manifest (PT-7) and
// points the iframe at that page's URL.

import * as vscode from "vscode";

import { hrefFromPathname } from "./manifest";

export class PreviewPanel {
  private panel?: vscode.WebviewPanel;
  private baseUrl?: string;
  private currentHref = "";
  private readonly onNote?: (msg: string) => void;

  // onNote is the panel's voice (EX-8): the webview's own acts — its
  // boot, the iframe's load — reported through the manager's record
  // stream, so the client renderer's failures have a channel the
  // records carry (a webview whose console is invisible otherwise).
  constructor(onNote?: (msg: string) => void) {
    this.onNote = onNote;
  }

  // show opens (or reveals) the panel on a base URL, at the landing
  // page unless a navigation follows.
  show(baseUrl: string): void {
    this.baseUrl = baseUrl;
    if (this.panel) {
      this.panel.reveal();
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      "sysmlPublisher",
      "SysML Publisher",
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, retainContextWhenHidden: true, enableFindWidget: true },
    );
    panel.onDidDispose(() => {
      if (this.panel === panel) {
        this.panel = undefined;
      }
    });
    // The message channel registers once per panel: a handler per
    // render would multiply — every load re-renders the HTML, and a
    // note or an href report would land N times by the Nth load.
    panel.webview.onDidReceiveMessage((m: { sysmlPanel?: unknown; sysmlPanelHref?: unknown }) => {
      if (typeof m.sysmlPanel === "string") {
        this.onNote?.(m.sysmlPanel);
      }
      if (typeof m.sysmlPanelHref === "string") {
        // The shell's report of where it is (EX-2): the panel tracks
        // the page the user is on, so a rebuild's reload lands on that
        // page — never on the landing's empty shell.
        this.currentHref = hrefFromPathname(m.sysmlPanelHref);
        this.onNote?.(`iframe at ${m.sysmlPanelHref}`);
      }
    });
    this.panel = panel;
    this.render(panel, landingUrl(baseUrl));
  }

  // navigate points the iframe at a page of the site (href from the
  // manifest, site-root relative; "" or undefined is the landing
  // page). It does nothing when the panel already shows that page.
  navigate(baseUrl: string, href?: string): void {
    const target = href ?? "";
    if (!this.panel || (target === this.currentHref && baseUrl === this.baseUrl)) {
      return;
    }
    this.baseUrl = baseUrl;
    this.currentHref = target;
    this.load(target);
  }

  // reload re-renders the page the panel shows — after a republish,
  // whose site the iframe would otherwise keep showing from cache; a
  // src set to the URL it already has does not reload it.
  reload(baseUrl: string, href?: string): void {
    if (!this.panel) {
      return;
    }
    this.baseUrl = baseUrl;
    this.currentHref = href ?? "";
    this.load(this.currentHref);
  }

  // reloadCurrent re-renders the page the panel shows — the page the
  // shell last reported (EX-2: the page the panel shows, never the
  // landing's empty shell), the landing before any navigation — on the
  // base URL now serving. It is the rebuild's refresh, taken when no
  // model editor resolves to carry the reload: the panel is never
  // left showing the site as it was, and the user is never sent back
  // to the empty shell by a page they had open.
  reloadCurrent(baseUrl: string): void {
    if (!this.panel) {
      return;
    }
    this.baseUrl = baseUrl;
    this.load(this.currentHref);
  }

  close(): void {
    this.panel?.dispose();
    this.panel = undefined;
  }

  get open(): boolean {
    return this.panel !== undefined;
  }

  private load(href: string): void {
    if (!this.panel || !this.baseUrl) {
      return;
    }
    const src = (href === "" ? landingUrl(this.baseUrl) : new URL(href, this.baseUrl).toString()) +
      `?sysml-publisher=${Date.now()}`;
    this.render(this.panel, src);
  }

  private render(panel: vscode.WebviewPanel, src: string): void {
    panel.webview.html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8">
<style>html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; }
iframe { width: 100%; height: 100%; border: 0; display: block; }</style>
</head>
<body><iframe id="frame" src="${escapeAttr(src)}"></iframe>
<script>
  // The panel's voice (EX-8): its own acts and the iframe's load state
  // ride postMessage — the one channel a webview's CSP cannot take —
  // and the extension logs them, so a client renderer that fails has
  // its layer named in the records.
  try {
    const vscode = acquireVsCodeApi();
    const send = (m) => { try { vscode.postMessage({ sysmlPanel: String(m) }); } catch (e) {} };
    send("webview booted");
    const f = document.getElementById("frame");
    f.addEventListener("load", () => send("iframe loaded: " + f.src.slice(0, 100)));
    f.addEventListener("error", () => send("iframe error: " + f.src.slice(0, 100)));
    window.addEventListener("error", (e) => send("webview error: " + (e.message || e.error)));
    window.addEventListener("unhandledrejection", (e) => send("webview rejection: " + String(e.reason)));
    // The shell's reports (EX-2): where the iframe is — the panel
    // tracks it, and a rebuild's reload lands on the page the user is
    // on. The source is validated by shape; the payload one string.
    window.addEventListener("message", (e) => {
      const d = e.data as { sysmlPublisherHref?: unknown };
      if (d && typeof d.sysmlPublisherHref === "string") {
        try { vscode.postMessage({ sysmlPanelHref: d.sysmlPublisherHref }); } catch (err) {}
      }
    });
  } catch (e) {
    // acquireVsCodeApi outside a webview: silent
  }
</script>
</body>
</html>`;
  }
}

// landingUrl is the site's root: the landing page (PT-5).
function landingUrl(baseUrl: string): string {
  return baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
}

// escapeAttr escapes a value for a double-quoted attribute.
function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}
