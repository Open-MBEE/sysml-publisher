// Copyright 2026 Petr Mukhachev | SPDX-License-Identifier: Apache-2.0
// The publish's page progress (src/progress.ts) in plain node: the
// driver's `page tree built` names the total, each `page converted` is
// one page done (EX-8), `macros loaded` starts a new attempt, and the
// success record ends one. The records the progress does not answer to
// leave it alone.
import * as assert from "node:assert";
import { PageProgress } from "../../src/progress";

const rec = (msg: string, keywords: Record<string, unknown> = {}) => ({
  level: "info",
  msg,
  ...keywords,
});

describe("PageProgress", () => {
  it("names the total on the tree record and counts the pages", () => {
    const p = new PageProgress();
    assert.deepEqual(p.observe(rec("macros loaded", { files: 0 })), undefined);
    assert.deepEqual(p.observe(rec("page tree built", { pages: 75, documented: 70 })), {
      done: 0,
      total: 75,
    });
    assert.deepEqual(p.observe(rec("page converted", { element: "M::a", duration: "1.00ms" })), {
      done: 1,
      total: 75,
    });
    assert.deepEqual(p.observe(rec("page converted", { element: "M::b", duration: "1.00ms" })), {
      done: 2,
      total: 75,
    });
  });

  it("starts over on a new attempt and ends on the success record", () => {
    const p = new PageProgress();
    p.observe(rec("page tree built", { pages: 4 }));
    p.observe(rec("page converted", {}));
    assert.deepEqual(p.observe(rec("macros loaded", { files: 1 })), undefined);
    // the count never carries over between publishes
    assert.deepEqual(p.observe(rec("page converted", {})), { done: 1, total: 0 });
    p.observe(rec("page tree built", { pages: 4 }));
    p.observe(rec("page converted", {}));
    assert.deepEqual(p.observe(rec("site published", { pages: 4 })), undefined);
    assert.deepEqual(p.observe(rec("page converted", {})), { done: 1, total: 0 });
  });

  it("answers the records the progress does not answer to with undefined", () => {
    const p = new PageProgress();
    assert.equal(p.observe(rec("model warning", { diagnostic: "d" })), undefined);
    assert.equal(p.observe(rec("preview served", { address: "http://127.0.0.1:8080/" })), undefined);
    assert.equal(p.observe(rec("republishing failed", { error: "e" })), undefined);
  });

  it("ignores a tree record without a numeric pages field", () => {
    const p = new PageProgress();
    assert.equal(p.observe(rec("page tree built")), undefined);
    assert.deepEqual(p.observe(rec("page converted", {})), { done: 1, total: 0 });
  });

  it("counts a republish's pages the same way", () => {
    const p = new PageProgress();
    p.observe(rec("macros loaded", { files: 0 }));
    p.observe(rec("page tree built", { pages: 3 }));
    p.observe(rec("page converted", {}));
    p.observe(rec("site republished", { pages: 3 }));
    p.observe(rec("macros loaded", { files: 0 }));
    assert.deepEqual(p.observe(rec("page tree built", { pages: 5 })), { done: 0, total: 5 });
    assert.deepEqual(p.observe(rec("page converted", {})), { done: 1, total: 5 });
  });
});
