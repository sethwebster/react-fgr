// Timed suite. Per sample: fresh incognito context, untimed preconditions,
// CDP trace around the operation, click→paint extracted from trace events.
//
// Audit hardening:
// - arms are {key, path} so the same built target can occupy both sides of a
//   comparison (A/A harness falsification).
// - arm order rotates every sampling round, so no arm systematically occupies
//   the same slot relative to browser-process state.
// - ready-polling runs at 100ms (not per-frame): duration comes from the trace,
//   so slow detection is free, while per-frame in-page evaluation would steal
//   main-thread time inside the measured window.
// - a performance.mark after readiness bounds the paint-search window in the
//   trace, so a stray late paint cannot inflate a sample.

import { OPS, runPre, runAction } from "./ops.mjs";
import { execFileSync } from "node:child_process";

const TRACE_CATEGORIES = ["-*", "devtools.timeline", "disabled-by-default-devtools.timeline", "blink.user_timing"];
const READY_MARK = "bench-ready";
const PAINT_SLACK_US = 250_000; // paints later than mark+slack are not this op's work

const SETTLE = (page) =>
  page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60)))));

function parseTrace(buffer) {
  const json = JSON.parse(new TextDecoder().decode(buffer));
  const events = Array.isArray(json) ? json : json.traceEvents;

  const click = events.find((e) => e.name === "EventDispatch" && e.args?.data?.type === "click");
  if (!click) return null;
  const mark = events.find((e) => e.name === READY_MARK && e.ts > click.ts);
  const limit = mark ? mark.ts + PAINT_SLACK_US : Infinity;

  const endOf = (names) => {
    let end = 0;
    for (const e of events) {
      if (names.includes(e.name) && e.ts >= click.ts && e.ts <= limit) end = Math.max(end, e.ts + (e.dur ?? 0));
    }
    return end || null;
  };

  for (const [method, names] of [
    ["paint", ["Paint"]],
    ["commit", ["Commit", "CompositeLayers"]],
    ["layout", ["Layout", "UpdateLayoutTree"]],
  ]) {
    const end = endOf(names);
    if (end) return { ms: (end - click.ts) / 1000, method, bounded: !!mark };
  }
  return null;
}

async function samplePage(browser, url, cpuThrottle) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  if (cpuThrottle > 1) {
    const session = await page.createCDPSession();
    await session.send("Emulation.setCPUThrottlingRate", { rate: cpuThrottle });
  }
  await page.goto(url, { waitUntil: "networkidle0" });
  return { context, page };
}

const rotate = (arr, by) => arr.slice(by % arr.length).concat(arr.slice(0, by % arr.length));

/**
 * arms: [{ key, path }] — key is the result bucket, path the built target dir.
 * Rotated interleaving: round i visits arms in order rotate(arms, i). The
 * first sample per (op, arm) cell is warmup and discarded.
 */
export async function runTimed(browser, baseUrl, arms, ops, samples, { cpuThrottle = 1, log = () => {} } = {}) {
  const results = {};
  for (const op of ops) {
    results[op.name] = Object.fromEntries(arms.map((a) => [a.key, []]));
    for (let i = 0; i < samples + 1; i++) {
      for (const arm of rotate(arms, i)) {
        const { context, page } = await samplePage(browser, `${baseUrl}/${arm.path}/`, cpuThrottle);
        try {
          await runPre(page, op);
          await SETTLE(page);
          await page.tracing.start({ categories: TRACE_CATEGORIES });
          const wallStart = performance.now();
          await runAction(page, op);
          const wallMs = performance.now() - wallStart;
          await page.evaluate(`performance.mark(${JSON.stringify(READY_MARK)})`);
          await SETTLE(page);
          const buffer = await page.tracing.stop();
          const parsed = parseTrace(buffer) ?? { ms: wallMs, method: "wall" };
          if (i > 0) results[op.name][arm.key].push(parsed);
        } finally {
          await context.close();
        }
      }
      log(`${op.name}: sample ${i}/${samples} done`);
    }
  }
  return results;
}

function browserRss(browser) {
  const pid = browser.process()?.pid;
  if (!pid) return null;
  try {
    const kib = Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim());
    return Number.isFinite(kib) ? kib * 1024 : null;
  } catch {
    return null;
  }
}

async function collectMemory(page, session, browser) {
  await session.send("HeapProfiler.collectGarbage");
  await session.send("HeapProfiler.collectGarbage");
  const heap = await session.send("Runtime.getHeapUsage");
  const dom = await session.send("Memory.getDOMCounters");
  const graph = await page.evaluate(() => {
    const stats = globalThis.__benchGraphStats;
    return stats ? { ...stats } : null;
  });
  return { ...heap, ...dom, browserRssBytes: browserRss(browser), graph };
}

async function waitRows(page, count) {
  await page.waitForFunction(
    (expected) => document.querySelectorAll("tbody tr").length === expected,
    { polling: 100, timeout: 60000 },
    count,
  );
}

/**
 * Retention profile: fresh empty/create/clear/unmount states plus repeated
 * turnover on one warm page. Every sample records all CDP heap fields, DOM
 * counters, browser-process RSS, and the native graph census when available.
 */
export async function runMemory(browser, baseUrl, targets, reps = 3, cycles = 20) {
  const results = {};
  for (const target of targets) {
    const states = Object.fromEntries(["empty", "create1k", "create10k", "clear", "unmount"].map((name) => [name, []]));
    for (const state of Object.keys(states)) {
      for (let i = 0; i < reps; i++) {
        const { context, page } = await samplePage(browser, `${baseUrl}/${target}/`, 1);
        try {
          if (state !== "empty") {
            await page.click(state === "create10k" ? "#runlots" : "#run");
            await waitRows(page, state === "create10k" ? 10000 : 1000);
          }
          if (state === "clear") {
            await page.click("#clear");
            await waitRows(page, 0);
          } else if (state === "unmount") {
            await page.evaluate(() => globalThis.__benchUnmount());
            await page.waitForFunction("document.getElementById('main').childNodes.length === 0", { polling: 100, timeout: 20000 });
          }
          const session = await page.createCDPSession();
          await session.send("HeapProfiler.enable");
          states[state].push(await collectMemory(page, session, browser));
        } finally {
          await context.close();
        }
      }
    }

    const { context, page } = await samplePage(browser, `${baseUrl}/${target}/`, 1);
    const turnover = [];
    try {
      const session = await page.createCDPSession();
      await session.send("HeapProfiler.enable");
      // One discarded warmup establishes templates, delegated handlers, and JIT caches.
      await page.click("#run");
      await waitRows(page, 1000);
      await page.click("#clear");
      await waitRows(page, 0);
      for (let cycle = 1; cycle <= cycles; cycle++) {
        await page.click("#run");
        await waitRows(page, 1000);
        const created = await collectMemory(page, session, browser);
        await page.click("#clear");
        await waitRows(page, 0);
        const cleared = await collectMemory(page, session, browser);
        turnover.push({ cycle, created, cleared });
      }
    } finally {
      await context.close();
    }
    results[target] = { states, turnover };
  }
  return results;
}

const ALLOCATION_OPS = [
  OPS.find((op) => op.name === "create-1k"),
  {
    name: "create-10k",
    pre: [],
    click: "#runlots",
    capture: "null",
    ready: "document.querySelectorAll('tbody tr').length === 10000",
  },
  OPS.find((op) => op.name === "replace-1k"),
  OPS.find((op) => op.name === "partial-update-10k"),
  OPS.find((op) => op.name === "clear-1k"),
].filter(Boolean);

function sampledBytes(node) {
  let total = node.selfSize || 0;
  for (const child of node.children || []) total += sampledBytes(child);
  return total;
}

function gcFromTrace(buffer) {
  const parsed = JSON.parse(new TextDecoder().decode(buffer));
  const events = Array.isArray(parsed) ? parsed : parsed.traceEvents;
  let minorUs = 0;
  let majorUs = 0;
  let minorEvents = 0;
  let majorEvents = 0;
  for (const event of events) {
    if (event.name === "MinorGC") {
      minorUs += event.dur || 0;
      minorEvents++;
    } else if (event.name === "MajorGC") {
      majorUs += event.dur || 0;
      majorEvents++;
    }
  }
  return { minorMs: minorUs / 1000, majorMs: majorUs / 1000, minorEvents, majorEvents };
}

/** Sampled allocation volume and trace-observed GC time on fresh pages. */
export async function runAllocation(browser, baseUrl, targets, reps = 3, log = () => {}) {
  const results = Object.fromEntries(
    ALLOCATION_OPS.map((op) => [op.name, Object.fromEntries(targets.map((target) => [target, []]))]),
  );
  for (const op of ALLOCATION_OPS) {
    for (let rep = 0; rep < reps; rep++) {
      for (const target of rotate(targets, rep)) {
        const { context, page } = await samplePage(browser, `${baseUrl}/${target}/`, 1);
        try {
          await runPre(page, op);
          await SETTLE(page);
          const session = await page.createCDPSession();
          await session.send("HeapProfiler.enable");
          await session.send("HeapProfiler.startSampling", { samplingInterval: 16384 });
          await page.tracing.start({
            categories: ["-*", "devtools.timeline", "v8", "disabled-by-default-v8.gc"],
          });
          await runAction(page, op);
          await SETTLE(page);
          const trace = await page.tracing.stop();
          const profile = await session.send("HeapProfiler.stopSampling");
          results[op.name][target].push({
            sampledBytes: sampledBytes(profile.profile.head),
            gc: gcFromTrace(trace),
          });
        } finally {
          await context.close();
        }
      }
      log(`${op.name}: allocation sample ${rep + 1}/${reps} done`);
    }
  }
  return results;
}
