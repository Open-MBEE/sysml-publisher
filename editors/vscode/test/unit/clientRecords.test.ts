// Copyright 2026 Petr Mukhachev | SPDX-License-Identifier: Apache-2.0
// The client renderer's records (src/log.ts's clientRecord, M3's
// PLAN.md) in plain node: the boot's completion and a page's render
// are one DEBUG record each in the CLI's shape, with message names the
// panel reload never triggers on; the boot's fetch phases and the
// page's own notes answer null — a record for everything would be the
// noise the phases already are.
import * as assert from "node:assert";
import { clientRecord } from "../../src/log";

describe("clientRecord", () => {
  it("the boot's completion is a record with its duration", () => {
    const r = JSON.parse(clientRecord({ element: "_boot", phase: "booted", bootMs: 3971 })!);
    assert.strictEqual(r.level, "debug");
    assert.strictEqual(r.msg, "client engine booted");
    assert.strictEqual(r.duration, "3971ms");
    assert.match(r.time, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });

  it("a page's render is a record with its element and duration", () => {
    const r = JSON.parse(clientRecord({
      element: "P::Wheel", hash: "6f87", bootMs: 3971, renderMs: 6,
      records: [], doc: { status: "ok", page: {} },
    })!);
    assert.strictEqual(r.level, "debug");
    assert.strictEqual(r.msg, "client page rendered");
    assert.strictEqual(r.element, "P::Wheel");
    assert.strictEqual(r.duration, "6ms");
  });

  it("the boot's fetch phases and the page's notes are no records", () => {
    assert.strictEqual(clientRecord({ element: "_boot", phase: "manifest", bootMs: 17 }), null);
    assert.strictEqual(clientRecord({ element: "_boot", phase: "files-fetched", bootMs: 700 }), null);
    assert.strictEqual(clientRecord({ element: "_boot", phase: "index-built", bootMs: 3400, answer: "ok" }), null);
    assert.strictEqual(clientRecord({ element: "_page-error", message: "x" }), null);
  });

  it("a quoted SysML name renders with its name kept whole", () => {
    const r = JSON.parse(clientRecord({
      element: "M::'a b'", hash: null, bootMs: 1, renderMs: 2, records: [],
      doc: { status: "ok", page: {} },
    })!);
    assert.strictEqual(r.element, "M::'a b'");
  });

  it("garbage is no record, and no shape is a crash", () => {
    assert.strictEqual(clientRecord(null), null);
    assert.strictEqual(clientRecord({}), null);
    assert.strictEqual(clientRecord({ element: 42, renderMs: "x" }), null);
    // a booted phase without a numeric duration: no record, no crash
    assert.strictEqual(clientRecord({ element: "_boot", phase: "booted" }), null);
    // an element-prefixed key the store keeps, whose render time is
    // absent: no record
    assert.strictEqual(clientRecord({ element: "P::Wheel", doc: { status: "ok" } }), null);
  });
});
