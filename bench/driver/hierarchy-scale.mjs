// Runtime scale sweep for hierarchy: flat and balanced immutable roots versus
// distributed sources. The compiler lowering is covered by hierarchy.mjs; this
// isolates selector fan-out, copy-on-write, graph setup, memory, and paint.

import { execFileSync, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import puppeteer from "puppeteer";
import { archiveRun } from "./archive-run.mjs";
import { serve } from "./serve.mjs";
import { median, opComparisons } from "./stats.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : fallback;
};
const samples = Number(flag("samples", 25));
const scales = String(flag("scales", "128,512,2048,8192"))
  .split(",")
  .map(Number);
const fixedIterations = args.includes("--iterations") ? Number(flag("iterations", 5)) : null;
const minDurationMs = Number(flag("min-duration", 3));
const modes = ["current", "projection", "inferred", "mutable", "distributed"];
const rootModes = modes.filter((mode) => mode !== "distributed");
const shapes = ["flat", "balanced"];
const operations = ["sparse-one", "sparse-ten", "full-replace"];
const largest = Math.max(...scales);
const distRoot = join(root, "bench/dist-hierarchy-scale");

const iterationsFor = (leaves) => fixedIterations ?? (leaves <= 512 ? 20 : leaves <= 2048 ? 10 : 5);
const rotate = (values, by) => values.slice(by % values.length).concat(values.slice(0, by % values.length));
const fmt = (value) => (value >= 100 ? value.toFixed(0) : value >= 1 ? value.toFixed(2) : value.toFixed(3));
const escapeHtml = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;");
const emptyArms = () => Object.fromEntries(modes.map((mode) => [mode, []]));
const push = (target, key, mode, value) => ((target[key] ||= emptyArms())[mode].push(value));

function bundle() {
  const assets = join(distRoot, "fgr/assets");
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

const expected = (mode, operation, leaves) => {
  if (mode === "distributed") {
    return { selectorRuns: 0, sinkRuns: operation === "sparse-one" ? 1 : operation === "sparse-ten" ? 10 : leaves };
  }
  if (mode === "current") return { selectorRuns: leaves, sinkRuns: leaves };
  if (mode === "projection") {
    return { selectorRuns: leaves, sinkRuns: operation === "sparse-one" ? 1 : operation === "sparse-ten" ? 10 : leaves };
  }
  const runs = operation === "sparse-one" ? 1 : operation === "sparse-ten" ? 10 : leaves;
  return { selectorRuns: runs, sinkRuns: runs };
};

async function correctnessGate(page) {
  const cases = {};
  let ok = true;
  for (const leaves of scales) {
    const initial = (leaves * (leaves - 1)) / 2;
    const expectedChecksum = initial + leaves + 11;
    for (const shape of shapes) {
      for (const mode of modes) {
        if (mode === "distributed" && shape === "balanced") continue;
        const result = await page.evaluate(
          ({ mode, shape, leaves }) => globalThis.__hierarchyScale.correctness(mode, shape, leaves),
          { mode, shape, leaves },
        );
        const key = `${shape}-${leaves}-${mode}`;
        cases[key] = result;
        if (result.checksum !== expectedChecksum) ok = false;
        for (const operation of operations) {
          const mechanism = expected(mode, operation, leaves);
          if (
            result.observed[operation].selectorRuns !== mechanism.selectorRuns ||
            result.observed[operation].sinkRuns !== mechanism.sinkRuns
          ) {
            ok = false;
          }
        }
      }
    }
  }
  return { ok, cases };
}

try {
  rmSync(distRoot, { recursive: true, force: true });
  execFileSync("npm", ["run", "build"], { cwd: root, stdio: "inherit" });
  execFileSync("npx", ["vite", "build", "--config", join(root, "bench/toolchain/vite.config.mjs")], {
    cwd: root,
    env: {
      ...process.env,
      BENCH_TARGET: "fgr",
      BENCH_APP: "hierarchy-scale",
      BENCH_OUTDIR: distRoot,
      NODE_ENV: "production",
    },
    stdio: "inherit",
  });

  const { server, port } = await serve(0, distRoot);
  const browser = await puppeteer.launch({
    headless: "new",
    args: ["--no-sandbox", "--enable-precise-memory-info", "--js-flags=--expose-gc"],
  });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port}/fgr/`, { waitUntil: "networkidle0" });
    await page.waitForFunction(() => globalThis.__hierarchyScale && document.querySelector("#status")?.textContent === "ready");

    const correctness = await correctnessGate(page);
    console.error(`[hierarchy-scale] correctness: ${correctness.ok ? "PASS" : "FAIL"} · ${scales.join("/")} leaves · flat/balanced/distributed`);
    if (!correctness.ok) throw new Error(`hierarchy scale correctness failed: ${JSON.stringify(correctness.cases)}`);

    const measurements = {};
    const setupMeasurements = {};
    const heapMeasurements = {};
    const paintMeasurements = {};
    const mechanisms = {};
    const raw = [];

    for (const leaves of scales) {
      const configurations = [
        ...shapes.flatMap((shape) => rootModes.map((mode) => ({ shape, mode }))),
        { shape: "flat", mode: "distributed" },
      ];
      for (let sample = 0; sample <= samples; sample++) {
        for (const configuration of rotate(configurations, sample)) {
          const iterations = iterationsFor(leaves);
          const result = await page.evaluate(
            ({ mode, shape, leaves, iterations, minDurationMs, includePaint }) =>
              globalThis.__hierarchyScale.sample(mode, shape, leaves, iterations, minDurationMs, includePaint),
            { ...configuration, leaves, iterations, minDurationMs, includePaint: leaves === largest },
          );
          if (sample === 0) continue;
          raw.push({ sample, leaves, ...configuration, iterations, ...result });
          const targetShapes = configuration.mode === "distributed" ? shapes : [configuration.shape];
          for (const shape of targetShapes) {
            push(setupMeasurements, `${shape}-${leaves}-setup`, configuration.mode, { ms: result.setupMs });
            if (result.heapBytes !== null) {
              push(heapMeasurements, `${shape}-${leaves}-heap`, configuration.mode, { ms: result.heapBytes });
            }
            if (result.paintMs !== null) {
              push(paintMeasurements, `${shape}-${leaves}-paint`, configuration.mode, { ms: result.paintMs });
            }
            for (const operation of operations) {
              const key = `${shape}-${leaves}-${operation}`;
              push(measurements, key, configuration.mode, { ms: result.operations[operation].ms });
              (mechanisms[key] ||= Object.fromEntries(modes.map((mode) => [mode, []])))[configuration.mode].push(
                result.operations[operation],
              );
            }
          }
        }
        console.error(`[hierarchy-scale] ${leaves} leaves: sample ${sample}/${samples} done`);
      }
    }

    const comparisons = Object.fromEntries(
      modes
        .filter((mode) => mode !== "mutable")
        .map((baseline) => [baseline, opComparisons(measurements, baseline, "mutable")]),
    );
    const comparison = (baseline, key) => comparisons[baseline].find((entry) => entry.op === key);
    const balancedKey = `balanced-${largest}-sparse-one`;
    const flatKey = `flat-${largest}-sparse-one`;
    const balancedProjection = comparison("projection", balancedKey);
    const flatProjection = comparison("projection", flatKey);
    const verdict =
      balancedProjection.significant && balancedProjection.diffCI.hi < 0
        ? flatProjection.significant && flatProjection.diffCI.hi < 0
          ? "PASS — mutable paths beat selector fan-out in both shapes at the largest scale"
          : "PASS — balanced hierarchy reveals the mutable-path scaling advantage"
        : balancedProjection.significant && balancedProjection.diffCI.lo > 0
          ? "FAIL — mutable paths remain slower than selectors in the largest balanced store"
          : "INCONCLUSIVE — no significant balanced-store crossover at the tested scales";

    const med = (collection, key, mode) => median(collection[key][mode].map((entry) => entry.ms));
    const ratio = (baseline, key) => {
      const value = comparison(baseline, key);
      return `${value.ratio.toFixed(3)} [${fmt(value.diffCI.lo)}, ${fmt(value.diffCI.hi)}]`;
    };
    const operationTables = operations.flatMap((operation) => [
      `### ${operation}`,
      "",
      "| shape | leaves | current | projection | inferred | mutable | distributed | mutable/projection ratio (95% diff CI ms) | copied properties |",
      "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
      ...shapes.flatMap((shape) =>
        scales.map((leaves) => {
          const key = `${shape}-${leaves}-${operation}`;
          const copied = median(mechanisms[key].mutable.map((entry) => entry.copyProperties));
          return `| ${shape} | ${leaves} | ${fmt(med(measurements, key, "current"))} ms | ${fmt(med(measurements, key, "projection"))} ms | ${fmt(med(measurements, key, "inferred"))} ms | ${fmt(med(measurements, key, "mutable"))} ms | ${fmt(med(measurements, key, "distributed"))} ms | ${ratio("projection", key)} | ${copied} |`;
        }),
      ),
      "",
    ]);
    const setupRows = shapes.flatMap((shape) =>
      scales.map((leaves) => {
        const key = `${shape}-${leaves}-setup`;
        const heapKey = `${shape}-${leaves}-heap`;
        const heap = (mode) => (heapMeasurements[heapKey]?.[mode]?.length ? fmt(med(heapMeasurements, heapKey, mode) / 1024) : "n/a");
        return `| ${shape} | ${leaves} | ${fmt(med(setupMeasurements, key, "projection"))} ms | ${fmt(med(setupMeasurements, key, "mutable"))} ms | ${fmt(med(setupMeasurements, key, "distributed"))} ms | ${heap("projection")} / ${heap("mutable")} / ${heap("distributed")} KiB |`;
      }),
    );
    const paintRows = shapes.map((shape) => {
      const key = `${shape}-${largest}-paint`;
      return `| ${shape} | ${fmt(med(paintMeasurements, key, "projection"))} ms | ${fmt(med(paintMeasurements, key, "inferred"))} ms | ${fmt(med(paintMeasurements, key, "mutable"))} ms | ${fmt(med(paintMeasurements, key, "distributed"))} ms |`;
    });

    const timestamp = new Date().toISOString();
    const stamp = timestamp.replace(/[:.]/g, "-");
    const outDir = join(root, "bench/results", `${stamp}-hierarchy-scale`);
    const bundleInfo = bundle();
    const manifest = {
      timestamp,
      mode: "hierarchy-scale",
      samples,
      scales,
      branching: 8,
      minDurationMs,
      loadAverage: loadavg(),
      commit: execSync(`git -C ${root} rev-parse HEAD`, { encoding: "utf8" }).trim(),
      dirty: execSync(`git -C ${root} status --porcelain`, { encoding: "utf8" }).trim() !== "",
      browser: await browser.version(),
      bundle: bundleInfo,
    };
    const report = [
      `# Hierarchy scale benchmark — ${timestamp}`,
      "",
      `## Correctness gate: PASS — ${scales.join("/")} leaves; flat, balanced 8-way, and distributed-source shapes matched checksums and expected computation fan-out`,
      "",
      `## ${verdict}`,
      "",
      `Rotated runtime samples compare root-dependent reads, equality projections, inferred path hints, authoritative mutable paths, and independent sources. Times are synchronous update plus reactive flush; sample 0 is discarded. The largest scale also records a two-frame paint measurement.`,
      "",
      ...operationTables,
      "## Graph setup and approximate heap",
      "",
      "| shape | leaves | projection setup | mutable setup | distributed setup | heap projection / mutable / distributed |",
      "| --- | ---: | ---: | ---: | ---: | ---: |",
      ...setupRows,
      "",
      `## ${largest}-leaf paint check`,
      "",
      "Descriptive only: headless requestAnimationFrame phase noise dominates these sub-frame runtime differences, so paint values do not affect the verdict.",
      "",
      "| shape | projection | inferred | mutable | distributed |",
      "| --- | ---: | ---: | ---: | ---: |",
      ...paintRows,
      "",
      `Bundle: ${bundleInfo.bytes} B (\`${bundleInfo.sha256.slice(0, 12)}\`).`,
      `Load average at report time: ${manifest.loadAverage.map((value) => value.toFixed(2)).join(", ")}.`,
      "",
    ].join("\n");

    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
    writeFileSync(
      join(outDir, "samples.json"),
      JSON.stringify({ correctness, measurements, setupMeasurements, heapMeasurements, paintMeasurements, mechanisms, comparisons, raw }, null, 2),
    );
    writeFileSync(join(outDir, "REPORT.md"), report);
    writeFileSync(
      join(outDir, "report.html"),
      `<!doctype html><meta charset="utf-8"><title>Hierarchy scale benchmark</title><style>body{font:14px/1.5 system-ui,sans-serif;max-width:1200px;margin:32px;white-space:pre-wrap}</style><h1>Hierarchy scale benchmark</h1><h2>${escapeHtml(verdict)}</h2><pre>${escapeHtml(report)}</pre>`,
    );
    archiveRun(outDir);
    console.log(report);
    console.error(`[hierarchy-scale] wrote ${outDir}`);
  } finally {
    await browser.close();
    server.close();
  }
} finally {
  // The build is reproducible and intentionally ignored; timestamped evidence
  // is archived above.
}
