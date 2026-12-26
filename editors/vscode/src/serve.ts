// Copyright 2026 Petr Mukhachev | SPDX-License-Identifier: Apache-2.0
// The preview's static server (EX-6): the site folder served on a
// localhost port, the WEBrick role of the command line's -serve in the
// extension's Node side. Files under the site folder, index.html for a
// folder path, 404 for the rest; no caching, so the panel's reload
// always shows the site as it now is.

import * as fs from "fs";
import * as http from "http";
import * as path from "path";

const Mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
};

export interface Served {
  url: string;
  close(): Promise<void>;
}

// PreviewBridge is the serving site's reach into the engine (PLAN.md):
// the page endpoint's answers and the shell's posted warnings. The
// bridge is late-bound — the server starts before the engine boots, so
// its methods read the manager's current runtime — and a page asked
// while no index serves answers undefined (the endpoint 404s).
export interface PreviewBridge {
  // page answers the driver's own JSON document for the qualified name
  // ("ok" with the page, "stale", "noPage", "failed"), or undefined
  // when no index is serving. A "stale" answer is the endpoint's 409:
  // the asking shell reloads, the index as it now is.
  page(qn: string, v: string | undefined): Promise<string | undefined>;
  // warnings takes the body the shell posted (one page's macro
  // warnings, JSON) — the diagnostics' route for them (EX-3).
  warnings(body: string): void;
}

// startServer serves siteDir on port; it answers once the server
// listens. The URL is http://localhost:<port>/ — the address the
// extension's canonical links carry (CFG-5's preview link). The
// dynamic preview's routes ride beside the static files (PLAN.md):
// /page/<qualified name> the engine's page endpoint (409 when the
// asking shell's hash is not the served one), POST /warnings the
// shell's posted warnings, and every path that is neither a file on
// disk nor a route is the shell — the pages are never written, the
// shell is what a page path serves, deep links included.
export function startServer(siteDir: string, port: number, bridge?: PreviewBridge): Promise<Served> {
  const root = path.resolve(siteDir);
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        answer(req, res, root, bridge);
      } catch {
        res.writeHead(500).end();
      }
    });
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      resolve({
        url: `http://localhost:${(server.address() as { port: number }).port}/`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

// PageRoute is the site's page endpoint path: /page/<qualified name>,
// the name URI-encoded (quoted SysML names carry spaces).
const PageRoute = "/page/";
async function answer(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  root: string,
  bridge?: PreviewBridge,
): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (bridge && url.pathname.startsWith(PageRoute)) {
    await answerPage(req, res, url, bridge);
    return;
  }
  if (bridge && url.pathname === "/warnings") {
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    let body = "";
    req.on("data", (c: Buffer) => {
      body += c.toString();
    });
    req.on("end", () => {
      try {
        bridge.warnings(body);
        res.writeHead(204).end();
      } catch {
        res.writeHead(400).end();
      }
    });
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405).end();
    return;
  }
  // The site's paths are slash paths under the site root; %2B stays a
  // plus (the pages' own escaping, Tree.href's rule) and traversal is
  // refused by the startsWith check.
  let rel = decodeURIComponent(url.pathname);
  let file = path.join(root, rel);
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
    file = path.join(file, "index.html");
    rel = path.join(rel, "index.html");
  }
  if (!path.resolve(file).startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    // Not a file: a page path is the shell's (the pages are never
    // written, PLAN.md) — the pages' own paths, which end in
    // index.html, and any extensionless path a page's folder spells.
    // Another extension means an asset that is not there: 404.
    const shell = path.join(root, "index.html");
    if (bridge && (rel.endsWith("index.html") || !path.extname(rel)) && fs.existsSync(shell)) {
      res.writeHead(200, { "content-type": Mime[".html"], "cache-control": "no-cache" });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      fs.createReadStream(shell).pipe(res);
      return;
    }
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("not found");
    return;
  }
  const type = Mime[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  res.writeHead(200, { "content-type": type, "cache-control": "no-cache" });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  fs.createReadStream(file).pipe(res);
}

// answerPage is the page endpoint: the driver's own JSON document, the
// asking shell's hash beside the name. A stale answer is 409 — the
// shell reloads, the index as it now is (PLAN.md).
async function answerPage(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  bridge: PreviewBridge,
): Promise<void> {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405).end();
    return;
  }
  if (!bridge) {
    res.writeHead(404).end();
    return;
  }
  const qn = decodeURIComponent(url.pathname.slice(PageRoute.length));
  const v = url.searchParams.get("v") ?? undefined;
  let doc: string | undefined;
  try {
    doc = await bridge.page(qn, v);
  } catch {
    doc = undefined;
  }
  if (doc === undefined) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("not found");
    return;
  }
  let status = "failed";
  try {
    status = JSON.parse(doc).status;
  } catch {
    // not the driver's document: answered as failed below
  }
  if (status === "stale") {
    res.writeHead(409, { "content-type": "application/json; charset=utf-8" });
    res.end(doc);
    return;
  }
  res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-cache" });
  res.end(doc);
}
