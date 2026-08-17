// A/B two builds of the runtime in ONE run: bench/dist/fgr-base vs bench/dist/fgr.
//
// Why this exists: comparing two separate bench runs cannot detect a small
// regression. Between two runs on the same machine (2026-08-17), the *unchanged*
// React arm drifted by -41% to +16% per operation, which swamps anything a
// runtime change is likely to cost. Running both builds as arms of one run
// removes that drift — runTimed rotates the arms per sample, so they meet the
// same machine conditions — and the `--aa` control shows within-run comparisons
// stay trustworthy even on a loaded machine.
//
// Build each side with its own dist/, then compare:
//   git checkout <base> && npm run build
//   BENCH_TARGET=fgr BENCH_OUTDIR=bench/dist-base npx vite build --config bench/toolchain/vite.config.mjs
//   cp -R bench/dist-base/fgr bench/dist/fgr-base && rm -rf bench/dist-base
//   git checkout <head> && npm run build
//   BENCH_TARGET=fgr BENCH_OUTDIR=bench/dist npx vite build --config bench/toolchain/vite.config.mjs
//   node bench/driver/ab.mjs [samples]
//
// Exit 1 when the head build is significantly slower on any operation.
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import puppeteer from "puppeteer";
import { serve } from "./serve.mjs";
import { OPS } from "./ops.mjs";
import { runTimed } from "./bench.mjs";
import { opComparisons } from "./stats.mjs";
import { archiveRun } from "./archive-run.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const SAMPLES = Number(process.argv[2] ?? 25);
const ARMS = [
  { key: "base", path: "fgr-base" },
  { key: "head", path: "fgr" },
];

const fmt = (n) => (n >= 100 ? n.toFixed(0) : n.toFixed(1));
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");

/** Bundle bytes and content hash per arm, so the report names what it measured. */
function bundleOf(armPath) {
  const dir = join(root, "bench/dist", armPath, "assets");
  const hash = createHash("sha256");
  let bytes = 0;
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith(".js")) continue;
    const buf = readFileSync(join(dir, file));
    bytes += buf.length;
    hash.update(buf);
  }
  return { bytes, sha256: hash.digest("hex") };
}

const verdictOf = (c) =>
  !c.significant ? "not significant" : c.diffCI.hi < 0 ? "head faster" : "HEAD SLOWER — regression";

const { server, port } = await serve(0, join(root, "bench/dist"));
const browser = await puppeteer.launch({ headless: "new", args: ["--no-sandbox"] });
try {
  const bundles = Object.fromEntries(ARMS.map((a) => [a.key, bundleOf(a.path)]));
  if (bundles.base.sha256 === bundles.head.sha256) {
    throw new Error("ab: both arms are the same bundle — build the base arm from the other revision first");
  }

  const timed = await runTimed(browser, `http://127.0.0.1:${port}`, ARMS, OPS, SAMPLES, {
    log: (m) => console.error(`[ab] ${m}`),
  });
  const comparisons = opComparisons(timed, "base", "head");
  const regressions = comparisons.filter((c) => c.significant && c.diffCI.lo > 0);
  const verdict = regressions.length === 0
    ? "PASS — no operation significantly slower"
    : `FAIL — ${regressions.map((c) => c.op).join(", ")}`;

  const timestamp = new Date().toISOString();
  const stamp = timestamp.replace(/[:.]/g, "-");
  const outDir = join(root, "bench/results", `${stamp}-ab`);
  mkdirSync(outDir, { recursive: true });

  const manifest = {
    timestamp,
    mode: "ab",
    samples: SAMPLES,
    commit: execSync(`git -C ${root} rev-parse HEAD`, { encoding: "utf8" }).trim(),
    dirty: execSync(`git -C ${root} status --porcelain`, { encoding: "utf8" }).trim() !== "",
    bundles,
  };
  writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  writeFileSync(join(outDir, "samples.json"), JSON.stringify({ bundles, timed, comparisons }, null, 2));

  const rows = comparisons.map(
    (c) =>
      `| ${c.op} | ${fmt(c.baselineMedian)} | ${fmt(c.candidateMedian)} | ${c.ratio.toFixed(3)} | [${c.diffCI.lo.toFixed(1)}, ${c.diffCI.hi.toFixed(1)}] | ${c.pAdj.toExponential(1)} | ${verdictOf(c)} |`,
  );
  writeFileSync(
    join(outDir, "REPORT.md"),
    [
      `# A/B runtime control — ${timestamp}`,
      "",
      "Two builds of the runtime as arms of one run, rotated per sample. This is the",
      "comparison that answers whether a change cost anything: between separate runs,",
      "unchanged code has drifted -41% to +16% on this hardware.",
      "",
      `Base bundle ${bundles.base.bytes} B (\`${bundles.base.sha256.slice(0, 12)}\`) · head bundle ${bundles.head.bytes} B (\`${bundles.head.sha256.slice(0, 12)}\`) · samples/cell ${SAMPLES}`,
      "",
      `## ${verdict}`,
      "",
      "| op | base med (ms) | head med (ms) | head/base | 95% CI of diff (ms) | p (Holm) | verdict |",
      "| --- | ---: | ---: | ---: | ---: | ---: | --- |",
      ...rows,
      "",
    ].join("\n"),
  );

  const cells = comparisons
    .map(
      (c) => `<tr><td>${esc(c.op)}</td><td>${fmt(c.baselineMedian)}</td><td>${fmt(c.candidateMedian)}</td>
<td class="${c.ratio > 1 ? "hi" : "lo"}">${c.ratio.toFixed(3)}</td>
<td>[${c.diffCI.lo.toFixed(1)}, ${c.diffCI.hi.toFixed(1)}]</td><td>${c.pAdj.toExponential(1)}</td>
<td>${esc(verdictOf(c))}</td></tr>`,
    )
    .join("\n");
  writeFileSync(
    join(outDir, "report.html"),
    `<!doctype html><meta charset="utf-8"><title>A/B runtime control — ${esc(timestamp)}</title>
<style>
:root{color-scheme:light dark;--line:#8883;--ok:#1a7f37;--bad:#cf222e}
body{font:14px/1.5 ui-sans-serif,system-ui,sans-serif;margin:0;padding:32px;max-width:1000px}
h1{font-size:20px;margin:0 0 4px}p.sub{color:#8a8a8a;margin:0 0 20px;font-size:12.5px}
.verdict{display:inline-block;padding:8px 14px;border-radius:10px;font-weight:600;margin-bottom:20px;
background:${regressions.length ? "#cf222e1a;color:var(--bad)" : "#1a7f371a;color:var(--ok)"}}
table{border-collapse:collapse;width:100%}th,td{padding:7px 10px;border-bottom:1px solid var(--line);text-align:right}
th:first-child,td:first-child,th:last-child,td:last-child{text-align:left}
th{font-weight:600;font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#8a8a8a}
td.hi{color:var(--bad)}td.lo{color:var(--ok)}
footer{margin-top:24px;color:#8a8a8a;font-size:12px}
</style>
<h1>A/B runtime control</h1>
<p class="sub">${esc(timestamp)} · ${SAMPLES} samples/cell · base <code>${bundles.base.sha256.slice(0, 12)}</code> (${bundles.base.bytes} B) vs head <code>${bundles.head.sha256.slice(0, 12)}</code> (${bundles.head.bytes} B)</p>
<div class="verdict">${esc(verdict)}</div>
<p class="sub">Both builds are arms of a single run, rotated per sample, so machine drift applies to both equally — the comparison two separate runs cannot make. A verdict is claimed only when the Holm-adjusted permutation p is &lt;0.01 and the bootstrap 95% CI of the median difference excludes zero.</p>
<table><thead><tr><th>op</th><th>base med</th><th>head med</th><th>head/base</th><th>95% CI of diff (ms)</th><th>p (Holm)</th><th>verdict</th></tr></thead>
<tbody>${cells}</tbody></table>
<footer>Raw samples: samples.json · environment: manifest.json · regenerate: node bench/driver/ab.mjs</footer>
`,
  );

  console.log(
    [
      "",
      "| op | base med (ms) | head med (ms) | head/base | 95% CI of diff (ms) | p (Holm) | verdict |",
      "| --- | ---: | ---: | ---: | ---: | ---: | --- |",
      ...rows,
      "",
      `VERDICT: ${verdict}`,
    ].join("\n"),
  );
  archiveRun(outDir);
  console.error(`[ab] wrote ${outDir}`);
  console.log(join(outDir, "REPORT.md"));
  if (regressions.length) process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
