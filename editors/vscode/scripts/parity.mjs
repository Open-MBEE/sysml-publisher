// The parity corpus harness (M3's gate, PLAN.md): every documented
// page of every parsing testdata fixture, rendered twice — by the
// extension host's engine (the Ruby driver, one process per fixture)
// and by the browser worker (headless Chromium, one boot per fixture)
// — and the two PageResults compared field by field. The tolerated
// nondeterminism is none within a page: both engines run the same
// Core over the same workspace-relative names, their program renders
// failing identically (NoPrograms: the harness's manifest carries no
// bridge, the server driver's env names none). Durations and the
// records arrays are the workers' own and are not part of a page.
//
// Skips, naming the reason (the Servicetest rule): no Chromium, no
// service binary, a fixture whose build fails. The summary is the
// gate's answer: fixtures, pages, mismatches.
import * as assert from "node:assert";
import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.resolve(EXT, "..", "..");
const SERVICE = process.env.SYSML_SERVICE_BIN ?? "/home/pete/go/bin/sysml-grpc";
const CHROMIUM = process.env.SYSML_CHROMIUM ?? "/usr/bin/chromium";

const skip = (reason) => {
  console.log(`[parity] skip: ${reason}`);
  process.exit(0);
};
if (!fs.existsSync(CHROMIUM)) skip(`no Chromium at ${CHROMIUM} (SYSML_CHROMIUM names one)`);
if (!fs.existsSync(SERVICE)) skip(`no sysml-grpc at ${SERVICE} (SYSML_SERVICE_BIN names one)`);

const walk = (dir, root, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, root, out);
    else out.push(path.relative(root, p).split(path.sep).join("/"));
  }
  return out;
};
const modelFilesOf = (ws) => walk(path.join(ws, "model"), ws);
const engineFiles = walk(path.join(EXT, "ruby"), path.join(EXT, "ruby"))
  .filter((p) => p !== "ruby+stdlib.wasm" && p !== "client-engine.js");

// The service: one for the whole run. Its stderr is ignored — a
// service writes ~27 KB of log per parse, and a pipe nobody drains
// blocks it at 64 KB, hanging every build after the second (the
// harness's first run's lesson; the extension's own service.ts drains
// its service's log for the same reason). Stdout is drained after the
// address's first line, for the same reason.
const service = cp.spawn(SERVICE, ["-port", "0", "-report-address", "-health-port", "0", "-host", "127.0.0.1"],
  { stdio: ["ignore", "pipe", "ignore"] });
const api = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("no address in 60s")), 60_000);
  let acc = "";
  service.stdout.setEncoding("utf8");
  service.stdout.on("data", (d) => {
    acc += d;
    const i = acc.indexOf("\n");
    if (i >= 0) {
      clearTimeout(timer);
      service.stdout.resume(); // the service's own chatter keeps flowing
      resolve(acc.slice(0, i).trim());
    }
  });
  service.once("exit", () => reject(new Error("the service exited")));
});
console.log(`[parity] the service at ${api}`);

// runFixture builds the site with the driver and answers
// { pages: {qn: page}, hash } — the server's side of the comparison —
// or { failed: why }.
async function runServer(fixtureName, ws) {
  const env = {
    ...process.env,
    BUNDLE_GEMFILE: path.join(REPO, "Gemfile"),
    SYSML_API: api,
    SYSML_MODEL_DIR: "model",
    SYSML_SITE_DIR: path.join(ws, "site"),
    SYSML_TITLE: "",
    SYSML_BASE_URL: "",
    SYSML_PREVIEW_URL: "",
    SYSML_MACROS_DIR: "",
    SYSML_VERBOSE: "",
  };
  const proc = cp.spawn("bundle", ["exec", "ruby",
    `-I${path.join(REPO, "lib")}`, `-I${path.join(EXT, "ruby")}`, "-e", `
    require "sysml_publisher"
    $LOAD_PATH.unshift "${path.join(EXT, "ruby")}"
    require "pipeline"
    SysmlPreview::Core.init(ENV, write_site: true)
    answer = SysmlPreview.build_index(1, false)
    if answer != "ok"
      warn "parity-server: build failed"
      exit 0
    end
    require "json"
    manifest = JSON.parse(File.read(File.join(ENV["SYSML_SITE_DIR"], "site.json")))
    hash = SysmlPreview::Core::STATE[:hash]
    pages = {}
    manifest["pages"].each do |p|
      next unless p["file"]
      doc = JSON.parse(SysmlPreview.render_page(p["element"], v: hash))
      pages[p["element"]] = doc["page"] if doc["status"] == "ok"
    end
    File.write(File.join(ENV["SYSML_SITE_DIR"], "server-parity.json"),
               JSON.generate(hash: hash, pages: pages))
    warn "parity-server: #{pages.length} pages"
  `], { cwd: ws, env, stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", (d) => { err += d; });
  await new Promise((resolve) => proc.once("exit", resolve));
  if (err.includes("parity-server: build failed")) {
    return { failed: err.split("\n").filter((l) => l.includes("model error")).join("; ").slice(0, 200) || "the build failed" };
  }
  return JSON.parse(fs.readFileSync(path.join(ws, "site", "server-parity.json"), "utf8"));
}

// runClient boots the worker in headless Chromium over the served
// engine files and answers the stored renders, {qn: page}.
async function runClient(fixtureName, ws, server) {
  const siteDir = path.join(ws, "site");
  // The harness page: the worker's boot and the site's renders, the
  // shell's controller not under test here (the integration suite's).
  fs.writeFileSync(path.join(siteDir, "index.html"), `<!DOCTYPE html>
<html><body><script>
  const qns = ${JSON.stringify(Object.keys(server.pages))};
  const w = new Worker("/engine/client-engine.js");
  let i = 0;
  w.onmessage = (e) => {
    if (e.data.type === "booted" && i < qns.length) {
      w.postMessage({ type: "render", element: qns[i] });
    } else if (e.data.type === "rendered" && e.data.element === qns[i]) {
      i++;
      if (i < qns.length) w.postMessage({ type: "render", element: qns[i] });
    }
  };
  w.postMessage({ type: "boot" });
</script></body></html>`);

  const stored = new Map();
  const bridge = {
    page: async () => undefined,
    warnings: () => {},
    engine: () => ({
      modelDir: "model",
      macrosDir: "",
      modelFiles: modelFilesOf(ws),
      pluginFiles: [],
      engineFiles,
      renderBridge: "", // both engines' program renders fail identically
    }),
    apiAddress: () => api,
    rendererAddress: () => undefined,
    clientRender: (doc) => {
      if (doc && typeof doc.element === "string" && doc.doc) {
        stored.set(doc.element, doc.doc.page);
      }
    },
    clientRendered: (qn) => {
      const hit = stored.get(qn);
      return hit ? JSON.stringify(hit) : undefined;
    },
  };
  const { startServer } = await import(path.join(EXT, "out", "src", "serve.js"));
  const httpServer = await startServer(siteDir, 0, bridge, [
    { prefix: "/engine/workspace/", root: ws },
    { prefix: "/engine/", root: path.join(EXT, "ruby") },
  ]);

  const chrome = cp.spawn(CHROMIUM, [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
    `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "parity-chrome-"))}`,
    httpServer.url,
  ], { stdio: ["ignore", "ignore", "ignore"] });

  const deadline = Date.now() + 90_000;
  for (;;) {
    await new Promise((r) => setTimeout(r, 500));
    if (Object.keys(server.pages).every((qn) => stored.has(qn))) break;
    if (Date.now() > deadline) break;
  }
  chrome.kill("SIGTERM");
  await httpServer.close();
  return stored;
}

// The corpus, filtered when the run names fixtures (the debugging's
// fast path); the mismatches dump both sides for the diff.
const mismatchDir = "/tmp/parity-mismatch";
const filter = process.env.SYSML_PARITY_FIXTURES;
const fixtures = fs.readdirSync(path.join(REPO, "testdata")).sort()
  .filter((name) => !filter || filter.split(",").includes(name));
let totalFixtures = 0, totalPages = 0, skipped = 0;
const mismatches = [];

for (const name of fixtures) {
  const src = path.join(REPO, "testdata", name);
  if (!fs.statSync(src).isDirectory()) continue;
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), `parity-${name}-`));
  fs.mkdirSync(path.join(ws, "model"));
  for (const f of fs.readdirSync(src)) {
    fs.copyFileSync(path.join(src, f), path.join(ws, "model", f));
  }
  const server = await runServer(name, ws);
  if (server.failed) {
    skipped++;
    console.log(`[parity] ${name}: the build failed (${server.failed}) — skipped`);
    continue;
  }
  totalFixtures++;
  const qns = Object.keys(server.pages);
  if (qns.length === 0) {
    console.log(`[parity] ${name}: no documented pages — nothing to compare`);
    continue;
  }
  const started = Date.now();
  const client = await runClient(name, ws, server);
  let pageMismatches = 0;
  const fixtureMismatches = [];
  for (const qn of qns) {
    totalPages++;
    const a = server.pages[qn];
    const b = client.get(qn);
    if (!b) {
      pageMismatches++;
      fixtureMismatches.push(`${qn}: the worker answered nothing`);
      mismatches.push(`${name} ${qn}: the worker answered nothing`);
      continue;
    }
    try {
      assert.deepStrictEqual(b, a);
    } catch (e) {
      pageMismatches++;
      const sa = JSON.stringify(a), sb = JSON.stringify(b);
      let at = 0;
      while (at < sa.length && sa[at] === sb[at]) at++;
      fixtureMismatches.push(`${qn}: differs at ${sa.slice(Math.max(0, at - 40), at + 80)}`);
      mismatches.push(`${name} ${qn}: differs at ${sa.slice(Math.max(0, at - 40), at + 80)}`);
      const dir = path.join(mismatchDir, name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${qn.replace(/[^\w]/g, "_")}.server.json`), JSON.stringify(a, null, 2));
      fs.writeFileSync(path.join(dir, `${qn.replace(/[^\w]/g, "_")}.client.json`), JSON.stringify(b, null, 2));
    }
  }
  console.log(`[parity] ${name}: ${qns.length} pages, ` +
    (pageMismatches === 0 ? "parity" : `${pageMismatches} MISMATCH(ES)`) +
    ` (${Math.round((Date.now() - started) / 1000)}s)` +
    (fixtureMismatches.length ? ` — first: ${fixtureMismatches[0]}` : ""));
  fs.rmSync(ws, { recursive: true, force: true });
}

service.kill("SIGTERM");
console.log(`[parity] ${totalFixtures} fixtures, ${totalPages} pages, ${skipped} skipped, ${mismatches.length} mismatches`);
mismatches.slice(0, 20).forEach((m) => console.log(`  ${m}`));
process.exit(mismatches.length === 0 ? 0 : 1);
