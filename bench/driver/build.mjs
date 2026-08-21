// Builds src → dist, then the target matrix; gates the fgr build on zero
// non-native units and records bundle sizes, build times and content hashes
// of src + dist to bench/dist/build-meta.json.

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync, mkdirSync, statSync } from "node:fs";
import { brotliCompressSync, constants } from "node:zlib";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../..", import.meta.url));
const benchDist = join(root, "bench/dist");
export const TARGETS = ["fgr", "react", "react-memo", "solid"];

/** sha256 over every file under `dir` (sorted relative path + content). */
export function hashTree(dir) {
  const hash = createHash("sha256");
  const walk = (current) => {
    for (const name of readdirSync(current).sort()) {
      const path = join(current, name);
      if (statSync(path).isDirectory()) walk(path);
      else hash.update(path.slice(dir.length)).update(readFileSync(path));
    }
  };
  walk(dir);
  return hash.digest("hex");
}

/** Hashes of the compiler/runtime source and its build output, tying a run to what it measured. */
export const sourceHashes = () => ({ srcSha256: hashTree(join(root, "src")), distSha256: hashTree(join(root, "dist")) });

/** With --skip-build the recorded hashes must still describe src and dist, or the run measures stale output. */
export function assertFreshBuild(meta) {
  const current = sourceHashes();
  const stale = Object.keys(current).filter((key) => meta[key] !== current[key]);
  if (stale.length) throw new Error(`bench/dist is stale (${stale.join(", ")} changed since it was built) — rerun without --skip-build`);
}

export async function buildAll({ keepRc = false, outDir = benchDist, app = "keyed-rows" } = {}) {
  // The bench imports dist/ (compiler validation, Vite plugin, runtime aliases);
  // build it here so source edits are always what gets measured.
  execFileSync("npm", ["run", "build"], { cwd: root, stdio: "inherit" });
  const { compile } = await import(join(root, "dist/compiler/index.js"));
  const source = readFileSync(join(root, `bench/apps/${app}/src/App.tsx`), "utf8");
  const compiled = compile(source, { filename: "App.tsx" });
  const nonNative = compiled.report.filter((unit) => unit.mode !== "native");
  if (nonNative.length) {
    throw new Error(
      `fgr build invalid: non-native units would silently run on React: ${nonNative
        .map((unit) => `${unit.name}[${unit.mode}]`)
        .join(", ")}`,
    );
  }

  const meta = { app, ...sourceHashes(), targets: {}, compileModes: compiled.report, keepRc };
  for (const target of TARGETS) {
    const started = performance.now();
    execFileSync("npx", ["vite", "build", "--config", join(root, "bench/toolchain/vite.config.mjs")], {
      cwd: root,
      env: {
        ...process.env,
        BENCH_TARGET: target,
        BENCH_APP: app,
        NODE_ENV: "production",
        RFX_KEEP_RC: keepRc ? "1" : "",
        BENCH_OUTDIR: outDir,
      },
      stdio: "inherit",
    });
    const buildMs = performance.now() - started;

    const assets = join(outDir, target, "assets");
    let raw = 0;
    let brotli = 0;
    const hash = createHash("sha256");
    for (const file of readdirSync(assets).sort()) {
      if (!file.endsWith(".js")) continue;
      const buf = readFileSync(join(assets, file));
      raw += buf.length;
      brotli += brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
      hash.update(buf);
    }
    // sha256 of the exact bundles measured — ties samples to artifacts even on a dirty tree
    meta.targets[target] = { buildMs: Math.round(buildMs), jsBytes: raw, jsBrotliBytes: brotli, sha256: hash.digest("hex") };
  }

  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "build-meta.json"), JSON.stringify(meta, null, 2));
  return meta;
}

/**
 * Bundle size is measured on two apps, deliberately.
 *
 * `keyed-rows` is the comparable one: js-framework-benchmark lineage, so its
 * number can be read against published React and Solid figures. It is also
 * blind to most of the runtime — its one dynamic prop compiles to `selector`,
 * so it never links `setProp`, and a change to the DOM prop table registers as
 * zero. Two audit fixes were recorded byte-neutral on exactly that evidence and
 * both had in fact cost a kilobyte (see `reviews/STATUS.md`).
 *
 * `market-grid` is the one with a prop surface. Its number is only comparable
 * to itself, which is the trade: one app to compare outward with, one to see
 * changes with.
 */
export const BUNDLE_APPS = ["keyed-rows", "market-grid"];

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  // `keyed-rows` goes last, so `bench/dist` ends up holding the build that
  // `run.mjs --skip-build` expects to read.
  const grid = await buildAll({ app: "market-grid", outDir: join(root, "bench/dist-market-grid") });
  const rows = await buildAll();
  console.log(JSON.stringify({ "keyed-rows": rows, "market-grid": grid }, null, 2));
}
