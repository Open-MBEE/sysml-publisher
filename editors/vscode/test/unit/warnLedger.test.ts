// Copyright 2026 Petr Mukhachev | SPDX-License-Identifier: Apache-2.0
// The warnings ledger (src/warnLedger.ts) in plain node: what the
// records of the publish attempts leave shown (EX-3) — a full publish
// replaces everything, a page publish (the update command, EX-11)
// replaces the model's warnings and only its own page's macro warnings,
// a failed republish keeps the shown warnings and hands over its model
// errors, and a `site unchanged` skip decides nothing. The records the
// ledger does not answer to leave it alone.
import * as assert from "node:assert";
import { WarnLedger } from "../../src/warnLedger";

const rec = (msg: string, keywords: Record<string, unknown> = {}): any => ({
  level: "info",
  msg,
  ...keywords,
});

const modelWarning = (diagnostic: string): any =>
  rec("model warning", { level: "warn", diagnostic });

const macroWarning = (page: string, macro: string, location: string): any =>
  rec(`use of ${macro} failed`, { level: "warn", macro, location, page });

describe("WarnLedger", () => {
  it("a full publish replaces the model's warnings and every page's", () => {
    const l = new WarnLedger();
    l.observe(macroWarning("M::a", "sysml-value", "m.sysml:3"));
    l.observe(modelWarning("m.sysml:5:2: warning: loose"));
    assert.deepEqual(l.observe(rec("site published", { pages: 9 })), { kind: "full" });
    // The model's warnings first, then the pages' — the getter's order;
    // the collection is rebuilt as a set.
    assert.deepEqual(l.warnings, [modelWarning("m.sysml:5:2: warning: loose"), macroWarning("M::a", "sysml-value", "m.sysml:3")]);
  });

  it("a page publish replaces its page's macro warnings and keeps the other pages'", () => {
    const l = new WarnLedger();
    l.observe(macroWarning("M::a", "sysml-value", "m.sysml:3"));
    l.observe(macroWarning("M::b", "sysml-fig", "n.sysml:8"));
    assert.deepEqual(l.observe(rec("site published", { pages: 9 })), { kind: "full" });
    // The next attempt converts M::a's page alone (EX-11): its macro
    // warning is gone from the model, M::b's page was not converted.
    assert.deepEqual(l.observe(rec("site republished", { pages: 1, page: "M::a" })), {
      kind: "page",
      page: "M::a",
    });
    assert.deepEqual(l.warnings, [macroWarning("M::b", "sysml-fig", "n.sysml:8")]);
  });

  it("an index build replaces the model's warnings and clears the pages' (PLAN.md)", () => {
    const l = new WarnLedger();
    l.observe(macroWarning("M::a", "sysml-value", "m.sysml:3"));
    l.observe(modelWarning("m.sysml:5:2: warning: old"));
    assert.deepEqual(l.observe(rec("site published", { pages: 9 })), { kind: "full" });
    // The index build's own: the model parsed whole (its warnings — the
    // title macros' among them — replace), while the pages' macro
    // warnings are not this build's: the bodies render on demand.
    l.observe(modelWarning("m.sysml:7:2: warning: new"));
    l.observe(macroWarning("M::a", "sysml-name", "m.sysml:9"));
    assert.deepEqual(l.observe(rec("index built", { pages: 9 })), { kind: "full" });
    assert.deepEqual(
      l.warnings.filter((r) => r.msg === "model warning"),
      [modelWarning("m.sysml:7:2: warning: new")],
    );
    assert.deepEqual(l.warnings.filter((r) => r.macro !== undefined), []);
  });

  it("a page rendered on demand replaces its page's warnings and keeps the model's (PLAN.md)", () => {
    const l = new WarnLedger();
    l.observe(modelWarning("m.sysml:5:2: warning: loose"));
    assert.deepEqual(l.observe(rec("index built", { pages: 9 })), { kind: "full" });
    l.observe(macroWarning("M::a", "sysml-value", "m.sysml:3"));
    // The posted batch is the page's truth (EX-3's second source): the
    // page's stale warnings replaced by what its render carried.
    assert.deepEqual(l.observe(rec("page warnings posted", { page: "M::a" })), {
      kind: "page",
      page: "M::a",
    });
    assert.deepEqual(l.warnings, [
      modelWarning("m.sysml:5:2: warning: loose"),
      macroWarning("M::a", "sysml-value", "m.sysml:3"),
    ]);
    // The render's own record decides first when the page is rendered
    // again — the page's stale warnings gone before the posted batch
    // confirms the fresh ones. The model's warnings stay: a page render
    // parses nothing.
    assert.deepEqual(l.observe(rec("page rendered", { page: "M::a", element: "M::a" })), {
      kind: "page",
      page: "M::a",
    });
    assert.deepEqual(l.warnings, [modelWarning("m.sysml:5:2: warning: loose")]);
  });

  it("a page publish replaces the model's warnings wholesale (the model is parsed whole)", () => {    const l = new WarnLedger();
    l.observe(modelWarning("m.sysml:5:2: warning: old"));
    assert.deepEqual(l.observe(rec("site published", { pages: 9 })), { kind: "full" });
    l.observe(modelWarning("m.sysml:7:2: warning: new"));
    assert.deepEqual(l.observe(rec("site republished", { pages: 1, page: "M::a" })), {
      kind: "page",
      page: "M::a",
    });
    assert.deepEqual(
      l.warnings.filter((r) => r.msg === "model warning"),
      [modelWarning("m.sysml:7:2: warning: new")],
    );
  });

  it("a page publish with no warnings of its own clears its page and keeps the rest", () => {
    const l = new WarnLedger();
    l.observe(macroWarning("M::a", "sysml-value", "m.sysml:3"));
    l.observe(macroWarning("M::b", "sysml-fig", "n.sysml:8"));
    l.observe(rec("site published", { pages: 9 }));
    l.observe(rec("site republished", { pages: 1, page: "M::a" }));
    assert.deepEqual(l.warnings, [macroWarning("M::b", "sysml-fig", "n.sysml:8")]);
  });

  it("a failed republish keeps the shown warnings and hands over the attempt's model errors", () => {
    const l = new WarnLedger();
    l.observe(macroWarning("M::a", "sysml-value", "m.sysml:3"));
    l.observe(rec("site published", { pages: 9 }));
    const err = rec("model error", { level: "error", diagnostic: "m.sysml:9:1: error: broken" });
    l.observe(err);
    // The attempt's own warnings are dropped, the shown ones stay.
    l.observe(modelWarning("m.sysml:11:2: warning: mid-attempt"));
    assert.deepEqual(l.observe(rec("republishing failed: the model has errors; the published site stays (CLI-11)", { level: "warn", errors: 1 })), {
      kind: "failed",
    });
    assert.deepEqual(l.warnings, [macroWarning("M::a", "sysml-value", "m.sysml:3")]);
    assert.deepEqual([...l.takeErrors()], [err]);
    assert.deepEqual(l.takeErrors(), [], "the errors are taken once");
  });

  it("a success after a failure clears the errors (the model parsed)", () => {
    const l = new WarnLedger();
    l.observe(rec("model error", { level: "error", diagnostic: "m.sysml:9:1: error: broken" }));
    l.observe(rec("republishing failed: the model has errors; the published site stays (CLI-11)", { level: "warn", errors: 1 }));
    l.takeErrors();
    assert.deepEqual(l.observe(rec("site republished", { pages: 9 })), { kind: "full" });
    assert.deepEqual(l.takeErrors(), []);
    assert.deepEqual(l.warnings, []);
  });

  it("a site unchanged skip decides nothing", () => {
    const l = new WarnLedger();
    l.observe(macroWarning("M::a", "sysml-value", "m.sysml:3"));
    l.observe(rec("site published", { pages: 9 }));
    assert.equal(l.observe(rec("site unchanged")), undefined);
    assert.deepEqual(l.warnings, [macroWarning("M::a", "sysml-value", "m.sysml:3")]);
  });

  it("a macro warning without a location is not collected (MC-19: left off)", () => {
    const l = new WarnLedger();
    l.observe(rec("use of sysml-value failed", { level: "warn", macro: "sysml-value", page: "M::a" }));
    l.observe(rec("site published", { pages: 9 }));
    assert.deepEqual(l.warnings, []);
  });

  it("records the ledger does not answer to leave it alone", () => {
    const l = new WarnLedger();
    l.observe(rec("macros loaded", { files: 2 }));
    l.observe(rec("page tree built", { pages: 9 }));
    l.observe(rec("page converted", { element: "M::a" }));
    l.observe(rec("model error", { level: "error", diagnostic: "unparsable text" }));
    assert.equal(l.observe(rec("preview served", { address: "x" })), undefined);
    assert.deepEqual(l.takeErrors(), [], "no failed attempt decided yet");
    // The success is the attempt's verdict: the attempt's error is
    // gone with it (the model parsed).
    assert.deepEqual(l.observe(rec("site published", { pages: 9 })), { kind: "full" });
    assert.deepEqual(l.warnings, []);
    assert.deepEqual(l.takeErrors(), []);
  });

  it("clear forgets everything", () => {
    const l = new WarnLedger();
    l.observe(macroWarning("M::a", "sysml-value", "m.sysml:3"));
    l.observe(rec("site published", { pages: 9 }));
    l.clear();
    assert.deepEqual(l.warnings, []);
    assert.deepEqual(l.takeErrors(), []);
  });
});
