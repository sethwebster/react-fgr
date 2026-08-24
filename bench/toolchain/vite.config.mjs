// Build matrix: BENCH_TARGET=fgr|react|react-memo, identical app source.
// The only per-target divergence is the entry shim injected into index.html.

import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import reactFgr from "../../dist/vite.js";
import react from "@vitejs/plugin-react";
import solid from "vite-plugin-solid";

const target = process.env.BENCH_TARGET;
const app = process.env.BENCH_APP ?? "keyed-rows";
if (!["fgr", "react", "react-memo", "solid"].includes(target)) {
  throw new Error(`BENCH_TARGET must be fgr|react|react-memo, got: ${target}`);
}

const dir = (p) => fileURLToPath(new URL(p, import.meta.url));
const entry =
  target === "fgr" ? "/entries/entry-fgr.ts" : target === "solid" ? "/entries/entry-solid.ts" : "/entries/entry-react.ts";

const plugins = [
  { name: "bench-entry", transformIndexHtml: { order: "pre", handler: (html) => html.replace("%ENTRY%", entry) } },
];
if (target === "fgr") {
  plugins.push(reactFgr({ runtimeModule: "react-fgr/runtime" }));
} else if (target === "solid") {
  plugins.push(solid());
} else if (target === "react-memo") {
  plugins.push(react({ babel: { plugins: [["babel-plugin-react-compiler", {}]] } }));
}

// The demo's component-call counter (globalThis.__rc) sits in React's hot
// render path (per row per render) but fgr's cold path (per row creation) — an
// asymmetric overhead. Bench builds compile it away; RFX_KEEP_RC=1 (demo
// builds) keeps it. Applied identically to every target either way.
const define = process.env.RFX_KEEP_RC ? {} : { "globalThis.__rc": "undefined" };

export default defineConfig({
  root: dir(`../apps/${app}`),
  // Demo workloads reuse the same guarded instrumentation file. It exits at
  // the first line for automated benchmark URLs, which carry no live query.
  publicDir: dir("../apps/keyed-rows/public"),
  base: "./",
  define,
  esbuild: { jsx: "automatic", jsxImportSource: "react" },
  plugins,
  resolve: {
    alias: [
      ...(process.env.BENCH_APP_ENTRY ? [{ find: "#bench-app", replacement: process.env.BENCH_APP_ENTRY }] : []),
      { find: "react-fgr/state", replacement: dir("../../dist/state.js") },
      { find: "react-fgr/runtime/react", replacement: dir("../../dist/runtime/react.js") },
      { find: "react-fgr/runtime", replacement: dir("../../dist/runtime/index.js") },
    ],
  },
  build: {
    outDir: process.env.BENCH_OUTDIR ? `${process.env.BENCH_OUTDIR}/${target}` : dir(`../dist/${target}`),
    emptyOutDir: true,
    minify: "esbuild",
    modulePreload: { polyfill: false },
  },
  logLevel: "info",
});
