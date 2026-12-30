// The browser boot probe (M2's spike, PLAN.md): headless Chromium
// boots the client engine the way the preview's webview would — the
// worker over the served engine files — while a plain Node script
// serves the routes and polls the boot's phase records. No VS Code
// window; the last phase names where the boot is when it does not
// complete.
import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WORKSPACE = path.join(EXT, "test-workspace");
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
// files' workspace-relative paths, the engine's Ruby sources.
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
const engineFiles = walk(path.join(EXT, "ruby"), path.join(EXT, "ruby"), (p) => p !== "ruby+stdlib.wasm" && p !== "client-engine.js");
console.log(`[probe] ${modelFiles.length} model files, ${engineFiles.length} engine sources`);

// The minimal shell: the worker is the boot; its messages and the
// driver's records land in the store.
const siteDir = fs.mkdtempSync(path.join(os.tmpdir(), "boot-probe-site-"));
fs.writeFileSync(path.join(siteDir, "index.html"), `<!DOCTYPE html>
<html><body>
<script>
  const w = new Worker("/engine/client-engine.js");
  w.onmessage = (e) => {
    fetch("/client-render/_message", { method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ element: "_message", message: JSON.stringify(e.data) }) });
    // The boot's answer asks for the render: the model's Wheel page,
    // its stored answer the parity harness's input.
    if (e.data && e.data.type === "booted") {
      w.postMessage({ type: "render", element: "P::Wheel" });
    }
  };
  w.postMessage({ type: "boot" });
</script>
</body></html>`);

const stored = new Map();
const bridge = {
  page: async () => undefined,
  warnings: () => {},
  engine: () => ({
    modelDir: "model",
    macrosDir: "",
    modelFiles,
    pluginFiles: [],
    engineFiles,
  }),
  apiAddress: () => address,
  rendererAddress: () => undefined,
  clientRender: (doc) => {
    const key = doc && typeof doc.element === "string" ? doc.element : "_unknown";
    stored.set(key, doc);
    if (key === "P::Wheel") {
      fs.writeFileSync("/tmp/opencode/client-render-stored.json", JSON.stringify(doc, null, 2));
    }
    console.log(`[probe] stored ${key}: ${JSON.stringify(doc).slice(0, 5000)}`);
  },
  clientRendered: (qn) => {
    const doc = stored.get(qn);
    return doc ? JSON.stringify(doc) : undefined;
  },
};

const server = await startServer(siteDir, 0, bridge, [
  { prefix: "/engine/", root: path.join(EXT, "ruby") },
  { prefix: "/engine/workspace/", root: WORKSPACE },
]);
const port = new URL(server.url).port;
console.log(`[probe] serving ${server.url}`);

// The worker's first four fetches, self-checked before the browser
// runs: a route that answers wrong is the boot's answer, not a
// mystery.
const check = (p, expect) =>
  new Promise((resolve) => {
    http.get(`http://127.0.0.1:${port}${p}`, (res) => {
      res.resume();
      res.once("end", () => {
        const ok = res.statusCode === (expect ?? 200);
        console.log(`[probe] ${p} -> ${res.statusCode} ${res.headers["content-type"] ?? ""} ${ok ? "ok" : "UNEXPECTED"}`);
        resolve();
      });
    }).once("error", (e) => {
      console.log(`[probe] ${p} -> refused: ${e.message}`);
      resolve();
    });
  });
await check("/index.html");
await check("/engine/client-engine.js");
await check("/engine/manifest.json");
await check("/engine/ruby+stdlib.wasm");
await check("/engine/workspace/model/p.sysml");
await check("/engine/pipeline_shared.rb");
await check("/engine/page_renderer.rb");
await check("/engine/bridge.rb");

// Headless Chromium at the shell: no window, its own profile, the
// virtual-time budget fast-forwards the boot's I/O.
const chrome = cp.spawn(CHROMIUM, [
  "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
  "--enable-logging=stderr", "--v=0",
  `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "boot-probe-chrome-"))}`,
  server.url,
], { stdio: ["ignore", "ignore", "pipe"] });
let chromeErr = "";
chrome.stderr.setEncoding("utf8");
chrome.stderr.on("data", (d) => {
  chromeErr += d;
});
chrome.once("exit", (code) => {
  console.log(`[probe] chromium exited (${code})`);
});

// The poll: the boot's last phase, until booted, failed, or the
// chromium is gone.
const deadline = Date.now() + 120_000;
let last = "no record yet";
for (;;) {
  await new Promise((r) => setTimeout(r, 1000));
  const doc = stored.get("_boot");
  if (doc) {
    last = doc.phase ?? "?";
    if (last === "index-built" || last === "failed") {
      console.log(`[probe] the boot's last phase: ${last}`);
      if (last === "failed") break;
    }
  }
  if (stored.get("P::Wheel")) {
    console.log("[probe] the worker's render is stored");
    break;
  }
  if (Date.now() > deadline) {
    console.log(`[probe] timed out; the boot's last phase: ${last}`);
    break;
  }
}

chrome.kill("SIGTERM");
console.log(`[probe] chromium stopped; the boot's last phase: ${last}`);

// The boot's records, whatever they carry — the driver's own lines
// ride the failed render's POST when it gets that far, and the boot
// phases carry the timings.
const boot = stored.get("_boot");
console.log(`[probe] boot record: ${boot ? JSON.stringify(boot) : "none"}`);
const message = stored.get("_message");
console.log(`[probe] worker message: ${message ? message.message : "none"}`);

// The render: the worker renders the model's Wheel on demand, its
// stored answer the parity harness's input — the render request rides
// the shell's script (the worker's onmessage), which the boot probe's
// shell wires once the boot has answered.
const page = stored.get("P::Wheel");
console.log(`[probe] client render: ${page ? JSON.stringify(page).slice(0, 400) : "none"}`);
if (chromeErr.trim()) {
  // The page's and the worker's console output rides the browser's
  // stderr under --enable-logging: the worker's errors are here.
  console.log(`[probe] chromium stderr (console lines):`);
  chromeErr.split("\n").filter((l) => l.includes("CONSOLE") || l.includes("ERROR:")).slice(-15).forEach((l) => console.log("  " + l.slice(0, 300)));
}

await server.close();
service.kill("SIGTERM");
fs.rmSync(siteDir, { recursive: true, force: true });
process.exit(0);
