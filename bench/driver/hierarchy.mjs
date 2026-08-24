// Focused browser comparison: root-dependent bindings, explicit equality
// projections, inferred hierarchy, and authoritative useMutableState writes.
// Usage: node bench/driver/hierarchy.mjs [--samples 25] [--width 128]

import { execFileSync, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import puppeteer from "puppeteer";
import { archiveRun } from "./archive-run.mjs";
import { runTimed } from "./bench.mjs";
import { hierarchySource } from "./hierarchy-source.mjs";
import { serve } from "./serve.mjs";
import { median, opComparisons } from "./stats.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : fallback;
};
const samples = Number(flag("samples", 25));
const width = Number(flag("width", 128));
const burnIterations = Number(flag("burn", 40_000));
const syncIterations = Number(flag("sync-iterations", 20));
const middle = Math.floor(width / 2);
const modes = ["current", "projection", "hierarchy", "mutable"];
const distRoot = join(root, "bench/dist-hierarchy");
const generated = mkdtempSync(join(tmpdir(), "react-fgr-hierarchy-"));

const ops = [
  {
    name: "deep-leaf-update",
    pre: [],
    click: "#update",
    capture: `document.querySelector('#leaf-${middle}')?.textContent`,
    ready: `document.querySelector('#leaf-${middle}')?.textContent !== prev`,
  },
  {
    name: "full-replace",
    pre: [],
    click: "#replace",
    capture: "document.querySelector('#leaf-0')?.textContent",
    ready: "document.querySelector('#leaf-0')?.textContent !== prev",
  },
];

const fmt = (value) => (value >= 100 ? value.toFixed(0) : value.toFixed(2));
const escapeHtml = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;");
const rotate = (values, by) => values.slice(by % values.length).concat(values.slice(0, by % values.length));

function bundleOf(mode) {
  const assets = join(distRoot, mode, "fgr/assets");
  const hash = createHash("sha256");
  let bytes = 0;
  for (const file of readdirSync(assets).sort()) {
    if (!file.endsWith(".js")) continue;
    const value = readFileSync(join(assets, file));
    bytes += value.length;
    hash.update(value);
  }
  return { bytes, sha256: hash.digest("hex") };
}

async function gate(browser, baseUrl) {
  const results = {};
  for (const mode of modes) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    try {
      await page.goto(`${baseUrl}/${mode}/fgr/`, { waitUntil: "networkidle0" });
      await page.evaluate(() => {
        globalThis.__hierarchyCalls = 0;
      });
      const beforeGraph = await page.evaluate(() => ({
        computations: globalThis.__benchGraphStats.computations,
        effects: globalThis.__benchGraphStats.effects,
      }));
      const before = await page.$eval("#leaves", (node) => node.innerHTML);
      const previous = await page.$eval(`#leaf-${middle}`, (node) => node.textContent);
      await page.click("#update");
      await page.waitForFunction(
        (selector, value) => document.querySelector(selector)?.textContent !== value,
        { polling: "raf", timeout: 20_000 },
        `#leaf-${middle}`,
        previous,
      );
      const afterLeaf = await page.$eval("#leaves", (node) => node.innerHTML);
      const leafCalls = await page.evaluate(() => globalThis.__hierarchyCalls);
      const leafGraph = await page.evaluate(
        (before) => ({
          computations: globalThis.__benchGraphStats.computations - before.computations,
          effects: globalThis.__benchGraphStats.effects - before.effects,
        }),
        beforeGraph,
      );
      await page.evaluate(() => {
        globalThis.__hierarchyCalls = 0;
      });
      const beforeFullGraph = await page.evaluate(() => ({
        computations: globalThis.__benchGraphStats.computations,
        effects: globalThis.__benchGraphStats.effects,
      }));
      const first = await page.$eval("#leaf-0", (node) => node.textContent);
      await page.click("#replace");
      await page.waitForFunction(
        (value) => document.querySelector("#leaf-0")?.textContent !== value,
        { polling: "raf", timeout: 20_000 },
        first,
      );
      results[mode] = {
        before,
        afterLeaf,
        afterFull: await page.$eval("#leaves", (node) => node.innerHTML),
        leafCalls,
        fullCalls: await page.evaluate(() => globalThis.__hierarchyCalls),
        leafGraph,
        fullGraph: await page.evaluate(
          (before) => ({
            computations: globalThis.__benchGraphStats.computations - before.computations,
            effects: globalThis.__benchGraphStats.effects - before.effects,
          }),
          beforeFullGraph,
        ),
      };
    } finally {
      await context.close();
    }
  }
  return {
    ok:
      modes.every((mode) => results[mode].before === results.mutable.before) &&
      modes.every((mode) => results[mode].afterLeaf === results.mutable.afterLeaf) &&
      modes.every((mode) => results[mode].afterFull === results.mutable.afterFull) &&
      results.current.leafCalls === width &&
      results.projection.leafCalls === 1 &&
      results.hierarchy.leafCalls === 1 &&
      results.mutable.leafCalls === 1 &&
      results.current.fullCalls === width &&
      results.projection.fullCalls === width &&
      results.hierarchy.fullCalls === width &&
      results.mutable.fullCalls === width &&
      results.current.leafGraph.computations >= width &&
      results.projection.leafGraph.computations >= width &&
      results.hierarchy.leafGraph.computations === 1 &&
      results.mutable.leafGraph.computations === 1,
    results,
  };
}

/** Measures synchronous event dispatch and reactive flush without waiting for a browser paint. */
async function runSynchronous(browser, baseUrl) {
  const result = { "synchronous-deep-leaf-update": Object.fromEntries(modes.map((mode) => [mode, []])) };
  for (let sample = 0; sample <= samples; sample++) {
    for (const mode of rotate(modes, sample)) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      try {
        await page.goto(`${baseUrl}/${mode}/fgr/`, { waitUntil: "networkidle0" });
        const ms = await page.evaluate((iterations) => {
          const button = document.querySelector("#update");
          if (!(button instanceof HTMLButtonElement)) throw new Error("missing hierarchy update button");
          for (let index = 0; index < 5; index++) button.click();
          const start = performance.now();
          for (let index = 0; index < iterations; index++) button.click();
          return (performance.now() - start) / iterations;
        }, syncIterations);
        if (sample > 0) result["synchronous-deep-leaf-update"][mode].push({ ms, method: "in-page" });
      } finally {
        await context.close();
      }
    }
    console.error(`[hierarchy] synchronous-deep-leaf-update: sample ${sample}/${samples} done`);
  }
  return result;
}

try {
  rmSync(distRoot, { recursive: true, force: true });
  execFileSync("npm", ["run", "build"], { cwd: root, stdio: "inherit" });
  const { compile } = await import(join(root, "dist/compiler/index.js"));

  for (const mode of modes) {
    const source = hierarchySource(mode, width, burnIterations);
    const compiled = compile(source, { filename: `hierarchy-${mode}.tsx` });
    const nonNative = compiled.report.filter((unit) => unit.mode !== "native");
    if (nonNative.length) throw new Error(`${mode} arm did not compile natively: ${JSON.stringify(nonNative)}`);
    if (
      mode === "hierarchy" &&
      (!compiled.code.includes("projectSource(state,") || !compiled.code.includes("writeSourcePaths(state,"))
    ) {
      throw new Error("hierarchy arm contains no targeted member projections");
    }
    if (
      mode === "mutable" &&
      (!compiled.code.includes("projectSource(state,") ||
        !compiled.code.includes("writeSourcePath(state,") ||
        !compiled.code.includes("readMutableSource(state)"))
    ) {
      throw new Error("mutable arm contains no authoritative path write");
    }
    const sourcePath = join(generated, `${mode}.tsx`);
    writeFileSync(sourcePath, source);
    execFileSync("npx", ["vite", "build", "--config", join(root, "bench/toolchain/vite.config.mjs")], {
      cwd: root,
      env: {
        ...process.env,
        BENCH_TARGET: "fgr",
        BENCH_APP: "hierarchy",
        BENCH_APP_ENTRY: sourcePath,
        BENCH_OUTDIR: join(distRoot, mode),
        NODE_ENV: "production",
      },
      stdio: "inherit",
    });
  }

  const { server, port } = await serve(0, distRoot);
  const browser = await puppeteer.launch({ headless: "new", args: ["--no-sandbox"] });
  try {
    const baseUrl = `http://127.0.0.1:${port}`;
    const correctness = await gate(browser, baseUrl);
    console.error(`[hierarchy] correctness: ${correctness.ok ? "PASS" : "FAIL"} · leaf calls ${modes.map((mode) => correctness.results[mode].leafCalls).join("/")} · leaf computations ${modes.map((mode) => correctness.results[mode].leafGraph.computations).join("/")} · full calls ${modes.map((mode) => correctness.results[mode].fullCalls).join("/")}`);
    if (!correctness.ok) throw new Error(`hierarchy correctness gate failed: ${JSON.stringify(correctness.results)}`);

    const arms = modes.map((mode) => ({ key: mode, path: `${mode}/fgr` }));
    const timed = await runTimed(browser, baseUrl, arms, ops, samples, {
      log: (message) => console.error(`[hierarchy] ${message}`),
    });
    const synchronous = await runSynchronous(browser, baseUrl);
    const measurements = { ...timed, ...synchronous };
    const baselines = modes.filter((mode) => mode !== "mutable");
    const comparisons = Object.fromEntries(
      baselines.map((baseline) => [baseline, opComparisons(measurements, baseline, "mutable")]),
    );
    const regressions = baselines.flatMap((baseline) =>
      comparisons[baseline]
        .filter((comparison) => comparison.significant && comparison.diffCI.lo > 0)
        .map((comparison) => ({ baseline, comparison })),
    );
    const sparseSync = comparisons.current.find(
      (comparison) => comparison.op === "synchronous-deep-leaf-update",
    );
    const timestamp = new Date().toISOString();
    const stamp = timestamp.replace(/[:.]/g, "-");
    const outDir = join(root, "bench/results", `${stamp}-hierarchy`);
    const bundles = Object.fromEntries(modes.map((mode) => [mode, bundleOf(mode)]));
    const verdict = regressions.length
      ? `FAIL — mutable slower on ${regressions.map(({ baseline, comparison }) => `${comparison.op} vs ${baseline}`).join(", ")}`
      : sparseSync?.significant && sparseSync.diffCI.hi < 0
        ? "PASS — authoritative mutable paths beat root-dependent sparse updates with no measured regression"
        : "INCONCLUSIVE — authoritative mutable paths show no significant sparse-update timing difference";
    const manifest = {
      timestamp,
      mode: "hierarchy",
      samples,
      width,
      burnIterations,
      syncIterations,
      loadAverage: loadavg(),
      commit: execSync(`git -C ${root} rev-parse HEAD`, { encoding: "utf8" }).trim(),
      dirty: execSync(`git -C ${root} status --porcelain`, { encoding: "utf8" }).trim() !== "",
      browser: await browser.version(),
      bundles,
    };
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
    writeFileSync(join(outDir, "samples.json"), JSON.stringify({ correctness, measurements, comparisons }, null, 2));
    const rows = Object.keys(measurements).map((op) => {
      const comparison = (baseline) => comparisons[baseline].find((entry) => entry.op === op);
      const med = (mode) => fmt(median(measurements[op][mode].map((sample) => sample.ms)));
      const ratio = (baseline) => {
        const value = comparison(baseline);
        return `${value.ratio.toFixed(3)} [${fmt(value.diffCI.lo)}, ${fmt(value.diffCI.hi)}], ${value.pAdj.toExponential(1)}`;
      };
      return `| ${op} | ${med("current")} ms | ${med("projection")} ms | ${med("hierarchy")} ms | ${med("mutable")} ms | ${ratio("current")} | ${ratio("projection")} | ${ratio("hierarchy")} |`;
    });
    const sparseCalls = modes.map((mode) => correctness.results[mode].leafCalls).join("/");
    const sparseComputations = modes.map((mode) => correctness.results[mode].leafGraph.computations).join("/");
    const report = [
      `# Mutable hierarchy benchmark — ${timestamp}`,
      "",
      `## Correctness gate: PASS — identical DOM; sparse calls ${sparseCalls}, sparse graph computations ${sparseComputations} (current/projection/inferred/mutable)`,
      "",
      `Four FGR arms update one leaf among ${width}: root-dependent derived bindings, computed equality projections, inferred immutable-write hierarchy, and useMutableState with an authoritative write path. Arms rotate within one browser run. Each expensive leaf performs ${burnIterations.toLocaleString()} deterministic integer iterations. Click-to-paint and ${syncIterations}-update in-page measurements are reported separately; full replacement is the adversarial control.`,
      "",
      `## ${verdict}`,
      "",
      "| operation | current | projection | inferred | mutable | mutable/current (95% diff CI ms, adjusted p) | mutable/projection | mutable/inferred |",
      "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
      ...rows,
      "",
      `Bundles: current ${bundles.current.bytes} B (\`${bundles.current.sha256.slice(0, 12)}\`), projection ${bundles.projection.bytes} B (\`${bundles.projection.sha256.slice(0, 12)}\`), inferred ${bundles.hierarchy.bytes} B (\`${bundles.hierarchy.sha256.slice(0, 12)}\`), mutable ${bundles.mutable.bytes} B (\`${bundles.mutable.sha256.slice(0, 12)}\`).`,
      `Load average at report time: ${manifest.loadAverage.map((value) => value.toFixed(2)).join(", ")}.`,
      "",
    ].join("\n");
    writeFileSync(join(outDir, "REPORT.md"), report);
    writeFileSync(
      join(outDir, "report.html"),
      `<!doctype html><meta charset="utf-8"><title>Mutable hierarchy benchmark</title><style>body{font:14px/1.5 system-ui,sans-serif;max-width:1200px;margin:32px}table{border-collapse:collapse}th,td{padding:8px 12px;border-bottom:1px solid #ccc;text-align:right}th:first-child,td:first-child{text-align:left}</style><h1>Mutable hierarchy benchmark</h1><p>${escapeHtml(timestamp)} · ${width} leaves · ${samples} samples/arm</p><h2>${escapeHtml(verdict)}</h2><p>Correctness PASS · sparse calls ${sparseCalls} · sparse computations ${sparseComputations}</p><table><tr><th>operation</th><th>current</th><th>projection</th><th>inferred</th><th>mutable</th><th>mutable/current</th><th>mutable/projection</th><th>mutable/inferred</th></tr>${Object.keys(measurements).map((op) => { const med = (mode) => fmt(median(measurements[op][mode].map((sample) => sample.ms))); const ratio = (baseline) => comparisons[baseline].find((entry) => entry.op === op).ratio.toFixed(3); return `<tr><td>${escapeHtml(op)}</td><td>${med("current")} ms</td><td>${med("projection")} ms</td><td>${med("hierarchy")} ms</td><td>${med("mutable")} ms</td><td>${ratio("current")}</td><td>${ratio("projection")}</td><td>${ratio("hierarchy")}</td></tr>`; }).join("")}</table>`,
    );
    archiveRun(outDir);
    console.log(report);
    console.error(`[hierarchy] wrote ${outDir}`);
    if (regressions.length) process.exitCode = 1;
  } finally {
    await browser.close();
    server.close();
  }
} finally {
  rmSync(generated, { recursive: true, force: true });
}
