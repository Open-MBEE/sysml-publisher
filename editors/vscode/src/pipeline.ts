// Copyright 2026 Petr Mukhachev | SPDX-License-Identifier: Apache-2.0
// The pipeline manager (EX-5, EX-6): it runs the publish loop the
// extension is built around — a WASM Ruby VM in this host publishes the
// workspace's model over the Connect surface to a sysml-grpc the
// extension starts itself, writes the site folder, and reports; the
// manager serves the site folder statically, watches the model for
// changes, parses the records the driver writes to stdout, and turns
// them into state and events for the status bar, the preview panel and
// the diagnostics. The record vocabulary and the publish rules are the
// command line's own (CLI-6, CLI-11): a failed republish keeps the
// published site and reports its model errors; only the first publish
// can fail the preview.
//
// A settings change is a restart: a fresh VM re-reads the ENV the way a
// restarted run re-reads its config file.

import * as fs from "fs";
import * as http from "http";
import * as net from "net";
import * as path from "path";
import * as vscode from "vscode";
import { clientRecord, LogRecord, parseRecord, rawLines } from "./log";
import { siteConfigFor } from "./manifest";
import { PageProgress } from "./progress";
import { startService, SysmlService } from "./service";
import { startRendererBridge, RendererBridge } from "./rendererBridge";
import { startServer, Served } from "./serve";
import { startRuby, RubyRuntime } from "./wasm";

export type State = "stopped" | "starting" | "serving" | "failed";

export interface Listener {
  onState?(state: State, detail?: string): void;
  // onPublished fires when the site was (re)published: the manifest on
  // disk changed, and a host that syncs an editor should read it again
  // (PT-7: the host never caches).
  onPublished?(): void;
  // onRecords fires with every record the run's output carried;
  // diagnostics (Phase 4) maps them onto the model documents.
  onRecords?(records: readonly LogRecord[]): void;
  // onProgress fires when the publish's page count moved (EX-8): done
  // pages against the tree's total, from the driver's `page tree built`
  // and per-page `page converted` records. A total of 0 is no publish
  // in flight.
  onProgress?(done: number, total: number): void;
}

// LinesKept is how many lines of the engine's output are kept for a
// failure message to show what went wrong.
const LinesKept = 1000;

// WatchEveryMs is the model watcher's poll interval, the command
// line's own (CLI-11): snapshot by mtime and size, so no file-events
// API is needed and editors that write atomically are seen whole.
const WatchEveryMs = 2000;

export class PipelineManager implements vscode.Disposable {
  private runtime?: RubyRuntime;
  private server?: Served;
  private bridge?: RendererBridge;
  private watch?: NodeJS.Timeout;
  private pumpTimer?: NodeJS.Timeout;
  private state: State = "stopped";
  private address?: string;
  private stopping = false;
  private generation = 0;
  private listeners: Listener[] = [];
  private lines: string[] = [];
  private progress = new PageProgress();
  private publishing = false;
  private pendingPublish?: { auto: boolean; page?: string };
  private attempts = 0;
  private unchangedPublishes = 0;
  private api = "";
  private service?: SysmlService;
  private serviceStartedAt = 0;
  private publishes = 0;
  private failedPublishes = 0;
  private readonly modelDirDefault: string;
  private readonly macrosDirDefault: string;
  // The client renderer (M3's PLAN.md): "server" — the pages answer
  // from the page endpoint, the default until the parity gate flips
  // it; "browser" — the worker boots the engine in the webview and
  // renders there, its answers stored for the parity harness; "auto" —
  // the worker boots and renders first, the endpoint answering when it
  // fails. A settings change is a restart, so the field is the start's.
  private clientRenderer: "server" | "browser" | "auto" = "server";

  constructor(
    // The extension's folder: the ruby assets (the wasm module, the
    // gems' Ruby sources, the tool's lib, the driver) live beside it.
    private readonly extensionPath: string,
    modelDirDefault = ".",
    macrosDirDefault = "macros",
  ) {
    this.modelDirDefault = modelDirDefault;
    this.macrosDirDefault = macrosDirDefault;
  }

  // on registers a listener; answers its disposable.
  on(l: Listener): vscode.Disposable {
    this.listeners.push(l);
    return new vscode.Disposable(() => {
      this.listeners = this.listeners.filter((x) => x !== l);
    });
  }

  get currentState(): State {
    return this.state;
  }

  // url is the address the preview serves the site on, or undefined
  // before the run reported it ("preview served", CLI-11).
  get url(): string | undefined {
    return this.address;
  }

  // start publishes the workspace's model and serves the site: the
  // engine boots (a VM per start, so a settings change is picked up),
  // the site folder is served, the first publish runs, and the model
  // watcher begins. A start while a preview is alive does nothing.
  async start(workspace: vscode.WorkspaceFolder): Promise<void> {
    if (this.runtime) {
      return;
    }
    const gen = ++this.generation;
    this.stopping = false;
    const cfg = vscode.workspace.getConfiguration("sysml-publisher", workspace.uri);
    const grpcSetting = cfg.get<string>("sysmlGrpcPath") ?? "sysml-grpc";
    // The service is the extension's own (EX-5): started here, from the
    // setting's binary, stopped with the preview. It runs with
    // kernel-chosen ports and reports the address on its stdout.
    let service: SysmlService;
    const serviceStarted = Date.now();
    try {
      service = await startService(grpcSetting);
    } catch (e) {
      this.fail(`${message(e)}`);
      return;
    }
    if (gen !== this.generation) {
      await this.retireService(service);
      return;
    }
    this.service = service;
    this.api = service.address;
    this.serviceStartedAt = serviceStarted;
    // The service is the extension's own (EX-5); its start joins the
    // record stream (EX-8) — which binary, which address, how long it
    // took to report.
    this.emit("info", "service started", {
      address: service.address,
      binary: service.binary,
      duration: `${Date.now() - serviceStarted}ms`,
    });
    // The service is reached before anything boots, with plain http:
    // the extension host's global fetch ends the host on a refused
    // connection (Electron's proxy handling), and a dead service would
    // otherwise surface as exactly that. Any HTTP answer — even the
    // 404 a GET of / carries — means something serves the address;
    // Connect needs no more before the model's first read.
    if (!(await serviceAnswers(this.api))) {
      await this.retireService(service);
      const tail = service.logTail();
      this.fail(
        `the SysML service the extension started at ${this.api} answers nothing` +
        (tail ? `: ${tail}` : ": nothing serves the address"),
      );
      return;
    }
    let port: number;
    try {
      port = await resolvePort(cfg.get<number>("port") ?? 0);
    } catch (e) {
      this.fail(`no free port for the preview: ${message(e)}`);
      return;
    }
    const modelDir = cfg.get<string>("modelDir") ?? this.modelDirDefault;
    const macrosDir = cfg.get<string>("macrosDir") ?? this.macrosDirDefault;
    this.clientRenderer = cfg.get<"server" | "browser" | "auto">("clientRenderer") ?? "server";
    const siteConfig = siteConfigFor(workspace);
    const siteDir = path.join(workspace.uri.fsPath, siteConfig.dir);

    // The renderer bridge (EX-10): the host's loopback server that runs
    // the two program renders the engine cannot. Its address travels to
    // the driver by ENV; the programs are the settings' (the CLI's
    // -dot and -drawio). The start joins the stream (EX-8, DEBUG).
    const bridgeStarted = Date.now();
    let bridge: RendererBridge;
    try {
      bridge = await startRendererBridge(cfg.get<string>("dotPath") ?? "dot",
                                         cfg.get<string>("drawioPath") ?? "drawio");
      this.emit("debug", "renderer bridge", { address: bridge.address, duration: `${Date.now() - bridgeStarted}ms` });
    } catch (e) {
      this.fail(`the renderer bridge failed to start: ${message(e)}`);
      await this.retireService(service);
      return;
    }
    if (gen !== this.generation) {
      await bridge.close();
      await this.retireService(service);
      return;
    }
    this.bridge = bridge;

    this.setState("starting");
    this.lines = [];
    this.address = undefined;
    let server: Served;
    const serverStarted = Date.now();
    try {
      server = await startServer(siteDir, port, {
        page: (qn, v) => this.pageJson(qn, v),
        warnings: (body) => this.postedWarnings(body),
        engine: () => this.engineManifest(workspace, modelDir, macrosDir),
        apiAddress: () => this.api || undefined,
        rendererAddress: () => this.bridge?.address,
        clientRender: (doc) => this.storeClientRender(doc),
        clientRendered: (qn) => this.clientRendered(qn),
      }, [
        // The client renderer's engine (M2, PLAN.md): the wasm module,
        // the bundled Ruby, the worker's bundle — read-only, no cache.
        { prefix: "/engine/", root: path.join(this.extensionPath, "ruby") },
        // The workspace's model and plugin files, at their
        // workspace-relative paths — what the worker seeds its
        // filesystem with. Localhost and read-only, the site's own
        // trust.
        { prefix: "/engine/workspace/", root: workspace.uri.fsPath },
      ]);
      // The server's start joins the stream (EX-8, DEBUG): the start's
      // steps are measured where they happen.
      this.emit("debug", "server started", { duration: `${Date.now() - serverStarted}ms` });
      if (gen !== this.generation) {
        await server.close();
        await this.closeBridge(bridge);
        await this.retireService(service);
        return;
      }
      this.server = server;
      const engineStarted = Date.now();
      const runtime = await startRuby(this.extensionPath, {
        workspace: workspace.uri.fsPath,
        api: this.api,
        modelDir,
        siteDir: siteConfig.dir,
        title: siteConfig.title,
        baseUrl: server.url,
        url: server.url,
        macrosDir,
        verbose: cfg.get<boolean>("verbose") ?? false,
        bridge: bridge.address,
        clientRenderer: this.clientRenderer,
      });
      if (gen !== this.generation) {
        runtime.dispose();
        await this.closeBridge(bridge);
        await this.retireService(service);
        return;
      }
      this.runtime = runtime;
      // The boot is the start's slowest step (the WASM instantiation):
      // its duration joins the stream (EX-8, DEBUG).
      this.emit("debug", "engine booted", { duration: `${Date.now() - engineStarted}ms` });
      // The driver's stdout lands in the runtime's records file; the
      // manager pumps it every WatchEveryMs (with the watcher) so the
      // records reach the listeners promptly without an events API.
      this.pumpTimer = setInterval(() => this.runtime?.pump((chunk) => this.chunk(chunk)), 250);
    } catch (e) {
      this.fail(`the engine failed to start: ${message(e)}`);
      await this.closeBridge(bridge);
      await this.retireService(service);
      return;
    }

    // The first build decides whether the preview serves at all
    // (CLI-11's rule: only the first build can fail the run). The
    // watcher's baseline is the state this build reads, taken before it
    // runs: a file that appears afterwards — during the build or right
    // after it — is a change the watcher reports, not one a later
    // snapshot absorbs.
    this.lastSnapshot = this.snapshotModel(workspace, modelDir);
    this.snapshotPlugins(workspace, macrosDir, this.lastSnapshot);
    this.attempts = 1;
    const ok = await this.runIndex(1, false);
    if (gen !== this.generation) {
      return;
    }
    if (!ok) {
      this.fail(this.failureDetail() ?? "publishing failed; nothing was written", false);
      return;
    }

    // The model watcher: every WatchEveryMs, the model files' snapshot;
    // a change rebuilds the index, the served shell staying until a
    // build replaces it (CLI-11). The plugins (EX-7) are watched with
    // the model: a change to them rebuilds the same way.
    this.watch = setInterval(
      () => void this.watchTick(workspace, modelDir, macrosDir),
      WatchEveryMs,
    );
  }

  // stop ends the preview: the server closes, the watcher stops, the
  // VM is let go, and the sysml-grpc the extension started (EX-5) is
  // stopped — it is the preview's own, not a shared external one; the
  // site it published stays on disk. Stopping a stopped preview does
  // nothing.
  async stop(): Promise<void> {
    if (!this.runtime && !this.server && !this.watch && !this.service) {
      return;
    }
    this.generation++;
    this.stopping = true;
    if (this.watch) {
      clearInterval(this.watch);
      this.watch = undefined;
    }
    if (this.pumpTimer) {
      clearInterval(this.pumpTimer);
      this.pumpTimer = undefined;
    }
    const server = this.server;
    this.server = undefined;
    if (server) {
      await server.close();
    }
    await this.closeBridge();
    this.runtime?.dispose();
    this.runtime = undefined;
    const service = this.service;
    this.service = undefined;
    await this.retireService(service);
    // The session's totals join the stream (EX-8): a long preview's
    // health is not left to counting records by hand.
    this.emit("info", "preview stopped", {
      publishes: this.publishes,
      failures: this.failedPublishes,
      unchanged: this.unchangedPublishes,
      duration: this.serviceStartedAt ? `${Date.now() - this.serviceStartedAt}ms` : "0ms",
    });
    this.address = undefined;
    this.api = "";
    this.serviceStartedAt = 0;
    this.publishes = 0;
    this.failedPublishes = 0;
    this.unchangedPublishes = 0;
    this.setState("stopped");
  }

  // closeBridge closes the renderer bridge and forgets it (EX-10): the
  // bridge's lifetime is the preview's, like the service's. The one a
  // caller names wins over the field — an early bail-out closes the
  // bridge before the field ever holds it.
  private async closeBridge(bridge?: RendererBridge): Promise<void> {
    const b = bridge ?? this.bridge;
    this.bridge = undefined;
    if (b) {
      await b.close();
    }
  }

  // retireService stops the service and reports the stop (EX-8): a
  // service the extension started is answered by a `service stopped`
  // record carrying how long it served, wherever it stops with the
  // preview.
  private async retireService(service?: SysmlService): Promise<void> {    if (!service) {
      return;
    }
    const served = this.serviceStartedAt ? Date.now() - this.serviceStartedAt : 0;
    await service.stop();
    this.emit("info", "service stopped", { duration: `${served}ms` });
  }

  // restart stops the preview and starts a fresh one — the way the
  // preview picks up a settings or config change, which a VM reads
  // once at boot.
  async restart(workspace: vscode.WorkspaceFolder): Promise<void> {
    await this.stop();
    await this.start(workspace);
  }

  // publishPage is the update command's render (EX-11): one page —
  // the qualified name the manifest resolved for the active document —
  // rendered alone over the served index, its cached rendering dropped.
  // It answers whether the render ran and succeeded.
  async publishPage(page: string): Promise<boolean> {
    if (!this.runtime) {
      return false;
    }
    return this.runPage(page, true);
  }

  dispose(): void {
    void this.stop();
  }

  private setState(state: State, detail?: string): void {
    this.state = state;
    for (const l of this.listeners) {
      l.onState?.(state, detail ?? this.address);
    }
  }

  private fail(detail: string, record = true): void {
    // The extension's own failures join the record stream (EX-8) —
    // except where the driver already logged the failure's record (a
    // publish that returned false logged `publishing failed` or
    // `republishing failed`): one record per error (CLI-6).
    if (record) {
      this.emit("error", "preview failed", { error: detail });
    }
    this.setState("failed", detail);
    void vscode.window.showErrorMessage(`SysML Publisher: ${detail}`);
  }

  // emit is one record of the extension's own, through the same path
  // the engine's records take: the same NDJSON shape, the same
  // listeners, the failure detail's lines among them (EX-8).
  private emit(level: string, msg: string, keywords: Record<string, unknown>): void {
    this.line(JSON.stringify({
      level,
      time: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
      msg,
      ...keywords,
    }));
  }

  // watchTick republishes when the watched files changed since the
  // last snapshot; a publish in progress defers one change to the next
  // tick.
  private async watchTick(workspace: vscode.WorkspaceFolder, modelDir: string, macrosDir: string): Promise<void> {
    const snapshot = this.snapshotModel(workspace, modelDir);
    this.snapshotPlugins(workspace, macrosDir, snapshot);
    const changed = this.changedFiles(snapshot);
    if (changed.length === 0) {
      return;
    }
    // The trigger is named (EX-8, DEBUG): what changed is what the
    // republish was about, five paths and a count when more did.
    this.emit("debug", "republish trigger", {
      files: changed.length,
      paths: changed.slice(0, 5),
    });
    if (this.publishing) {
      this.pendingPublish = { auto: true };
      return;
    }
    this.setState("starting");
    await this.runIndex(++this.attempts, true);
    if (!this.stopping) {
      // The failed rebuild keeps the served index and the preview
      // serving (CLI-11); the records carry the errors.
      this.setState("serving");
    }
  }

  // runIndex is one index build (PLAN.md); reentrancy is guarded, a
  // request that arrives mid-build runs after with its own kind
  // remembered. auto marks a watcher-triggered rebuild (the only kind
  // the engine may skip, EX-6). It answers whether the build ran and
  // succeeded — a skip ("unchanged") answers true, having been neither.
  private async runIndex(n: number, auto: boolean): Promise<boolean> {
    const runtime = this.runtime;
    if (!runtime) {
      return false;
    }
    // The service is reached before every rebuild, with plain http (the
    // preflight's reason): the extension's own service that died between
    // builds fails the attempt as a report, not a crash — with the
    // service's last words beside it (EX-8).
    if (n > 1 && !(await serviceAnswers(this.api))) {
      const tail = this.service?.logTail() ?? "";
      this.line(JSON.stringify({
        level: "warn", time: now(),
        msg: "republishing failed; the served index stays (CLI-11)",
        error: `the SysML service at ${this.api} answers nothing` +
          (tail ? `: ${tail}` : "; restart the preview to start it again"),
      }));
      this.failedPublishes++;
      return false;
    }
    if (this.publishing) {
      this.pendingPublish = { auto, page: undefined };
      return !this.stopping; // the pending one will report
    }
    this.publishing = true;
    try {
      const answer = await runtime.index(n, auto);
      runtime.pump((chunk) => this.chunk(chunk)); // the records, promptly
      if (answer === "unchanged") {
        // A watcher tick the engine found content-identical (EX-6):
        // nothing was dialed, nothing written — not a build, not a
        // failure; the shell and the state are exactly as they were.
        this.unchangedPublishes++;
        return true;
      }
      if (answer === "ok") {
        this.publishes++;
      } else {
        this.failedPublishes++;
      }
      return answer === "ok";
    } catch (e) {
      this.failedPublishes++;
      this.fail(`publishing failed: ${message(e)}`);
      return false;
    } finally {
      this.publishing = false;
      if (this.pendingPublish && !this.stopping) {
        const req = this.pendingPublish;
        this.pendingPublish = undefined;
        void (req.page ? this.runPage(req.page, true) : this.runIndex(++this.attempts, req.auto))
          .then((ok) => {
            if (!this.stopping) {
              this.setState("serving");
            }
            void ok;
          });
      }
    }
  }

  // runPage is one on-demand page render — the update command's (EX-11):
  // the page rendered alone over the served index, force dropping its
  // cached rendering. It answers whether the render succeeded.
  private async runPage(qn: string, force: boolean): Promise<boolean> {
    const runtime = this.runtime;
    if (!runtime) {
      return false;
    }
    if (this.publishing) {
      this.pendingPublish = { auto: false, page: qn };
      return !this.stopping;
    }
    this.publishing = true;
    try {
      const doc = await runtime.page(qn, undefined, force);
      runtime.pump((chunk) => this.chunk(chunk)); // the records, promptly
      let status = "failed";
      try {
        status = JSON.parse(doc).status;
      } catch {
        // not the driver's document: failed
      }
      if (status === "ok") {
        this.publishes++;
      } else {
        this.failedPublishes++;
      }
      return status === "ok";
    } catch (e) {
      this.failedPublishes++;
      this.fail(`publishing failed: ${message(e)}`);
      return false;
    } finally {
      this.publishing = false;
    }
  }

  // pageJson is the page endpoint's answer (PLAN.md): the driver's own
  // JSON document for the qualified name, or undefined when nothing
  // serves (the endpoint 404s) or a build is in flight (the engine
  // serves one call at a time; the asking shell shows its not-found
  // face and tries again on the next navigation). A real render's
  // records join the stream here, promptly.
  private async pageJson(qn: string, v: string | undefined): Promise<string | undefined> {
    const runtime = this.runtime;
    if (!runtime || this.publishing) {
      return undefined;
    }
    const doc = await runtime.page(qn, v, false);
    runtime.pump((chunk) => this.chunk(chunk));
    return doc;
  }

  // postedWarnings is the shell's POST (one page's macro warnings, the
  // render's own — PLAN.md): the records join the stream in the CLI's
  // shape, and the marker record gives the ledger its page verdict —
  // the page's shown warnings replaced by the batch, the way a page
  // publish's are (EX-3, EX-11). A body the shell did not write is
  // dropped.
  private postedWarnings(body: string): void {
    let parsed: {
      warnings?: Array<{ page?: unknown; macro?: unknown; message?: unknown; location?: unknown }>;
    };
    try {
      parsed = JSON.parse(body);
    } catch {
      return;
    }
    const ws = parsed.warnings;
    if (!Array.isArray(ws) || ws.length === 0) {
      return;
    }
    let page: string | undefined;
    for (const w of ws) {
      if (typeof w.page !== "string" || typeof w.macro !== "string") {
        continue;
      }
      page ??= w.page;
      this.line(JSON.stringify({
        level: "warn", time: now(),
        msg: String(w.message ?? ""),
        page: w.page, macro: w.macro, location: String(w.location ?? ""),
      }));
    }
    if (page !== undefined) {
      this.line(JSON.stringify({ level: "info", time: now(), msg: "page warnings posted", page }));
    }
  }

  // engineManifest is the worker's manifest (M2, PLAN.md): the
  // settings the worker's ENV carries (the model dir and the plugins
  // dir, workspace-relative), the model files' and the plugins'
  // workspace-relative paths — the same walks the watcher snapshots —
  // and the engine's Ruby sources' paths, the /app seed. The client
  // renderer enabled is what makes it exist.
  private engineManifest(
    workspace: vscode.WorkspaceFolder,
    modelDir: string,
    macrosDir: string,
  ):
    | {
        modelDir: string;
        macrosDir: string;
        modelFiles: string[];
        pluginFiles: string[];
        engineFiles: string[];
        renderBridge: string;
      }
    | undefined {
    // auto and browser both boot the worker: the manifest is theirs.
    if (this.clientRenderer === "server") {
      return undefined;
    }
    return {
      modelDir,
      macrosDir,
      modelFiles: [...this.snapshotModel(workspace, modelDir).keys()],
      pluginFiles: [...this.pluginPaths(workspace, macrosDir)],
      engineFiles: this.engineFiles(),
      renderBridge: "/bridge",
    };
  }

  // engineFiles is the bundled Ruby's files, the /app seed: everything
  // under the extension's ruby/ but the wasm module and the built
  // worker script — the lib's templates and data among them, which the
  // lib reads at require time (the site's ERB templates, the icon
  // fonts' ligature tables).
  private engineFiles(): string[] {
    const root = path.join(this.extensionPath, "ruby");
    const out: string[] = [];
    const walk = (dir: string): void => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
          walk(p);
        } else if (e.name !== "ruby+stdlib.wasm" && e.name !== "client-engine.js") {
          out.push(path.relative(root, p).split(path.sep).join("/"));
        }
      }
    };
    walk(root);
    return out;
  }

  // storeClientRender keeps the worker's POST — the client's own
  // renders (the parity harness's input) and the boot's phase records
  // (the spike's window into the boot from outside) — the latest per
  // key, and clientRendered hands a stored one back by key.
  private readonly clientRenders = new Map<string, string>();

  private storeClientRender(doc: unknown): void {
    const d = doc as { element?: unknown };
    const key = typeof d.element === "string" ? d.element : undefined;
    if (key) {
      this.clientRenders.set(key, JSON.stringify(doc));
    }
    // The client side of the records (EX-8, M3): the boot's completion
    // and a page's render, one DEBUG record each — message names the
    // panel reload never triggers on.
    const record = clientRecord(doc);
    if (record) {
      this.line(record);
    }
  }

  private clientRendered(qn: string): string | undefined {
    return this.clientRenders.get(qn);
  }

  // snapshotModel is the model files' mtime+size by relative path, the
  // walk ModelFolder reads (CLI-2: sorted, hidden skipped) — the same
  // rule the command line's watcher polls by. The keys are the
  // worker's manifest's paths: slash-separated whatever the platform,
  // for they seed the worker's filesystem and name the documents the
  // model is parsed as — a Windows backslash key seeds a root file
  // named "model\p.sysml", which the engine reads under that name, and
  // the document's name being part of the service's model hash, the
  // worker's hash diverges from the extension host's and every render
  // answers stale (the Windows run of 2026-12-30).
  private snapshotModel(workspace: vscode.WorkspaceFolder, modelDir: string): Map<string, number> {
    const root = path.join(workspace.uri.fsPath, modelDir);
    const files = new Map<string, number>();
    const walk = (dir: string): void => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return; // no model folder yet: nothing to watch
      }
      for (const e of entries) {
        if (e.name.startsWith(".")) {
          continue;
        }
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
          walk(p);
        } else if (/\.(sysml|kerml)$/i.test(e.name)) {
          try {
            const st = fs.statSync(p);
            files.set(path.relative(workspace.uri.fsPath, p).split(path.sep).join("/"),
              st.mtimeMs * 4096 + st.size);
          } catch {
            // vanished between walk and stat: next tick sees it
          }
        }
      }
    };
    walk(root);
    return files;
  }

  // snapshotPlugins adds the watched plugins' stamps (EX-7): every .rb
  // under the plugins directory, keyed like the model's files, so a
  // plugin change republishes the way a model change does.
  private snapshotPlugins(workspace: vscode.WorkspaceFolder, macrosDir: string, into: Map<string, number>): void {
    for (const p of this.pluginPaths(workspace, macrosDir)) {
      try {
        const st = fs.statSync(path.join(workspace.uri.fsPath, p));
        into.set(p, st.mtimeMs * 4096 + st.size);
      } catch {
        // vanished between walk and stat: next tick sees it
      }
    }
  }

  // pluginPaths is the plugins' workspace-relative paths (EX-7): every
  // .rb under the macrosDir, hidden files and folders skipped — the
  // walk the snapshot stamps, and what the worker's manifest names
  // (M2, PLAN.md).
  private pluginPaths(workspace: vscode.WorkspaceFolder, macrosDir: string): Set<string> {
    const out = new Set<string>();
    if (!macrosDir || macrosDir === ".") {
      return out;
    }
    const root = path.join(workspace.uri.fsPath, macrosDir);
    const walk = (dir: string): void => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return; // no plugins yet
      }
      for (const e of entries) {
        if (e.name.startsWith(".")) {
          continue;
        }
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
          walk(p);
        } else if (p.toLowerCase().endsWith(".rb")) {
          // Slash-separated like the model's keys (the worker's seed).
          out.add(path.relative(workspace.uri.fsPath, p).split(path.sep).join("/"));
        }
      }
    };
    walk(root);
    return out;
  }

  private lastSnapshot?: Map<string, number>;

  // changedFiles is the watched files that differ from the last
  // snapshot — the paths a republish trigger names (EX-8), bounded:
  // five names and a count when more changed at once. A first tick has
  // no last snapshot to differ from, and answers none.
  private changedFiles(now: Map<string, number>): string[] {
    const last = this.lastSnapshot;
    this.lastSnapshot = now;
    if (!last) {
      return [];
    }
    const changed: string[] = [];
    for (const [file, stamp] of now) {
      if (last.get(file) !== stamp) {
        changed.push(file);
      }
    }
    for (const file of last.keys()) {
      if (!now.has(file)) {
        changed.push(file);
      }
    }
    return changed;
  }

  // chunk is the engine's stdout: NDJSON records one line each, in the
  // command line's shape (CLI-6). Lines assemble across chunks; a
  // failure tail is kept raw.
  private chunk(text: string): void {
    this.buf += text;
    for (;;) {
      const i = this.buf.indexOf("\n");
      if (i < 0) {
        return;
      }
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 1);
      this.line(line);
    }
  }
  private buf = "";

  // line is one line of the engine's output: kept for a failure
  // message, parsed for records, and the run-shape records turned into
  // state and events — the same records a spawned run wrote to stderr.
  // note is the panel's own act, reported (EX-8): one record in the
  // stream's shape, so the records carry the webview's side — its
  // boot, the iframe's load, its errors.
  note(msg: string): void {
    this.line(JSON.stringify({ level: "debug", time: now(), msg }));
  }

  private line(line: string): void {
    this.lines.push(line);
    if (this.lines.length > LinesKept) {
      this.lines.splice(0, this.lines.length - LinesKept);
    }
    const r = parseRecord(line);
    if (!r) {
      return;
    }
    const p = r.msg === "page converted" ? this.progress.observe(r) : undefined;
    if (p) {
      for (const l of this.listeners) {
        l.onProgress?.(p.done, p.total);
      }
    }
    if (r.msg === "preview served" && typeof r.address === "string") {
      this.address = r.address;
      this.setState("serving");
    } else if (r.msg === "site published" || r.msg === "site republished" ||
               r.msg === "index built" || r.msg === "index rebuilt" ||
               (r.msg === "page rendered" && typeof r.page === "string")) {
      // The served site changed: the index build's (the shell and the
      // manifest as they now are), or one page's render (the update
      // command's, EX-11 — the shell refetches it). The panel shows the
      // site as it now is (EX-2).
      for (const l of this.listeners) {
        l.onPublished?.();
      }
    } else if (r.level === "warn" && typeof r.msg === "string" && r.msg.startsWith("republishing failed")) {
      // The published site stays (CLI-11), so the state stays serving;
      // the user still hears why the site stopped following the model.
      void vscode.window.showWarningMessage(`SysML Publisher: ${r.msg} ${r.error ?? ""}`.trimEnd());
    }
    for (const l of this.listeners) {
      l.onRecords?.([r]);
    }
  }

  // failureDetail is the last error record's message, what the
  // command line's own failure detail is. The record's `error` keyword
  // (the driver's `publishing failed; nothing written` carries the
  // exception there) is appended, so the toast says why, not only that.
  private failureDetail(): string | undefined {
    for (let i = this.lines.length - 1; i >= 0; i--) {
      const r = parseRecord(this.lines[i]);
      if (r && r.level === "error") {
        const msg = typeof r.msg === "string" ? r.msg : "";
        const error = typeof r.error === "string" && r.error !== "" ? r.error : undefined;
        if (!msg) {
          return undefined;
        }
        return error ? `${msg}: ${error}` : msg;
      }
    }
    return rawLines(this.lines).pop();
  }
}

// resolvePort answers a concrete port for the preview server: the
// setting's own when it is positive, else one the kernel just found
// free (a bind on port 0).
export function resolvePort(port: number): Promise<number> {
  if (Number.isInteger(port) && port > 0) {
    return Promise.resolve(port);
  }
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const a = srv.address() as net.AddressInfo;
      srv.close(() => resolve(a.port));
    });
  });
}

// serviceAnswers is whether the address answers any HTTP request —
// a preflight the manager runs before the engine boots, with plain
// http so a dead address fails as a message, not a crash.
function serviceAnswers(api: string): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(`http://${api}/`, (res) => {
      res.resume();
      res.once("end", () => resolve(true));
    });
    req.setTimeout(5000, () => req.destroy(new Error("timeout")));
    req.once("error", () => resolve(false));
  });
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// now is the record's time, the ISO instant the CLI's JSON formatter
// writes (CLI-6): the extension's own records take the same shape.
function now(): string {
  return new Date().toISOString().replace(/\.\d+Z$/, "Z");
}
