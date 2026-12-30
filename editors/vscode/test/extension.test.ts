// Copyright 2026 Petr Mukhachev | SPDX-License-Identifier: Apache-2.0
// The extension over the real stack (EX-5, EX-6; the Servicetest
// rule): the WASM engine publishes this workspace's small model
// (test-workspace) through a sysml-grpc the extension starts itself,
// from the binary the sysmlGrpcPath setting names — the repo's own
// service_binary rule finds or builds it. The extension serves the
// site folder, and the tests drive it by command — publish and serve,
// then stop, which closes the server, the VM and the service (the
// service is the preview's own, EX-5); and a broken model must land in
// the Problems panel while the published site stays (CLI-11's rule,
// the engine's own).
//
// Nothing to obtain a binary from and the suite skips, naming the
// reason — the same rule Servicetest.api runs by.
import * as assert from "node:assert";
import * as cp from "child_process";
import * as fs from "fs";
import * as http from "http";
import * as net from "net";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";

// REPO is the checkout the service helper runs in: the compiled test
// is out/test/extension.test.js, four levels under the repo root.
const REPO = path.resolve(__dirname, "..", "..", "..", "..");

// WS is the test workspace; it is set when the host opens it, so the
// derived paths are read lazily.
const workspace = () => vscode.workspace.workspaceFolders![0];
const site = () => path.join(workspace().uri.fsPath, "site");
const manifest = () => path.join(site(), "site.json");

// grpcBinary answers the sysml-grpc binary to name by sysmlGrpcPath:
// the repo's own service_binary rule (PATH, else the OpenSysML
// checkout's cached build), printed by the helper. No service runs
// here — starting one is the extension's own act.
function grpcBinary(): Promise<string> {
  // `bundle` is a .cmd shim on Windows: Node spawns shell-less only
  // real executables, so the shim rides the shell there.
  const proc = cp.spawn("bundle", ["exec", "ruby", "-Ilib", "editors/vscode/test/service_binary.rb"], {
    cwd: REPO,
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32",
  });
  const stderr: string[] = [];
  proc.stderr!.setEncoding("utf8");
  proc.stderr!.on("data", (chunk: string) => stderr.push(chunk));
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the binary helper was slow to answer: ${stderr.join("")}`)), 120000);
    proc.stdout!.setEncoding("utf8");
    proc.stdout!.once("data", (chunk: string) => {
      clearTimeout(timer);
      const bin = chunk.trim();
      if (bin === "") {
        reject(new Error(`the binary helper answered nothing: ${stderr.join("").slice(0, 400)}`));
        return;
      }
      resolve(bin);
    });
    proc.once("exit", (code) => {
      if (code !== 0) {
        reject(new Error(`the binary helper exited (${code}): ${stderr.join("").slice(0, 400)}`));
      }
    });
  });
}

// sysmlGrpcCount is how many running processes carry the extension's
// service command shape (`-report-address` is the spawn's own flag,
// so unrelated sysml-grpc runs are not counted). The tests count
// before a preview and after its stop: EX-5's rule that the service
// the extension started goes down with it.
//
// lastCountProbe is the count query's raw answer, its stderr when the
// query failed, for the wait's error to carry and the run's log to
// show — a count that never grows then names its query (the Windows
// run of 2026-12-30 timed out with the service provably running, the
// manifest written: the probe's own words say why).
let lastCountProbe = "";

function sysmlGrpcCount(): Promise<number> {
  return new Promise((resolve) => {
    if (process.platform === "win32") {
      // tasklist first: the image name is the whole match a fresh
      // runner needs (nothing else runs sysml-grpc there). The CIM
      // query is the fallback, its command line filtering what the
      // name alone could count a stranger as.
      cp.exec('tasklist /FI "IMAGENAME eq sysml-grpc.exe" /FO CSV /NH', (err, stdout) => {
        if (!err) {
          const n = stdout.split("\n")
            .filter((l) => l.trim().startsWith('"sysml-grpc.exe"'))
            .length;
          lastCountProbe = `tasklist: ${stdout.trim().slice(0, 200) || "(no output)"}`;
          resolve(n);
          return;
        }
        cp.exec(
          "powershell -NoProfile -Command \"(Get-CimInstance Win32_Process | "
            + "Where-Object { $_.Name -eq 'sysml-grpc.exe' -and $_.CommandLine -like '*-report-address*' }).Count\"",
          (err2, stdout2) => {
            lastCountProbe = `cim: err=${String(err2?.message ?? "").slice(0, 120)}` +
              ` out=${stdout2.trim().slice(0, 80)}`;
            const n = Number.parseInt(err2 ? "" : stdout2.trim(), 10);
            resolve(Number.isFinite(n) ? n : 0);
          },
        );
      });
      return;
    }
    cp.exec("ps -eo args=", (err, stdout) => {
      const n = (err ? "" : stdout)
        .split("\n")
        .filter((l) => l.includes("sysml-grpc") && l.includes("-report-address"))
        .length;
      resolve(n);
    });
  });
}

// freePort is a port the kernel just found free, for the port setting.
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const a = srv.address() as net.AddressInfo;
      srv.close(() => resolve(a.port));
    });
  });
}

// probe answers the status a GET of url carries, or "refused" when the
// connection is refused (the server's absence). Plain http, not the
// global fetch: the extension host's fetch is Electron's, whose proxy
// handling on a refused connection ends the host.
async function probe(url: string): Promise<number | "refused"> {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      res.resume();
      res.once("end", () => resolve(res.statusCode ?? 0));
    });
    req.once("error", (e: NodeJS.ErrnoException) => {
      req.destroy();
      resolve(e.code === "ECONNREFUSED" ? "refused" : -1);
    });
  });
}

// getBody answers the body a GET of url carries, with its status.
// Plain http, like probe: the extension host's fetch is Electron's.
function getBody(url: string): Promise<{ status: number | undefined; text: string }> {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => {
        text += c;
      });
      res.once("end", () => resolve({ status: res.statusCode, text }));
    });
    req.once("error", () => resolve({ status: undefined, text: "" }));
  });
}

// modelHash is the hash the served index carries (the versioning key
// the page endpoint's staleness answers on, PLAN.md).
function modelHash(): string {
  return JSON.parse(fs.readFileSync(path.join(site(), "index.json"), "utf8")).modelHash;
}

// pageDoc is one page's render, fetched from the served endpoint — the
// dynamic preview's pages are never written; their bodies answer here
// (PLAN.md). The endpoint answers 404 while an index build is in
// flight (the engine serves one call at a time), so the fetch polls,
// re-reading the served hash each attempt — a rebuild's new hash is
// the one a fresh shell would carry.
async function pageDoc(url: string, element: string): Promise<any> {
  const deadline = Date.now() + 60000;
  let r = { status: undefined as number | undefined, text: "" };
  for (;;) {
    const target = `${url}page/${encodeURIComponent(element)}?v=${modelHash()}`;
    r = await getBody(target);
    if (r.status === 200 || Date.now() > deadline) {
      break;
    }
    await new Promise((res) => setTimeout(res, 500));
  }
  assert.strictEqual(r.status, 200, `the page endpoint answered ${r.status} for ${element}`);
  return JSON.parse(r.text);
}

async function waitFor(what: string, ok: () => boolean | Promise<boolean>, ms = 180000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}` +
        (lastCountProbe ? ` (the count query's last answer: ${lastCountProbe})` : ""));
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

suite("SysML Publisher over the real stack", () => {
  suiteSetup(async function (this: Mocha.Context) {
    this.timeout(120000);
    let binary: string;
    try {
      binary = await grpcBinary();
    } catch (e) {
      console.log(`[test] no sysml-grpc binary: ${String(e).slice(0, 200)}`);
      this.skip();
      return;
    }
    console.log(`[test] sysml-grpc at ${binary}`);
    let port: number;
    try {
      port = await freePort();
    } catch (e) {
      console.log(`[test] no port: ${String(e)}`);
      this.skip();
      return;
    }
    const cfg = vscode.workspace.getConfiguration("sysml-publisher", workspace().uri);
    await cfg.update("sysmlGrpcPath", binary, vscode.ConfigurationTarget.Workspace);
    await cfg.update("port", port, vscode.ConfigurationTarget.Workspace);
    // A previous run may have left a client renderer behind (a hung
    // test's finally does not run): the suite is hermetic.
    await cfg.update("clientRenderer", undefined, vscode.ConfigurationTarget.Workspace);
  });

  suiteTeardown(async function (this: Mocha.Context) {
    if (this.currentTest?.state === "pending") {
      return; // the suite skipped; there is nothing to undo
    }
    const cfg = vscode.workspace.getConfiguration("sysml-publisher", workspace().uri);
    await cfg.update("sysmlGrpcPath", undefined, vscode.ConfigurationTarget.Workspace);
    await cfg.update("port", undefined, vscode.ConfigurationTarget.Workspace);
    // A timed-out test's finally does not run (the suite's own rule),
    // so the preview is stopped here too — the service with it.
    await vscode.commands.executeCommand("sysml-publisher.stopPreview");
  });

// rmForce removes a path rmSync alone cannot always: on Windows, an
// engine still winding down (a preview's stop is a request, its last
// writes land after it) can create entries while the removal walks the
// tree, and the removal dies ENOTEMPTY — the 2026-12-30 Windows run's
// hook failure. A few tries ride the race out; the last failure names
// the tree's remains.
function rmForce(p: string, tries = 6): void {
  for (let i = 1; ; i++) {
    try {
      fs.rmSync(p, { recursive: true, force: true });
      return;
    } catch (e) {
      if (i === tries) {
        const remains = fs.existsSync(p) ? fs.readdirSync(p).slice(0, 10).join(", ") : "";
        throw new Error(`rmSync ${p} after ${tries} tries: ${String(e)}` +
          (remains ? ` (remains: ${remains})` : ""));
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    }
  }
}

  setup(() => {
    // A previous run may have left a broken model behind (a timed-out
    // test's finally does not run): the suite starts clean.
    rmForce(site());
    rmForce(path.join(workspace().uri.fsPath, "model", "bad.sysml"), 2);
    rmForce(path.join(workspace().uri.fsPath, "macros"));
  });

  teardown(async () => {
    rmForce(path.join(workspace().uri.fsPath, "model", "bad.sysml"), 2);
    rmForce(path.join(workspace().uri.fsPath, "macros"));
    await vscode.commands.executeCommand("sysml-publisher.stopPreview");
  });

  test("preview publishes and serves, and stop stops the service the extension started", async function () {
    this.timeout(300000);
    console.log("[test] test 1: issuing previewSite");
    const cfg = vscode.workspace.getConfiguration("sysml-publisher", workspace().uri);
    const port = cfg.get<number>("port")!;
    const url = `http://127.0.0.1:${port}/`;

    const before = await sysmlGrpcCount();
    console.log(`[test] service count before: ${before} (${lastCountProbe || "no probe"})`);
    await vscode.commands.executeCommand("sysml-publisher.previewSite");
    await waitFor("the site manifest", () => fs.existsSync(manifest()));
    console.log("[test] manifest written");
    // EX-5: the extension started its own sysml-grpc from the setting.
    await waitFor("the service the extension started", async () => (await sysmlGrpcCount()) > before);
    console.log("[test] the extension's service is running");
    const m = JSON.parse(fs.readFileSync(manifest(), "utf8"));
    assert.ok(Array.isArray(m.pages) && m.pages.length > 0, "the manifest describes the site");
    // EX-2: the entries name the model's files as the workspace reads
    // them, so the sync resolves them.
    const located = m.pages.find((p: { file?: string }) => p.file !== undefined);
    assert.ok(located && !path.isAbsolute(located.file) && fs.existsSync(path.join(workspace().uri.fsPath, located.file)),
      `the manifest locates a page in the workspace (${JSON.stringify(located)})`);
    console.log("[test] manifest ok");

    // The site is served: the landing page and a page path answer 200 —
    // the shell, the pages never written (PLAN.md); the bodies are the
    // page endpoint's.
    await waitFor("the served landing page", async () => (await probe(url)) === 200, 30000);
    // The first documented page — the manifest's entries with a
    // location are the documented ones (an empty ancestor has none,
    // PT-7); the driver answers a pageless element `noPage` (CLI-13).
    const first = (m.pages as Array<{ href: string; element: string; file?: string }>)
      .find((p) => p.file !== undefined)!;
    assert.strictEqual(await probe(`${url}${first.href}`), 200, "a page of the site is served (the shell)");
    assert.ok(!fs.existsSync(path.join(site(), path.dirname(first.href))), "the pages are never written");
    const doc = await pageDoc(url, first.element);
    assert.strictEqual(doc.status, "ok");
    assert.strictEqual(doc.page.qualifiedName, first.element);
    assert.ok(Array.isArray(doc.page.own), "the page's own representations answered");

    // EX-9: the preview renders the views the service writes without a
    // program — on demand: the view page's render carries the mermaid
    // pre, and mermaid.min.js comes with the site then, written when a
    // page asked for it (MC-25).
    await waitFor("the view page's mermaid", async () => {
      const view = await pageDoc(url, "P::S");
      return [...view.page.own, ...view.page.inherited].join("\n").includes('<pre class="mermaid">');
    }, 30000);
    assert.ok(fs.existsSync(path.join(site(), "assets", "mermaid.min.js")),
      "the site has mermaid.js to draw with");
    console.log("[test] the mermaid view rendered");

    // EX-5: the service goes down with the preview — it is the
    // preview's own, not a shared external one.
    await vscode.commands.executeCommand("sysml-publisher.stopPreview");
    await waitFor("the server closed", async () => (await probe(url)) === "refused", 30000);
    console.log("[test] stopped, server closed");
    await waitFor("the service stopped", async () => (await sysmlGrpcCount()) === before, 30000);
    console.log("[test] the extension's service is stopped");
    // The published site stays after a stop.
    assert.ok(fs.existsSync(manifest()), "the site the run published stays on disk");
  });

  test("the program renderers render through the extension host's bridge", async function () {
    this.timeout(300000);
    // The machine's own programs, no stubs: dot on PATH, drawio named
    // by SYSML_DRAWIO where the install's name differs (Windows'
    // draw.io.exe). A program the machine lacks skips the test, naming
    // it — the Servicetest rule.
    const named = (env: string | undefined, fallback: string) => {
      const name = env ?? fallback;
      if (path.isAbsolute(name) || name.includes(path.sep)) {
        return fs.existsSync(name) ? name : "";
      }
      const lookup = process.platform === "win32" ? "where" : "which";
      try {
        return cp.execSync(`${lookup} ${name}`, { encoding: "utf8" }).trim() !== "" ? name : "";
      } catch {
        return "";
      }
    };
    const dot = named(process.env.SYSML_DOT, "dot");
    const drawio = named(process.env.SYSML_DRAWIO, "drawio");
    if (!dot || !drawio) {
      console.log(`[test] skip: the bridge renders with dot=${dot || "-"}, drawio=${drawio || "-"}`
        + " (SYSML_DOT, SYSML_DRAWIO name them)");
      this.skip();
    }
    const cfg0 = vscode.workspace.getConfiguration("sysml-publisher", workspace().uri);
    const port = cfg0.get<number>("port")!;
    const url = `http://127.0.0.1:${port}/`;
    const cfg = vscode.workspace.getConfiguration("sysml-publisher", workspace().uri);
    await cfg.update("dotPath", dot, vscode.ConfigurationTarget.Workspace);
    await cfg.update("drawioPath", drawio, vscode.ConfigurationTarget.Workspace);
    try {
      await vscode.commands.executeCommand("sysml-publisher.previewSite");
      await waitFor("the site manifest", () => fs.existsSync(manifest()));
      // Each program rendering is an image whose SVG is the program's:
      // graphviz's own comment marks the dot rendering, and a
      // non-graphviz SVG image is the drawio export's. The renderings
      // are the view page's on-demand answer (PLAN.md). Without the
      // bridge these were the placeholder and the source listing.
      const doc = await pageDoc(url, "P::S");
      const html = [...doc.page.own, ...doc.page.inherited].join("\n");
      const images = [...html.matchAll(/data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/g)]
        .map((m) => Buffer.from(m[1], "base64").toString("utf8"));
      assert.ok(images.some((svg) => svg.includes("Generated by graphviz")),
        `the dot rendering is graphviz's (${images.length} images)`);
      assert.ok(images.some((svg) => svg.includes("<svg") && !svg.includes("graph0")),
        `the drawio rendering is the export's SVG (${images.length} images)`);
      console.log("[test] the program renderings rendered through the bridge");
    } finally {
      await cfg.update("dotPath", undefined, vscode.ConfigurationTarget.Workspace);
      await cfg.update("drawioPath", undefined, vscode.ConfigurationTarget.Workspace);
      await vscode.commands.executeCommand("sysml-publisher.stopPreview");
    }
  });

  test("a broken model adds its errors to Problems and keeps the published site", async function () {
    this.timeout(300000);
    const cfg = vscode.workspace.getConfiguration("sysml-publisher", workspace().uri);
    const port = cfg.get<number>("port")!;
    const url = `http://127.0.0.1:${port}/`;

    await vscode.commands.executeCommand("sysml-publisher.previewSite");
    await waitFor("the site manifest", () => fs.existsSync(manifest()));
    await waitFor("the served landing page", async () => (await probe(url)) === 200, 30000);

    const bad = path.join(workspace().uri.fsPath, "model", "bad.sysml");
    fs.writeFileSync(bad, "package Bad { part = }");
    const badUri = vscode.Uri.file(bad);
    try {
      await waitFor("the model's error in Problems", () => vscode.languages.getDiagnostics(badUri).length > 0);
      // The republish failed, so the published site — and its
      // manifest — stays as it was, and the preview keeps serving.
      assert.ok(fs.existsSync(manifest()), "the last good publish's site stays");
      assert.strictEqual(await probe(url), 200, "the preview keeps serving");
    } finally {
      fs.rmSync(bad, { force: true });
    }
    await waitFor("the site following the fixed model", () => {
      return vscode.languages.getDiagnostics(badUri).length === 0;
    }, 120000);
  });

  test("the workspace's plugins load, and a broken one fails the republish while the site stays", async function () {
    this.timeout(300000);
    const cfg = vscode.workspace.getConfiguration("sysml-publisher", workspace().uri);
    const port = cfg.get<number>("port")!;
    const url = `http://127.0.0.1:${port}/`;

    // A plugin registers a macro of its own (MC-35's machinery, EX-7);
    // the model's representation uses it.
    const macrosDir = path.join(workspace().uri.fsPath, "macros");
    fs.mkdirSync(macrosDir, { recursive: true });
    fs.writeFileSync(path.join(macrosDir, "greet.rb"), [
      "# The test's plugin: a macro of the workspace's own.",
      'block("greeting") do |call|',
      '  Asciidoctor::Block.new(call.parent, :paragraph, source: "Hello from the plugin: #{call.element.qualified_name}")',
      "end",
    ].join("\n"));
    const model = path.join(workspace().uri.fsPath, "model", "p.sysml");
    const original = fs.readFileSync(model, "utf8");
    fs.writeFileSync(model, [
      "package P {",
      "  part def Wheel {",
      // The blank line after the title: Asciidoctor reads the next line
      // as the header's author metadata otherwise, and the macro would
      // be swallowed silently (the limitation PG-11 used to work
      // around, dropped).
      "    rep language \"adoc\" /* = Wheel page",
      "",
      "    greeting::[]",
      "    */",
      "  }",
      "}",
    ].join("\n"));
    try {
      await vscode.commands.executeCommand("sysml-publisher.previewSite");
      await waitFor("the site manifest", () => fs.existsSync(manifest()));
      // The plugin's macro renders on the Wheel page — the page
      // endpoint's on-demand answer (PLAN.md).
      await waitFor("the plugin's macro on the Wheel page", async () => {
        const d = await pageDoc(url, "P::Wheel");
        return JSON.stringify(d.page).includes("Hello from the plugin: P::Wheel");
      });
      const t1 = JSON.parse(fs.readFileSync(manifest(), "utf8")).generatedAt;
      console.log("[test] the plugin's macro rendered");

      // A plugin that raises fails the publish, named by its file
      // (MC-35). The watcher sees the new file and republishes; the
      // failed attempt writes nothing, so the published site — its
      // manifest's stamp among it — stays exactly as it was (CLI-11).
      fs.writeFileSync(path.join(macrosDir, "bad.rb"), "raise \"broken on purpose\"");
      await new Promise((r) => setTimeout(r, 6000)); // past the watcher's ticks
      assert.strictEqual(JSON.parse(fs.readFileSync(manifest(), "utf8")).generatedAt, t1,
        "the failed republish wrote nothing");
      console.log("[test] the broken plugin kept the published site");

      // Fixing the plugin republishes: a new stamp, the macro still there.
      fs.rmSync(path.join(macrosDir, "bad.rb"), { force: true });
      await waitFor("the site rebuilt after the plugin is fixed", () => {
        return JSON.parse(fs.readFileSync(manifest(), "utf8")).generatedAt !== t1;
      }, 60000);
      const wheel = await pageDoc(url, "P::Wheel");
      assert.ok(JSON.stringify(wheel.page).includes("Hello from the plugin: P::Wheel"),
        "the working plugin's macro is still on the page");
    } finally {
      fs.writeFileSync(model, original);
      // The removal waits for the engine's hands to be off the files:
      // the restored model's republish reads the macros' plugins during
      // its build, and the build runs on the extension host's single
      // thread — an open fd outlives the removal's every try until the
      // build is done (the 2026-12-31 run's ENOTEMPTY, then the
      // hook's EPERM on greet.rb with the VM's bugreport beside it).
      // A dead engine is no wait: the removal below does its best.
      try {
        const t2 = JSON.parse(fs.readFileSync(manifest(), "utf8")).generatedAt;
        await waitFor("the rebuild following the restored model", () => {
          return JSON.parse(fs.readFileSync(manifest(), "utf8")).generatedAt !== t2;
        }, 60000);
      } catch {
        // best effort: the engine is not rebuilding; remove anyway
      }
      rmForce(macrosDir);
    }
    // The fixed workspace republishes clean: the model restored, the
    // Wheel page's fresh render (the rebuild dropped the page caches)
    // carries no plugin text.
    await waitFor("the site following the fixed workspace", async () => {
      const d = await pageDoc(url, "P::Wheel");
      return !JSON.stringify(d.page).includes("Hello from the plugin");
    }, 120000);
  });

  test("a save that changes nothing is skipped (site unchanged, EX-6)", async function () {
    this.timeout(300000);
    const cfg = vscode.workspace.getConfiguration("sysml-publisher", workspace().uri);
    const port = cfg.get<number>("port")!;
    const url = `http://127.0.0.1:${port}/`;

    await vscode.commands.executeCommand("sysml-publisher.previewSite");
    await waitFor("the site manifest", () => fs.existsSync(manifest()));
    await waitFor("the served landing page", async () => (await probe(url)) === 200, 30000);
    const model = path.join(workspace().uri.fsPath, "model", "p.sysml");
    const original = fs.readFileSync(model, "utf8");
    const t1 = JSON.parse(fs.readFileSync(manifest(), "utf8")).generatedAt;
    try {
      // The same bytes, a new mtime: the watcher's trigger fires, the
      // engine finds the watched contents as the last publish read them
      // (EX-6) and reports the tick skipped — nothing dialed, nothing
      // written. A publish that had run would have restamped the
      // manifest within a tick or two.
      fs.writeFileSync(model, original);
      await new Promise((r) => setTimeout(r, 8000)); // past the watcher's ticks
      assert.strictEqual(JSON.parse(fs.readFileSync(manifest(), "utf8")).generatedAt, t1,
        "the skipped tick wrote nothing");
      console.log("[test] the no-op save was skipped");
    } finally {
      // A real change republishes: the skip never swallows one.
      fs.writeFileSync(model, `${original}\n// changed\n`);
    }
    await waitFor("the site following the changed model", () => {
      return JSON.parse(fs.readFileSync(manifest(), "utf8")).generatedAt !== t1;
    }, 120000);
    console.log("[test] the content change republished");
    // The workspace is restored: the model back as committed, the site
    // republished from it (the next test's setup starts clean anyway).
    const t2 = JSON.parse(fs.readFileSync(manifest(), "utf8")).generatedAt;
    fs.writeFileSync(model, original);
    await waitFor("the site following the restored model", () => {
      return JSON.parse(fs.readFileSync(manifest(), "utf8")).generatedAt !== t2;
    }, 120000);
  });

  test("Update Current Page renders one page on demand; the manifest stays complete (EX-11)", async function () {
    this.timeout(300000);
    const cfg = vscode.workspace.getConfiguration("sysml-publisher", workspace().uri);
    const port = cfg.get<number>("port")!;
    const url = `http://127.0.0.1:${port}/`;

    await vscode.commands.executeCommand("sysml-publisher.previewSite");
    await waitFor("the site manifest", () => fs.existsSync(manifest()));
    const full = JSON.parse(fs.readFileSync(manifest(), "utf8"));
    const wheel = full.pages.find((p: { element: string }) => p.element === "P::Wheel");
    const other = full.pages.find((p: { element: string }) => p.element === "P::S");
    assert.ok(wheel && other, "the manifest describes the model's pages");
    const before = JSON.stringify((await pageDoc(url, "P::Wheel")).page);

    // The command acts on the active editor's document, through the
    // manifest (the caret's page among the file's entries): the page
    // rendered alone over the served index, its cached rendering
    // dropped (PLAN.md).
    const doc = await vscode.workspace.openTextDocument(
      path.join(workspace().uri.fsPath, "model", "p.sysml"),
    );
    await vscode.window.showTextDocument(doc);
    await vscode.commands.executeCommand("sysml-publisher.updateCurrentPage");
    const after = JSON.stringify((await pageDoc(url, "P::Wheel")).page);
    assert.strictEqual(after, before, "the same model renders the same page");
    // The manifest stays complete (EX-11): one entry per page, a page
    // render rewriting none of it (the pages are never written,
    // PLAN.md).
    const m = JSON.parse(fs.readFileSync(manifest(), "utf8"));
    assert.deepEqual(
      m.pages.map((p: { element: string }) => p.element),
      full.pages.map((p: { element: string }) => p.element),
      "the manifest still describes every page",
    );
    // The site stays served, the untouched page among it.
    assert.strictEqual(await probe(`${url}${other.href}`), 200, "the other page is served");
    console.log("[test] the page was rendered on the command's word");

    // A preview that is not running is started by the command (EX-11):
    // its first build is the whole site, the way a start always is.
    await vscode.commands.executeCommand("sysml-publisher.stopPreview");
    await waitFor("the server closed", async () => (await probe(url)) === "refused", 30000);
    await vscode.commands.executeCommand("sysml-publisher.updateCurrentPage");
    await waitFor("the preview the command started", async () => (await probe(url)) === 200, 60000);
    console.log("[test] the command started a stopped preview");
  });

  test("the client renderer boots in the webview's worker and its render matches the server's (auto, M3)", async function () {
    // The webview's worker boots the engine inside this test
    // instance's panel — the boot the headless probe proves, through
    // the panel's plumbing. Run it when asked (SYSML_TEST_WEBVIEW=1):
    // a webview whose iframe does not load in a test instance fails
    // the boot's wait, and the headless probe is the boot's proof.
    if (process.env.SYSML_TEST_WEBVIEW !== "1") {
      this.skip();
      return;
    }
    this.timeout(300000);
    const cfg = vscode.workspace.getConfiguration("sysml-publisher", workspace().uri);
    const port = cfg.get<number>("port")!;
    const url = `http://127.0.0.1:${port}/`;
    await cfg.update("clientRenderer", "auto", vscode.ConfigurationTarget.Workspace);
    try {
      await vscode.commands.executeCommand("sysml-publisher.previewSite");
      await waitFor("the site manifest", () => fs.existsSync(manifest()));
      // The worker's boot, through its own phase records (the spike's
      // window into the boot from outside, PLAN.md): the last stored
      // phase names where the boot is when it does not complete. The
      // wait's timeout carries the page's and the panel's voices — the
      // failure names its layer, not just its wait. Each phase's
      // payload is kept as it passes — the index-built phase carries
      // the worker's own hash, what a stale answer is judged against.
      const phases = new Map<string, string>();
      let lastPhase = "";
      try {
        await waitFor("the worker's boot", async () => {
          const r = await getBody(`${url}client-render/_boot`);
          if (r.status === 200) {
            phases.set((JSON.parse(r.text) as { phase?: string }).phase ?? "", r.text);
            lastPhase = (JSON.parse(r.text) as { phase?: string }).phase ?? "";
            return lastPhase === "booted";
          }
          lastPhase = "no record yet";
          return false;
        }, 90000);
      } catch (e) {
        const boot = await getBody(`${url}client-render/_boot`);
        const note = await getBody(`${url}client-render/_page-error`);
        throw new Error(`${(e as Error).message}; the page's voice: _boot ${boot.status} ${boot.text.slice(0, 200)}; _page-error ${note.status} ${note.text.slice(0, 200)}`);
      }
      console.log(`[test] the worker booted (last phase: ${lastPhase})`);
      // The warm-up render: the tree's first documented page, rendered
      // in the worker over the seeded filesystem and stored for the
      // harness (PLAN.md).
      await waitFor("the worker's render stored", async () => {
        const r = await getBody(`${url}client-render/${encodeURIComponent("P::Wheel")}`);
        return r.status === 200;
      }, 60000);
      const client = JSON.parse(
        (await getBody(`${url}client-render/${encodeURIComponent("P::Wheel")}`)).text,
      );
      // The hashes the answer's staleness rode on: the served shell's
      // (index.json) against the worker's own (the index-built phase's
      // servedHash) — a stale answer is one hash not being the other,
      // and the assert names both instead of leaving the divergence
      // unnamed.
      const served = JSON.parse((await getBody(`${url}index.json`)).text) as { modelHash?: string };
      const built = phases.get("index-built");
      const servedHash = built
        ? (JSON.parse(built) as { servedHash?: string }).servedHash ?? "?"
        : "(no index-built phase)";
      assert.strictEqual(client.doc.status, "ok",
        `the worker's render succeeded (the served hash ${served.modelHash ?? "?"}, ` +
        `the worker's ${servedHash})`);
      console.log(`[test] the worker booted in ${client.bootMs}ms and rendered in ${client.renderMs}ms` +
        `, ${client.records.length} record(s) rode along`);
      // The parity: the worker's page is the page endpoint's, exactly —
      // the two boots run the same Core over the same model.
      const server = await pageDoc(url, "P::Wheel");
      assert.deepEqual(client.doc.page, server.page, "the browser's render is the server's");
    } finally {
      await cfg.update("clientRenderer", undefined, vscode.ConfigurationTarget.Workspace);
      await vscode.commands.executeCommand("sysml-publisher.stopPreview");
    }
  });
});
