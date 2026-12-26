// Copyright 2026 Petr Mukhachev | SPDX-License-Identifier: Apache-2.0
// The preview server's routes (src/serve.ts, PLAN.md) in plain node:
// the page endpoint answers the bridge's document (409 when the asking
// shell's hash is stale), the shell's warnings POST reaches the bridge,
// and every path that is neither a file nor a route is the shell — the
// pages are never written, the shell is what a page path serves, deep
// links included. A missing asset is still 404.
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { startServer, type PreviewBridge, type Served } from "../../src/serve";

const request = (
  port: string,
  p: string,
  method = "GET",
  body?: string,
): Promise<{ status: number | undefined; type: string | undefined; text: string }> =>
  new Promise((resolve) => {
    const req = http.request(
      { host: "127.0.0.1", port, path: p, method,
        headers: body ? { "content-type": "application/json" } : {} },
      (res) => {
        let text = "";
        res.on("data", (c: Buffer) => {
          text += c.toString();
        });
        res.on("end", () =>
          resolve({ status: res.statusCode, type: res.headers["content-type"], text }));
      },
    );
    req.once("error", () => resolve({ status: undefined, type: undefined, text: "refused" }));
    if (body) req.write(body);
    req.end();
  });

describe("the preview server's routes", () => {
  let dir: string;
  let served: Served;
  let port: string;
  const posted: string[] = [];
  const bridge: PreviewBridge = {
    page: async (qn, v) =>
      v === "old" ? '{"status":"stale"}' : `{"status":"ok","page":{"qualifiedName":"${qn}"}}`,
    warnings: (body) => {
      posted.push(body);
    },
  };

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "serve-test-"));
    fs.writeFileSync(path.join(dir, "index.html"), "<html>the shell</html>");
    fs.mkdirSync(path.join(dir, "assets"));
    fs.writeFileSync(path.join(dir, "assets", "layout.css"), "body {}");
    fs.writeFileSync(path.join(dir, "site.json"), "{}");
    fs.writeFileSync(path.join(dir, "index.json"), "{}");
    served = await startServer(dir, 0, bridge);
    port = new URL(served.url).port;
  });

  after(async () => {
    await served.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("the page endpoint answers the bridge's document", async () => {
    const r = await request(port, `/page/${encodeURIComponent("M::'a b'")}?v=new`);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.type, "application/json; charset=utf-8");
    assert.deepEqual(JSON.parse(r.text), { status: "ok", page: { qualifiedName: "M::'a b'" } });
  });

  it("a stale answer is 409 — the asking shell reloads, the index as it now is", async () => {
    const r = await request(port, "/page/M%3A%3Aa?v=old");
    assert.strictEqual(r.status, 409);
    assert.deepEqual(JSON.parse(r.text), { status: "stale" });
  });

  it("the shell is what a page path serves, deep links included", async () => {
    for (const p of ["/", "/T/u/", "/T/u", "/T/u/index.html"]) {
      const r = await request(port, p);
      assert.strictEqual(r.status, 200, p);
      assert.strictEqual(r.text, "<html>the shell</html>", p);
      assert.match(r.type ?? "", /text\/html/, p);
    }
  });

  it("a missing asset is 404, and so is a route-less extension path", async () => {
    assert.strictEqual((await request(port, "/nope.css")).status, 404);
    assert.strictEqual((await request(port, "/T/u/nope.txt")).status, 404);
  });

  it("the site's own files are served as they are", async () => {
    const css = await request(port, "/assets/layout.css");
    assert.strictEqual(css.text, "body {}");
    assert.match(css.type ?? "", /text\/css/);
  });

  it("the warnings POST reaches the bridge; a GET does not", async () => {
    const body = JSON.stringify({
      hash: "h",
      warnings: [{ page: "M::a", macro: "sysml-value:x[]", message: "no x", location: "m.sysml:3" }],
    });
    const r = await request(port, "/warnings", "POST", body);
    assert.strictEqual(r.status, 204);
    assert.deepEqual(posted, [body]);
    assert.strictEqual((await request(port, "/warnings")).status, 405);
  });
});
