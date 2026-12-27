// Copyright 2026 Petr Mukhachev | SPDX-License-Identifier: Apache-2.0
// The client renderer's setting contract (M3's PLAN.md): three values
// — auto, browser, server — and the default auto, flipped when the
// parity corpus gate went green (166 pages, no mismatches). Read from
// package.json, so the manifest and the code cannot drift apart
// silently.
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";

describe("the clientRenderer setting", () => {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8"),
  );
  const prop = pkg.contributes.configuration.properties["sysml-preview.clientRenderer"];

  it("offers auto, browser and server, in that order", () => {
    assert.deepStrictEqual(prop.enum, ["auto", "browser", "server"]);
  });

  it("defaults to auto — the parity corpus gate went green first", () => {
    assert.strictEqual(prop.default, "auto");
  });
});
