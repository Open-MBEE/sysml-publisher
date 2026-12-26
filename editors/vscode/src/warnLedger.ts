// Copyright 2026 Petr Mukhachev | SPDX-License-Identifier: Apache-2.0
// The warnings ledger (EX-3): the pure half of the diagnostics — what
// the records of the publish attempts leave shown — so the
// page-scoping rules are testable in plain node, the way PageProgress
// is. The model's warnings are whole-model facts (every publish parses
// the model whole), so a successful publish replaces them wholesale;
// the macro warnings belong to the page they were shown on (MC-7), so
// a publish that generated one page (the update command, EX-11)
// replaces only that page's — the other pages' shown warnings stay,
// exactly as the published site keeps the pages it did not rewrite.
// The model errors of an attempt accumulate until the attempt is
// decided: a success clears them (the model parsed), a failure hands
// them to the collection (CLI-11: the failed republish adds its model
// errors beside the last good publish's warnings).
import type { LogRecord } from "./log";

export type Verdict =
  | { kind: "full" } // a full publish succeeded: everything is replaced
  | { kind: "page"; page: string } // a page publish succeeded: its page is
  | { kind: "failed" }; // the attempt failed: show its model errors

export class WarnLedger {
  private attemptErrors: LogRecord[] = []; // the current attempt's model errors
  private attemptModel: LogRecord[] = [];  // the current attempt's model warnings
  private attemptPages = new Map<string, LogRecord[]>(); // its macro warnings, by page
  private model: LogRecord[] = [];         // the last good publish's model warnings
  private pages = new Map<string, LogRecord[]>(); // its macro warnings, by page
  private failed: LogRecord[] = [];        // the failed attempt whose errors are on screen

  // observe takes one record and answers the verdict it decided, or
  // undefined when the record decides nothing (a record the ledger
  // does not answer to, a `site unchanged` skip among them).
  observe(r: LogRecord): Verdict | undefined {
    if (r.msg === "model error") {
      this.attemptErrors.push(r);
      return undefined;
    }
    if (isMacroWarning(r)) {
      const page = typeof r.page === "string" ? r.page : "";
      const list = this.attemptPages.get(page) ?? [];
      list.push(r);
      this.attemptPages.set(page, list);
      return undefined;
    }
    if (r.msg === "model warning" && typeof r.diagnostic === "string") {
      this.attemptModel.push(r);
      return undefined;
    }
    if (r.msg === "site published" || r.msg === "site republished") {
      if (typeof r.page === "string") {
        // A page publish (EX-11): the model was parsed whole, so its
        // warnings replace; only the published page's macro warnings
        // replace — this publish converted that page alone.
        this.model = this.attemptModel;
        this.pages.set(r.page, this.attemptPages.get(r.page) ?? []);
        this.resetAttempt();
        return { kind: "page", page: r.page };
      }
      this.model = this.attemptModel;
      this.pages = this.attemptPages;
      this.resetAttempt();
      return { kind: "full" };
    }
    if (r.msg === "index built" || r.msg === "index rebuilt") {
      // The dynamic preview's index build (PLAN.md): the model parsed
      // whole, so its warnings replace — the index's own among them
      // (the title macros', MC-19). The pages' macro warnings are not
      // this build's: the bodies render on demand, each page's own
      // arriving with its render (the posted ones, EX-3's two sources).
      this.model = this.attemptModel;
      this.pages = new Map();
      this.resetAttempt();
      return { kind: "full" };
    }
    if ((r.msg === "page rendered" || r.msg === "page warnings posted") &&
        typeof r.page === "string") {
      // A page rendered on demand, and the batch the shell posted for
      // it (PLAN.md): the page's shown macro warnings replaced by what
      // this render carried — a render clears the page's stale ones
      // before its posted batch confirms them. The model's warnings
      // are the index build's own and stay: a page render parses
      // nothing (EX-3's two sources).
      this.pages.set(r.page, this.attemptPages.get(r.page) ?? []);
      this.resetAttempt();
      return { kind: "page", page: r.page };
    }
    if (r.msg.startsWith("publishing failed") || r.msg.startsWith("republishing failed")) {
      // The failed republish keeps the last good publish's warnings
      // (CLI-11); its model errors are what finalize shows. The
      // attempt's warnings are dropped — they belong to a model that
      // produced errors, and the next success re-collects them.
      this.failed = this.attemptErrors;
      this.attemptErrors = [];
      this.attemptModel = [];
      this.attemptPages = new Map();
      return { kind: "failed" };
    }
    return undefined;
  }

  // warnings is what the last verdict left shown: the last good
  // publish's model warnings and every page's macro warnings — the
  // whole shown set, for the collection to be rebuilt from.
  get warnings(): readonly LogRecord[] {
    return [...this.model, ...[...this.pages.values()].flat()];
  }

  // takeErrors hands over the failed attempt's model errors — the ones
  // the verdict named — and clears them, so a later finalize cannot
  // show them twice.
  takeErrors(): readonly LogRecord[] {
    const errs = this.failed;
    this.failed = [];
    return errs;
  }

  // clear forgets everything, the way a stopped preview's diagnostics
  // are cleared.
  clear(): void {
    this.attemptErrors = [];
    this.attemptModel = [];
    this.attemptPages = new Map();
    this.model = [];
    this.pages = new Map();
    this.failed = [];
  }

  private resetAttempt(): void {
    this.attemptErrors = [];
    this.attemptModel = [];
    this.attemptPages = new Map();
  }
}

// isMacroWarning is a macro warning record (CLI-6): the message, with
// page, macro and location the fields apart.
function isMacroWarning(r: LogRecord): boolean {
  return r.level === "warn" && typeof r.macro === "string" && typeof r.location === "string";
}
