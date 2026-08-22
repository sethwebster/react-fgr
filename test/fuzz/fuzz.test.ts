/**
 * The generated differential fuzzer.
 *
 * Each case is a random idiomatic fixture drawn from the seam families that
 * produced every wild crash, run under mainline React and the compiled
 * runtime and compared observable-for-observable: full DOM and the recorded
 * effect/cleanup trace at mount, after every click, and across unmount. A
 * fraction of cases adds the bridge arm (React parent driving a bridged
 * compiled App via its own state); island-free cases also check server-render
 * parity against react-dom/server and a full hydration leg — server HTML,
 * adopt, then the same click script against the React arm's states.
 *
 * On failure the case shrinks: features are knocked out of the plan and the
 * oracle re-run until no simpler plan still fails, so the repro printed is
 * the smallest one — with the original seed for exact replay.
 *
 *   FGR_FUZZ_CASES=2000 npx vitest run test/fuzz   # deeper sweep
 *   FGR_FUZZ_SEED=1234  npx vitest run test/fuzz   # exactly one case
 */
import * as React from "react";
import { renderToString as reactRenderToString } from "react-dom/server";
import { describe, it } from "vitest";
import { differential, reactExports, recorder, type Engine } from "../differential/engines.js";
import { renderToString as fgrRenderToString } from "../../src/runtime/server.js";
import { hydrate } from "../../src/runtime/hydrate.js";
import { compile } from "../../src/compiler/index.js";
import * as runtime from "../../src/runtime/index.js";
import * as reactCompat from "../../src/runtime/react.js";
import { tick } from "../harness.js";

const injected = { ...runtime, ...reactCompat, React };

/** The server/hydration leg needs a hydratable build; the client harness build is not. */
function buildHydratable(source: string): Record<string, any> {
  const result = compile(source, { inject: true, hydratable: true });
  const names = [...result.ir.components.map((c) => c.name), ...result.ir.hooks.map((h) => h.name)];
  return new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`)(injected) as Record<string, any>;
}
import { generate, realize, shrinkCandidates, type FuzzCase } from "./generator.js";

const CASES = Number(process.env.FGR_FUZZ_CASES ?? 80);
const ONLY = process.env.FGR_FUZZ_SEED ? Number(process.env.FGR_FUZZ_SEED) : null;
const seeds = ONLY !== null ? [ONLY] : Array.from({ length: CASES }, (_, i) => i + 1);

interface Step {
  at: string;
  html: string;
  text: string;
  trace: string[];
}

const stripComments = (html: string) => html.replace(/<!--[\s\S]*?-->/g, "");

/**
 * The runtime's host elements (`fgr-island`, `fgr-children`, `fgr-slot`) are
 * `display: contents` wrappers — machinery, not rendering. They come out of
 * both sides before comparing, so the oracle is what the user sees.
 */
const machinery = (html: string) => stripComments(html).replace(/<\/?fgr-[a-z-]+[^>]*>/g, "");

/** First-divergence report — long HTML defeats the default diff. */
function htmlDiff(rawActual: string, rawExpected: string, at: string, arm: string): string | null {
  const actual = machinery(rawActual);
  const expected = machinery(rawExpected);
  if (actual === expected) return null;
  let i = 0;
  while (i < actual.length && i < expected.length && actual[i] === expected[i]) i++;
  const window = (s: string) => JSON.stringify(s.slice(Math.max(0, i - 40), i + 80));
  return `${arm} DOM diverged at ${at}, offset ${i}:\n  react: ${window(expected)}\n  ${arm}:   ${window(actual)}`;
}

function traceDiff(actual: string[], expected: string[], at: string, arm: string): string | null {
  if (actual.length === expected.length && actual.every((entry, i) => entry === expected[i])) return null;
  return `${arm} trace diverged at ${at}:\n  react: ${JSON.stringify(expected)}\n  ${arm}:   ${JSON.stringify(actual)}`;
}

/** Runs one case across every arm and leg; returns the first failure message, or null. */
async function runCase(c: FuzzCase): Promise<string | null> {
  const scenario = async (engine: Engine, trace: { take(): string[] }): Promise<Step[]> => {
    const steps: Step[] = [{ at: "mount", html: engine.html, text: engine.text, trace: trace.take() }];
    for (const selector of c.clicks) {
      await engine.click(selector);
      steps.push({ at: `after ${selector}`, html: engine.html, text: engine.text, trace: trace.take() });
    }
    // Unmount inside the scenario so its cleanups land in the trace — every
    // effect that went up must come down, in the same order React runs them.
    await engine.unmount();
    steps.push({ at: "unmount", html: "", text: "", trace: trace.take() });
    return steps;
  };

  let arms: { react: Step[]; fgr: Step[]; bridge?: Step[] };
  try {
    arms = await differential(c.source, scenario, { root: c.root, islands: c.islands, bridged: c.bridged });
  } catch (error) {
    return (error as Error).message;
  }

  for (let i = 0; i < arms.react.length; i++) {
    const step = arms.react[i];
    const html = htmlDiff(arms.fgr[i].html, step.html, step.at, "fgr");
    if (html) return html;
    const trace = traceDiff(arms.fgr[i].trace, step.trace, step.at, "fgr");
    if (trace) return trace;
    if (arms.bridge) {
      const bridgeHtml = htmlDiff(arms.bridge[i].html, step.html, step.at, "bridge");
      if (bridgeHtml) return bridgeHtml;
      const bridgeTrace = traceDiff(arms.bridge[i].trace, step.trace, step.at, "bridge");
      if (bridgeTrace) return bridgeTrace;
    }
  }

  // Server parity and hydration, island-free cases only: react-dom/server's
  // legacy renderToString cannot nest a component-holding island render.
  if (c.serverSafe) {
    try {
      const rec = recorder();
      const exportsHydratable = buildHydratable(c.source);
      const serverHtml = fgrRenderToString(() => exportsHydratable[c.root]({}));
      rec.take();
      const exported = reactExports(c.source);
      const reactServer = reactRenderToString(React.createElement(exported[c.root]));
      const server = htmlDiff(serverHtml, reactServer, "server render", "fgr");
      if (server) return server;

      // Hydrate the server markup, then walk the same click script; every
      // state must land where the React arm's client render landed. Traces
      // are out of scope here — hydration replays setup, not client mount.
      const container = document.createElement("div");
      document.body.appendChild(container);
      container.innerHTML = serverHtml;
      const dispose = hydrate(() => exportsHydratable[c.root]({}), container);
      try {
        await tick();
        rec.take();
        let at = "hydrate";
        let step = arms.react[0];
        let diff = htmlDiff(container.innerHTML, step.html, at, "hydrated");
        if (diff) return diff;
        for (let i = 0; i < c.clicks.length; i++) {
          const el = container.querySelector(c.clicks[i]);
          if (!el) return `hydrated arm: no element matches ${c.clicks[i]}`;
          el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
          await tick();
          rec.take();
          at = `hydrated, after ${c.clicks[i]}`;
          step = arms.react[i + 1];
          diff = htmlDiff(container.innerHTML, step.html, at, "hydrated");
          if (diff) return diff;
        }
      } finally {
        dispose();
        container.remove();
      }
    } catch (error) {
      return `server/hydration leg: ${(error as Error).message}`;
    }
  }
  return null;
}

/**
 * Greedy plan minimization: knock one feature out, re-run the oracle, keep
 * the knockout if the case still fails; then drop clicks from the end. Every
 * candidate is verified, so the printed repro is a real failure.
 */
async function shrink(failing: FuzzCase, budget = 40): Promise<FuzzCase> {
  let current = failing;
  let shrinking = true;
  while (shrinking && budget > 0) {
    shrinking = false;
    for (const candidate of shrinkCandidates(current.plan)) {
      if (budget-- <= 0) break;
      const realized = realize(candidate);
      if (await runCase(realized)) {
        current = realized;
        shrinking = true;
        break;
      }
    }
  }
  while (current.clicks.length && budget-- > 0) {
    const fewer = { ...current, clicks: current.clicks.slice(0, -1) };
    if (await runCase(fewer)) current = fewer;
    else break;
  }
  return current;
}

describe("generated differentials against mainline React", () => {
  for (const seed of seeds) {
    it(`case ${seed}`, async () => {
      const generated = generate(seed);
      const failure = await runCase(generated);
      if (!failure) return;
      const minimized = await shrink(generated);
      const minimizedFailure = (await runCase(minimized)) ?? failure;
      throw new Error(
        `seed ${seed}\n--- minimized fixture (root ${minimized.root}, clicks ${JSON.stringify(minimized.clicks)}, bridged ${JSON.stringify(minimized.bridged)}) ---\n${minimized.source}\n---\n${minimizedFailure}`,
      );
    });
  }
});
