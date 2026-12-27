// Copyright 2026 Petr Mukhachev | SPDX-License-Identifier: Apache-2.0
// The shell's reported pathname and the panel's tracked href (src/manifest's hrefFromPathname) (EX-2,
// PLAN.md): the shell reports where it is ("/P/Wheel/", "/"), and the
// panel tracks the manifest-href form ("P/Wheel/index.html", "") so a
// rebuild's reload lands on the page the user is on — never on the
// landing's empty shell.
import * as assert from "node:assert";
import { hrefFromPathname } from "../../src/manifest";

describe("hrefFromPathname", () => {
  it("the landing's root answers the empty href", () => {
    assert.strictEqual(hrefFromPathname("/"), "");
    assert.strictEqual(hrefFromPathname(""), "");
    assert.strictEqual(hrefFromPathname("/index.html"), "");
  });

  it("a page path answers its manifest href, slashes trimmed", () => {
    assert.strictEqual(hrefFromPathname("/P/Wheel/"), "P/Wheel/index.html");
    assert.strictEqual(hrefFromPathname("/P/Wheel"), "P/Wheel/index.html");
    assert.strictEqual(hrefFromPathname("/P/Wheel/index.html"), "P/Wheel/index.html");
  });

  it("a quoted SysML name decodes whole", () => {
    assert.strictEqual(hrefFromPathname(`/${encodeURIComponent("P::'a b'")}/`),
      "P::'a b'/index.html");
  });

  it("a pathname it cannot decode answers the landing", () => {
    assert.strictEqual(hrefFromPathname("/%zz/"), "");
  });
});
