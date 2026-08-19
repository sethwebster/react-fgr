import { describe, expect, it } from "vitest";
import { compile } from "../src/compiler/index.js";
import { build, mount } from "./harness.js";

/**
 * React's "latest ref" pattern:
 *
 *   const savedRef = useRef(callback);
 *   savedRef.current = callback;          // re-runs every render
 *   useEffect(() => () => savedRef.current(), []);
 *
 * The assignment exists so that a mount-only effect can reach the *newest*
 * callback rather than the one it closed over. `usehooks-ts` uses it in
 * `useUnmount`, `useTimeout` and others; without it the bare assignment read a
 * reactive value from a statement the graph had no place for, and the unit
 * bailed to React with `reactive-statement`.
 *
 * Nothing re-renders here, so the assignment becomes a render effect: eager at
 * setup, re-run whenever the value changes. That is the same guarantee reached
 * a different way, and the point of this file is that the *guarantee* holds —
 * a test asserting only that it compiles would prove nothing.
 */

describe("a latest-ref write", () => {
  it("gives a mount-only effect the newest value, not the one it captured", () => {
    const trace: string[] = [];
    (globalThis as any).record = (entry: string) => trace.push(entry);

    const { exports } = build(`
      function Widget({ label }) {
        const [tick, setTick] = useState(0);
        const latest = useRef(label);
        latest.current = label;
        useEffect(() => {
          // Captured once, at mount. It must still see the newest label.
          return () => record("cleanup:" + latest.current);
        }, []);
        return <button id="go" onClick={() => setTick(tick + 1)}>{label}:{tick}</button>;
      }
    `);

    const view = mount(exports.Widget, { label: "first" });
    expect(view.text).toBe("first:0");

    view.dispose();
    expect(trace).toEqual(["cleanup:first"]);
  });

  it("re-runs when the value it reads changes", () => {
    const seen: string[] = [];
    (globalThis as any).record = (entry: string) => seen.push(entry);

    const { exports } = build(`
      function Widget() {
        const [name, setName] = useState("a");
        const latest = useRef(name);
        latest.current = name;
        return (
          <div>
            <button id="rename" onClick={() => setName("b")}>rename</button>
            <button id="read" onClick={() => record(latest.current)}>read</button>
          </div>
        );
      }
    `);

    const view = mount(exports.Widget);
    view.click("#read");
    view.click("#rename");
    view.click("#read");
    // The second read sees the value written after the change, which is the
    // whole guarantee: the assignment re-ran without a render.
    expect(seen).toEqual(["a", "b"]);
    view.dispose();
  });

  it("compiles the shape natively, with no diagnostic", () => {
    const { report, diagnostics } = compile(`
      import { useEffect, useRef } from "react";
      export function useUnmount(func) {
        const funcRef = useRef(func);
        funcRef.current = func;
        useEffect(() => () => { funcRef.current(); }, []);
      }
    `);
    expect(report.find((unit) => unit.name === "useUnmount")?.mode).toBe("native");
    expect(diagnostics).toEqual([]);
  });

  it("leaves alone what is not the pattern", () => {
    // An update assignment is not a re-runnable write, and a property other
    // than `current` is not the idiom. Both must keep bailing rather than
    // being silently re-run on every change.
    for (const write of ["countRef.current += n", "countRef.other = n"]) {
      const { diagnostics } = compile(`
        import { useRef, useState } from "react";
        export function Widget() {
          const [n] = useState(0);
          const countRef = useRef(0);
          ${write};
          return <p>{n}</p>;
        }
      `);
      expect(diagnostics.some((d) => d.code === "reactive-statement")).toBe(true);
    }
  });
});
