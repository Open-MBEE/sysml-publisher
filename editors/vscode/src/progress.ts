// Copyright 2026 Petr Mukhachev | SPDX-License-Identifier: Apache-2.0
// The publish's page progress (EX-8): the driver's `page tree built`
// record names the total the publish is about to convert, each
// `page converted` record is one page done, and `macros loaded` starts
// a new attempt — a count never carries over between publishes, and a
// success record ends one. observe answers the count when the record
// changed it, undefined when not, so the listener hears only changes.
import type { LogRecord } from "./log";

export class PageProgress {
  private total = 0;
  private done = 0;

  observe(r: LogRecord): { done: number; total: number } | undefined {
    if (r.msg === "macros loaded") {
      this.total = 0;
      this.done = 0;
      return undefined;
    }
    if (r.msg === "page tree built" && typeof r.pages === "number") {
      this.total = r.pages;
      this.done = 0;
      return { done: this.done, total: this.total };
    }
    if (r.msg === "page converted") {
      this.done++;
      return { done: this.done, total: this.total };
    }
    if (r.msg === "site published" || r.msg === "site republished") {
      this.total = 0;
      this.done = 0;
      return undefined;
    }
    return undefined;
  }
}
