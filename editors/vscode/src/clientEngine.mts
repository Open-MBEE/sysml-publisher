// Copyright 2026 Petr Mukhachev | SPDX-License-Identifier: Apache-2.0
// clientEngine.ts — the webview worker that boots the engine in the
// browser (M2's spike, PLAN.md): the same driver Core carries, over a
// filesystem the worker seeds from the served engine files. The boot
// fetches the manifest (the model and plugin files), the engine's
// Ruby sources and the wasm module; the WASI filesystem is the
// browser shim's, seeded with /app (the bundled Ruby, the same paths
// the driver's requires resolve by) and /workspace (the workspace's
// model and plugin files at their workspace-relative paths); the
// driver's ENV is the WASI environment, the same settings the
// extension host's engine reads, with the SysML service and the
// renderer bridge reached same-origin at /api and /bridge. The
// driver's records are the captured stdout, carried beside the
// renders in the stored document — never the extension's own stream
// (a client render is not a site event; feeding its records to the
// manager would reload the panel this worker rides in).
//
// Messages: {type: "boot"} → {type: "booted", bootMs} or
// {type: "failed", error}; {type: "render", element, hash, warmup} →
// {type: "rendered", element, doc, warmup} — doc the driver's own JSON
// document ({"status":"ok","page":...} | "stale" | "noPage" |
// "failed"), also POSTed to /client-render/<element> for the parity
// harness.

import { RubyVM } from "@ruby/wasm-wasi";
import {
  ConsoleStdout,
  Directory as WasiDirectory,
  File as WasiFile,
  OpenFile,
  PreopenDirectory,
  WASI,
} from "@bjorn3/browser_wasi_shim";

interface Manifest {
  modelDir: string;
  macrosDir: string;
  modelFiles: string[];
  pluginFiles: string[];
  engineFiles: string[];
  // renderBridge is the renderer bridge's same-origin path (EX-10) —
  // /bridge in the product; empty in a harness that wants both
  // engines' program renders to fail identically (the parity gate).
  renderBridge?: string;
}

const enc = new TextEncoder();
const stdoutLines: string[] = [];
let bootMs = 0;
let vm: Awaited<ReturnType<typeof RubyVM.instantiateModule>>["vm"] | undefined;

function post(msg: unknown): void {
  self.postMessage(msg);
}

// progress is a boot phase, POSTed to the harness's store as it
// happens (M2, PLAN.md) — and posted to the page, whose message
// channel is the boot's other window: a POST that vanishes is the
// phase's silence, and the message is its voice.
async function progress(phase: string, extra: Record<string, unknown> = {}): Promise<void> {
  post({ type: "boot-phase", phase, bootMs: Math.round(performance.now()), ...extra });
  try {
    const r = await fetch(`/client-render/${encodeURIComponent("_boot")}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ element: "_boot", phase, bootMs: Math.round(performance.now()), ...extra }),
    });
    if (!r.ok) {
      post({ type: "boot-progress-failed", phase, status: r.status });
    }
  } catch (e) {
    post({ type: "boot-progress-failed", phase, error: String(e) });
  }
}

// seed builds a WASI directory tree from the fetched files, the keys
// the virtual paths under the preopen's root — the entries Map the
// shim's PreopenDirectory wraps in a Directory. The shim's types carry
// its contents as Inode maps — the walk keeps to them.
function seed(files: Map<string, string>): Map<string, any> {
  const root = new Map<string, any>();
  for (const [path, content] of files) {
    const parts = path.split("/").filter((p) => p !== "" && p !== ".");
    let dir = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const name = parts[i];
      let next = dir.get(name);
      if (!(next instanceof WasiDirectory)) {
        next = new WasiDirectory(new Map());
        dir.set(name, next);
      }
      dir = next.contents;
    }
    dir.set(parts[parts.length - 1], new WasiFile(enc.encode(content)));
  }
  return root;
}

async function fetchText(url: string): Promise<string> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  return r.text();
}

async function boot(): Promise<void> {
  const started = performance.now();
  const manifest = JSON.parse(await fetchText("/engine/manifest.json")) as Manifest;
  await progress("manifest", { modelFiles: manifest.modelFiles.length, engineFiles: manifest.engineFiles.length });
  const engineFiles = new Map<string, string>();
  await Promise.all(
    manifest.engineFiles.map(async (rel) => {
      engineFiles.set(rel, await fetchText(`/engine/${rel}`));
    }),
  );
  const workspaceFiles = new Map<string, string>();
  await Promise.all(
    [...manifest.modelFiles, ...manifest.pluginFiles].map(async (rel) => {
      workspaceFiles.set(rel, await fetchText(`/engine/workspace/${rel}`));
    }),
  );
  await progress("files-fetched", { engine: engineFiles.size, workspace: workspaceFiles.size });
  const wasmBytes = await (await fetch("/engine/ruby+stdlib.wasm")).arrayBuffer();
  const module = await WebAssembly.compile(wasmBytes);
  await progress("wasm-compiled");

  // The driver's settings: the WASI environment, the same names the
  // extension host's engine reads. The service and the bridge are the
  // preview's own origin (the same-origin proxies, M2).
  const origin = self.location.origin;
  const env = [
    `SYSML_API=${origin}/api`,
    `SYSML_MODEL_DIR=${manifest.modelDir}`,
    "SYSML_SITE_DIR=site",
    "SYSML_TITLE=",
    "SYSML_BASE_URL=",
    "SYSML_PREVIEW_URL=",
    `SYSML_MACROS_DIR=${manifest.macrosDir}`,
    "SYSML_VERBOSE=1",
    `SYSML_RENDER_BRIDGE=${manifest.renderBridge ?? `${origin}/bridge`}`,
  ];
  const wasi = new WASI([], env, [
    new OpenFile(new WasiFile(new ArrayBuffer(0))),
    // The driver's records (CLI-6) are the captured stdout, one line
    // each; stderr with them — both the spike's timings carry.
    ConsoleStdout.lineBuffered((line) => {
      if (line.trim() !== "") stdoutLines.push(line);
    }),
    ConsoleStdout.lineBuffered((line) => {
      if (line.trim() !== "") stdoutLines.push(line);
    }),
    new PreopenDirectory("/app", seed(engineFiles)),
    new PreopenDirectory("/workspace", seed(workspaceFiles)),
  ]);
  const booted = await RubyVM.instantiateModule({ module, wasip1: wasi });
  vm = booted.vm;
  await progress("vm-instantiated");

  // The browser's driver: it requires the shared Core itself (the
  // seeded /app), so one evaluation — the double one warns and the
  // STATE it would reset twice.
  const driver = await fetchText("/engine/page_renderer.rb");
  await vm.evalAsync(driver);
  await progress("drivers-loaded");

  // The index: the model parsed, the tree built whole, the context the
  // page renders share — the same build the extension host's engine
  // runs, its records the captured stdout.
  const buildStarted = performance.now();
  const built = (await vm.evalAsync("SysmlPreview.build_index(1, false)")).toString();
  const servedHash = (await vm.evalAsync("SysmlPreview::Core::STATE[:hash]")).toString();
  const buildRecords = stdoutLines.splice(0, stdoutLines.length);
  await progress("index-built", {
    answer: built,
    servedHash,
    durationMs: Math.round(performance.now() - buildStarted),
    records: buildRecords,
  });
  if (built !== "ok") {
    throw new Error(`the index build answered ${built}`);
  }
  bootMs = Math.round(performance.now() - started);
  // The boot's completion is a phase of its own, stored like the others
  // — the harness's "booted" is the store's, not the page channel's.
  await progress("booted", { bootMs });
  post({ type: "booted", bootMs });
}

async function render(element: string, hash: string | undefined, warmup: boolean): Promise<void> {
  if (!vm) {
    throw new Error("the engine is not booted");
  }  const renderStarted = performance.now();
  // The names and the hash are model text (quoted SysML names carry
  // single quotes): Ruby string literals, escaped.
  const name = `'${element.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
  const version = hash === undefined ? "nil" : `'${hash.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
  const doc = (await vm.evalAsync(`SysmlPreview.render_page(${name}, v: ${version}, force: false)`)).toString();
  const renderMs = Math.round(performance.now() - renderStarted);
  const lines = stdoutLines.splice(0, stdoutLines.length);
  try {
    await fetch(`/client-render/${encodeURIComponent(element)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        element, hash: hash ?? null, bootMs, renderMs, records: lines, doc: JSON.parse(doc),
      }),
    });
  } catch {
    // the harness's POST failing is no render failure
  }
  post({ type: "rendered", element, doc, warmup });
}

self.onmessage = (e: MessageEvent) => {
  const msg = e.data as { type: string; element?: string; hash?: string; warmup?: boolean };
  if (msg.type === "boot") {
    boot().catch((err: Error) => {
      void progress("failed", { error: String(err && err.message || err) });
      post({ type: "failed", error: String(err && err.message || err) });
    });
    return;
  }
  if (msg.type === "render") {
    render(msg.element!, msg.hash, !!msg.warmup)
      .catch((err: Error) => {
        post({
          type: "rendered", element: msg.element, warmup: !!msg.warmup,
          doc: JSON.stringify({ status: "failed", error: String(err && err.message || err) }),
        });
      });
  }
};
