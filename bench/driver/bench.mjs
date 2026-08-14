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

import { runPre, runAction } from "./ops.mjs";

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

/** Heap after create-1k + forced GC, `reps` fresh pages per target path. */
export async function runMemory(browser, baseUrl, targets, reps = 5) {
  const results = {};
  for (const target of targets) {
    results[target] = [];
    for (let i = 0; i < reps; i++) {
      const { context, page } = await samplePage(browser, `${baseUrl}/${target}/`, 1);
      try {
        await page.click("#run");
        await page.waitForFunction("document.querySelectorAll('tbody tr').length === 1000", { polling: 100, timeout: 20000 });
        const session = await page.createCDPSession();
        await session.send("HeapProfiler.enable");
        await session.send("HeapProfiler.collectGarbage");
        await session.send("HeapProfiler.collectGarbage");
        const { usedSize } = await session.send("Runtime.getHeapUsage");
        results[target].push(usedSize);
      } finally {
        await context.close();
      }
    }
  }
  return results;
}
