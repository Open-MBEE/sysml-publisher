// Copyright 2026 Petr Mukhachev | SPDX-License-Identifier: Apache-2.0
import * as esbuild from "esbuild";

const production = process.argv.includes("--production");
const watch = process.argv.includes("--watch");

const ctx = await esbuild.context({
  entryPoints: ["src/extension.ts"],
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node20",
  outfile: "dist/extension.js",
  external: ["vscode"],
  minify: production,
  sourcemap: !production,
  sourcesContent: false,
});

// The client renderer's worker (M2, PLAN.md): the browser boot of the
// engine, bundled for the webview's worker — browser platform, one
// self-contained script the shell creates its Worker from.
const worker = await esbuild.context({
  entryPoints: ["src/clientEngine.mts"],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  outfile: "ruby/client-engine.js",
  minify: production,
  sourcemap: !production,
  sourcesContent: false,
});

if (watch) {
  await ctx.watch();
  await worker.watch();
  console.log("watching for changes...");
} else {
  await ctx.rebuild();
  await worker.rebuild();
  await ctx.dispose();
  await worker.dispose();
}
