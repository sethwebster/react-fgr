// Demo-only instrumentation for the live framework stress lab. The file ships
// with every target but exits before installing observers unless the page has
// ?stats or ?embed. Automated benchmark pages use neither, so their measured
// path remains unchanged.
(() => {
  const params = new URLSearchParams(location.search);
  if (!params.has("stats") && !params.has("embed")) return;

  const CHANNEL = "react-fgr-stress-v1";
  const embedded = params.get("embed") === "1" && window.parent !== window;
  const MODES = [
    { id: "fgr", name: "React on FGR" },
    { id: "react", name: "React 19" },
    { id: "react-memo", name: "React 19 + Compiler" },
    { id: "solid", name: "SolidJS" },
  ];
  const current = MODES.find(({ id }) => location.pathname.includes(`/${id}/`)) ?? MODES[0];
  const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
  const oneDecimal = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

  function emit(type, payload = {}) {
    if (!embedded) return;
    window.parent.postMessage({ channel: CHANNEL, type, framework: current.id, ...payload }, location.origin);
  }

  // Component-function call counter, read by the demo build through
  // globalThis.__rc?.(). Production benchmark builds compile those reads out.
  const calls = Object.create(null);
  window.__rc = (name) => {
    calls[name] = (calls[name] ?? 0) + 1;
  };

  const mutations = { childList: 0, attributes: 0, characterData: 0 };
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const FLASH_CAP = 2000;
  function flash(rows) {
    if (reduceMotion || !rows.size || rows.size > FLASH_CAP) return;
    for (const row of rows) {
      row.animate(
        [{ backgroundColor: "#dfff87" }, { backgroundColor: "transparent" }],
        { duration: 620, easing: "cubic-bezier(.16,1,.3,1)" },
      );
    }
  }

  new MutationObserver((records) => {
    const touched = new Set();
    for (const record of records) {
      if (record.type === "childList") {
        mutations.childList += record.addedNodes.length + record.removedNodes.length;
        for (const node of record.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE && node.tagName === "TR") touched.add(node);
        }
      } else {
        mutations[record.type]++;
        const element = record.type === "characterData" ? record.target.parentElement : record.target;
        const row = element?.closest?.("tr");
        if (row) touched.add(row);
      }
    }
    if (!document.documentElement.dataset.workload && document.querySelector(".market-shell")) {
      document.documentElement.dataset.workload = "market";
    }
    flash(touched);
  }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });

  /* ---------------- Long Animation Frames: primary frame attribution ---------------- */

  let loafSupported = Boolean(
    window.PerformanceObserver && PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame"),
  );
  const loafEntries = [];
  const loafTotals = {
    count: 0,
    duration: 0,
    blockingDuration: 0,
    scriptDuration: 0,
    styleLayoutDuration: 0,
    worstDuration: 0,
  };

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
      const scriptDuration = scripts.reduce((sum, script) => sum + (Number(script.duration) || 0), 0);
      const end = entry.startTime + duration;
      const styleStart = Number(entry.styleAndLayoutStart) || 0;
      const styleLayoutDuration = styleStart > 0 ? Math.max(0, end - styleStart) : 0;
      summary.count++;
      summary.duration += duration;
      summary.blockingDuration += blocking;
      summary.scriptDuration += scriptDuration;
      summary.styleLayoutDuration += styleLayoutDuration;
      summary.worstDuration = Math.max(summary.worstDuration, duration);
    }
    return summary;
  }

  if (loafSupported) {
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          loafEntries.push(entry);
          if (loafEntries.length > 500) loafEntries.shift();
          const summary = summarizeLoaf([entry]);
          for (const key of ["count", "duration", "blockingDuration", "scriptDuration", "styleLayoutDuration"]) {
            loafTotals[key] += summary[key];
          }
          loafTotals.worstDuration = Math.max(loafTotals.worstDuration, summary.worstDuration);
        }
      });
      observer.observe({ type: "long-animation-frame", buffered: true });
    } catch {
      // A browser may expose the entry type ahead of a complete implementation.
      // The RAF-based signal below remains available in that case.
      loafSupported = false;
    }
  }

  /* ---------------- presentation + standalone fallback panel ---------------- */

  document.documentElement.dataset.benchLive = embedded ? "embedded" : "standalone";
  const style = document.createElement("style");
  style.textContent = `
    html[data-bench-live] { color-scheme: light; background: #f0f1e8; }
    html[data-bench-live] body {
      min-width: 660px; margin: 0; padding: 0; color: #171a14; background: #f0f1e8;
      font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    html[data-bench-live] .container { width: 100%; }
    html[data-bench-live] .jumbotron {
      position: sticky; top: 0; z-index: 8; display: grid; grid-template-columns: auto 1fr; align-items: center;
      gap: 22px; min-height: 82px; padding: 14px 18px; border-bottom: 1px solid rgba(23,26,20,.16);
      background: rgba(248,249,240,.93); backdrop-filter: blur(14px);
    }
    html[data-bench-live] .jumbotron h1 {
      margin: 0; font-size: 15px; line-height: 1; letter-spacing: -.025em;
    }
    html[data-bench-live] .jumbotron h1::before {
      display: block; margin-bottom: 5px; color: #767d6f; content: "WORKLOAD";
      font: 700 8px/1 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .12em;
    }
    html[data-bench-live] .controls { display: flex; flex-wrap: wrap; gap: 6px; }
    html[data-bench-live] .controls button {
      min-height: 32px; margin: 0; padding: 6px 9px; border: 1px solid rgba(23,26,20,.18); border-radius: 7px;
      color: #353a30; background: #fff; font-size: 10px; font-weight: 650; cursor: pointer;
      box-shadow: 0 1px 0 rgba(23,26,20,.05); transition: border-color 120ms ease, transform 120ms ease;
    }
    html[data-bench-live] .controls button:hover { border-color: #576344; background: #f9fff0; }
    html[data-bench-live] .controls button:active { transform: translateY(1px); }
    html[data-bench-live] .controls button:focus-visible,
    html[data-bench-live] a:focus-visible { outline: 2px solid #527a0f; outline-offset: 2px; }
    html[data-bench-live] table { width: 100%; border-collapse: collapse; background: #f7f8ef; }
    html[data-bench-live] td { height: 27px; padding: 3px 9px; border-bottom: 1px solid rgba(23,26,20,.07); font-size: 11px; }
    html[data-bench-live] tr:nth-child(even) { background: rgba(35,43,26,.025); }
    html[data-bench-live] tr.danger { background: #e4ffc0; box-shadow: inset 3px 0 #659d12; }
    html[data-bench-live] a { color: #2c4e0d; cursor: pointer; }
    html[data-bench-live] a.remove { display: inline-grid; width: 21px; height: 21px; place-items: center; border-radius: 5px; color: #923b2f; font-weight: 800; }
    html[data-bench-live] a.remove:hover { background: #ffe4df; }
    html[data-workload="market"] { background: #080b09; }
    html[data-workload="market"] body { color: #dce5d6; background: #080b09; }
    html[data-workload="market"] .market-shell { min-width: 1000px; background: #080b09; }
    html[data-workload="market"] .market-toolbar {
      min-height: 68px; grid-template-columns: 160px minmax(0, 1fr); gap: 16px; padding: 10px 14px;
      border-bottom-color: #293129; background: rgba(12,16,13,.96); color: #ecf4e8;
    }
    html[data-workload="market"] .market-title { display: flex; align-items: center; gap: 10px; }
    html[data-workload="market"] .market-toolbar h1 { color: #f1f7ed; font-size: 16px; }
    html[data-workload="market"] .market-toolbar h1::before { color: #687267; content: "MARKET / SIM"; }
    html[data-workload="market"] .feed-state {
      display: inline-flex; align-items: center; gap: 5px; padding: 3px 6px; border: 1px solid #3b433b;
      border-radius: 4px; color: #899287; font: 700 7px/1 ui-monospace, SFMono-Regular, Menlo, monospace;
      letter-spacing: .08em;
    }
    html[data-workload="market"] .feed-state::before { width: 5px; height: 5px; border-radius: 50%; content: ""; background: #777; }
    html[data-workload="market"] .feed-state.is-live { color: #b8ff3f; border-color: rgba(184,255,63,.25); }
    html[data-workload="market"] .feed-state.is-live::before { background: #b8ff3f; box-shadow: 0 0 8px rgba(184,255,63,.8); }
    html[data-workload="market"] .controls { flex-wrap: nowrap; overflow: hidden; }
    html[data-workload="market"] .controls button {
      min-height: 30px; flex: 0 0 auto; border-color: #303830; color: #aeb8aa; background: #151a16; box-shadow: none;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 8px;
    }
    html[data-workload="market"] .controls button:hover { color: #eef6ea; border-color: #5e6b5d; background: #1b211c; }
    html[data-workload="market"] .controls button#shock { color: #ff957f; border-color: rgba(255,107,85,.4); }
    html[data-workload="market"] .controls button.is-active { color: #b8ff3f; border-color: rgba(184,255,63,.35); }
    html[data-workload="market"] .market-summary {
      position: sticky; top: 68px; z-index: 7; display: grid; grid-template-columns: repeat(5, minmax(130px, 1fr));
      height: 43px; border-bottom: 1px solid #273027; background: rgba(15,19,16,.97); backdrop-filter: blur(12px);
    }
    html[data-workload="market"] .market-summary > span {
      display: grid; grid-template-columns: auto 1fr; align-items: center; gap: 8px; padding: 0 12px;
      border-right: 1px solid #273027;
    }
    html[data-workload="market"] .market-summary small { color: #667066; font: 7px/1 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .08em; text-transform: uppercase; }
    html[data-workload="market"] .market-summary b { color: #dfe8da; font: 650 11px/1 ui-monospace, SFMono-Regular, Menlo, monospace; text-align: right; }
    html[data-workload="market"] .market-table { min-width: 1000px; table-layout: fixed; color: #aeb8aa; background: #0b0f0c; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    html[data-workload="market"] .market-table thead { position: sticky; top: 111px; z-index: 6; }
    html[data-workload="market"] .market-table th {
      height: 29px; padding: 0 7px; border-right: 1px solid #2a312a; border-bottom: 1px solid #394139;
      color: #727c71; background: #131814; font-size: 7px; font-weight: 750; letter-spacing: .08em; text-align: right; text-transform: uppercase;
    }
    html[data-workload="market"] .market-table th:nth-child(2),
    html[data-workload="market"] .market-table th:nth-child(3),
    html[data-workload="market"] .market-table th:nth-child(4) { text-align: left; }
    html[data-workload="market"] .market-table th:nth-child(1) { width: 42px; }
    html[data-workload="market"] .market-table th:nth-child(2) { width: 62px; }
    html[data-workload="market"] .market-table th:nth-child(3) { width: 120px; }
    html[data-workload="market"] .market-table th:nth-child(4) { width: 42px; }
    html[data-workload="market"] .market-table th:nth-child(5) { width: 64px; }
    html[data-workload="market"] .market-table th:nth-child(6) { width: 58px; }
    html[data-workload="market"] .market-table th:nth-child(7) { width: 58px; }
    html[data-workload="market"] .market-table th:nth-child(8) { width: 62px; }
    html[data-workload="market"] .market-table th:nth-child(9) { width: 62px; }
    html[data-workload="market"] .market-table th:nth-child(10) { width: 48px; }
    html[data-workload="market"] .market-table th:nth-child(11) { width: 82px; }
    html[data-workload="market"] .market-table th:nth-child(12) { width: 120px; }
    html[data-workload="market"] .market-table th:nth-child(13) { width: 68px; }
    html[data-workload="market"] .market-table th:nth-child(14) { width: 52px; }
    html[data-workload="market"] .market-table th:nth-child(15) { width: 28px; }
    html[data-workload="market"] .market-table td {
      height: 24px; padding: 0 7px; overflow: hidden; border-right: 1px solid #202720; border-bottom: 1px solid #1d241e;
      color: #9da89a; background: transparent; font-size: 8.5px; text-overflow: ellipsis;
    }
    html[data-workload="market"] .market-table tr:nth-child(even) { background: #0e130f; }
    html[data-workload="market"] .market-table tbody tr:hover { background: #171d18; }
    html[data-workload="market"] .market-table tr.danger { background: #1d2916; box-shadow: inset 3px 0 #b8ff3f; }
    html[data-workload="market"] .market-table .row-number { color: #4f594f; text-align: right; }
    html[data-workload="market"] .market-table .symbol-cell a { color: #edf5e8; font-weight: 760; letter-spacing: .03em; }
    html[data-workload="market"] .market-table .company-cell { color: #879186; }
    html[data-workload="market"] .market-table .venue-cell { color: #566256; font-size: 7px; }
    html[data-workload="market"] .market-table .number-cell { text-align: right; font-variant-numeric: tabular-nums; }
    html[data-workload="market"] .market-table .price-cell { color: #e5ede1; font-weight: 720; }
    html[data-workload="market"] .market-table .positive,
    html[data-workload="market"] .market-summary .positive { color: #7dff9a; }
    html[data-workload="market"] .market-table .negative,
    html[data-workload="market"] .market-summary .negative { color: #ff7968; }
    html[data-workload="market"] .market-table .depth-cell { color: #7fb7e8; }
    html[data-workload="market"] .market-table .spread-cell { color: #d1ae66; }
    html[data-workload="market"] .market-table .volume-cell { color: #c6b9e8; }
    html[data-workload="market"] .range-cell { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 5px; color: #6d776c; font-size: 7px; }
    html[data-workload="market"] .range-cell i { height: 2px; border-radius: 2px; background: linear-gradient(90deg,#ff7968,#d1ae66 48%,#7dff9a); opacity: .72; }
    html[data-workload="market"] .signal { display: inline-block; min-width: 35px; padding: 2px 4px; border-radius: 3px; font-size: 6.5px; font-weight: 800; text-align: center; }
    html[data-workload="market"] .signal-buy { color: #7dff9a; background: rgba(83,213,112,.11); }
    html[data-workload="market"] .signal-sell { color: #ff7968; background: rgba(255,91,70,.11); }
    html[data-workload="market"] .signal-hold { color: #d1ae66; background: rgba(209,174,102,.1); }
    html[data-workload="market"] .remove-cell { text-align: center; }
    html[data-workload="market"] .market-table a.remove { width: 17px; height: 17px; color: #5e675d; }
    html[data-workload="market"] .market-table a.remove:hover { color: #ff7968; background: rgba(255,121,104,.1); }
    html[data-workload="market"] .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0,0,0,0); }
    html[data-bench-live="standalone"] body { padding-right: 310px; }
    #__stress-panel {
      position: fixed; z-index: 99999; top: 10px; right: 10px; width: 290px; overflow: hidden;
      border: 1px solid rgba(239,244,229,.16); border-radius: 12px; color: #eef2e7; background: rgba(11,14,10,.94);
      box-shadow: 0 18px 50px rgba(0,0,0,.28); backdrop-filter: blur(16px);
      font: 10px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    #__stress-panel header { display: flex; align-items: center; justify-content: space-between; padding: 11px 12px; border-bottom: 1px solid rgba(239,244,229,.12); }
    #__stress-panel header b { color: #b8ff3f; font-size: 11px; }
    #__stress-panel header a { color: #9ca494; text-decoration: none; }
    #__stress-panel nav { display: grid; grid-template-columns: repeat(4, 1fr); border-bottom: 1px solid rgba(239,244,229,.12); }
    #__stress-panel nav a { padding: 7px 3px; color: #7f8778; text-align: center; text-decoration: none; font-size: 8px; }
    #__stress-panel nav a[aria-current="page"] { color: #eef2e7; background: rgba(184,255,63,.09); }
    #__stress-panel section { padding: 10px 12px; border-bottom: 1px solid rgba(239,244,229,.12); }
    #__stress-panel section:last-child { border: 0; }
    #__stress-panel .panel-label { display: block; margin-bottom: 4px; color: #737b6d; font-size: 8px; letter-spacing: .08em; text-transform: uppercase; }
    #__stress-panel .panel-value { color: #eef2e7; }
    #__stress-panel .panel-value strong { color: #b8ff3f; font-size: 14px; }
    #__stress-panel .panel-sub { margin-top: 3px; color: #929a8b; }
    @media (max-width: 900px) {
      html[data-bench-live="standalone"] body { min-width: 660px; padding-right: 0; padding-bottom: 195px; }
      #__stress-panel { top: auto; right: 8px; bottom: 8px; left: 8px; width: auto; }
    }
    @media (prefers-reduced-motion: reduce) {
      html[data-bench-live] * { animation-duration: .01ms !important; transition-duration: .01ms !important; }
    }
  `;
  document.head.append(style);

  let panel = null;
  let panelAction = null;
  let panelLive = null;
  if (!embedded) {
    panel = document.createElement("aside");
    panel.id = "__stress-panel";
    panel.setAttribute("aria-label", "Live benchmark telemetry");
    panel.innerHTML = `
      <header><b>${current.name}</b><a href="../">Open stress lab ↗</a></header>
      <nav aria-label="Switch framework">
        ${MODES.map(({ id, name }) => `<a href="../${id}/?stats"${id === current.id ? ' aria-current="page"' : ""}>${name.replace("React 19 + ", "")}</a>`).join("")}
      </nav>
      <section id="__panel-action"><span class="panel-label">Latest operation</span><span class="panel-value">Click any workload control…</span></section>
      <section id="__panel-live"><span class="panel-label">Frame signal</span><span class="panel-value">Starting observers…</span></section>
    `;
    document.documentElement.append(panel);
    panelAction = panel.querySelector("#__panel-action");
    panelLive = panel.querySelector("#__panel-live");
  }

  /* ---------------- action measurement: event timestamp -> next paint ---------------- */

  const ACTIONS = {
    "create-1k": { selector: "#run", label: "Load 1,000 quotes" },
    "create-10k": { selector: "#runlots", label: "Load 10,000 quotes" },
    "create-50k": { selector: "#runhuge", label: "Load 50,000 quotes" },
    append: { selector: "#add", label: "Add 1,000 quotes" },
    update: { selector: "#update", label: "Pulse 10% of book" },
    snapshot: { selector: "#snapshot", label: "Immutable quote snapshot" },
    shock: { selector: "#shock", label: "Market shock" },
    clear: { selector: "#clear", label: "Clear" },
    swap: { selector: "#swaprows", label: "Cross book" },
    select: { selector: "tbody tr:nth-child(2) td.col-md-4 a", label: "Select quote" },
    remove: { selector: "tbody tr:nth-child(2) a.remove", label: "Remove quote" },
    "toggle-feed": { selector: "#togglefeed", label: "Toggle live feed" },
  };

  function actionFromTarget(target) {
    if (target.id === "run") return "create-1k";
    if (target.id === "runlots") return "create-10k";
    if (target.id === "runhuge") return "create-50k";
    if (target.id === "add") return "append";
    if (target.id === "update") return "update";
    if (target.id === "snapshot") return "snapshot";
    if (target.id === "shock") return "shock";
    if (target.id === "clear") return "clear";
    if (target.id === "swaprows") return "swap";
    if (target.id === "togglefeed") return "toggle-feed";
    if (target.matches("a.remove")) return "remove";
    if (target.matches("tbody td.col-md-4 a")) return "select";
    return "interaction";
  }

  function mutationSnapshot() {
    return { ...mutations };
  }

  function callsSnapshot() {
    return { ...calls };
  }

  function mutationDelta(before) {
    return {
      childList: mutations.childList - before.childList,
      attributes: mutations.attributes - before.attributes,
      characterData: mutations.characterData - before.characterData,
    };
  }

  function callsDelta(before) {
    const delta = {};
    for (const key of new Set([...Object.keys(before), ...Object.keys(calls)])) {
      const value = (calls[key] ?? 0) - (before[key] ?? 0);
      if (value > 0) delta[key] = value;
    }
    return delta;
  }

  function loafForWindow(start, end) {
    if (!loafSupported) return summarizeLoaf([]);
    return summarizeLoaf(
      loafEntries.filter((entry) => entry.startTime <= end && entry.startTime + entry.duration >= start),
    );
  }

  let measuring = false;
  let queuedExternal = null;
  let suppressNextMeasurement = false;

  function renderStandaloneAction(result) {
    if (!panelAction) return;
    panelAction.replaceChildren();
    const label = document.createElement("span");
    label.className = "panel-label";
    label.textContent = "Latest operation";
    const value = document.createElement("span");
    value.className = "panel-value";
    const strong = document.createElement("strong");
    strong.textContent = `${oneDecimal.format(result.paintMs)} ms`;
    value.append(strong, ` · ${result.label}`);
    const sub = document.createElement("div");
    sub.className = "panel-sub";
    const writes = result.mutations.childList + result.mutations.attributes + result.mutations.characterData;
    sub.textContent = `${number.format(writes)} DOM writes · ${number.format(result.componentCalls)} component calls · ${result.loafSupported ? oneDecimal.format(result.loaf.blockingDuration) + " ms LoAF blocking" : "LoAF unavailable"}`;
    panelAction.append(label, value, sub);
  }

  function measureAction(event, target, external) {
    if (measuring) {
      if (external) emit("action-error", { requestId: external.requestId, error: "Another operation is still settling." });
      return;
    }
    measuring = true;
    const action = external?.action ?? actionFromTarget(target);
    const marketLabel = document.querySelector(".market-shell") ? ACTIONS[action]?.label : null;
    const label = marketLabel ?? (target.textContent || "Interaction").trim().slice(0, 40);
    const now = performance.now();
    const eventTimestamp = Number(event.timeStamp);
    const started = Math.abs(eventTimestamp - now) < 60000 ? eventTimestamp : now;
    const beforeMutations = mutationSnapshot();
    const beforeCalls = callsSnapshot();
    const rowsBefore = document.querySelectorAll("tbody tr").length;
    const requestId = external?.requestId ?? null;
    emit("action-start", { requestId, action, label, startedAt: performance.timeOrigin + started });

    if (panelAction) {
      panelAction.querySelector(".panel-value").textContent = `Measuring ${label}…`;
      panelAction.querySelector(".panel-sub")?.remove();
    }

    let paintMs = null;
    let lastMutationState = "";
    let quietFrames = 0;
    let settleFrames = 0;
    let finalized = false;
    const deadline = started + 45000;

    const finalize = () => {
      if (finalized) return;
      finalized = true;
      const ended = performance.now();
      const callDelta = callsDelta(beforeCalls);
      const result = {
        framework: current.id,
        requestId,
        action,
        label,
        paintMs: paintMs ?? ended - started,
        rowsBefore,
        rows: document.querySelectorAll("tbody tr").length,
        mutations: mutationDelta(beforeMutations),
        calls: callDelta,
        componentCalls: Object.values(callDelta).reduce((sum, value) => sum + value, 0),
        loafSupported,
        loaf: loafForWindow(started, ended),
        endedAt: performance.timeOrigin + ended,
        timedOut: ended >= deadline,
      };
      measuring = false;
      renderStandaloneAction(result);
      emit("action-complete", { requestId, result });
    };

    const settle = () => {
      settleFrames++;
      const snapshot = `${mutations.childList},${mutations.attributes},${mutations.characterData}`;
      if (snapshot === lastMutationState) quietFrames++;
      else {
        quietFrames = 0;
        lastMutationState = snapshot;
      }
      if (quietFrames >= 2 || settleFrames >= 8 || performance.now() >= deadline) finalize();
      else requestAnimationFrame(settle);
    };

    // The first callback runs before the next paint; the second runs after an
    // intervening rendering opportunity. The start is the event timestamp,
    // not handler-entry time, so input queueing remains in the sample.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        paintMs = performance.now() - started;
        settle();
      });
    });
  }

  document.addEventListener(
    "click",
    (event) => {
      const target = event.target.closest?.("button, a");
      if (!target || panel?.contains(target)) return;
      if (suppressNextMeasurement) {
        suppressNextMeasurement = false;
        return;
      }
      const external = queuedExternal;
      queuedExternal = null;
      measureAction(event, target, external);
    },
    true,
  );

  /* ---------------- controllable main-thread contention ---------------- */

  let contentionMs = 0;
  let contentionSink = 0;
  function contentionFrame() {
    if (contentionMs > 0) {
      const until = performance.now() + contentionMs;
      while (performance.now() < until) {
        contentionSink = Math.sin(contentionSink + 0.1) * Math.cos(contentionSink - 0.2);
      }
    }
    requestAnimationFrame(contentionFrame);
  }
  requestAnimationFrame(contentionFrame);

  window.addEventListener("message", (event) => {
    if (!embedded || event.origin !== location.origin || event.source !== window.parent) return;
    const message = event.data;
    if (!message || message.channel !== CHANNEL) return;

    if (message.type === "ping") {
      emit("ready", { loafSupported });
      return;
    }

    if (message.type === "configure") {
      contentionMs = Math.max(0, Math.min(14, Number(message.contentionMs) || 0));
      const feedToggle = document.querySelector("#togglefeed");
      const shouldStream = Boolean(message.feedActive ?? message.stressActive);
      if (feedToggle && feedToggle.classList.contains("is-active") !== shouldStream) {
        suppressNextMeasurement = true;
        feedToggle.click();
      }
      return;
    }

    if (message.type !== "perform") return;
    if (measuring) {
      emit("action-error", { requestId: message.requestId, error: "Another operation is still settling." });
      return;
    }
    const definition = ACTIONS[message.action];
    const target = definition ? document.querySelector(definition.selector) : null;
    if (!target) {
      emit("action-error", { requestId: message.requestId, error: `Action ${message.action} is not available in the current DOM state.` });
      return;
    }
    queuedExternal = { requestId: message.requestId, action: message.action };
    target.click();
    if (queuedExternal) {
      queuedExternal = null;
      emit("action-error", { requestId: message.requestId, error: `Action ${message.action} did not dispatch a click.` });
    }
  });

  /* ---------------- rolling frame signal ---------------- */

  let frameCount = 0;
  let frameTimes = [];
  let lastFrame = performance.now();
  let sampleStarted = performance.now();
  let peakStall = 0;
  let rafLongFrames = 0;

  function frameTick(timestamp) {
    const duration = timestamp - lastFrame;
    lastFrame = timestamp;
    frameCount++;
    frameTimes.push(duration);
    peakStall = Math.max(peakStall, duration);
    if (duration > 50) rafLongFrames++;
    requestAnimationFrame(frameTick);
  }
  requestAnimationFrame(frameTick);

  function percentile(values, q) {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * q) - 1)];
  }

  function renderStandaloneLive(data) {
    if (!panelLive) return;
    const value = panelLive.querySelector(".panel-value");
    value.textContent = `${number.format(data.fps)} fps · p95 ${oneDecimal.format(data.frameP95)} ms · peak ${number.format(data.peakStall)} ms`;
    let sub = panelLive.querySelector(".panel-sub");
    if (!sub) {
      sub = document.createElement("div");
      sub.className = "panel-sub";
      panelLive.append(sub);
    }
    const heap = data.heapMB == null ? "heap n/a" : `${oneDecimal.format(data.heapMB)} MB heap`;
    const loaf = data.loafSupported
      ? `${number.format(data.loaf.count)} LoAF · ${oneDecimal.format(data.loaf.blockingDuration)} ms blocking`
      : `${number.format(data.longFrames)} RAF stalls · LoAF unavailable`;
    sub.textContent = `${number.format(data.rows)} rows · ${heap} · ${loaf}`;
  }

  setInterval(() => {
    const now = performance.now();
    const elapsed = now - sampleStarted;
    const data = {
      fps: elapsed > 0 ? (frameCount * 1000) / elapsed : 0,
      frameP95: percentile(frameTimes, 0.95),
      peakStall,
      rows: document.querySelectorAll("tbody tr").length,
      heapMB: performance.memory ? performance.memory.usedJSHeapSize / 1048576 : null,
      longFrames: rafLongFrames,
      loafSupported,
      loaf: { ...loafTotals },
      contentionMs,
    };
    renderStandaloneLive(data);
    emit("telemetry", { data });
    frameCount = 0;
    frameTimes = [];
    sampleStarted = now;
  }, 500);

  // Wait until the framework entry has had two rendering opportunities before
  // exposing controls to the parent lab.
  requestAnimationFrame(() => requestAnimationFrame(() => emit("ready", { loafSupported })));
})();
