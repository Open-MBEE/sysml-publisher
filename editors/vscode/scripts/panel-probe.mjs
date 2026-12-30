// The panel-href probe (EX-2, PLAN.md): the shell tells the panel
// where it is (sysmlPublisherHref, postMessage), and the panel's
// rebuild reload lands on the page the user is on — never the
// landing's empty shell. Headless Chromium loads a wrapper page that
// plays the panel — an iframe deep-linked to a page and a message
// listener forwarding the shell's reports to the parity store — and
// asserts the shell reported its location and the page rendered. No
// VS Code window.
import * as assert from "node:assert";
import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.resolve(EXT, "..", "..");
const WORKSPACE = path.join(EXT, "test-workspace");
const SERVICE = process.env.SYSML_SERVICE_BIN ?? "/home/pete/go/bin/sysml-grpc";
const CHROMIUM = process.env.SYSML_CHROMIUM ?? "/usr/bin/chromium";

if (!fs.existsSync(CHROMIUM)) {
  console.log(`[probe] skip: no Chromium at ${CHROMIUM} (SYSML_CHROMIUM names one)`);
  process.exit(0);
}
if (!fs.existsSync(SERVICE)) {
  console.log(`[probe] skip: no sysml-grpc at ${SERVICE} (SYSML_SERVICE_BIN names one)`);
  process.exit(0);
}

const service = cp.spawn(SERVICE,
  ["-port", "0", "-report-address", "-health-port", "0", "-host", "127.0.0.1"],
  { stdio: ["ignore", "pipe", "ignore"] });
const api = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("no address in 60s")), 60_000);
  let acc = "";
  service.stdout.setEncoding("utf8");
  service.stdout.on("data", (d) => {
    acc += d;
    const i = acc.indexOf("\n");
    if (i >= 0) { clearTimeout(timer); service.stdout.resume(); resolve(acc.slice(0, i).trim()); }
  });
  service.once("exit", () => reject(new Error("the service exited")));
});
console.log(`[probe] the service at ${api}`);

const walk = (dir, root, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, root, out);
    else out.push(path.relative(root, p).split(path.sep).join("/"));
  }
  return out;
};
const modelFiles = walk(path.join(WORKSPACE, "model"), WORKSPACE);
const engineFiles = walk(path.join(EXT, "ruby"), path.join(EXT, "ruby"))
  .filter((p) => p !== "ruby+stdlib.wasm" && p !== "client-engine.js");

// The site: built by the driver the way the preview builds it — the
// workspace as the driver's cwd, the model relative (the
// document-names invariant's shape).
const siteDir = fs.mkdtempSync(path.join(os.tmpdir(), "panel-probe-site-"));
await new Promise((resolve, reject) => {
  const proc = cp.spawn("bundle", ["exec", "ruby",
    `-I${path.join(REPO, "lib")}`, `-I${path.join(EXT, "ruby")}`, "-e", `
    require "sysml_publisher"
    $LOAD_PATH.unshift "${path.join(EXT, "ruby")}"
    require "pipeline"
    SysmlPreview::Core.init(ENV, write_site: true)
    answer = SysmlPreview.build_index(1, false)
    warn "build: #{answer}"
  `], {
    cwd: WORKSPACE,
    env: {
      ...process.env, BUNDLE_GEMFILE: path.join(REPO, "Gemfile"),
      SYSML_API: api, SYSML_MODEL_DIR: "model", SYSML_SITE_DIR: siteDir,
      SYSML_TITLE: "", SYSML_BASE_URL: "", SYSML_PREVIEW_URL: "",
      SYSML_MACROS_DIR: "", SYSML_VERBOSE: "", SYSML_CLIENT_RENDERER: "browser",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let err = "";
  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", (d) => { err += d; });
  proc.once("exit", (code) => {
    if (code === 0 && err.includes("build: ok")) resolve();
    else reject(new Error(`the site build failed: ${err.slice(-300)}`));
  });
});
console.log("[probe] the site built");

// The wrapper page: the panel's half — an iframe deep-linked to a
// page and the shell's reports forwarded to the store.
fs.writeFileSync(path.join(siteDir, "panel.html"), `<!DOCTYPE html>
<html><body>
<iframe id="f" src="/P/Wheel/"></iframe>
<script>
  fetch("/client-render/_parent-armed", { method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ element: "_parent-armed", note: "listener up" }) });
  window.addEventListener("message", (e) => {
    if (e.data && typeof e.data.sysmlPublisherHref === "string") {
      fetch("/client-render/_parent-href", { method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ element: "_parent-href", href: e.data.sysmlPublisherHref }) });
    }
  });
</script>
</body></html>`);

const stored = new Map();
const bridge = {
  page: async (qn) => {
    // The endpoint answers from the worker's stored render — the
    // fallback's shape, the harness's shortcut.
    const hit = stored.get(qn);
    return hit ? JSON.stringify({ status: "ok", page: hit.doc.page }) : undefined;
  },
  warnings: () => {},
  engine: () => ({
    modelDir: "model", macrosDir: "", modelFiles, pluginFiles: [],
    engineFiles, renderBridge: "",
  }),
  apiAddress: () => api,
  rendererAddress: () => undefined,
  clientRender: (doc) => {
    if (doc && typeof doc.element === "string") stored.set(doc.element, doc);
  },
  clientRendered: (qn) => {
    const hit = stored.get(qn);
    return hit ? JSON.stringify(hit) : undefined;
  },
};
const { startServer } = await import(path.join(EXT, "out", "src", "serve.js"));
const httpServer = await startServer(siteDir, 0, bridge, [
  { prefix: "/engine/workspace/", root: WORKSPACE },
  { prefix: "/engine/", root: path.join(EXT, "ruby") },
]);
console.log(`[probe] serving ${httpServer.url}`);

const chrome = cp.spawn(CHROMIUM, [
  "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
  `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "panel-probe-chrome-"))}`,
  `${httpServer.url}panel.html`,
], { stdio: ["ignore", "ignore", "ignore"] });

const deadline = Date.now() + 120_000;
for (;;) {
  await new Promise((r) => setTimeout(r, 1000));
  if (stored.has("_parent-href") && stored.has("P::Wheel")) break;
  if (Date.now() > deadline) break;
}
chrome.kill("SIGTERM");
await new Promise((r) => setTimeout(r, 1500));

const report = stored.get("_parent-href");
console.log(`[probe] the shell reported: ${report ? report.href : "nothing"}`);
const page = stored.get("P::Wheel");
console.log(`[probe] the page rendered: ${page && page.doc ? page.doc.status : "nothing"}`);
assert.strictEqual(report && report.href, "/P/Wheel/",
  "the shell reported its location to the panel");
assert.strictEqual(page && page.doc && page.doc.status, "ok",
  "the deep-linked page rendered");
console.log("[probe] PASS: the shell reports its location, and the deep-linked page rendered");

await httpServer.close();
service.kill("SIGTERM");
process.exit(0);
