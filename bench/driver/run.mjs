// Orchestrator: build → serve → gate → timed suite → memory → stats → report.
// Usage: node bench/driver/run.mjs [--samples 25] [--throttle 4] [--skip-build]

import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import puppeteer from "puppeteer";
import { buildAll, TARGETS } from "./build.mjs";
import { serve } from "./serve.mjs";
import { runGate } from "./gate.mjs";
import { OPS } from "./ops.mjs";
import { runTimed, runMemory } from "./bench.mjs";
import { median, quantile, opComparisons } from "./stats.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const SAMPLES = Number(flag("samples", 25));
const THROTTLE = Number(flag("throttle", 1));
const SKIP_BUILD = args.includes("--skip-build");
// A/A harness falsification: the same built target on both sides of the
// comparison. Any significant result is a harness artifact.
const AA = args.includes("--aa");

const sh = (cmd) => execSync(cmd, { encoding: "utf8" }).trim();

function manifest(browserVersion) {
  const pkg = (name) => JSON.parse(readFileSync(join(root, "node_modules", name, "package.json"), "utf8")).version;
  return {
    timestamp: new Date().toISOString(),
    commit: sh("git -C " + root + " rev-parse HEAD"),
    dirty: sh("git -C " + root + " status --porcelain") !== "",
    os: sh("sw_vers -productVersion"),
    cpu: sh("sysctl -n machdep.cpu.brand_string"),
    cores: Number(sh("sysctl -n hw.ncpu")),
    memGB: Number(sh("sysctl -n hw.memsize")) / 2 ** 30,
    node: process.version,
    browser: browserVersion,
    headless: "new",
    cpuThrottle: THROTTLE,
    samples: SAMPLES,
    warmupDiscarded: 1,
    versions: {
      react: pkg("react"),
      "solid-js": pkg("solid-js"),
      "react-dom": pkg("react-dom"),
      vite: pkg("vite"),
      "@vitejs/plugin-react": pkg("@vitejs/plugin-react"),
      "babel-plugin-react-compiler": pkg("babel-plugin-react-compiler"),
      puppeteer: pkg("puppeteer"),
    },
  };
}

const fmtMs = (v) => (v >= 100 ? v.toFixed(0) : v.toFixed(1));
const fmtKB = (b) => (b / 1024).toFixed(1) + " KB";

function reportMarkdown({ man, buildMeta, gate, timed, memory }) {
  const lines = [];
  lines.push(`# keyed-rows benchmark — ${man.timestamp}`);
  lines.push("");
  lines.push(`Machine: ${man.cpu}, ${man.cores} cores, ${man.memGB} GB · macOS ${man.os} · ${man.browser} (headless new) · CPU throttle ${man.cpuThrottle}x`);
  lines.push(`Commit: ${man.commit.slice(0, 10)}${man.dirty ? " (dirty tree)" : ""} · React ${man.versions.react} · samples/cell: ${man.samples} (+1 warmup discarded)`);
  lines.push("");

  lines.push(`## Correctness gate: ${gate.ok ? "PASS — normalized DOM identical across all targets at every step" : "FAIL"}`);
  if (!gate.ok) {
    lines.push("");
    lines.push("Mismatched steps: " + gate.mismatches.map((m) => m.step).join(", "));
    lines.push("**Timing results below are INVALID.**");
  }
  lines.push("");

  lines.push("## Bundle size (app JS, production build)");
  lines.push("");
  lines.push("| target | raw | brotli | build time |");
  lines.push("| --- | ---: | ---: | ---: |");
  for (const t of TARGETS) {
    const m = buildMeta.targets[t];
    lines.push(`| ${t} | ${fmtKB(m.jsBytes)} | ${fmtKB(m.jsBrotliBytes)} | ${m.buildMs} ms |`);
  }
  lines.push("");

  lines.push("## Operations — click→paint from CDP trace (ms)");
  lines.push("");
  lines.push(
    "Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.",
  );
  lines.push("");
  const hasSolid = TARGETS.includes("solid") && timed[Object.keys(timed)[0]]?.solid;
  const medCols = hasSolid
    ? "| op | fgr med (p95) | react med (p95) | react-memo med (p95) | solid med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |"
    : "| op | fgr med (p95) | react med (p95) | react-memo med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |";
  lines.push(medCols);
  lines.push("| --- | " + medCols.split("|").slice(2, -1).map((c, i, arr) => (i === arr.length - 1 ? "---" : "---:")).join(" | ") + " |");
  for (const c of opComparisons(timed, "react", "fgr")) {
    const ms = (t) => timed[c.op][t].map((s) => s.ms);
    const cell = (t) => `${fmtMs(median(ms(t)))} (${fmtMs(quantile(ms(t), 0.95))})`;
    const verdict = !c.significant ? "not significant" : c.ratio < 1 ? "fgr faster" : "fgr slower";
    const solidCell = hasSolid ? ` ${cell("solid")} |` : "";
    lines.push(
      `| ${c.op} | ${cell("fgr")} | ${cell("react")} | ${cell("react-memo")} |${solidCell} ${c.ratio.toFixed(2)} | [${fmtMs(c.diffCI.lo)}, ${fmtMs(c.diffCI.hi)}] | ${c.pAdj.toExponential(1)} | ${verdict} |`,
    );
  }
  lines.push("");

  if (hasSolid) {
    lines.push("### fgr vs solid (same statistical machinery, own Holm family)");
    lines.push("");
    lines.push(
      "Solid is an idiomatic port implementing the same gate-verified DOM contract — the identical-source control does not apply to this arm.",
    );
    lines.push("");
    lines.push("| op | fgr/solid | 95% CI of diff (ms) | p (Holm) | verdict |");
    lines.push("| --- | ---: | ---: | ---: | --- |");
    for (const c of opComparisons(timed, "solid", "fgr")) {
      const verdict = !c.significant ? "not significant" : c.ratio < 1 ? "fgr faster" : "solid faster";
      lines.push(
        `| ${c.op} | ${c.ratio.toFixed(2)} | [${fmtMs(c.diffCI.lo)}, ${fmtMs(c.diffCI.hi)}] | ${c.pAdj.toExponential(1)} | ${verdict} |`,
      );
    }
    lines.push("");
  }

  const wallFallbacks = Object.values(timed).flatMap((byT) => Object.values(byT).flat()).filter((s) => s.method !== "paint").length;
  lines.push(`Timing method: trace Paint end (${wallFallbacks} samples fell back to commit/layout/wall — flagged in raw data).`);
  lines.push("");

  lines.push("## Mechanism: DOM mutations per gate step (childList / attributes / characterData)");
  lines.push("");
  lines.push("| step | " + TARGETS.join(" | ") + " |");
  lines.push("| --- | " + TARGETS.map(() => "---").join(" | ") + " |");
  const steps = Object.keys(gate.mutations[TARGETS[0]] ?? {});
  for (const step of steps) {
    lines.push(
      `| ${step} | ` +
        TARGETS.map((t) => {
          const m = gate.mutations[t][step];
          return `${m.childList} / ${m.attributes} / ${m.characterData}`;
        }).join(" | ") +
        " |",
    );
  }
  lines.push("");

  lines.push("## Memory — JS heap after create-1k + forced GC");
  lines.push("");
  lines.push("| target | median used heap |");
  lines.push("| --- | ---: |");
  for (const t of TARGETS) lines.push(`| ${t} | ${(median(memory[t]) / 2 ** 20).toFixed(2)} MB |`);
  lines.push("");

  lines.push("## Deviations from PLAN.md in this run");
  lines.push("");
  lines.push(`- n=${man.samples} per cell (plan target n≥50, auto-extension not yet implemented).`);
  if (man.cpuThrottle === 1) lines.push("- Native CPU profile only; 4x-throttled pass not included in this run.");
  lines.push("- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.");
  lines.push("- Single-day run; the plan's two-day stability check has not been performed yet.");
  if (TARGETS.includes("solid")) {
    lines.push(
      "- The solid arm is an idiomatic Solid port (createSignal/For/createSelector), not the shared React source; it is held to the same equivalence gate but sits outside the identical-source control.",
    );
  }
  lines.push("");
  return lines.join("\n");
}

const buildMeta = SKIP_BUILD ? JSON.parse(readFileSync(join(root, "bench/dist/build-meta.json"), "utf8")) : await buildAll();
if (buildMeta.keepRc && !AA) throw new Error("bench/dist was built with RFX_KEEP_RC (demo instrumentation) — rebuild without --skip-build");

const { server, port } = await serve();
const browser = await puppeteer.launch({ headless: true });
const baseUrl = `http://127.0.0.1:${port}`;

try {
  const man = manifest(await browser.version());
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");

  if (AA) {
    const arms = [
      { key: "react-A", path: "react" },
      { key: "react-B", path: "react" },
    ];
    console.error(`[bench] A/A control: ${OPS.length} ops x 2 arms (both '${arms[0].path}') x ${SAMPLES} samples`);
    const timed = await runTimed(browser, baseUrl, arms, OPS, SAMPLES, {
      cpuThrottle: THROTTLE,
      log: (m) => console.error(`[bench] ${m}`),
    });
    const comparisons = opComparisons(timed, "react-A", "react-B");
    const significant = comparisons.filter((c) => c.significant);
    const outDir = join(root, "bench/results", `${stamp}-aa`);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "manifest.json"), JSON.stringify({ ...man, mode: "aa" }, null, 2));
    writeFileSync(join(outDir, "samples.json"), JSON.stringify({ buildMeta, timed, comparisons }, null, 2));
    const verdict = significant.length === 0 ? "PASS — no significant differences between identical arms" : `FAIL — harness artifact: ${significant.map((c) => c.op).join(", ")}`;
    writeFileSync(
      join(outDir, "REPORT.md"),
      [
        `# A/A harness control — ${man.timestamp}`,
        "",
        `Same built target ('react') on both arms. Any significant difference is a harness artifact.`,
        "",
        `## ${verdict}`,
        "",
        "| op | A med | B med | ratio | p (Holm) |",
        "| --- | ---: | ---: | ---: | ---: |",
        ...comparisons.map((c) => `| ${c.op} | ${fmtMs(c.baselineMedian)} | ${fmtMs(c.candidateMedian)} | ${c.ratio.toFixed(2)} | ${c.pAdj.toExponential(1)} |`),
        "",
      ].join("\n"),
    );
    console.error(`[bench] A/A: ${verdict}`);
    console.error(`[bench] wrote ${outDir}`);
    console.log(join(outDir, "REPORT.md"));
    if (significant.length > 0) process.exitCode = 1;
  } else {
    console.error("[bench] gate...");
    const gate = await runGate(browser, baseUrl, TARGETS);
    console.error(`[bench] gate: ${gate.ok ? "PASS" : "FAIL"}`);
    if (!gate.ok) console.error(JSON.stringify(gate.mismatches.map((m) => m.step)));

    console.error(`[bench] timed suite: ${OPS.length} ops x ${TARGETS.length} targets x ${SAMPLES} samples`);
    const arms = TARGETS.map((t) => ({ key: t, path: t }));
    const timed = await runTimed(browser, baseUrl, arms, OPS, SAMPLES, {
      cpuThrottle: THROTTLE,
      log: (m) => console.error(`[bench] ${m}`),
    });

    console.error("[bench] memory pass...");
    const memory = await runMemory(browser, baseUrl, TARGETS);

    const outDir = join(root, "bench/results", stamp);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "manifest.json"), JSON.stringify(man, null, 2));
    writeFileSync(join(outDir, "samples.json"), JSON.stringify({ buildMeta, gate, timed, memory }, null, 2));
    writeFileSync(join(outDir, "REPORT.md"), reportMarkdown({ man, buildMeta, gate, timed, memory }));
    console.error(`[bench] wrote ${outDir}`);
    console.log(join(outDir, "REPORT.md"));
  }
} finally {
  await browser.close();
  server.close();
}
