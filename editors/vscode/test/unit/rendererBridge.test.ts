// Copyright 2026 Petr Mukhachev | SPDX-License-Identifier: Apache-2.0
// The renderer bridge (EX-10) over the machine's own layout programs:
// the POST /dot and /drawio endpoints, the cannot-run and failed-run
// statuses, and the method guard. Plain node — no VS Code host, no
// stub programs: dot and drawio are installed (CI installs them; a
// program the machine lacks skips its tests, naming it — the
// Servicetest rule).

import * as assert from "node:assert";
import { execFileSync } from "child_process";
import { existsSync } from "node:fs";
import * as path from "node:path";
import { startRendererBridge } from "../../src/rendererBridge";

// onPath answers the program's path, or "" — an absolute path names
// the program itself, its existence the answer (`where` takes a name
// pattern, and a Windows path with spaces — "C:\Program Files\…" — is
// its "Invalid pattern" error, not a hit); otherwise `which` on Unix,
// `where` on Windows, its first hit.
function onPath(name: string): string {
  if (path.isAbsolute(name) || name.includes(path.sep)) {
    return existsSync(name) ? name : "";
  }
  const lookup = process.platform === "win32" ? "where" : "which";
  try {
    return execFileSync(lookup, [name], { encoding: "utf8" }).trim().split(/\r?\n/)[0] ?? "";
  } catch {
    return "";
  }
}

// The programs: PATH by default; SYSML_DOT and SYSML_DRAWIO name an
// absolute path (Windows' draw.io installs as draw.io.exe, which a
// plain "drawio" name never finds).
const DOT = process.env.SYSML_DOT ?? "dot";
const DRAWIO = process.env.SYSML_DRAWIO ?? "drawio";

function post(url: string, body: string): Promise<{ status: number; text: string }> {
  return fetch(url, { method: "POST", body }).then((r) =>
    r.text().then((text) => ({ status: r.status, text })),
  );
}

describe("renderer bridge", function () {
  // The drawio export boots Electron: seconds, not the default two.
  this.timeout(120_000);

  let address = "";
  let close: () => Promise<void> = async () => undefined;
  let dot = "";
  let drawio = "";

  before(async function () {
    dot = onPath(DOT);
    drawio = onPath(DRAWIO);
    if (!dot) {
      console.log(`[bridge] no dot on PATH (SYSML_DOT names one); its tests skip`);
    }
    if (!drawio) {
      console.log(`[bridge] no drawio on PATH (SYSML_DRAWIO names one); its tests skip`);
    }
    const bridge = await startRendererBridge(dot || "/nonexistent/dot", drawio || "/nonexistent/drawio");
    address = bridge.address;
    close = bridge.close;
  });

  after(async function () {
    await close();
  });

  it("answers a dot rendering with the program's SVG", async function () {
    if (!dot) {
      this.skip();
    }
    const r = await post(`${address}/dot`, "digraph { a -> b }");
    assert.strictEqual(r.status, 200);
    assert.ok(r.text.includes("<svg"), r.text.slice(0, 120));
  });

  it("answers a drawio rendering with the export's SVG", async function () {
    if (!drawio) {
      this.skip();
    }
    // The smallest drawing draw.io's export accepts: an empty mxfile
    // exports nothing (no diagram to render), one cell renders.
    const r = await post(
      `${address}/drawio`,
      '<mxfile><diagram><mxGraphModel><root><mxCell id="0"/>'
      + '<mxCell id="1" parent="0"/>'
      + '<mxCell id="2" value="Hello" style="rounded=0;" vertex="1" parent="1">'
      + '<mxGeometry x="100" y="100" width="120" height="60" as="geometry"/>'
      + "</mxCell></root></mxGraphModel></diagram></mxfile>",
    );
    assert.strictEqual(r.status, 200);
    assert.ok(r.text.includes("<svg"), r.text.slice(0, 120));
  });

  it("answers 503 when the program cannot be started, the CLI's wording", async function () {
    const bridge = await startRendererBridge("/nonexistent/dot", "/nonexistent/drawio");
    try {
      // The message is the CLI's (MC-21, EX-10): the system error's own
      // phrase and the command as given.
      const r = await post(`${bridge.address}/dot`, "digraph {}");
      assert.strictEqual(r.status, 503);
      assert.strictEqual(r.text, "cannot run dot: No such file or directory - /nonexistent/dot");
      // A drawio the machine lacks is no failure for the caller: the
      // status is the same, the rendering falls back to its source.
      const d = await post(`${bridge.address}/drawio`, "<mxfile/>");
      assert.strictEqual(d.status, 503);
      assert.strictEqual(d.text, "cannot run drawio: No such file or directory - /nonexistent/drawio");
    } finally {
      await bridge.close();
    }
  });

  it("answers 500 when the program fails, its last stderr line the reason", async function () {
    if (!dot) {
      this.skip();
    }
    // Real dot on an unparseable graph: exit 1, one stderr line. The
    // label is the endpoint's, as the CLI's is (the program may be any
    // path): "dot:", never the binary's own name.
    const r = await post(`${address}/dot`, "digraph { -> }");
    assert.strictEqual(r.status, 500);
    assert.ok(r.text.startsWith("dot: Error: <stdin>: syntax error"), r.text);
  });

  it("answers 405 to a GET", async function () {
    const r = await fetch(`${address}/dot`).then((x) => x.status);
    assert.strictEqual(r, 405);
  });
});
