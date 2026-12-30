// The shell-wiring probe (M2's spike, PLAN.md): headless Chromium loads
// the real shell the webview's iframe would — built by the Ruby driver
// with the client renderer's flag in it — and every actor reports
// through the parity store with unique keys: the page's errors, the
// controller's steps, the worker's boot phases, the warm-up's render.
// No VS Code window; the store's sequence answers who ran and who
// did not.
import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WORKSPACE = path.join(EXT, "test-workspace");
const REPO = path.resolve(EXT, "..", "..");
const SERVICE = process.env.SYSML_SERVICE_BIN ?? "/home/pete/go/bin/sysml-grpc";
const CHROMIUM = process.env.SYSML_CHROMIUM ?? "/usr/bin/chromium";

if (!fs.existsSync(SERVICE)) {
  console.log(`[probe] skip: no sysml-grpc at ${SERVICE} (SYSML_SERVICE_BIN names one)`);
  process.exit(0);
}
if (!fs.existsSync(CHROMIUM)) {
  console.log(`[probe] skip: no Chromium at ${CHROMIUM} (SYSML_CHROMIUM names one)`);
  process.exit(0);
}
const { startServer } = await import(path.join(EXT, "out", "src", "serve.js"));

// The service: the binary the extension's setting names, run the way
// Service.serve runs it, the first stdout line the address to dial.
const service = cp.spawn(SERVICE,
  ["-port", "0", "-report-address", "-health-port", "0", "-host", "127.0.0.1"],
  { stdio: ["ignore", "pipe", "pipe"] });
const address = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("no address in 60s")), 60_000);
  let acc = "";
  service.stdout.setEncoding("utf8");
  service.stdout.on("data", (d) => {
    acc += d;
    const i = acc.indexOf("\n");
    if (i >= 0) {
      clearTimeout(timer);
      resolve(acc.slice(0, i).trim());
    }
  });
  service.once("exit", () => reject(new Error("the service exited before reporting an address")));
});
console.log(`[probe] the service at ${address}`);

// The walks the manager's manifest answers: the model and plugin
// files' workspace-relative paths, the engine's files (everything but
// the wasm module and the built worker script).
const walk = (dir, root, filter, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, root, filter, out);
    else if (filter(p)) out.push(path.relative(root, p).split(path.sep).join("/"));
  }
  return out;
};
const modelFiles = walk(path.join(WORKSPACE, "model"), WORKSPACE, (p) => /\.sysml$/i.test(p));
const engineFiles = walk(path.join(EXT, "ruby"), path.join(EXT, "ruby"),
  (p) => p !== "ruby+stdlib.wasm" && p !== "client-engine.js");
console.log(`[probe] ${modelFiles.length} model files, ${engineFiles.length} engine files`);

// The site: the real shell, built by the Ruby driver the way the
// preview's start builds it — the server-side write with the client
// renderer's flag in it.
const siteDir = fs.mkdtempSync(path.join(os.tmpdir(), "wiring-probe-site-"));
console.log(`[probe] the site at ${siteDir}`);
const driverEnv = {
  ...process.env,
  SYSML_API: address,
  SYSML_MODEL_DIR: "model",
  SYSML_SITE_DIR: siteDir,
  SYSML_TITLE: "",
  SYSML_BASE_URL: "",
  SYSML_PREVIEW_URL: "",
  SYSML_MACROS_DIR: "",
  SYSML_VERBOSE: "1",
  SYSML_CLIENT_RENDERER: "browser",
};
await new Promise((resolve, reject) => {
  const proc = cp.spawn("bundle", ["exec", "ruby", `-I${path.join(REPO, "lib")}`, `-I${path.join(EXT, "ruby")}`, "-e", `
    require "sysml_publisher"
    $LOAD_PATH.unshift "editors/vscode/ruby"
    require "pipeline"
    SysmlPreview::Core.init(ENV, write_site: true)
    answer = SysmlPreview.build_index(1, false)
    warn "build: #{answer}"
  `], { cwd: WORKSPACE, env: driverEnv, stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", (d) => {
    err += d;
  });
  proc.once("exit", (code) => {
    if (code === 0 && err.includes("build: ok")) resolve(err);
    else reject(new Error(`the site build failed (${code}): ${err.slice(-400)}`));
  });
});

// The patch, on the fresh site, verified before the browser runs: the
// page's error hooks and the controller's steps, each a fetch to its
// own store key — the sequence is the answer.
const shellPath = path.join(siteDir, "index.html");
let shell = fs.readFileSync(shellPath, "utf8");
shell = shell.replace("</head>", `<script>
  window.addEventListener("error", (e) => {
    fetch("/client-render/_page-error", { method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ element: "_page-error", message: String(e.message || e.error) }) });
  });
  window.addEventListener("unhandledrejection", (e) => {
    fetch("/client-render/_page-error", { method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ element: "_page-error", message: "rejection: " + String(e.reason) }) });
  });
</script></head>`);
fs.writeFileSync(shellPath, shell);
if (!shell.includes("_page-error")) throw new Error("the shell patch did not land");

const previewPath = path.join(siteDir, "assets", "preview.js");
let pv = fs.readFileSync(previewPath, "utf8");
pv = pv.replace('(function () {\n  "use strict";',
  `(function () {
  "use strict";
  var __probeLog = function (m) { try { fetch("/client-render/_log", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ element: "_log", message: String(m) }) }); } catch (e) {} };
  __probeLog("script started");`);
pv = pv.replace('var content = document.getElementById("content");',
  'var content = document.getElementById("content");\n  __probeLog("content=" + !!content + " readyState=" + document.readyState);');
pv = pv.replace('var dataEl = document.getElementById("sysml-tree-data");',
  'var dataEl = document.getElementById("sysml-tree-data");\n  __probeLog("dataEl=" + !!dataEl);');
pv = pv.replace('var clientRenderer = content.getAttribute("data-client-renderer") || "";',
  'var clientRenderer = content.getAttribute("data-client-renderer") || "";\n  __probeLog("guards passed; clientRenderer=" + clientRenderer + " hash=" + modelHash.slice(0, 8));');
pv = pv.replace('function bootWorker() {',
  'function bootWorker() {\n    __probeLog("bootWorker entered");');
pv = pv.replace('worker = new Worker("/engine/client-engine.js");',
  'worker = new Worker("/engine/client-engine.js");\n      __probeLog("worker created");');
pv = pv.replace('worker.postMessage({ type: "boot" });',
  'worker.postMessage({ type: "boot" });\n      __probeLog("boot posted");');
pv = pv.replace('worker.onmessage = function (e) {\n      var msg = e.data;',
  'worker.onmessage = function (e) {\n      var msg = e.data;\n      __probeLog("worker message: " + msg.type);');
pv = pv.replace('if (clientRenderer === "browser" || clientRenderer === "auto") {\n    bootWorker();\n  }',
  '__probeLog("boot gate reached, clientRenderer=" + clientRenderer);\n  if (clientRenderer === "browser" || clientRenderer === "auto") {\n    bootWorker();\n  }');
fs.writeFileSync(previewPath, pv);
// Every anchor's marker is checked, so the next stale one names itself
// instead of failing as one generic "did not land".
for (const m of ["script started", "content=", "dataEl=", "guards passed;",
                 "bootWorker entered", "worker created", "boot posted",
                 "worker message:", "boot gate reached"]) {
  if (!fs.readFileSync(previewPath, "utf8").includes(m)) {
    throw new Error(`the preview patch did not land: ${m}`);
  }
}
console.log("[probe] the patch landed on the fresh site");

// The store: appended, never overwritten — the actors' records do not
// collide.
const stored = [];
const bridge = {
  page: async () => undefined,
  warnings: () => {},
  engine: () => {
    stored.push({ element: "_manifest-ask" });
    return { modelDir: "model", macrosDir: "", modelFiles, pluginFiles: [], engineFiles };
  },
  apiAddress: () => address,
  rendererAddress: () => undefined,
  clientRender: (doc) => {
    stored.push(doc);
  },
  clientRendered: (qn) => {
    const hit = [...stored].reverse().find((d) => d.element === qn);
    return hit ? JSON.stringify(hit) : undefined;
  },
};

const server = await startServer(siteDir, 0, bridge, [
  { prefix: "/engine/workspace/", root: WORKSPACE },
  { prefix: "/engine/", root: path.join(EXT, "ruby") },
]);
const port = new URL(server.url).port;
console.log(`[probe] serving ${server.url}`);

const chrome = cp.spawn(CHROMIUM, [
  "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
  "--enable-logging=stderr", "--v=0",
  `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "wiring-probe-chrome-"))}`,
  server.url,
], { stdio: ["ignore", "ignore", "pipe"] });
let chromeErr = "";
chrome.stderr.setEncoding("utf8");
chrome.stderr.on("data", (d) => {
  chromeErr += d;
});

// The poll: until the warm-up's stored render, a page error, or the
// deadline — with the controller's last step named.
const deadline = Date.now() + 90_000;
let saw = "nothing";
for (;;) {
  await new Promise((r) => setTimeout(r, 1000));
  const logs = stored.filter((d) => d.element === "_log");
  if (logs.length) {
    saw = `log: ${logs[logs.length - 1].message}`;
  }
  if (stored.some((d) => d.element === "_page-error")) {
    saw = "page error";
    break;
  }
  if (stored.some((d) => d.element === "P::Wheel")) {
    saw = "warm-up rendered";
    break;
  }
  if (Date.now() > deadline) {
    saw = `timed out (${saw})`;
    break;
  }
}
chrome.kill("SIGTERM");
await new Promise((r) => setTimeout(r, 1500));

console.log(`[probe] outcome: ${saw}`);
console.log("[probe] the page's steps:");
stored.filter((d) => d.element === "_log" || d.element === "_page-error")
  .forEach((d) => console.log(`  ${d.element}: ${d.message ?? ""}`.slice(0, 220)));
console.log("[probe] the store:");
stored.filter((d) => d.element !== "_log" && d.element !== "_page-error")
  .forEach((d) => console.log(`  ${d.element}: ${JSON.stringify(d).slice(0, 260)}`));
const consoleLines = chromeErr.split("\n").filter((l) => l.includes("CONSOLE"));
if (consoleLines.length) {
  console.log("[probe] the browser's console:");
  consoleLines.slice(0, 12).forEach((l) => console.log("  " + l.slice(0, 240)));
}

await server.close();
service.kill("SIGTERM");
process.exit(0);
