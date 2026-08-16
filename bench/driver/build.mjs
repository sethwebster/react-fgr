// Builds the target matrix, gates the fgr build on zero non-native units,
// and records bundle sizes + build times to bench/dist/build-meta.json.

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { brotliCompressSync, constants } from "node:zlib";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../..", import.meta.url));
const benchDist = join(root, "bench/dist");
export const TARGETS = ["fgr", "react", "react-memo", "solid"];

export async function buildAll({ keepRc = false, outDir = benchDist, app = "keyed-rows" } = {}) {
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

  const meta = { app, targets: {}, compileModes: compiled.report, keepRc };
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

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const meta = await buildAll();
  console.log(JSON.stringify(meta, null, 2));
}
