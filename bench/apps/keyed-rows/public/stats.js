// Live stats overlay for the keyed-rows demo. Identical file ships with every
// target; it activates only with ?stats in the URL so benchmark runs (which
// load the page without it) pay nothing beyond this guard.
//
// Panel discipline: the per-action block is written exactly once per action —
// after paint, when mutations have quiesced — and then never touched. Only the
// bottom "live" line ticks (fps/heap/rows), so finished measurements never
// appear to change.
(() => {
  if (!location.search.includes("stats")) return;

  const MODES = [
    ["fgr", "React on FGR", "#3987e5"],
    ["react", "React 19", "#d95926"],
    ["react-memo", "React 19 + Compiler", "#199e70"],
  ];
  const current = MODES.find(([slug]) => location.pathname.includes(`/${slug}/`)) ?? MODES[0];

  // Component-function call counter, read by the app via globalThis.__rc?.().
  const calls = {};
  window.__rc = (name) => (calls[name] = (calls[name] ?? 0) + 1);

  const mut = { childList: 0, attributes: 0, characterData: 0 };
  // Flash every row the framework touched. el.animate() performs no DOM
  // mutation, so the flash never feeds back into the write counters.
  const FLASH_CAP = 2000;
  const flash = (rows) => {
    if (!rows.size || rows.size > FLASH_CAP) return;
    for (const tr of rows)
      tr.animate([{ backgroundColor: "#ffe58a" }, { backgroundColor: "transparent" }], { duration: 700, easing: "ease-out" });
  };
  new MutationObserver((records) => {
    const touched = new Set();
    for (const r of records) {
      if (r.type === "childList") {
        mut.childList += r.addedNodes.length + r.removedNodes.length;
        for (const n of r.addedNodes) if (n.nodeType === 1 && n.tagName === "TR") touched.add(n);
      } else {
        mut[r.type]++;
        const el = r.type === "characterData" ? r.target.parentElement : r.target;
        const tr = el && el.closest ? el.closest("tr") : null;
        if (tr) touched.add(tr);
      }
    }
    flash(touched);
  }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });

  /* ---------- panel: static tabs, write-once action block, ticking live line ---------- */

  const panel = document.createElement("div");
  panel.style.cssText =
    "position:fixed;top:10px;right:10px;z-index:99999;background:rgba(16,16,15,.92);color:#eee;" +
    "font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;padding:10px 12px;border-radius:10px;" +
    "min-width:260px;box-shadow:0 4px 20px rgba(0,0,0,.35)";
  panel.innerHTML =
    `<div id="__tabs" style="margin-bottom:6px">` +
    MODES.map(([slug, name, color]) =>
      slug === current[0]
        ? `<span style="color:${color};font-weight:700">${name}</span>`
        : `<a href="../${slug}/?stats" style="color:#999;text-decoration:none">${name}</a>`,
    ).join(" · ") +
    `</div>` +
    `<div id="__action" style="border-top:1px solid #333;padding-top:6px;color:#aaa">click any button…</div>` +
    `<div id="__live" style="border-top:1px solid #333;margin-top:6px;padding-top:6px;color:#aaa"></div>`;
  document.documentElement.appendChild(panel);
  // Reserve a lane for the panel so it never sits on top of app controls and
  // swallows their clicks. Only applies with ?stats — bench pages are untouched.
  document.body.style.marginRight = "300px";
  const actionEl = panel.querySelector("#__action");
  const liveEl = panel.querySelector("#__live");

  const fmtI = (n) => (n ?? 0).toLocaleString("en-US");

  /* ---------- action measurement: paint latency + quiesced mutation counts ---------- */

  let measuring = false;
  document.addEventListener(
    "click",
    (e) => {
      const target = e.target.closest("button, a");
      if (!target || panel.contains(target) || measuring) return;
      measuring = true;
      const label = (target.textContent || "action").trim().slice(0, 28);
      const before = { ...mut };
      const beforeCalls = { ...calls };
      const t0 = performance.now();
      actionEl.innerHTML = `<span style="color:#777">measuring…</span> ${label}`;

      let paintMs = null;
      let lastSnap = "";
      let quietFrames = 0;
      const step = () => {
        // First frame after the click task has painted the committed work.
        if (paintMs === null) paintMs = performance.now() - t0;
        const snap = `${mut.childList},${mut.attributes},${mut.characterData}`;
        if (snap === lastSnap) quietFrames++;
        else {
          quietFrames = 0;
          lastSnap = snap;
        }
        if (quietFrames >= 2 || performance.now() - t0 > 10000) finalize();
        else requestAnimationFrame(step);
      };
      requestAnimationFrame(() => requestAnimationFrame(step));

      const finalize = () => {
        const delta = Object.fromEntries(Object.keys(calls).map((k) => [k, calls[k] - (beforeCalls[k] ?? 0)]));
        const callsText =
          Object.entries(delta).filter(([, n]) => n > 0).map(([k, n]) => `${k} ×${fmtI(n)}`).join(" · ") || "0";
        actionEl.innerHTML =
          `<div><b style="color:${current[2]}">${paintMs.toFixed(1)} ms</b> — ${label}</div>` +
          `<div>DOM writes: ${fmtI(mut.childList - before.childList)} node · ${fmtI(mut.attributes - before.attributes)} attr · ${fmtI(mut.characterData - before.characterData)} text</div>` +
          `<div>component calls: ${callsText}</div>`;
        measuring = false; // action block is final — never rewritten until the next click
      };
    },
    true,
  );

  /* ---------- live line: the only part that ticks ---------- */

  let frames = 0, lastT = performance.now(), windowWorst = 0;
  const tick = (t) => {
    frames++;
    windowWorst = Math.max(windowWorst, t - lastT);
    lastT = t;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  // Only two live numbers: rolling fps, and a sticky "peak stall" (longest
  // main-thread blockage this session). No windowed stats — a value that
  // appears for one tick and vanishes reads as a glitch.
  let sessionWorst = 0;
  const renderLive = (fps) => {
    const rows = document.querySelectorAll("tbody tr").length;
    const heap = performance.memory ? (performance.memory.usedJSHeapSize / 1048576).toFixed(1) + " MB" : "n/a";
    liveEl.innerHTML =
      `rows ${fmtI(rows)} · heap ${heap}<br>` +
      `fps ${fps} · peak stall ${fmtI(Math.round(sessionWorst))} ms<br>` +
      `since load: ${Object.entries(calls).map(([k, n]) => `${k} ×${fmtI(n)}`).join(" · ") || "no component calls"}`;
  };
  setInterval(() => {
    sessionWorst = Math.max(sessionWorst, windowWorst);
    renderLive(frames);
    frames = 0;
    windowWorst = 0;
  }, 1000);
  renderLive(0);
})();
