// Copyright 2026 Petr Mukhachev | SPDX-License-Identifier: Apache-2.0
// The diagnostics (PLAN.md's Phase 4): the run's log records mapped
// onto the model documents. Model errors are errors, model warnings and
// macro warnings are warnings; each carries the file:line the record
// names, resolved against the workspace the run published.
//
// What replaces what is the warnings ledger's (src/warnLedger.ts,
// EX-3): a successful publish is a clean verdict on the model as it was
// — the shown warnings become that publish's own, and the errors of
// any failed attempt before it are gone. A publish that generated one
// page (the update command, EX-11) parsed the model whole and converted
// its page alone, so it replaces the model's warnings wholesale and
// only its own page's macro warnings — the other pages' shown warnings
// stay, the way the published site keeps the pages it did not rewrite.
// A failed republish keeps the last good publish's warnings and adds
// the failed attempt's model errors — the rule the published site
// itself follows (CLI-11). A warning that names no place (a macro the
// Sources machinery could not locate, MC-19) is left off: there is no
// document to put it on.

import * as path from "path";
import * as vscode from "vscode";
import { LogRecord } from "./log";
import { WarnLedger } from "./warnLedger";

export class Diagnostics {
  private readonly errors = vscode.languages.createDiagnosticCollection("SysML Publisher (errors)");
  private readonly warnings = vscode.languages.createDiagnosticCollection("SysML Publisher (warnings)");
  private readonly ledger = new WarnLedger();

  onRecords(records: readonly LogRecord[], workspace: vscode.WorkspaceFolder): void {
    for (const r of records) {
      const verdict = this.ledger.observe(r);
      if (!verdict) {
        continue;
      }
      if (verdict.kind === "failed") {
        // The failed attempt's model errors go beside the warnings that
        // stay (CLI-11); the attempt's own warnings were dropped.
        this.apply(this.ledger.takeErrors(), workspace, this.errors);
      } else {
        // A success — whole or one page — is a clean verdict: the
        // model parsed, so the errors are gone, and the shown
        // warnings are the ledger's (the page publish's own page
        // refreshed among the pages that stay).
        this.errors.clear();
        this.warnings.clear();
        this.apply(this.ledger.warnings, workspace, this.warnings);
      }
    }
  }

  // finalizeAttempt puts the failed attempt's model errors on screen;
  // the extension calls it when a run exits nonzero, in case its
  // records were not enough (a usage error closes without a
  // "publishing failed" record).
  finalizeAttempt(workspace: vscode.WorkspaceFolder): void {
    this.apply(this.ledger.takeErrors(), workspace, this.errors);
  }

  clear(): void {
    this.errors.clear();
    this.warnings.clear();
    this.ledger.clear();
  }

  dispose(): void {
    this.errors.dispose();
    this.warnings.dispose();
  }

  private apply(records: readonly LogRecord[], workspace: vscode.WorkspaceFolder, into: vscode.DiagnosticCollection): void {
    const byFile = new Map<string, vscode.Diagnostic[]>();
    for (const r of records) {
      const d = diagnosticOf(r, workspace);
      if (!d) {
        continue;
      }
      const list = byFile.get(d[0].fsPath) ?? [];
      list.push(d[1]);
      byFile.set(d[0].fsPath, list);
    }
    for (const [file, diags] of byFile) {
      const existing = into.get(vscode.Uri.file(file)) ?? [];
      into.set(vscode.Uri.file(file), existing.concat(diags));
    }
  }
}

// diagnosticOf turns one record into a [uri, diagnostic] pair, or
// undefined when it names no place in the files.
function diagnosticOf(r: LogRecord, workspace: vscode.WorkspaceFolder): [vscode.Uri, vscode.Diagnostic] | undefined {
  if (isMacroWarning(r)) {
    return located(workspace, r.location as string, `${r.macro}: ${r.msg}`, vscode.DiagnosticSeverity.Warning);
  }
  const text = r.diagnostic;
  if (typeof text !== "string") {
    return undefined;
  }
  // The service's diagnostics name file:line:col, then error or
  // warning, then the message (ER-2's shape).
  const m = /^([^:]+):(\d+):(\d+): (?:error|warning): (.*)$/.exec(text);
  if (!m) {
    return undefined;
  }
  const severity = r.msg === "model error"
    ? vscode.DiagnosticSeverity.Error
    : vscode.DiagnosticSeverity.Warning;
  return located(workspace, `${m[1]}:${m[2]}`, m[4], severity);
}

// located answers the diagnostic a "file:line" pair and a message
// name: the file resolved against the workspace (the run names files
// relative to its cwd, or absolutely when -model was), the line
// 0-based for the API.
function located(workspace: vscode.WorkspaceFolder, fileLine: string, message: string, severity: vscode.DiagnosticSeverity): [vscode.Uri, vscode.Diagnostic] | undefined {
  const i = fileLine.lastIndexOf(":");
  if (i < 0) {
    return undefined;
  }
  const file = fileLine.slice(0, i);
  const line = Number(fileLine.slice(i + 1));
  if (!Number.isFinite(line) || line < 1) {
    return undefined;
  }
  const uri = path.isAbsolute(file) ? vscode.Uri.file(file) : vscode.Uri.file(path.resolve(workspace.uri.fsPath, file));
  const d = new vscode.Diagnostic(new vscode.Range(line - 1, 0, line - 1, 200), message, severity);
  d.source = "SysML Publisher";
  return [uri, d];
}

function isMacroWarning(r: LogRecord): boolean {
  return r.level === "warn" && typeof r.macro === "string" && typeof r.location === "string";
}
