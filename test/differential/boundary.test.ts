import { describe, expect, it } from "vitest";
import { differential } from "./engines.js";

/**
 * The component boundary contract: what a parent passes must be what the
 * child reads, whatever names each side uses and however the value is shaped.
 */

const ALIASED = `
  function Child({ value: label, onPick: pick, format, size: s = 3 }) {
    return <p className="out" onClick={() => pick(label)}>{format(label)}:{s}</p>;
  }
  function App() {
    const [n, setN] = useState(0);
    return (
      <div>
        <button id="inc" onClick={() => setN(n + 1)}>+</button>
        <Child value={"v" + n} onPick={(v) => record("pick:" + v)} format={(x) => x.toUpperCase()} />
        {n > 0 ? <Child value="ok" onPick={() => {}} format={(x) => x + n} size={n} /> : null}
      </div>
    );
  }
`;

const REVERSED_HOOKS = `
  function useC() {
    const { v, inc } = useA();
    return { doubled: v * 2, inc };
  }
  function useA() {
    const [x, setX] = useB();
    return { v: x + 1, inc: () => setX(x + 1) };
  }
  function useB() {
    const [n, setN] = useState(1);
    return [n, setN];
  }
  function App() {
    const { doubled, inc } = useC();
    return <button id="inc" onClick={inc}>{doubled}</button>;
  }
`;

const BRIDGED = `
  function Child({ label, onPick, children }) {
    return (
      <div>
        <span id="label">{label ?? "none"}</span>
        <button id="pick" onClick={() => onPick?.("x")}>pick</button>
        <section id="kids">{children}</section>
      </div>
    );
  }
  function App() {
    const [step, setStep] = useState(0);
    const pick = (v) => record("pick:" + v);
    return (
      <div>
        <button id="next" onClick={() => setStep(step + 1)}>next</button>
        {step === 0 ? <Child onPick={pick} />
          : step === 1 ? <Child onPick={pick} label="added" />
          : step === 2 ? <Child label="added" />
          : <Child label="added"><em>kid</em></Child>}
      </div>
    );
  }
`;

describe("differential: component boundary", () => {
  it("aliased destructuring reads the parent's key; function-valued props are called by the child", async () => {
    const { react, fgr } = await differential(ALIASED, async (engine, trace) => {
      const before = engine.text;
      await engine.click(".out");
      await engine.click("#inc");
      await engine.click("#inc");
      const after = engine.text;
      await engine.click(".out");
      return { before, after, trace: trace.take() };
    });
    expect(fgr).toEqual(react);
    expect(react.before).toBe("+V0:3");
    expect(react.after).toBe("+V2:3ok2:2");
    expect(react.trace).toEqual(["pick:v0", "pick:v2"]);
  });

  it("a custom-hook chain declared in reverse order keeps every value's role", async () => {
    const { react, fgr } = await differential(REVERSED_HOOKS, async (engine) => {
      const before = engine.text;
      await engine.click("#inc");
      await engine.click("#inc");
      return { before, after: engine.text };
    });
    expect(fgr).toEqual(react);
    expect(react).toEqual({ before: "4", after: "8" });
  });

  it("the bridge follows props the parent adds, handlers it removes, and children it toggles", async () => {
    const results = await differential(
      BRIDGED,
      async (engine, trace) => {
        const steps: Array<{ label: string; kids: string | null; trace: string[] }> = [];
        for (let step = 0; step < 4; step++) {
          if (step > 0) await engine.click("#next");
          await engine.click("#pick");
          steps.push({
            label: engine.find("#label").textContent ?? "",
            kids: engine.query("#kids em")?.textContent ?? null,
            trace: trace.take(),
          });
        }
        return steps;
      },
      { bridged: ["Child"] },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.bridge).toEqual(results.react);
    expect(results.react.map((s) => s.label)).toEqual(["none", "added", "added", "added"]);
    expect(results.react.map((s) => s.kids)).toEqual([null, null, null, "kid"]);
    expect(results.react.map((s) => s.trace)).toEqual([["pick:x"], ["pick:x"], [], []]);
  });
});
