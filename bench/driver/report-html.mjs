// Renders a results dir (manifest.json + samples.json) as a self-contained
// HTML dashboard: stat tiles, SVG charts (grouped bars, log dot plot), and the
// full data tables (the accessible table-view twin of every chart).
// Usage: node bench/driver/report-html.mjs <resultsDir>

import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { median, quantile, opComparisons } from "./stats.mjs";

const dir = resolve(process.argv[2] ?? "");
const man = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
const { buildMeta, gate, timed, memory, allocation = {} } = JSON.parse(
  readFileSync(join(dir, "samples.json"), "utf8"),
);

const OPS = Object.keys(timed);
// Canonical series order — also the palette slot order, so orange (slot 2) and
// yellow (slot 4) are never adjacent lanes. Filtered by what the run actually
// contains, so pre-solid result dirs still regenerate.
const CANONICAL = ["fgr", "react", "react-memo", "solid"];
const TARGETS = CANONICAL.filter((t) => Boolean(timed[OPS[0]]?.[t]));
const LABEL = { fgr: "React on FGR", react: "React 19", "react-memo": "React 19 + Compiler", solid: "SolidJS" };
const hasSolid = TARGETS.includes("solid");
const msOf = (op, t) => timed[op][t].map((s) => s.ms);
const fmt = (v, d = 1) => Number(v).toFixed(d);
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");

/* ---------------- geometry helpers ---------------- */

// Bar with a 4px rounded data-end (right), square at the baseline (left).
function bar(x, y, w, h, cls, attrs = "") {
  const r = Math.min(4, w);
  return `<path class="${cls}" d="M${x},${y} h${Math.max(0, w - r)} a${r},${r} 0 0 1 ${r},${r} v${h - 2 * r} a${r},${r} 0 0 1 -${r},${r} h${-Math.max(0, w - r)} z" ${attrs}/>`;
}

function niceTicks(max, count = 5) {
  const step = 10 ** Math.floor(Math.log10(max / count));
  const err = max / count / step;
  const mult = err >= 7.5 ? 10 : err >= 3.5 ? 5 : err >= 1.5 ? 2 : 1;
  const s = mult * step;
  const ticks = [];
  for (let v = 0; v <= max + 1e-9; v += s) ticks.push(v);
  return ticks;
}

const legend = () =>
  `<div class="legend">${TARGETS.map((t, i) => `<span class="key"><span class="swatch s${i + 1}"></span>${LABEL[t]}</span>`).join("")}</div>`;

/* ---------------- chart: grouped horizontal bars, ms per op ---------------- */

function opsChart() {
  const W = 900, LEFT = 130, RIGHT = 60, BAR = 14, GAP = 2, GROUP_PAD = 18, TOP = 8;
  const groupH = TARGETS.length * (BAR + GAP) - GAP;
  const H = TOP + OPS.length * (groupH + GROUP_PAD) + 34;
  const maxMs = Math.max(...OPS.flatMap((op) => TARGETS.map((t) => quantile(msOf(op, t), 0.95))));
  const ticks = niceTicks(maxMs);
  const x = (v) => LEFT + (v / ticks[ticks.length - 1]) * (W - LEFT - RIGHT);

  let svg = "";
  for (const tick of ticks) {
    svg += `<line class="grid" x1="${x(tick)}" y1="${TOP}" x2="${x(tick)}" y2="${H - 30}"/>`;
    svg += `<text class="tick" x="${x(tick)}" y="${H - 14}" text-anchor="middle">${tick}</text>`;
  }
  svg += `<text class="tick" x="${W - RIGHT}" y="${H - 2}">ms</text>`;

  OPS.forEach((op, gi) => {
    const gy = TOP + gi * (groupH + GROUP_PAD);
    svg += `<text class="cat" x="${LEFT - 10}" y="${gy + groupH / 2 + 4}" text-anchor="end">${op}</text>`;
    TARGETS.forEach((t, ti) => {
      const samples = msOf(op, t);
      const med = median(samples);
      const p95 = quantile(samples, 0.95);
      const y = gy + ti * (BAR + GAP);
      svg += bar(LEFT, y, x(med) - LEFT, BAR, `fill s${ti + 1}`);
      // p95 whisker: hairline from median end to p95
      svg += `<line class="whisker" x1="${x(med)}" y1="${y + BAR / 2}" x2="${x(p95)}" y2="${y + BAR / 2}"/>`;
      svg += `<rect class="hit" x="0" y="${y - 1}" width="${W}" height="${BAR + 2}" tabindex="0" data-tip="${esc(
        `${LABEL[t]} — ${op}: median ${fmt(med)} ms · p95 ${fmt(p95)} ms · n=${samples.length}`,
      )}"/>`;
    });
  });
  svg += `<line class="axis" x1="${LEFT}" y1="${TOP}" x2="${LEFT}" y2="${H - 30}"/>`;
  return `${legend()}<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Median click-to-paint per operation">${svg}</svg>`;
}

/* ---------------- chart: mutations dot plot (log x) ---------------- */

function mutationsChart() {
  const steps = Object.keys(gate.mutations[TARGETS[0]] ?? {});
  const total = (t, s) => {
    const m = gate.mutations[t][s];
    return m.childList + m.attributes + m.characterData;
  };
  // One lane per series: LANE ≥ dot diameter + 2px so identical values sit in a
  // readable stack rather than hiding behind each other.
  const R = 5, LANE = 12;
  const W = 900, LEFT = 130, RIGHT = 40, ROW = TARGETS.length * LANE + 10, TOP = 8;
  const H = TOP + steps.length * ROW + 40;
  const maxV = Math.max(...steps.flatMap((s) => TARGETS.map((t) => total(t, s))), 10);
  const maxExp = Math.ceil(Math.log10(maxV));
  const x = (v) => LEFT + (Math.log10(Math.max(v, 1)) / maxExp) * (W - LEFT - RIGHT);

  let svg = "";
  for (let e = 0; e <= maxExp; e++) {
    const v = 10 ** e;
    svg += `<line class="grid" x1="${x(v)}" y1="${TOP}" x2="${x(v)}" y2="${H - 34}"/>`;
    svg += `<text class="tick" x="${x(v)}" y="${H - 18}" text-anchor="middle">${v.toLocaleString("en-US")}</text>`;
  }
  steps.forEach((s, si) => {
    const cy = TOP + si * ROW + ROW / 2;
    svg += `<text class="cat" x="${LEFT - 10}" y="${cy + 4}" text-anchor="end">${s}</text>`;
    svg += `<line class="grid" x1="${LEFT}" y1="${cy}" x2="${W - RIGHT}" y2="${cy}"/>`;
    TARGETS.forEach((t, ti) => {
      const v = total(t, s);
      const cyJ = cy + (ti - (TARGETS.length - 1) / 2) * LANE; // per-series lane, centered on the row
      svg += `<circle class="dot s${ti + 1}" cx="${x(v)}" cy="${cyJ}" r="${R}"/>`;
      svg += `<circle class="hit" cx="${x(v)}" cy="${cyJ}" r="${LANE}" tabindex="0" data-tip="${esc(
        `${LABEL[t]} — ${s}: ${v.toLocaleString("en-US")} DOM writes`,
      )}"/>`;
    });
  });
  return `${legend()}<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Total DOM writes per gate step, log scale">${svg}</svg>`;
}

/* ---------------- chart: simple per-target bars (bundle, memory) ---------------- */

function targetBars(values, unit, aria, digits = 1) {
  const W = 900, LEFT = 170, RIGHT = 90, BAR = 16, GAP = 12, TOP = 6;
  const H = TOP + TARGETS.length * (BAR + GAP) + 8;
  const max = Math.max(...Object.values(values));
  const x = (v) => LEFT + (v / max) * (W - LEFT - RIGHT);
  let svg = "";
  TARGETS.forEach((t, ti) => {
    const y = TOP + ti * (BAR + GAP);
    const v = values[t];
    svg += `<text class="cat" x="${LEFT - 10}" y="${y + BAR - 3}" text-anchor="end">${LABEL[t]}</text>`;
    svg += bar(LEFT, y, x(v) - LEFT, BAR, `fill s${ti + 1}`);
    svg += `<text class="val" x="${x(v) + 8}" y="${y + BAR - 3}">${fmt(v, digits)} ${unit}</text>`;
    svg += `<rect class="hit" x="0" y="${y}" width="${W}" height="${BAR + 2}" tabindex="0" data-tip="${esc(`${LABEL[t]}: ${fmt(v, digits)} ${unit}`)}"/>`;
  });
  svg += `<line class="axis" x1="${LEFT}" y1="${TOP}" x2="${LEFT}" y2="${H - 6}"/>`;
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${aria}">${svg}</svg>`;
}

/* ---------------- tables ---------------- */

const chip = (verdict) =>
  `<span class="chip ${verdict === "not significant" ? "neutral" : verdict.startsWith("fgr faster") ? "good" : "bad"}">${verdict}</span>`;

function opsTable() {
  const rows = opComparisons(timed, "react", "fgr").map((c) => {
    const verdict = !c.significant ? "not significant" : c.ratio < 1 ? "fgr faster" : "fgr slower";
    const cell = (t) => `<td>${fmt(median(msOf(c.op, t)))} <span class="mut">(${fmt(quantile(msOf(c.op, t), 0.95))})</span></td>`;
    return `<tr><td>${c.op}</td>${TARGETS.map(cell).join("")}<td>${fmt(c.ratio, 2)}</td><td>[${fmt(c.diffCI.lo)}, ${fmt(c.diffCI.hi)}]</td><td>${c.pAdj.toExponential(1)}</td><td>${chip(verdict)}</td></tr>`;
  }).join("");
  const heads = TARGETS.map((t) => `<th>${LABEL[t]} med (p95) ms</th>`).join("");
  return `<table><thead><tr><th>op</th>${heads}<th>FGR/React</th><th>95% CI diff (ms)</th><th>p (Holm)</th><th>verdict</th></tr></thead><tbody>${rows}</tbody></table>`;
}

// Solid gets its own Holm family: it is a separate hypothesis, not another op in
// the React family, and folding it in would silently change every React p-value.
function solidTable() {
  const rows = opComparisons(timed, "solid", "fgr").map((c) => {
    const verdict = !c.significant ? "not significant" : c.ratio < 1 ? "fgr faster" : "solid faster";
    return `<tr><td>${c.op}</td><td>${fmt(c.ratio, 2)}</td><td>[${fmt(c.diffCI.lo)}, ${fmt(c.diffCI.hi)}]</td><td>${c.pAdj.toExponential(1)}</td><td>${chip(verdict)}</td></tr>`;
  }).join("");
  return `<table><thead><tr><th>op</th><th>FGR/Solid</th><th>95% CI diff (ms)</th><th>p (Holm)</th><th>verdict</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function mutationsTable() {
  const steps = Object.keys(gate.mutations[TARGETS[0]] ?? {});
  const rows = steps
    .map(
      (s) =>
        `<tr><td>${s}</td>${TARGETS.map((t) => {
          const m = gate.mutations[t][s];
          return `<td>${m.childList} / ${m.attributes} / ${m.characterData}</td>`;
        }).join("")}</tr>`,
    )
    .join("");
  return `<table><thead><tr><th>step</th>${TARGETS.map((t) => `<th>${LABEL[t]}</th>`).join("")}</tr></thead><tbody>${rows}</tbody><caption>childList / attributes / characterData mutation records per step</caption></table>`;
}

function allocationTable() {
  const rows = Object.entries(allocation).flatMap(([op, byTarget]) =>
    TARGETS.map((target) => {
      const samples = byTarget[target];
      return `<tr><td>${op}</td><td>${LABEL[target]}</td><td>${fmt(median(samples.map((sample) => sample.sampledBytes)) / 1024)} KB</td><td>${fmt(median(samples.map((sample) => sample.gc.minorMs)), 2)} ms</td><td>${fmt(median(samples.map((sample) => sample.gc.majorMs)), 2)} ms</td></tr>`;
    }),
  );
  if (!rows.length) return "";
  return `<table><thead><tr><th>op</th><th>target</th><th>sampled allocation</th><th>minor GC</th><th>major GC</th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
}

/* ---------------- page ---------------- */

const brotli = Object.fromEntries(TARGETS.map((t) => [t, buildMeta.targets[t].jsBrotliBytes / 1024]));
const heap = Object.fromEntries(
  TARGETS.map((t) => [
    t,
    median((memory[t].states?.create1k ?? memory[t]).map((sample) => (typeof sample === "number" ? sample : sample.usedSize))) /
      2 ** 20,
  ]),
);
const sizeRatio = brotli.react / brotli.fgr;
const gateOk = gate.ok;

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>keyed-rows benchmark — ${man.timestamp}</title>
<style>
.viz-root{color-scheme:light;
  --surface-1:#fcfcfb;--page:#f9f9f7;--text-primary:#0b0b0b;--text-secondary:#52514e;--muted:#898781;
  --grid:#e1e0d9;--baseline:#c3c2b7;--border:rgba(11,11,11,.10);--good-text:#006300;
  --series-1:#2a78d6;--series-2:#eb6834;--series-3:#1baf7a;--series-4:#eda100;--status-good:#0ca30c;--status-critical:#d03b3b}
@media (prefers-color-scheme:dark){:root:where(:not([data-theme="light"])) .viz-root{color-scheme:dark;
  --surface-1:#1a1a19;--page:#0d0d0d;--text-primary:#fff;--text-secondary:#c3c2b7;--muted:#898781;
  --grid:#2c2c2a;--baseline:#383835;--border:rgba(255,255,255,.10);--good-text:#0ca30c;
  --series-1:#3987e5;--series-2:#d95926;--series-3:#199e70;--series-4:#c98500}}
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
.viz-root{background:var(--page);color:var(--text-primary);min-height:100vh;padding:32px 24px 64px}
.wrap{max-width:960px;margin:0 auto}
h1{font-size:22px;font-weight:650;margin:0 0 4px}
h2{font-size:15px;font-weight:600;margin:0 0 2px}
.sub{color:var(--text-secondary);font-size:13px;margin:0 0 24px}
.card{background:var(--surface-1);border:1px solid var(--border);border-radius:10px;padding:20px 20px 14px;margin:0 0 20px}
.card p.note{color:var(--text-secondary);font-size:12.5px;margin:2px 0 14px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin:0 0 20px}
.tile{background:var(--surface-1);border:1px solid var(--border);border-radius:10px;padding:14px 16px}
.tile .label{font-size:12px;color:var(--text-secondary);margin-bottom:6px}
.tile .value{font-size:26px;font-weight:600}
.tile .delta{font-size:12px;margin-top:4px;color:var(--text-secondary)}
.tile .delta.good{color:var(--good-text)}
.gate-pass{color:var(--status-good)} .gate-fail{color:var(--status-critical)}
.legend{display:flex;gap:16px;font-size:12.5px;color:var(--text-secondary);margin:0 0 10px;flex-wrap:wrap}
.key{display:inline-flex;align-items:center;gap:6px}
.swatch{width:10px;height:10px;border-radius:3px;display:inline-block}
.s1{fill:var(--series-1);background:var(--series-1)}.s2{fill:var(--series-2);background:var(--series-2)}.s3{fill:var(--series-3);background:var(--series-3)}.s4{fill:var(--series-4);background:var(--series-4)}
svg{width:100%;height:auto;display:block}
.grid{stroke:var(--grid);stroke-width:1}
.axis{stroke:var(--baseline);stroke-width:1}
.whisker{stroke:var(--muted);stroke-width:1}
.tick{fill:var(--muted);font-size:11px;font-variant-numeric:tabular-nums}
.cat{fill:var(--text-secondary);font-size:12px}
.val{fill:var(--text-secondary);font-size:11.5px;font-variant-numeric:tabular-nums}
.dot{stroke:var(--surface-1);stroke-width:2}
.hit{fill:transparent;outline:none;cursor:default}
.hit:focus-visible{stroke:var(--series-1);stroke-width:1.5}
table{border-collapse:collapse;width:100%;font-size:12.5px;margin:8px 0 6px}
caption{caption-side:bottom;color:var(--muted);font-size:11.5px;text-align:left;padding-top:6px}
th{color:var(--text-secondary);font-weight:600;text-align:left}
th,td{padding:6px 10px;border-bottom:1px solid var(--grid)}
td{font-variant-numeric:tabular-nums;white-space:nowrap}
.mut{color:var(--muted)}
.chip{font-size:11px;padding:2px 8px;border-radius:99px;border:1px solid var(--border)}
.chip.good{color:var(--good-text)} .chip.bad{color:var(--status-critical)} .chip.neutral{color:var(--text-secondary)}
#tip{position:fixed;pointer-events:none;background:var(--text-primary);color:var(--page);font-size:12px;
  padding:6px 10px;border-radius:6px;opacity:0;transition:opacity .1s;max-width:320px;z-index:9}
.dev{color:var(--text-secondary);font-size:12.5px}
.dev li{margin:3px 0}
footer{color:var(--muted);font-size:11.5px;margin-top:24px}
</style></head>
<body><div class="viz-root"><div class="wrap">
<h1>keyed-rows: React execution models, one source${hasSolid ? " — plus a SolidJS reference arm" : ""}</h1>
<p class="sub">${esc(man.cpu)} · ${man.cores} cores · macOS ${man.os} · ${esc(man.browser)} (headless) · CPU throttle ${man.cpuThrottle}× ·
commit ${man.commit.slice(0, 10)}${man.dirty ? " (dirty)" : ""} · React ${man.versions.react}${hasSolid ? ` · Solid ${man.versions["solid-js"]}` : ""} · ${man.samples} samples/cell (+1 warmup discarded) · ${esc(man.timestamp)}</p>

<div class="tiles">
  <div class="tile"><div class="label">Correctness gate</div>
    <div class="value ${gateOk ? "gate-pass" : "gate-fail"}">${gateOk ? "✓ Pass" : "✗ Fail"}</div>
    <div class="delta">normalized DOM ${gateOk ? "identical across all targets, every step" : "MISMATCH — timings invalid"}</div></div>
  <div class="tile"><div class="label">App JS, brotli — React on FGR</div>
    <div class="value">${fmt(brotli.fgr)} KB</div>
    <div class="delta good">${fmt(sizeRatio, 1)}× smaller than React 19 (${fmt(brotli.react)} KB)</div></div>
  <div class="tile"><div class="label">Heap after 1k rows (forced GC)</div>
    <div class="value">${fmt(heap.fgr, 1)} MB</div>
    <div class="delta">vs ${fmt(heap.react, 1)} MB React 19${hasSolid ? ` · ${fmt(heap.solid, 1)} MB SolidJS` : ""}</div></div>
</div>

<div class="card"><h2>Click → paint per operation</h2>
<p class="note">Median of ${man.samples} CDP-trace samples; whisker to p95. Interleaved A/B/C sampling, fresh page per sample. Lower is better.</p>
${opsChart()}
${opsTable()}
<p class="note">A verdict is claimed only when the Holm-adjusted permutation p (family = all ops) is &lt;0.01 and the bootstrap 95% CI of the median difference excludes zero. The ratio, CI, p and verdict columns compare FGR against React 19 only.</p>
</div>

${hasSolid ? `<div class="card"><h2>FGR vs SolidJS — same machinery, its own Holm family</h2>
<p class="note">Solid is an idiomatic port (createSignal / For / createSelector) implementing the same gate-verified DOM contract — it is held to the same equivalence gate but sits <em>outside</em> the identical-source control that makes the React arms a clean comparison. Read it as a reference point against a mature fine-grained runtime, not as the controlled experiment.</p>
${solidTable()}
</div>` : ""}

<div class="card"><h2>Mechanism: DOM writes per user action</h2>
<p class="note">MutationObserver totals from the (untimed) correctness-gate session — why the timings look the way they do. Log scale.</p>
${mutationsChart()}
${mutationsTable()}
</div>

<div class="card"><h2>App JS shipped (brotli)</h2>
<p class="note">Production build. The React arms share identical app source, so the difference is purely the runtime each ships${hasSolid ? "; the Solid arm is a separate idiomatic port and is shown for reference" : ""}.</p>
${targetBars(brotli, "KB", "App JS size per target")}
</div>

<div class="card"><h2>JS heap after create-1k + forced GC</h2>
<p class="note">Median fresh-page retained heap. Raw samples also include empty/create-10k/clear/unmount states, all CDP heap fields, DOM counters, browser RSS, and 20-cycle turnover.</p>
${targetBars(heap, "MB", "Heap per target")}
</div>

${Object.keys(allocation).length ? `<div class="card"><h2>Sampled allocation and GC</h2>
<p class="note">Median of three fresh-page allocation-sampling passes per operation. GC durations come from the matching V8 trace window.</p>
${allocationTable()}
</div>` : ""}

<div class="card"><h2>Deviations from PLAN.md in this run</h2>
<ul class="dev">
<li>n=${man.samples} per cell (plan target n≥50; auto-extension not yet implemented).</li>
${man.cpuThrottle === 1 ? "<li>This page is the native-CPU pass; see the 4×-throttled run's page for the low-end profile.</li>" : "<li>This page is the 4×-CPU-throttled pass simulating low-end hardware.</li>"}
<li>Startup metrics and 10k-row variants deferred; headless (new) Chrome, not headed.</li>
<li>Single-day run; the plan's two-day stability check has not been performed.</li>
${hasSolid ? "<li>The Solid arm is an idiomatic Solid port, not the shared React source; it passes the same equivalence gate but sits outside the identical-source control.</li>" : ""}
${(man.notes ?? []).map((note) => `<li>${esc(note)}</li>`).join("\n")}
</ul></div>

<footer>Raw samples: samples.json · environment: manifest.json · methodology: bench/PLAN.md · regenerate: node bench/driver/report-html.mjs &lt;resultsDir&gt;</footer>
</div><div id="tip" role="status"></div>
<script>
const tip = document.getElementById("tip");
const show = (e, el) => { tip.textContent = el.dataset.tip; tip.style.opacity = 1;
  tip.style.left = Math.min(innerWidth - 340, e.clientX + 14) + "px"; tip.style.top = (e.clientY + 14) + "px"; };
document.querySelectorAll(".hit").forEach((el) => {
  el.addEventListener("mousemove", (e) => show(e, el));
  el.addEventListener("mouseleave", () => (tip.style.opacity = 0));
  el.addEventListener("focus", () => { const r = el.getBoundingClientRect(); show({ clientX: r.left + r.width / 2, clientY: r.top }, el); });
  el.addEventListener("blur", () => (tip.style.opacity = 0));
});
</script></body></html>`;

writeFileSync(join(dir, "report.html"), html);
console.log(join(dir, "report.html"));
