// Correctness gate: every target runs the identical scripted session; after
// each step the normalized DOM of #main must be byte-identical across targets.
// Also collects DOM-mutation counts per step (mechanism metrics) — this pass
// is never timed, so the MutationObserver cannot pollute the benchmark.

import { GATE_SEQUENCE } from "./ops.mjs";

const NORMALIZE = `
(() => {
  // Adjacent text nodes merge (frameworks split text differently); comment
  // anchors and whitespace-only text are framework noise, not semantics.
  const norm = (node) => {
    const parts = [];
    let text = "";
    const flush = () => {
      if (text.trim().length) parts.push("t(" + JSON.stringify(text) + ")");
      text = "";
    };
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        text += child.textContent;
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        flush();
        const attrs = [...child.attributes]
          .map((a) => [a.name, a.value])
          .filter(([name, value]) => !name.startsWith("data-react") && value !== "")
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([name, value]) => name + "=" + JSON.stringify(value));
        parts.push("<" + child.tagName.toLowerCase() + (attrs.length ? " " + attrs.join(" ") : "") + ">" + norm(child) + "</>");
      }
    }
    flush();
    return parts.join("");
  };
  return norm(document.getElementById("main"));
})()
`;

const OBSERVE = `
(() => {
  window.__mut = { childList: 0, attributes: 0, characterData: 0 };
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "childList") window.__mut.childList += record.addedNodes.length + record.removedNodes.length;
      else window.__mut[record.type]++;
    }
  }).observe(document.getElementById("main"), { subtree: true, childList: true, attributes: true, characterData: true });
})()
`;

/**
 * Runs the gate for every target. Returns { ok, steps, mutations, mismatches }.
 * `steps[step][target]` holds the normalized DOM; a step passes iff all targets
 * produced the identical string.
 */
export async function runGate(browser, baseUrl, targets) {
  const snapshots = {}; // step -> target -> normalized DOM
  const mutations = {}; // target -> step -> counts

  for (const target of targets) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.goto(`${baseUrl}/${target}/`, { waitUntil: "networkidle0" });
    await page.evaluate(OBSERVE);
    mutations[target] = {};

    let last = { childList: 0, attributes: 0, characterData: 0 };
    for (const step of GATE_SEQUENCE) {
      const prev = step.capture ? await page.evaluate(`(${step.capture})`) : null;
      await page.click(step.click);
      await page.waitForFunction(new Function("prev", `return ${step.until}`), { polling: "raf", timeout: 20000 }, prev);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

      (snapshots[step.name] ??= {})[target] = await page.evaluate(NORMALIZE);
      const total = await page.evaluate("window.__mut");
      mutations[target][step.name] = {
        childList: total.childList - last.childList,
        attributes: total.attributes - last.attributes,
        characterData: total.characterData - last.characterData,
      };
      last = total;
    }
    await context.close();
  }

  const mismatches = [];
  for (const [step, byTarget] of Object.entries(snapshots)) {
    const values = new Set(Object.values(byTarget));
    if (values.size > 1) mismatches.push({ step, byTarget });
  }
  return { ok: mismatches.length === 0, mutations, mismatches };
}
