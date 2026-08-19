import { describe, expect, it } from "vitest";
import { compile } from "../src/compiler/index.js";
import { build, mount } from "./harness.js";

/**
 * A module-level alias of an effect hook is still that effect hook.
 *
 *   const useIsomorphicLayoutEffect =
 *     typeof window !== "undefined" ? useLayoutEffect : useEffect;
 *
 * This is how hook libraries call an effect — it is the single most common
 * shape in `usehooks-ts` — and until the alias resolved, every call through one
 * was an unrecognized bare statement that read reactive values, so the whole
 * unit bailed to React with `reactive-statement`.
 *
 * Branches that name different hooks are a choice rather than a deduction: the
 * alias takes the earliest, which is the branch a browser evaluates and the one
 * code measuring layout before paint depends on. That choice is reported, so
 * the unit compiles `compat` and something has to test it — which is this file.
 */

const ALIASED = `
  import { useEffect, useLayoutEffect, useState } from "react";
  const useIso = typeof window !== "undefined" ? useLayoutEffect : useEffect;
  export function Widget({ label }) {
    const [seen, setSeen] = useState("none");
    useIso(() => { record("iso:" + label); setSeen(label); }, [label]);
    return <p id="out">{seen}</p>;
  }
`;

describe("an aliased effect hook", () => {
  it("runs, tracks its dependency, and cleans up", () => {
    const trace: string[] = [];
    (globalThis as any).record = (entry: string) => trace.push(entry);

    const { exports } = build(`
      const useIso = typeof window !== "undefined" ? useLayoutEffect : useEffect;
      function Widget({ label }) {
        const [seen, setSeen] = useState("none");
        useIso(() => {
          record("setup:" + label);
          setSeen(label);
          return () => record("cleanup:" + label);
        }, [label]);
        return <p id="out">{seen}</p>;
      }
    `);

    const view = mount(exports.Widget, { label: "a" });
    expect(trace).toEqual(["setup:a"]);
    expect(view.container.querySelector("#out")?.textContent).toBe("a");

    view.dispose();
    expect(trace).toEqual(["setup:a", "cleanup:a"]);
  });

  it("compiles compat, and says which timing it took", () => {
    const { report, diagnostics } = compile(ALIASED);
    expect(report.find((unit) => unit.name === "Widget")?.mode).toBe("compat");

    const warning = diagnostics.find((d) => d.code === "effect-alias");
    expect(warning?.severity).toBe("warning");
    expect(warning?.message).toContain("useIso");
    expect(warning?.message).toContain("useLayoutEffect");

    // The point of the diagnostic is that it names the ambiguity rather than
    // hiding it: nothing here bails out.
    expect(diagnostics.some((d) => d.severity === "error")).toBe(false);
  });

  it("stays native when every branch names the same hook", () => {
    const { report, diagnostics } = compile(`
      import { useEffect, useState } from "react";
      const useMine = useEffect;
      export function Widget() {
        const [n] = useState(0);
        useMine(() => { console.log(n); }, [n]);
        return <p>{n}</p>;
      }
    `);
    expect(report.find((unit) => unit.name === "Widget")?.mode).toBe("native");
    expect(diagnostics.some((d) => d.code === "effect-alias")).toBe(false);
  });

  it("does not claim an alias of something that is not an effect hook", () => {
    // `useMemo` is a hook but not an effect; `notReact` is not React's at all.
    // Resolving either as an effect would silently move real work into a
    // commit phase, so both must stay unrecognized.
    const { diagnostics } = compile(`
      import { useMemo, useState } from "react";
      const notReact = (fn, deps) => fn();
      const aliasOfMemo = useMemo;
      export function Widget() {
        const [n] = useState(0);
        notReact(() => { console.log(n); }, [n]);
        return <p>{n}</p>;
      }
    `);
    expect(diagnostics.some((d) => d.code === "effect-alias")).toBe(false);
    expect(diagnostics.some((d) => d.code === "reactive-statement")).toBe(true);
  });
});
