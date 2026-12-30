// The click-flow probe (EX-2, DP-6; PLAN.md): the user's flow — the
// panel's iframe on the landing, a click on the sidebar's page —
// simulated same-origin by a wrapper page that expands the package
// branch, clicks the Wheel row's anchor, and reports what the shell
// shows. The shell's answer (the page rendered, the location reported
// to the parent) is asserted; no VS Code window. This is the test the
// worker render path shipped without: the store's document asserted
// the worker's render, the shell's receipt of it was untested, and the
// first real click crashed the controller.
import * as assert from "node:assert";
import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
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
// The service's address prints before its gRPC listener accepts — poll
// until it answers anything (the extension's preflight's rule).
for (;;) {
  const ok = await new Promise((res) => {
    const req = http.get({ host: api.split(":")[0], port: api.split(":")[1], path: "/" },
      (r) => { r.resume(); res(true); });
    req.once("error", () => res(false));
    req.setTimeout(1000, () => { req.destroy(); res(false); });
  });
  if (ok) break;
  await new Promise((r) => setTimeout(r, 300));
}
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
// workspace as the driver's cwd, the model relative.
const siteDir = fs.mkdtempSync(path.join(os.tmpdir(), "click-probe-site-"));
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
      SYSML_MACROS_DIR: "", SYSML_VERBOSE: "", SYSML_CLIENT_RENDERER: "auto",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let err = "";
  let out = "";
  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", (d) => { err += d; });
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (d) => { out += d; });
  proc.once("exit", (code) => {
    if (code === 0 && err.includes("build: ok")) resolve();
    else {
      const why = out.split("\n").filter((l) => l.includes("error")).slice(-2).join(" | ");
      reject(new Error(`the site build failed (${code}): ${err.slice(-120)} :: ${why.slice(0, 300)}`));
    }
  });
});
console.log("[probe] the site built");

// The wrapper page: the panel's half — an iframe on the landing, and
// the shell's reports forwarded to the store. The click: expand the
// package branch, click the Wheel row's anchor, then report the body.
fs.writeFileSync(path.join(siteDir, "panel.html"), `<!DOCTYPE html>
<html><body>
<iframe id="f" src="/"></iframe>
<script>
  window.addEventListener("message", (e) => {
    if (e.data && typeof e.data.sysmlPublisherHref === "string") {
      fetch("/client-render/_parent-href", { method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ element: "_parent-href", href: e.data.sysmlPublisherHref }) });
    }
  });
  setTimeout(() => {
    const f = document.getElementById("f");
    const note = (m) => fetch("/client-render/_click", { method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ element: "_click", note: m }) });
    try {
      const doc = f.contentDocument;
      const exp = doc.querySelector(".sidebar-wb .wb-expander, .sidebar-wb [class*=expander]");
      if (exp) exp.click();
      setTimeout(() => {
        const a = doc.querySelector('a[href*="Wheel"]');
        if (!a) { note("DONE no Wheel anchor"); return; }
        a.click();
        setTimeout(() => {
          const body = doc.getElementById("content");
          note("DONE body=" + (body ? body.textContent.slice(0, 80) : "NO CONTENT") +
            " url=" + f.contentWindow.location.pathname);
        }, 4000);
      }, 1500);
    } catch (e) {
      note("DONE click failed: " + String(e));
    }
  }, 6000);
</script>
</body></html>`);

const stored = new Map();
const bridge = {
  page: async (qn) => {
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
  `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "click-probe-chrome-"))}`,
  `${httpServer.url}panel.html`,
], { stdio: ["ignore", "ignore", "ignore"] });

const deadline = Date.now() + 120_000;
for (;;) {
  await new Promise((r) => setTimeout(r, 1000));
  const c = stored.get("_click");
  if (c && c.note && c.note.startsWith("DONE")) break;
  if (Date.now() > deadline) {
    stored.set("_click", { note: "DONE timed out" });
    break;
  }
}
chrome.kill("SIGTERM");
await new Promise((r) => setTimeout(r, 1500));

const click = stored.get("_click");
console.log(`[probe] the click: ${click ? click.note : "nothing"}`);
const report = stored.get("_parent-href");
console.log(`[probe] the shell reported: ${report ? report.href : "nothing"}`);
const page = stored.get("P::Wheel");
console.log(`[probe] the worker's render: ${page && page.doc ? page.doc.status : "nothing"}`);

assert.ok(click && click.note.includes("body=Wheel page"),
  `the click rendered the page (got: ${click ? click.note : "nothing"})`);
assert.ok(click.note.includes("url=/P/Wheel/"), "the shell's URL followed the page");
assert.strictEqual(report && report.href, "/P/Wheel/",
  "the shell reported its location to the panel");
console.log("[probe] PASS: the sidebar's click rendered the page, and the location was reported");

await httpServer.close();
service.kill("SIGTERM");
process.exit(0);
