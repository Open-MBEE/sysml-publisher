// Copyright 2026 Petr Mukhachev | SPDX-License-Identifier: Apache-2.0
// The WASM Ruby runtime (EX-5): the extension boots ruby+stdlib.wasm in
// its own host (Node 26), preopens the workspace folder at /workspace,
// and runs the Ruby driver's publish loop. Every publish is one
// evalAsync call on a VM that lives across publishes.
//
// Records reach the manager through a records file: the driver's
// stdout (one NDJSON record per line, CLI-6) is written there by the
// shim's stdout fds and the manager tails the file — the same
// read-fresh rule the site manifest follows (PT-7). An overlay that
// decoded writes in memory was tried first (consolePrinter) and cannot
// work: Ruby writes to its stdio during boot, before the overlay can
// learn the instance's memory, and the extension host dies on the
// first write.

import { closeSync, openSync, readFileSync, readSync, statSync, writeFileSync, writeSync } from "fs";
import * as os from "os";
import * as path from "path";
import { RubyVM } from "@ruby/wasm-wasi";
import { ConsoleStdout, File as WasiFile, OpenFile } from "@bjorn3/browser_wasi_shim";
import { NodeFsPreopen, NodeWasi } from "./nodeFsWasi";

export interface EngineSettings {
  workspace: string;   // the workspace folder on disk
  api: string;         // the sysml-grpc address to publish through
  modelDir: string;    // the model folder, workspace-relative ("model")
  siteDir: string;     // the site folder, workspace-relative ("site")
  title: string;       // the site's title (CFG-4; "" is the site default)
  baseUrl: string;     // the canonical-link base (CFG-5; "" leaves them off)
  url: string;         // the address the preview serves (for `preview served`)
  macrosDir: string;   // the plugins directory, workspace-relative ("macros")
  verbose: boolean;    // the engine's DEBUG records (CLI-6's -v)
  bridge: string;      // the renderer bridge's address (EX-10; "" renders none)
  clientRenderer: string; // where pages render (M2, PLAN.md): "" or "browser"
}

export interface RubyRuntime {
  // publish runs one publish; the driver answers "ok" (it ran),
  // "unchanged" (skipped: the watched contents are as the last attempt
  // saw them, EX-6), or "failed". auto marks a watcher-triggered
  // republish — the only kind a skip applies to; page (EX-11) is the
  // qualified name of the one page an update-command publish generates.
  publish(n: number, auto: boolean, page?: string): Promise<"ok" | "unchanged" | "failed">;
  // index runs the dynamic preview's index build (PLAN.md): the model
  // parsed, the tree built whole, the index and the payload read, the
  // shell and the site's files written — the pages never. The same
  // answers publish gives, the same skip rules (EX-6: auto only, the
  // watched contents as the last attempt saw them).
  index(n: number, auto: boolean): Promise<"ok" | "unchanged" | "failed">;
  // page renders one page on demand (PLAN.md): the driver's own JSON
  // document the page endpoint answers — {"status":"ok","page":...},
  // "stale", "noPage", or "failed" with its error. force (the update
  // command, EX-11) drops the page's cached rendering first. The
  // document is returned as the driver wrote it, for the endpoint to
  // answer verbatim.
  page(qn: string, v: string | undefined, force: boolean): Promise<string>;
  // pump hands the records written since the last pump to onChunk and
  // answers nothing; the manager polls it with the watcher.
  pump(onChunk: (text: string) => void): void;
  dispose(): void;
}

// startRuby boots the VM and loads the driver; it answers a runtime
// whose publish calls one evalAsync each.
export async function startRuby(extensionPath: string, settings: EngineSettings): Promise<RubyRuntime> {
  const bytes = readFileSync(path.join(extensionPath, "ruby", "ruby+stdlib.wasm"));
  const module = await WebAssembly.compile(bytes);

  const recordsPath = path.join(os.tmpdir(), `sysml-publisher-records-${process.pid}-${Date.now()}.jsonl`);
  writeFileSync(recordsPath, "");
  const writeFd = openSync(recordsPath, "w");
  const readFd = openSync(recordsPath, "r");
  let readAt = 0;

  // The WASI surface is the browser shim's over node:fs — node:wasi's
  // own fd_readdir answers ENOSYS on Windows, and the engine's first
  // Dir[] aborts the boot there; the shim implements the syscalls in
  // JavaScript. The mounts, the env and the records-file stdout are
  // what node:wasi carried: the same two mounts, the same names.
  const wasi = new NodeWasi(
    [],
    [
      `SYSML_API=${settings.api}`,
      `SYSML_MODEL_DIR=${settings.modelDir}`,
      `SYSML_SITE_DIR=${settings.siteDir}`,
      `SYSML_TITLE=${settings.title}`,
      `SYSML_BASE_URL=${settings.baseUrl}`,
      `SYSML_PREVIEW_URL=${settings.url}`,
      `SYSML_MACROS_DIR=${settings.macrosDir}`,
      `SYSML_VERBOSE=${settings.verbose ? "1" : ""}`,
      `SYSML_RENDER_BRIDGE=${settings.bridge}`,
      `SYSML_CLIENT_RENDERER=${settings.clientRenderer}`,
    ],
    [
      new OpenFile(new WasiFile(new ArrayBuffer(0))),
      // The driver's records (CLI-6): the captured stdout and stderr,
      // raw NDJSON chunks into the records file the manager tails
      // (PT-7) — no line buffering, the lines carry their own \n.
      new ConsoleStdout((buf) => {
        writeSync(writeFd, buf);
      }),
      new ConsoleStdout((buf) => {
        writeSync(writeFd, buf);
      }),
      new NodeFsPreopen("/app", path.join(extensionPath, "ruby")),
      new NodeFsPreopen("/workspace", settings.workspace),
    ],
  );
  const { vm } = await RubyVM.instantiateModule({ module, wasip1: wasi });

  const driver = readFileSync(path.join(extensionPath, "ruby", "pipeline.rb"), "utf8");
  await vm.evalAsync(driver);

  return {
    async publish(n: number, auto: boolean, page?: string): Promise<"ok" | "unchanged" | "failed"> {
      // The page name is model text (quoted SysML names carry single
      // quotes): it travels as a Ruby string literal, escaped.
      const name = page === undefined
        ? "nil"
        : `'${page.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
      const result = await vm.evalAsync(`SysmlPreview.publish(${n}, ${auto ? "true" : "false"}, ${name})`);
      const answer = result.toString();
      return answer === "unchanged" ? "unchanged" : answer === "ok" ? "ok" : "failed";
    },
    async index(n: number, auto: boolean): Promise<"ok" | "unchanged" | "failed"> {
      const result = await vm.evalAsync(`SysmlPreview.build_index(${n}, ${auto ? "true" : "false"})`);
      const answer = result.toString();
      return answer === "unchanged" ? "unchanged" : answer === "ok" ? "ok" : "failed";
    },
    async page(qn: string, v: string | undefined, force: boolean): Promise<string> {
      // The qualified name and the hash are model text (quoted SysML
      // names carry single quotes): Ruby string literals, escaped.
      const name = `'${qn.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
      const version = v === undefined ? "nil" : `'${v.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
      const result = await vm.evalAsync(
        `SysmlPreview.render_page(${name}, v: ${version}, force: ${force ? "true" : "false"})`,
      );
      return result.toString();
    },
    pump(onChunk: (text: string) => void): void {
      try {
        const size = statSync(recordsPath).size;
        if (size <= readAt) {
          return;
        }
        const buf = Buffer.alloc(size - readAt);
        const n = readSync(readFd, buf, 0, buf.length, readAt);
        readAt += n;
        if (n > 0) {
          onChunk(buf.subarray(0, n).toString("utf8"));
        }
      } catch {
        // a torn write is read whole on the next pump
      }
    },
    dispose(): void {
      try {
        closeSync(writeFd);
      } catch {
        // already closed
      }
      try {
        closeSync(readFd);
      } catch {
        // already closed
      }
      // The records file is left to the OS's tmpdir hygiene.
    },
  };
}
