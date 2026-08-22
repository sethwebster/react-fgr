/**
 * The generated differential fuzzer.
 *
 * We cannot anticipate every piece of code someone will write, but we can
 * generate it: each case is a random idiomatic fixture drawn from the seam
 * families that produced every wild crash so far (props forwarding, hook
 * hand-offs, value methods in render positions, islands between native
 * siblings, children and bridges), run under mainline React and under the
 * compiled runtime, and compared observable-for-observable — at mount and
 * after every click. A fraction of cases also runs the bridge arm, and
 * island-free cases check server-render parity against react-dom/server.
 *
 * Deterministic and reproducible:
 *   FGR_FUZZ_CASES=500 npx vitest run test/fuzz   # deeper sweep
 *   FGR_FUZZ_SEED=1234 npx vitest run test/fuzz   # exactly one case
 * A failure names its seed and prints the generated source.
 */
import * as React from "react";
import { renderToString as reactRenderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { differential, reactExports, type Engine } from "../differential/engines.js";
import { renderToString as fgrRenderToString } from "../../src/runtime/server.js";
import { build } from "../harness.js";
import { generate } from "./generator.js";

const CASES = Number(process.env.FGR_FUZZ_CASES ?? 80);
const ONLY = process.env.FGR_FUZZ_SEED ? Number(process.env.FGR_FUZZ_SEED) : null;
const seeds = ONLY !== null ? [ONLY] : Array.from({ length: CASES }, (_, i) => i + 1);

interface Step {
  at: string;
  html: string;
  text: string;
}

const strip = (html: string) => html.replace(/<!--[\s\S]*?-->/g, "");

/**
 * The runtime's host elements (`fgr-island`, `fgr-children`, `fgr-slot`) are
 * `display: contents` wrappers — machinery, not rendering. They come out of
 * both sides before comparing, so the oracle is what the user sees.
 */
const machinery = (html: string) => html.replace(/<\/?fgr-[a-z-]+[^>]*>/g, "");

/** Equality with a windowed first-divergence report — long HTML defeats the default diff. */
function compareHtml(rawActual: string, rawExpected: string, label: string, at: string): void {
  const actual = machinery(rawActual);
  const expected = machinery(rawExpected);
  if (actual === expected) return;
  let i = 0;
  while (i < actual.length && i < expected.length && actual[i] === expected[i]) i++;
  const window = (s: string) => JSON.stringify(s.slice(Math.max(0, i - 40), i + 80));
  throw new Error(`${label}\ndiverged at ${at}, offset ${i}:\n  react: ${window(expected)}\n  fgr:   ${window(actual)}`);
}

describe("generated differentials against mainline React", () => {
  for (const seed of seeds) {
    it(`case ${seed}`, async () => {
      const generated = generate(seed);
      const label = `seed ${seed}\n--- generated fixture ---\n${generated.source}\n---`;

      const scenario = async (engine: Engine): Promise<Step[]> => {
        const steps: Step[] = [{ at: "mount", html: engine.html, text: engine.text }];
        for (const selector of generated.clicks) {
          await engine.click(selector);
          steps.push({ at: `after ${selector}`, html: engine.html, text: engine.text });
        }
        return steps;
      };

      let arms: { react: Step[]; fgr: Step[]; bridge?: Step[] };
      try {
        arms = await differential(generated.source, scenario, {
          islands: generated.islands,
          bridged: generated.bridged,
        });
      } catch (error) {
        throw new Error(`${label}\n${(error as Error).message}`, { cause: error });
      }

      // Native arm: the full DOM must agree, step for step.
      for (let i = 0; i < arms.react.length; i++) {
        compareHtml(arms.fgr[i].html, arms.react[i].html, label, arms.react[i].at);
      }
      // Bridge arm: the machinery differs (hosts, slots, portals), so the
      // oracle is the rendered text, step for step.
      if (arms.bridge) {
        for (let i = 0; i < arms.react.length; i++) {
          const step = arms.react[i].at;
          expect(arms.bridge[i].text, `${label}\nbridged text diverged at ${step}`).toBe(arms.react[i].text);
        }
      }

      // Server parity, island-free cases only: react-dom/server's legacy
      // renderToString cannot nest a component-holding island render.
      if (generated.serverSafe) {
        const compiled = build(generated.source);
        const ours = strip(fgrRenderToString(() => compiled.exports.App({})));
        const exported = reactExports(generated.source);
        const theirs = strip(reactRenderToString(React.createElement(exported.App)));
        compareHtml(ours, theirs, label, "server render");
      }
    });
  }
});
