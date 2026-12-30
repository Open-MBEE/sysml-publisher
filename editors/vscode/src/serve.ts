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
// while no index serves answers undefined (the endpoint 404s). The
// client renderer's spike (M2, PLAN.md) rides the same object: the
// engine's manifest (the model and plugin files the worker seeds its
// filesystem with), the addresses the same-origin proxies forward to,
// and the client's own renders, stored for the parity harness.
export interface PreviewBridge {
  // page answers the driver's own JSON document for the qualified name
  // ("ok" with the page, "stale", "noPage", "failed"), or undefined
  // when no index is serving. A "stale" answer is the endpoint's 409:
  // the asking shell reloads, the index as it now is.
  page(qn: string, v: string | undefined): Promise<string | undefined>;
  // warnings takes the body the shell posted (one page's macro
  // warnings, JSON) — the diagnostics' route for them (EX-3).
  warnings(body: string): void;
  // engine answers the worker's manifest (M2, PLAN.md) — the model
  // dir and the plugins dir (the worker's settings), the model files'
  // and the plugins' workspace-relative paths (the workspace seed),
  // and the engine's Ruby sources' paths (the /app seed) — or
  // undefined when the client renderer is not enabled.
  engine(): {
    modelDir: string;
    macrosDir: string;
    modelFiles: string[];
    pluginFiles: string[];
    engineFiles: string[];
  } | undefined;
  // addresses are the proxies' targets: the SysML service's (the
  // worker's Connect calls ride /api/**) and the renderer bridge's
  // (dot and drawio ride /bridge/**), both plain http on localhost.
  apiAddress(): string | undefined;
  rendererAddress(): string | undefined;
  // clientRender stores the worker's own render of a page — the parity
  // harness's input (M2) — and clientRendered hands the stored one
  // back by qualified name.
  clientRender(doc: unknown): void;
  clientRendered(qn: string): string | undefined;
}

// startServer serves siteDir on port; it answers once the server
// listens. The URL is http://localhost:<port>/ — the address the
// extension's canonical links carry (CFG-5's preview link). The
// dynamic preview's routes ride beside the static files (PLAN.md):
// /page/<qualified name> the engine's page endpoint (409 when the
// asking shell's hash is not the served one), POST /warnings the
// shell's posted warnings, and every path that is neither a file on
// disk nor a route is the shell — the pages are never written, the
// shell is what a page path serves, deep links included. The client
// renderer's (M2, PLAN.md): the engine's files mounted read-only at
// their prefixes (the wasm module, the bundled Ruby, the workspace's
// model and plugin files), the worker's manifest, the SysML service
// and the renderer bridge reached same-origin at /api/** and
// /bridge/**, and the worker's own renders stored for the parity
// harness.
export function startServer(
  siteDir: string,
  port: number,
  bridge?: PreviewBridge,
  mounts: Array<{ prefix: string; root: string }> = [],
): Promise<Served> {  const root = path.resolve(siteDir);
  // The longest prefix wins: a mount inside another's (the workspace's
  // inside /engine/) is matched first, or the outer one 404s it (M2).
  const sortedMounts = [...mounts].sort((a, b) => b.prefix.length - a.prefix.length);
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        void answer(req, res, root, bridge, sortedMounts);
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
  mounts: Array<{ prefix: string; root: string }> = [],
): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (bridge && url.pathname === "/engine/manifest.json") {
    answerEngineManifest(res, bridge);
    return;
  }
  if (bridge && url.pathname.startsWith("/client-render/")) {
    answerClientRender(req, res, url, bridge);
    return;
  }
  if (bridge && url.pathname.startsWith("/api/")) {
    await proxy(req, res, bridge.apiAddress(), "/api");
    return;
  }
  if (bridge && url.pathname.startsWith("/bridge/")) {
    await proxy(req, res, bridge.rendererAddress(), "/bridge");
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
  // The engine's mounted files: the worker's wasm module, its bundled
  // Ruby, the workspace's model and plugin files — read-only, no
  // caching (PLAN.md).
  for (const m of mounts) {
    if (url.pathname.startsWith(m.prefix)) {
      serveMounted(req, res, url, m);
      return;
    }
  }
  if (bridge && url.pathname.startsWith(PageRoute)) {
    await answerPage(req, res, url, bridge);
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
      sendFile(res, shell);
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
  sendFile(res, file);
}

// answerPage is the page endpoint: the driver's own JSON document, the
// asking shell's hash beside the name. A stale answer is 409 — the
// shell reloads, the index as it now is (PLAN.md).
// sendFile pipes the file's bytes to the response. The stream dies
// with the response: a client that abandons a load mid-transfer (the
// panel's iframe reloads on every republish) leaves the pipe's read
// stream open until the GC collects it, and on Windows that fd — open
// without FILE_SHARE_DELETE — blocks deleting the file (the
// 2026-12-30 run's cleanup EPERM on site\index.html). The close
// handler destroys the stream, the fd with it.
function sendFile(res: http.ServerResponse, file: string): void {
  const stream = fs.createReadStream(file);
  stream.pipe(res);
  res.on("close", () => stream.destroy());
}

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

// answerEngineManifest is the worker's manifest (M2, PLAN.md): the
// model files' and the plugins' workspace-relative paths, the worker
// seeds its filesystem from.
function answerEngineManifest(res: http.ServerResponse, bridge: PreviewBridge): void {
  const doc = bridge.engine();
  if (!doc) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-cache" });
  res.end(JSON.stringify(doc));
}

// answerClientRender is the parity harness's route (M2, PLAN.md): the
// worker POSTs its own render of a page — the boot's and render's
// records with it, one document — and asks it back by qualified name,
// the test's comparison against the page endpoint's.
function answerClientRender(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  bridge: PreviewBridge,
): void {
  if (req.method === "POST") {
    let body = "";
    req.on("data", (c: Buffer) => {
      body += c.toString();
    });
    req.on("end", () => {
      try {
        bridge.clientRender(JSON.parse(body));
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
  const qn = decodeURIComponent(url.pathname.slice("/client-render/".length));
  const doc = bridge.clientRendered(qn);
  if (doc === undefined) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("not found");
    return;
  }
  res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-cache" });
  res.end(doc);
}

// proxy forwards the request to the service or the renderer bridge at
// the address, the mount's prefix stripped from the path — the
// worker's Connect calls and program renders ride the preview's own
// origin (M2, PLAN.md: the same-origin proxy that replaces CORS and
// keeps the service's address private). Plain http, not the host's
// fetch (the refused-connection lesson).
async function proxy(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  address: string | undefined,
  prefix: string,
): Promise<void> {
  if (!address || req.method !== "POST") {
    res.writeHead(address ? 405 : 404).end();
    return;
  }
  const url = new URL(req.url ?? "/", "http://localhost");
  const target = url.pathname.slice(prefix.length) + url.search;
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    const [host, port] = address.split(":");
    const up = http.request(
      {
        host,
        port: Number(port),
        path: target,
        method: "POST",
        headers: {
          "content-type": req.headers["content-type"] ?? "application/json",
          "content-length": body.length,
        },
      },
      (upRes) => {
        res.writeHead(upRes.statusCode ?? 502, {
          "content-type": upRes.headers["content-type"] ?? "application/json",
          "cache-control": "no-cache",
        });
        upRes.pipe(res);
      },
    );
    up.once("error", () => {
      res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
      res.end("the proxied endpoint answers nothing");
    });
    up.end(body);
  });
}

// serveMounted answers a mounted engine file: resolved under the
// mount's root, traversal refused, no caching (M2, PLAN.md).
function serveMounted(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  m: { prefix: string; root: string },
): void {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405).end();
    return;
  }
  let rel = decodeURIComponent(url.pathname.slice(m.prefix.length));
  const file = path.join(m.root, rel);
  if (!path.resolve(file).startsWith(path.resolve(m.root) + path.sep) ||
      !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("not found");
    return;
  }
  res.writeHead(200, { "content-type": Mime[path.extname(file).toLowerCase()] ?? "application/octet-stream", "cache-control": "no-cache" });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  sendFile(res, file);
}
