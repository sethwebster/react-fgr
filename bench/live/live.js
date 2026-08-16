const CHANNEL = "react-fgr-stress-v1";
const SVG_NS = "http://www.w3.org/2000/svg";

const FRAMEWORKS = [
  { id: "fgr", name: "React on FGR", short: "FGR", contract: "shared React source", color: "#b8ff3f" },
  { id: "react", name: "React 19", short: "React", contract: "shared React source", color: "#ff805f" },
  { id: "react-memo", name: "React 19 + Compiler", short: "Compiler", contract: "shared React source", color: "#65a8ff" },
  { id: "solid", name: "SolidJS", short: "Solid", contract: "equivalent idiomatic port", color: "#d694ff" },
];

const MARKET_ACTIONS = ["update", "select", "swap", "append", "update", "shock", "remove", "clear"];
const CREATE_ACTIONS = { 1000: "create-1k", 10000: "create-10k", 50000: "create-50k" };

const ui = {
  frame: document.querySelector("#workload-frame"),
  stageFrame: document.querySelector("#stage-frame"),
  stageTitle: document.querySelector("#stage-title"),
  loadingFramework: document.querySelector("#loading-framework"),
  sourceContract: document.querySelector("#source-contract"),
  openWorkload: document.querySelector("#open-workload"),
  statusText: document.querySelector("#status-text"),
  statusDot: document.querySelector("#status-dot"),
  sessionClock: document.querySelector("#session-clock"),
  cycleCount: document.querySelector("#cycle-count"),
  runButton: document.querySelector("#run-stress"),
  runLabel: document.querySelector(".run-label"),
  workloadPattern: document.querySelector("#workload-pattern"),
  rowLoad: document.querySelector("#row-load"),
  trialScope: document.querySelector("#trial-scope"),
  contention: document.querySelector("#contention"),
  pace: document.querySelector("#pace"),
  controlNote: document.querySelector(".control-note"),
  reset: document.querySelector("#reset-session"),
  decisionCard: document.querySelector("#decision-card"),
  decisionBadge: document.querySelector("#decision-badge"),
  decisionMark: document.querySelector("#decision-mark"),
  decisionTitle: document.querySelector("#decision-title"),
  decisionCopy: document.querySelector("#decision-copy"),
  decisionHealth: document.querySelector("#decision-health"),
  decisionOperation: document.querySelector("#decision-operation"),
  decisionRanking: document.querySelector("#decision-ranking"),
  decisionNote: document.querySelector("#decision-note"),
  compareAll: document.querySelector("#compare-all"),
  fps: document.querySelector("#fps"),
  frameP95: document.querySelector("#frame-p95"),
  peakStall: document.querySelector("#peak-stall"),
  heap: document.querySelector("#heap"),
  heapUnit: document.querySelector("#heap-unit"),
  rowCount: document.querySelector("#row-count"),
  longFrameCount: document.querySelector("#long-frame-count"),
  tracePath: document.querySelector("#trace-path"),
  traceArea: document.querySelector("#trace-area"),
  traceCeiling: document.querySelector("#trace-ceiling"),
  traceSummary: document.querySelector("#trace-summary"),
  budgetLine: document.querySelector("#budget-line"),
  latestHeading: document.querySelector("#latest-heading"),
  latestLatency: document.querySelector("#latest-latency"),
  latestWrites: document.querySelector("#latest-writes"),
  latestCalls: document.querySelector("#latest-calls"),
  latestScript: document.querySelector("#latest-script"),
  latestLayout: document.querySelector("#latest-layout"),
  latestBlocking: document.querySelector("#latest-blocking"),
  comparisonHeading: document.querySelector("#comparison-heading"),
  comparisonList: document.querySelector("#comparison-list"),
  ecdfOperation: document.querySelector("#ecdf-operation"),
  ecdfGrid: document.querySelector("#ecdf-grid"),
  ecdfLines: document.querySelector("#ecdf-lines"),
  ecdfLegend: document.querySelector("#ecdf-legend"),
  ecdfSummary: document.querySelector("#ecdf-summary"),
  activityRows: document.querySelector("#activity-rows"),
};

const query = new URLSearchParams(location.search);
const requestedFramework = query.get("framework");
let activeFramework = FRAMEWORKS.some((item) => item.id === requestedFramework) ? requestedFramework : "fgr";
let ready = false;
let running = false;
let runToken = 0;
let frameGeneration = 0;
let requestCounter = 0;
let blocks = 0;
let sessionStarted = performance.now();
let traceSamples = [];
let activityHistory = [];
let selectedSampleKey = null;
let selectedSampleLabel = null;
let buildMeta = null;
let readyWaiters = [];
let latestTelemetry = null;
let sampleSequence = 0;
const pendingActions = new Map();
const actionWindows = new Map();
const sampleLabels = new Map();
const sampleRecency = new Map();
const sessions = Object.fromEntries(
  FRAMEWORKS.map(({ id }) => [id, { actions: 0, bySample: new Map() }]),
);

let controllerLoafSupported = Boolean(
  window.PerformanceObserver && PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame"),
);
const controllerLoafEntries = [];
const controllerLoafTotals = {
  count: 0,
  duration: 0,
  blockingDuration: 0,
  scriptDuration: 0,
  styleLayoutDuration: 0,
  worstDuration: 0,
};

const wholeNumber = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const oneDecimal = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function framework(id = activeFramework) {
  return FRAMEWORKS.find((item) => item.id === id) ?? FRAMEWORKS[0];
}

function quantile(values, q) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = (sorted.length - 1) * q;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
}

function formatLatency(value) {
  return value == null ? "—" : value >= 100 ? wholeNumber.format(value) : oneDecimal.format(value);
}

function summarizeLoaf(entries) {
  const summary = {
    count: 0,
    duration: 0,
    blockingDuration: 0,
    scriptDuration: 0,
    styleLayoutDuration: 0,
    worstDuration: 0,
  };
  for (const entry of entries) {
    const duration = Number(entry.duration) || 0;
    const blocking = Number(entry.blockingDuration) || Math.max(0, duration - 50);
    const scripts = Array.from(entry.scripts ?? []);
    const end = entry.startTime + duration;
    const styleStart = Number(entry.styleAndLayoutStart) || 0;
    summary.count++;
    summary.duration += duration;
    summary.blockingDuration += blocking;
    summary.scriptDuration += scripts.reduce((sum, script) => sum + (Number(script.duration) || 0), 0);
    summary.styleLayoutDuration += styleStart > 0 ? Math.max(0, end - styleStart) : 0;
    summary.worstDuration = Math.max(summary.worstDuration, duration);
  }
  return summary;
}

if (controllerLoafSupported) {
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        controllerLoafEntries.push(entry);
        if (controllerLoafEntries.length > 1000) controllerLoafEntries.shift();
        const value = summarizeLoaf([entry]);
        for (const key of ["count", "duration", "blockingDuration", "scriptDuration", "styleLayoutDuration"]) {
          controllerLoafTotals[key] += value[key];
        }
        controllerLoafTotals.worstDuration = Math.max(controllerLoafTotals.worstDuration, value.worstDuration);
      }
    });
    observer.observe({ type: "long-animation-frame", buffered: true });
  } catch {
    controllerLoafSupported = false;
  }
}

function loafForWindow(start, end) {
  if (!controllerLoafSupported) return summarizeLoaf([]);
  const buffered = performance.getEntriesByType("long-animation-frame");
  return summarizeLoaf(
    buffered.filter((entry) => entry.startTime <= end && entry.startTime + entry.duration >= start),
  );
}

function setStatus(text, kind = ready ? "ready" : "loading") {
  ui.statusText.textContent = text;
  ui.statusDot.className = "status-dot";
  if (kind === "ready") ui.statusDot.classList.add("is-ready");
  if (kind === "running") ui.statusDot.classList.add("is-running");
}

function updateRunButton() {
  ui.runButton.setAttribute("aria-pressed", String(running));
  ui.runLabel.textContent = running ? "Pause stress test" : "Start stress test";
  if (running) setStatus(`Stress loop running · ${framework().short}`, "running");
  else if (ready) setStatus(`${framework().name} ready`, "ready");
}

function updateUrl() {
  const next = new URL(location.href);
  next.searchParams.set("framework", activeFramework);
  window.history.replaceState(null, "", next);
}

function renderFrameworkState() {
  const current = framework();
  document.querySelectorAll("[data-framework]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.framework === activeFramework));
  });
  ui.stageTitle.textContent = current.name;
  ui.loadingFramework.textContent = current.name;
  ui.sourceContract.textContent = current.contract;
  ui.frame.title = `${current.name} market-grid workload`;
  ui.openWorkload.href = `./${current.id}/?stats`;
  renderDistribution();
  renderDecision();
}

function rejectPending(reason) {
  for (const [id, pending] of pendingActions) {
    clearTimeout(pending.timeout);
    pending.reject(new Error(reason));
    pendingActions.delete(id);
  }
}

function resolveReadyWaiters() {
  const waiters = readyWaiters;
  readyWaiters = [];
  for (const resolve of waiters) resolve();
}

function waitUntilReady(timeoutMs = 20000) {
  if (ready) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      readyWaiters = readyWaiters.filter((item) => item !== onReady);
      reject(new Error("The workload did not become ready in time."));
    }, timeoutMs);
    const onReady = () => {
      clearTimeout(timeout);
      resolve();
    };
    readyWaiters.push(onReady);
  });
}

function sendConfiguration() {
  if (!ready || !ui.frame.contentWindow) return;
  ui.frame.contentWindow.postMessage(
    {
      channel: CHANNEL,
      type: "configure",
      contentionMs: Number(ui.contention.value),
      stressActive: running,
      feedActive: running && ui.workloadPattern.value === "keyed",
    },
    location.origin,
  );
}

function switchFramework(id, { reload = false } = {}) {
  if (!FRAMEWORKS.some((item) => item.id === id)) return;
  if (id === activeFramework && !reload) return;

  activeFramework = id;
  frameGeneration++;
  ready = false;
  traceSamples = [];
  rejectPending("Framework switched while an action was running.");
  renderFrameworkState();
  updateUrl();
  ui.stageFrame.classList.add("is-loading");
  setStatus(`Mounting ${framework().name}…`);
  ui.frame.src = `./${id}/?stats=1&embed=1&generation=${frameGeneration}`;
}

function performAction(action, metadata = {}) {
  if (!ready || !ui.frame.contentWindow) return Promise.reject(new Error("Workload is not ready."));
  const requestId = `${activeFramework}-${++requestCounter}`;
  const generation = frameGeneration;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pendingActions.delete(requestId);
      reject(new Error(`Timed out waiting for ${action}.`));
    }, 60000);
    pendingActions.set(requestId, { resolve, reject, timeout, generation, metadata });
    ui.frame.contentWindow.postMessage({ channel: CHANNEL, type: "perform", requestId, action }, location.origin);
  });
}

function delay(ms, token) {
  return new Promise((resolve) => {
    const started = performance.now();
    const tick = () => {
      if (token !== runToken || !running || performance.now() - started >= ms) resolve();
      else setTimeout(tick, Math.min(80, ms));
    };
    tick();
  });
}

function shuffledFrameworks() {
  const values = FRAMEWORKS.map(({ id }) => id);
  const entropy = new Uint32Array(values.length);
  crypto.getRandomValues(entropy);
  for (let index = values.length - 1; index > 0; index--) {
    const swap = entropy[index] % (index + 1);
    [values[index], values[swap]] = [values[swap], values[index]];
  }
  return values;
}

function stressSequence() {
  const load = Number(ui.rowLoad.value);
  if (ui.workloadPattern.value === "snapshot") {
    return [CREATE_ACTIONS[load], "snapshot", "snapshot", "snapshot", "snapshot", "snapshot", "snapshot"];
  }
  if (ui.workloadPattern.value === "fanout") {
    return [
      "create-1k", "select", "clear",
      "create-10k", "select", "clear",
      "create-50k", "select", "clear",
    ];
  }
  if (ui.workloadPattern.value === "mount") {
    return [CREATE_ACTIONS[load], "clear", CREATE_ACTIONS[load], "clear"];
  }
  return [CREATE_ACTIONS[load], ...MARKET_ACTIONS, CREATE_ACTIONS[load]];
}

async function runFrameworkTrial(target, token, block) {
  if (activeFramework !== target) switchFramework(target);
  await waitUntilReady();
  if (!running || token !== runToken) return false;

  const generation = frameGeneration;
  const sequence = stressSequence();
  const pattern = ui.workloadPattern.value;
  for (let operationIndex = 0; operationIndex < sequence.length; operationIndex++) {
    if (!running || token !== runToken || generation !== frameGeneration) return false;
    await performAction(sequence[operationIndex], { block, pattern, operationIndex });
    await delay(Number(ui.pace.value), token);
  }
  return generation === frameGeneration;
}

async function stressLoop(token) {
  while (running && token === runToken) {
    const block = blocks + 1;
    const targets = ui.trialScope.value === "all" ? shuffledFrameworks() : [activeFramework];
    let completed = true;

    for (const target of targets) {
      try {
        if (!(await runFrameworkTrial(target, token, block))) {
          completed = false;
          break;
        }
      } catch (error) {
        if (running && token === runToken) setStatus(error.message);
        completed = false;
        break;
      }
    }

    if (completed) {
      blocks++;
      ui.cycleCount.textContent = `${wholeNumber.format(blocks)} ${blocks === 1 ? "block" : "blocks"}`;
      await delay(Math.max(250, Number(ui.pace.value)), token);
    }
  }
}

function setRunning(next) {
  if (running === next) return;
  running = next;
  runToken++;
  updateRunButton();
  sendConfiguration();
  renderDecision();
  if (running) stressLoop(runToken);
}

function resetSession() {
  setRunning(false);
  blocks = 0;
  activityHistory = [];
  traceSamples = [];
  selectedSampleKey = null;
  selectedSampleLabel = null;
  sampleSequence = 0;
  sampleLabels.clear();
  sampleRecency.clear();
  sessionStarted = performance.now();
  for (const session of Object.values(sessions)) {
    session.actions = 0;
    session.bySample.clear();
  }
  ui.cycleCount.textContent = "0 blocks";
  ui.activityRows.innerHTML = '<tr class="empty-row"><td colspan="7">Interact with the table or start the stress loop.</td></tr>';
  ui.latestHeading.textContent = "No action yet";
  ui.latestLatency.textContent = "—";
  ui.latestWrites.textContent = "—";
  ui.latestCalls.textContent = "—";
  ui.latestScript.textContent = "—";
  ui.latestLayout.textContent = "—";
  ui.latestBlocking.textContent = "—";
  renderTrace();
  renderDistribution();
  renderDecision();
  switchFramework(activeFramework, { reload: true });
}

function metricHeat(element, value, warm, critical) {
  const root = element.closest("dd") ?? element;
  root.classList.toggle("is-hot", value >= warm && value < critical);
  root.classList.toggle("is-critical", value >= critical);
}

function renderTelemetry(data) {
  if (controllerLoafSupported) {
    data = { ...data, loafSupported: true, loaf: { ...controllerLoafTotals } };
  }
  const fps = Number(data.fps) || 0;
  const p95 = Number(data.frameP95) || 0;
  const peak = Number(data.peakStall) || 0;
  latestTelemetry = { ...data, fps, frameP95: p95, peakStall: peak };
  ui.fps.textContent = wholeNumber.format(fps);
  ui.frameP95.textContent = oneDecimal.format(p95);
  ui.peakStall.textContent = wholeNumber.format(peak);
  ui.rowCount.textContent = wholeNumber.format(data.rows ?? 0);
  if (data.loafSupported) {
    ui.longFrameCount.textContent = `${wholeNumber.format(data.loaf?.count ?? 0)} LoAF · ${formatLatency(data.loaf?.blockingDuration ?? 0)} ms block · ${formatLatency(data.loaf?.styleLayoutDuration ?? 0)} ms layout`;
  } else {
    ui.longFrameCount.textContent = `${wholeNumber.format(data.longFrames ?? 0)} RAF stalls · LoAF unavailable`;
  }
  if (data.heapMB == null) {
    ui.heap.textContent = "n/a";
    ui.heapUnit.textContent = "Chromium";
  } else {
    ui.heap.textContent = oneDecimal.format(data.heapMB);
    ui.heapUnit.textContent = "MB";
  }
  metricHeat(ui.frameP95, p95, 16.7, 50);
  metricHeat(ui.peakStall, peak, 50, 150);
  traceSamples.push(p95);
  if (traceSamples.length > 72) traceSamples.shift();
  renderTrace();
  renderDecision();
}

function renderTrace() {
  if (!traceSamples.length) {
    ui.tracePath.setAttribute("d", "");
    ui.traceArea.setAttribute("d", "");
    ui.traceSummary.textContent = "Waiting for frame samples.";
    return;
  }
  const width = 320;
  const height = 92;
  const ceiling = Math.max(50, Math.ceil(Math.max(...traceSamples) / 25) * 25);
  const x = (index) => (traceSamples.length === 1 ? width : (index / (traceSamples.length - 1)) * width);
  const y = (value) => height - (Math.min(value, ceiling) / ceiling) * height;
  const points = traceSamples.map((value, index) => `${x(index).toFixed(1)},${y(value).toFixed(1)}`);
  const line = `M${points.join(" L")}`;
  const area = `${line} L${x(traceSamples.length - 1).toFixed(1)},${height} L0,${height} Z`;
  ui.tracePath.setAttribute("d", line);
  ui.traceArea.setAttribute("d", area);
  const budgetY = y(16.7).toFixed(1);
  ui.budgetLine.setAttribute("y1", budgetY);
  ui.budgetLine.setAttribute("y2", budgetY);
  ui.traceCeiling.textContent = `${ceiling} ms`;
  ui.traceSummary.textContent = `Latest p95 frame time ${oneDecimal.format(traceSamples.at(-1))} milliseconds; chart maximum ${ceiling} milliseconds.`;
}

function totalWrites(result) {
  const mutations = result.mutations ?? {};
  return (mutations.childList ?? 0) + (mutations.attributes ?? 0) + (mutations.characterData ?? 0);
}

function resultSample(result) {
  const scale = result.action === "clear" ? result.rowsBefore : result.rows;
  const scaleLabel = scale ? `${wholeNumber.format(scale)} rows` : "empty";
  return {
    key: `${result.action}|${scale ?? 0}`,
    label: `${result.label} · ${scaleLabel}`,
  };
}

function decisionCandidate() {
  const snapshotPattern = ui.workloadPattern.value === "snapshot";
  return [...sampleLabels.keys()]
    .filter((key) => snapshotPattern ? key.startsWith("snapshot|") : !key.startsWith("snapshot|"))
    .map((key) => {
      const [action, scaleText] = key.split("|");
      const scale = Number(scaleText) || 0;
      const pattern = ui.workloadPattern.value;
      let priority = -1;
      if (pattern === "snapshot" && action === "snapshot") priority = 1000;
      if (pattern === "keyed" && action === "update") priority = 1000;
      if (pattern === "fanout" && action === "select") priority = 1000 + scale;
      if (pattern === "mount" && action === CREATE_ACTIONS[Number(ui.rowLoad.value)]) priority = 1000;
      const measurements = FRAMEWORKS.map((item) => {
        const values = sessions[item.id].bySample.get(key) ?? [];
        return { ...item, values, p95: quantile(values, 0.95) };
      });
      const measured = measurements.filter((item) => item.values.length > 0);
      return {
        key,
        action,
        label: sampleLabels.get(key),
        priority,
        measurements,
        measured,
        coverage: measured.length,
        minimumSamples: measured.length ? Math.min(...measured.map((item) => item.values.length)) : 0,
        totalSamples: measured.reduce((sum, item) => sum + item.values.length, 0),
        recency: sampleRecency.get(key) ?? 0,
      };
    })
    .filter((item) => item.coverage > 0 && item.priority >= 0)
    .sort((a, b) =>
      b.priority - a.priority ||
      b.coverage - a.coverage ||
      b.minimumSamples - a.minimumSamples ||
      b.totalSamples - a.totalSamples ||
      b.recency - a.recency
    )[0] ?? null;
}

function renderDecisionRows(candidate) {
  const measured = candidate
    ? [...candidate.measured].sort((a, b) => a.p95 - b.p95)
    : [];
  const measuredIds = new Set(measured.map((item) => item.id));
  const rows = [...measured, ...FRAMEWORKS.filter((item) => !measuredIds.has(item.id))];
  const leader = measured[0] ?? null;
  const maximum = measured.length ? Math.max(...measured.map((item) => item.p95), 1) : 1;

  ui.decisionRanking.replaceChildren(...rows.map((item) => {
    const rank = measured.findIndex((entry) => entry.id === item.id);
    const value = rank >= 0 ? measured[rank] : null;
    const row = document.createElement("div");
    row.className = `decision-row${rank === 0 && measured.length > 1 ? " is-leader" : ""}`;

    const rankCell = document.createElement("span");
    rankCell.className = "decision-rank";
    rankCell.textContent = rank >= 0 && measured.length > 1 ? `#${rank + 1}` : "—";

    const engine = document.createElement("span");
    engine.className = "decision-engine";
    engine.textContent = item.short;

    const bar = document.createElement("span");
    bar.className = "decision-bar";
    const fill = document.createElement("i");
    fill.style.width = value ? `${Math.max(8, (value.p95 / maximum) * 100).toFixed(1)}%` : "0%";
    bar.append(fill);

    const result = document.createElement("span");
    result.className = "decision-result";
    if (!value) result.textContent = "not tested";
    else if (measured.length === 1) result.textContent = `${formatLatency(value.p95)} ms`;
    else if (rank === 0) result.textContent = `${formatLatency(value.p95)} · lead`;
    else result.textContent = `${formatLatency(value.p95)} · +${formatLatency(value.p95 - leader.p95)}`;

    row.setAttribute("aria-label", !value
      ? `${item.name}, not tested for this operation`
      : `${item.name}, rank ${rank + 1}, p95 ${formatLatency(value.p95)} milliseconds`);
    row.append(rankCell, engine, bar, result);
    return row;
  }));
}

function renderDecision() {
  const frameP95 = latestTelemetry?.frameP95;
  let health = "Idle · not scored";
  let healthTone = "idle";
  if (running && !ready) {
    health = "Mounting target";
  } else if (running && Number.isFinite(frameP95)) {
    if (frameP95 <= 16.7) {
      health = `On budget · ${formatLatency(frameP95)} ms`;
      healthTone = "good";
    } else if (frameP95 <= 33.4) {
      health = `Missing frames · ${formatLatency(frameP95)} ms`;
      healthTone = "warn";
    } else {
      health = `Visibly blocked · ${formatLatency(frameP95)} ms`;
      healthTone = "bad";
    }
  }
  ui.decisionHealth.textContent = health;
  ui.decisionHealth.dataset.tone = healthTone;

  const comparing = running && ui.trialScope.value === "all";
  ui.compareAll.setAttribute("aria-pressed", String(comparing));
  ui.compareAll.querySelector("span").textContent = comparing ? "Pause comparison" : "Compare all frameworks";
  ui.compareAll.querySelector("small").textContent = comparing ? "results stay visible" : "randomized order";

  const candidate = decisionCandidate();
  renderDecisionRows(candidate);
  ui.decisionOperation.textContent = candidate?.label ?? "Waiting for shared work";
  ui.decisionOperation.title = candidate?.label ?? "";
  delete ui.decisionBadge.dataset.tone;
  delete ui.decisionMark.dataset.tone;

  if (!candidate) {
    ui.decisionBadge.textContent = "Waiting for evidence";
    ui.decisionMark.textContent = "?";
    if (ui.workloadPattern.value === "snapshot") {
      ui.decisionTitle.textContent = "Identity churn, isolated";
      ui.decisionCopy.textContent = "Every quote object is replaced while only 1% of values change. The test asks whether keyed DOM survives an immutable snapshot.";
      ui.decisionNote.textContent = "This measures abstraction tax. A normalized Solid store is a separate escape-hatch variant, not part of this arm.";
    } else {
      ui.decisionTitle.textContent = "No winner yet";
      ui.decisionCopy.textContent = "Run the same work across every engine and this panel will explain the result.";
      ui.decisionNote.textContent = "Only like-for-like operations are ranked. Early results are directional, not proof.";
    }
    return;
  }

  const ranked = [...candidate.measured].sort((a, b) => a.p95 - b.p95);
  const leader = ranked[0];
  if (ranked.length === 1) {
    ui.decisionBadge.textContent = "1 of 4 sampled";
    ui.decisionBadge.dataset.tone = "warn";
    ui.decisionMark.textContent = "1";
    ui.decisionMark.dataset.tone = "warn";
    ui.decisionTitle.textContent = "One result isn’t a comparison";
    ui.decisionCopy.textContent = `${leader.short} posted ${formatLatency(leader.p95)} ms p95 for ${candidate.label}. Run all engines before calling it better.`;
    ui.decisionNote.textContent = "The comparison button uses randomized engine order to reduce run-order bias.";
    return;
  }

  const runnerUp = ranked[1];
  const slowest = ranked.at(-1);
  const spread = slowest.p95 - leader.p95;
  const closeEnough = candidate.coverage === FRAMEWORKS.length && spread <= Math.max(2, leader.p95 * 0.05);
  const mature = candidate.coverage === FRAMEWORKS.length && candidate.minimumSamples >= 3;

  if (candidate.action === "snapshot") {
    const fgr = ranked.find((item) => item.id === "fgr");
    const solid = ranked.find((item) => item.id === "solid");
    if (fgr && solid) {
      const delta = solid.p95 - fgr.p95;
      const separated = Math.abs(delta) > Math.max(2, Math.min(fgr.p95, solid.p95) * 0.05);
      ui.decisionBadge.textContent = `${candidate.coverage} of 4 · FGR / Solid`;
      ui.decisionBadge.dataset.tone = separated && delta > 0 ? "good" : "warn";
      ui.decisionMark.textContent = separated && delta > 0 ? "F" : "!";
      ui.decisionMark.dataset.tone = separated && delta > 0 ? "good" : "warn";
      if (!separated) {
        ui.decisionTitle.textContent = "No FGR–Solid separation yet";
        ui.decisionCopy.textContent = `Their observed p95 tails are only ${formatLatency(Math.abs(delta))} ms apart. More repetitions are needed.`;
      } else if (delta > 0) {
        ui.decisionTitle.textContent = "FGR wins the Solid matchup";
        const overall = leader.id === "fgr"
          ? " FGR is also fastest overall."
          : ` ${leader.short} is fastest overall at ${formatLatency(leader.p95)} ms.`;
        ui.decisionCopy.textContent = `FGR posts ${formatLatency(fgr.p95)} ms p95, ${formatLatency(delta)} ms below Solid.${overall}`;
      } else {
        ui.decisionTitle.textContent = "Expected FGR edge did not appear";
        ui.decisionCopy.textContent = `Solid posts ${formatLatency(solid.p95)} ms p95, ${formatLatency(-delta)} ms below FGR in this pass.`;
      }
      ui.decisionNote.textContent = `${candidate.label} · at least n=${candidate.minimumSamples} · lower is better. A normalized Solid store is a separate escape-hatch arm.`;
      return;
    }
  }

  ui.decisionBadge.textContent = closeEnough ? "No separation" : mature ? "Current leader" : `${candidate.coverage} of 4 · early signal`;
  ui.decisionBadge.dataset.tone = closeEnough ? "warn" : "good";
  ui.decisionMark.textContent = closeEnough ? "=" : "1";
  ui.decisionMark.dataset.tone = closeEnough ? "warn" : "good";

  if (closeEnough) {
    ui.decisionTitle.textContent = "Too close to call";
    ui.decisionCopy.textContent = `All measured tails land within ${formatLatency(spread)} ms on ${candidate.label}. More repetitions are needed.`;
  } else {
    const operationName = {
      update: "the quote pulse",
      snapshot: "immutable snapshots",
      select: "the fan-out selection",
      "create-1k": "1K creation",
      "create-10k": "10K creation",
      "create-50k": "50K creation",
    }[candidate.action] ?? "this operation";
    ui.decisionTitle.textContent = candidate.coverage === FRAMEWORKS.length
      ? `${leader.name} leads on ${operationName}`
      : `Early lead on ${operationName}: ${leader.name}`;
    const runnerDelta = runnerUp.p95 - leader.p95;
    const slowestClause = ranked.length > 2
      ? ` ${slowest.short} has the slowest observed tail at ${formatLatency(slowest.p95)} ms.`
      : "";
    ui.decisionCopy.textContent = `${leader.short} has the lowest p95 at ${formatLatency(leader.p95)} ms, ${formatLatency(runnerDelta)} ms below ${runnerUp.short}.${slowestClause}`;
  }
  ui.decisionNote.textContent = `${candidate.label} · at least n=${candidate.minimumSamples} per measured engine · lower is better · one implementation each.`;
}

function recordAction(result) {
  const resultFramework = FRAMEWORKS.some((item) => item.id === result.framework) ? result.framework : activeFramework;
  const sample = resultSample(result);
  const session = sessions[resultFramework];
  const values = session.bySample.get(sample.key) ?? [];
  values.push(result.paintMs);
  session.bySample.set(sample.key, values);
  session.actions++;
  selectedSampleKey = sample.key;
  selectedSampleLabel = sample.label;
  sampleLabels.set(sample.key, sample.label);
  sampleRecency.set(sample.key, ++sampleSequence);
  activityHistory.unshift({ ...result, framework: resultFramework, receivedAt: Date.now() });
  activityHistory = activityHistory.slice(0, 8);

  ui.latestHeading.textContent = result.label;
  ui.latestLatency.textContent = `${formatLatency(result.paintMs)} ms`;
  ui.latestWrites.textContent = wholeNumber.format(totalWrites(result));
  ui.latestCalls.textContent = wholeNumber.format(result.componentCalls ?? 0);
  ui.latestScript.textContent = result.loafSupported ? `${formatLatency(result.loaf?.scriptDuration ?? 0)} ms` : "n/a";
  ui.latestLayout.textContent = result.loafSupported ? `${formatLatency(result.loaf?.styleLayoutDuration ?? 0)} ms` : "n/a";
  ui.latestBlocking.textContent = result.loafSupported ? `${formatLatency(result.loaf?.blockingDuration ?? 0)} ms` : "n/a";
  renderDistribution();
  renderDecision();
  renderActivity();
}

function makeElement(name, attributes = {}) {
  const element = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  return element;
}

function renderDistribution() {
  const head = document.createElement("div");
  head.className = "comparison-row is-head";
  for (const label of ["engine", "n", "p50", "p75", "p95", "p99"]) {
    const cell = document.createElement("span");
    cell.textContent = label;
    head.append(cell);
  }

  const rows = FRAMEWORKS.map((item) => {
    const values = selectedSampleKey ? sessions[item.id].bySample.get(selectedSampleKey) ?? [] : [];
    const row = document.createElement("div");
    row.className = `comparison-row${item.id === activeFramework ? " is-active" : ""}`;

    const engine = document.createElement("span");
    engine.className = "engine";
    const engineText = document.createElement("span");
    const name = document.createElement("b");
    name.textContent = item.short;
    const bundle = document.createElement("small");
    const bytes = buildMeta?.targets?.[item.id]?.jsBrotliBytes;
    bundle.textContent = bytes == null ? "bundle —" : `${(bytes / 1024).toFixed(1)} KB br`;
    engineText.append(name, bundle);
    engine.append(engineText);

    const n = document.createElement("span");
    n.className = "sample-n";
    n.textContent = String(values.length);
    row.append(engine, n);
    for (const q of [0.5, 0.75, 0.95, 0.99]) {
      const value = document.createElement("strong");
      value.textContent = formatLatency(quantile(values, q));
      row.append(value);
    }
    return row;
  });
  ui.comparisonList.replaceChildren(head, ...rows);
  ui.comparisonHeading.textContent = selectedSampleLabel ?? "Operation distribution";
  ui.ecdfOperation.textContent = selectedSampleLabel ?? "waiting for a shared operation";
  renderEcdf();
}

function renderEcdf() {
  ui.ecdfGrid.replaceChildren();
  ui.ecdfLines.replaceChildren();
  ui.ecdfLegend.replaceChildren();
  const series = FRAMEWORKS.map((item) => ({
    ...item,
    values: selectedSampleKey ? [...(sessions[item.id].bySample.get(selectedSampleKey) ?? [])].sort((a, b) => a - b) : [],
  }));
  const allValues = series.flatMap((item) => item.values);
  if (!allValues.length) {
    ui.ecdfSummary.textContent = "Waiting for operation samples.";
    return;
  }

  const width = 320;
  const height = 92;
  const left = 18;
  const right = 5;
  const top = 5;
  const bottom = 14;
  const max = Math.max(...allValues, 1);
  const x = (value) => left + (Math.min(value, max) / max) * (width - left - right);
  const y = (probability) => top + (1 - probability) * (height - top - bottom);

  for (const probability of [0, 0.5, 1]) {
    ui.ecdfGrid.append(makeElement("line", { class: "grid-line", x1: left, x2: width - right, y1: y(probability), y2: y(probability) }));
    const label = makeElement("text", { class: "axis-label", x: 0, y: y(probability) + 2.5 });
    label.textContent = String(probability);
    ui.ecdfGrid.append(label);
  }
  const maxLabel = makeElement("text", { class: "axis-label", x: width - right, y: height - 2, "text-anchor": "end" });
  maxLabel.textContent = `${formatLatency(max)} ms`;
  ui.ecdfGrid.append(maxLabel);

  for (const item of series) {
    if (!item.values.length) continue;
    let path = `M${left},${y(0)}`;
    item.values.forEach((value, index) => {
      const nextY = y((index + 1) / item.values.length);
      path += ` H${x(value).toFixed(1)} V${nextY.toFixed(1)}`;
    });
    ui.ecdfLines.append(makeElement("path", { class: "series-line", d: path, stroke: item.color }));

    const legend = document.createElement("span");
    legend.style.color = item.color;
    const key = document.createElement("i");
    const text = document.createTextNode(`${item.short} n=${item.values.length}`);
    legend.append(key, text);
    ui.ecdfLegend.append(legend);
  }
  ui.ecdfSummary.textContent = `ECDF for ${selectedSampleLabel}; ${series.map((item) => `${item.name} ${item.values.length} samples`).join(", ")}.`;
}

function renderActivity() {
  ui.activityRows.replaceChildren(
    ...activityHistory.map((item, index) => {
      const row = document.createElement("tr");
      if (index === 0) row.className = "is-new";
      const values = [
        new Date(item.receivedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
        framework(item.framework).short,
        item.label,
        `${formatLatency(item.paintMs)} ms`,
        wholeNumber.format(totalWrites(item)),
        wholeNumber.format(item.componentCalls ?? 0),
        item.loafSupported ? `${formatLatency(item.loaf?.blockingDuration ?? 0)} ms` : "n/a",
      ];
      for (const value of values) {
        const cell = document.createElement("td");
        cell.textContent = value;
        row.append(cell);
      }
      return row;
    }),
  );
}

function updatePatternControls() {
  const fanout = ui.workloadPattern.value === "fanout";
  ui.rowLoad.disabled = fanout;
  if (ui.workloadPattern.value === "snapshot") {
    ui.controlNote.textContent = "100% new object identities · 1% quote changes · keyed DOM should survive";
  } else if (fanout) {
    ui.controlNote.textContent = "randomized target block · select at 1k → 10k → 50k subscribers";
  } else if (ui.workloadPattern.value === "mount") {
    ui.controlNote.textContent = "randomized target block · create → clear → create → clear";
  } else {
    ui.controlNote.textContent = "randomized target block · load → pulse → select → cross → shock → clear";
  }
  sendConfiguration();
  renderDecision();
}

window.addEventListener("message", (event) => {
  if (event.origin !== location.origin || event.source !== ui.frame.contentWindow) return;
  const message = event.data;
  if (!message || message.channel !== CHANNEL || message.framework !== activeFramework) return;

  if (message.type === "ready") {
    ready = true;
    ui.stageFrame.classList.remove("is-loading");
    sendConfiguration();
    resolveReadyWaiters();
    updateRunButton();
    return;
  }

  if (message.type === "telemetry") {
    renderTelemetry(message.data);
    return;
  }

  if (message.type === "action-start") {
    const translatedStart = Number.isFinite(message.startedAt)
      ? message.startedAt - performance.timeOrigin
      : performance.now();
    actionWindows.set(message.requestId ?? `manual:${activeFramework}`, translatedStart);
    if (running) setStatus(`${message.label} · ${framework().short}`, "running");
    return;
  }

  if (message.type === "action-complete") {
    const pending = pendingActions.get(message.requestId);
    const windowKey = message.requestId ?? `manual:${activeFramework}`;
    const started = actionWindows.get(windowKey) ?? performance.now();
    const ended = Number.isFinite(message.result.endedAt)
      ? message.result.endedAt - performance.timeOrigin
      : performance.now();
    actionWindows.delete(windowKey);
    const result = {
      ...message.result,
      ...(pending?.metadata ?? {}),
      loafSupported: controllerLoafSupported || message.result.loafSupported,
      loaf: controllerLoafSupported ? loafForWindow(started, ended) : message.result.loaf,
    };
    recordAction(result);
    if (pending) {
      clearTimeout(pending.timeout);
      pendingActions.delete(message.requestId);
      pending.resolve(result);
    }
    if (running) setStatus(`Stress loop running · ${framework().short}`, "running");
    return;
  }

  if (message.type === "action-error") {
    const pending = pendingActions.get(message.requestId);
    if (pending) {
      clearTimeout(pending.timeout);
      pendingActions.delete(message.requestId);
      pending.reject(new Error(message.error));
    }
  }
});

document.querySelectorAll("[data-framework]").forEach((button) => {
  button.addEventListener("click", () => switchFramework(button.dataset.framework));
});

ui.runButton.addEventListener("click", () => setRunning(!running));
ui.compareAll.addEventListener("click", () => {
  if (running && ui.trialScope.value === "all") {
    setRunning(false);
    return;
  }
  ui.trialScope.value = "all";
  updatePatternControls();
  setRunning(true);
});
ui.reset.addEventListener("click", resetSession);
ui.contention.addEventListener("change", sendConfiguration);
ui.workloadPattern.addEventListener("change", updatePatternControls);
ui.trialScope.addEventListener("change", renderDecision);

setInterval(() => {
  if (!ready && ui.frame.contentWindow) {
    ui.frame.contentWindow.postMessage({ channel: CHANNEL, type: "ping" }, location.origin);
  }
}, 500);

document.addEventListener("keydown", (event) => {
  if (event.code !== "Space" || event.repeat) return;
  const target = event.target;
  if (target instanceof HTMLElement && target.closest("button, select, input, textarea, a")) return;
  event.preventDefault();
  setRunning(!running);
});

setInterval(() => {
  const seconds = Math.floor((performance.now() - sessionStarted) / 1000);
  const minutes = Math.floor(seconds / 60);
  ui.sessionClock.textContent = `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}, 1000);

fetch("./build-meta.json")
  .then((response) => (response.ok ? response.json() : null))
  .then((value) => {
    buildMeta = value;
    renderDistribution();
  })
  .catch(() => {});

renderFrameworkState();
renderTrace();
renderDecision();
updatePatternControls();
if (activeFramework !== "fgr") switchFramework(activeFramework, { reload: true });
