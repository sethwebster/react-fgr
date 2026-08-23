import { describe, expect, it } from "vitest";
import { differential, runFgr, runReact } from "./engines.js";
import { build } from "../harness.js";

/**
 * Phase 8 changed what compiled code does, and its own tests asserted the
 * result against an expectation rather than against React. That is the gap this
 * file closes: every shape Phase 8 taught the compiler is run under React 19
 * and under the compiled runtime, and the two are compared.
 *
 * The distinction matters because a Phase 8 claim was already withdrawn for
 * exactly this reason — a divergence I measured against a hand-written version
 * of React's behaviour rather than against React.
 *
 * Each case also asserts the unit compiled `native`. Without that a bailout
 * would run the fixture on React in both engines and every comparison would
 * pass while proving nothing.
 */

const native = (source: string, ...names: string[]) => {
  const { report } = build(source);
  for (const name of names) {
    const unit = report.find((u) => u.name === name);
    expect(`${name}=${unit?.mode}`).toBe(`${name}=native`);
  }
};

describe("a hook called in statement position", () => {
  const SOURCE = `
    function useReporter(label, value) {
      useEffect(() => { record(label + ":" + value); });
    }
    function App() {
      const [n, setN] = useState(0);
      useReporter("n", n);
      return <button id="go" onClick={() => setN(n + 1)}>{n}</button>;
    }
  `;

  it("runs its effect on the same schedule React does", async () => {
    native(SOURCE, "useReporter", "App");
    const { react, fgr } = await differential(SOURCE, async (engine, trace) => {
      const mount = trace.take();
      await engine.click("#go");
      const afterClick = trace.take();
      await engine.click("#go");
      return { mount, afterClick, then: trace.take(), text: engine.text };
    });
    expect(fgr).toEqual(react);
  });
});

describe("a let narrowed by a guard", () => {
  const SOURCE = `
    function useLevel(options) {
      let { level = 10 } = options;
      if (capped) { level = 1; }
      return { level };
    }
    function App() {
      const [from, setFrom] = useState(undefined);
      const { level } = useLevel({ level: from });
      return (
        <div>
          <button id="set" onClick={() => setFrom(5)}>set</button>
          <button id="null" onClick={() => setFrom(null)}>null</button>
          <p id="out">{String(level)}</p>
        </div>
      );
    }
  `;

  it("folds to the same values React computes, guard off", async () => {
    native(SOURCE, "useLevel", "App");
    const { react, fgr } = await differential(
      SOURCE,
      async (engine) => {
        const initial = engine.find("#out").textContent;
        await engine.click("#set");
        const set = engine.find("#out").textContent;
        await engine.click("#null");
        return { initial, set, nulled: engine.find("#out").textContent };
      },
      { globals: () => ({ capped: false }) },
    );
    expect(fgr).toEqual(react);
    // The default is undefined-only, so an explicit null survives. Named here
    // rather than left implicit, because it is the part a `??` would break.
    expect(react).toEqual({ initial: "10", set: "5", nulled: "null" });
  });

  it("folds to the same values React computes, guard on", async () => {
    const { react, fgr } = await differential(
      SOURCE,
      async (engine) => {
        const initial = engine.find("#out").textContent;
        await engine.click("#set");
        return { initial, set: engine.find("#out").textContent };
      },
      { globals: () => ({ capped: true }) },
    );
    expect(fgr).toEqual(react);
    expect(react).toEqual({ initial: "1", set: "1" });
  });
});

describe("a conditional narrowing several lets", () => {
  const SOURCE = `
    function useWarmth(count) {
      let level = 0;
      let color = "#cold";
      if (count >= 20) { level = 2; color = "#hot"; }
      else if (count >= 10) { level = 1; color = "#hot"; }
      return { level, color };
    }
    function App() {
      const [count, setCount] = useState(0);
      const { level, color } = useWarmth(count);
      useEffect(() => { record("level:" + level); }, [level]);
      useEffect(() => { record("color:" + color); }, [color]);
      return (
        <div>
          <button id="warm" onClick={() => setCount(10)}>warm</button>
          <button id="hot" onClick={() => setCount(20)}>hot</button>
          <button id="cold" onClick={() => setCount(0)}>cold</button>
          <p id="out">{level}/{color}</p>
        </div>
      );
    }
  `;

  it("agrees with React on every arm of the chain, and on which value changed", async () => {
    native(SOURCE, "useWarmth", "App");
    const { react, fgr } = await differential(SOURCE, async (engine, trace) => {
      const steps: Array<{ out: string; effects: string[] }> = [
        { out: engine.find("#out").textContent!, effects: trace.take() },
      ];
      for (const id of ["#warm", "#hot", "#cold", "#hot"]) {
        await engine.click(id);
        steps.push({ out: engine.find("#out").textContent!, effects: trace.take() });
      }
      return steps;
    });
    expect(fgr).toEqual(react);
    // Named rather than left implicit: the fall-through keeps the declared
    // initializers, and warm -> hot changes the level while the colour holds,
    // so React's own dep comparison re-runs one effect and not the other.
    expect(react[0]).toEqual({ out: "0/#cold", effects: ["level:0", "color:#cold"] });
    expect(react[2]).toEqual({ out: "2/#hot", effects: ["level:2"] });
    expect(react[3]).toEqual({ out: "0/#cold", effects: ["level:0", "color:#cold"] });
  });

  it("agrees with React when an else covers every path", async () => {
    const ELSE = `
      function useBand(n) {
        let band = "none";
        let weight = 0;
        if (n > 10) { band = "high"; weight = 3; } else { band = "low"; weight = 1; }
        return { band, weight };
      }
      function App() {
        const [n, setN] = useState(0);
        const { band, weight } = useBand(n);
        return <div><button id="b" onClick={() => setN(50)}>b</button><p id="out">{band}/{weight}</p></div>;
      }
    `;
    native(ELSE, "useBand", "App");
    const { react, fgr } = await differential(ELSE, async (engine) => {
      const initial = engine.find("#out").textContent;
      await engine.click("#b");
      return { initial, raised: engine.find("#out").textContent };
    });
    expect(fgr).toEqual(react);
    expect(react).toEqual({ initial: "low/1", raised: "high/3" });
  });
});

describe("a default in a destructuring of a reactive value", () => {
  const SOURCE = `
    function useBox(options) {
      const { size = "medium", tone } = options;
      return { size, tone };
    }
    function App() {
      const [size, setSize] = useState(undefined);
      const { size: out, tone } = useBox({ size, tone: "warm" });
      return (
        <div>
          <button id="set" onClick={() => setSize("large")}>set</button>
          <button id="null" onClick={() => setSize(null)}>null</button>
          <p id="out">{String(out)}/{tone}</p>
        </div>
      );
    }
  `;

  it("re-checks the default exactly when React does", async () => {
    native(SOURCE, "useBox", "App");
    const { react, fgr } = await differential(SOURCE, async (engine) => {
      const initial = engine.find("#out").textContent;
      await engine.click("#set");
      const set = engine.find("#out").textContent;
      await engine.click("#null");
      return { initial, set, nulled: engine.find("#out").textContent };
    });
    expect(fgr).toEqual(react);
    expect(react).toEqual({ initial: "medium/warm", set: "large/warm", nulled: "null/warm" });
  });
});

describe("useState destructuring its value", () => {
  const SOURCE = `
    function App() {
      const [{ width, height }, setSize] = useState({ width: 1, height: 2 });
      return (
        <div>
          <button id="go" onClick={() => setSize({ width: 10, height: 20 })}>go</button>
          <p id="out">{width}x{height}</p>
        </div>
      );
    }
  `;

  it("moves both fields together, as React does", async () => {
    native(SOURCE, "App");
    const { react, fgr } = await differential(SOURCE, async (engine) => {
      const initial = engine.find("#out").textContent;
      await engine.click("#go");
      return { initial, after: engine.find("#out").textContent };
    });
    expect(fgr).toEqual(react);
    expect(react).toEqual({ initial: "1x2", after: "10x20" });
  });
});

/**
 * Two things Phase 8 shipped that only differed from React in the presence of a
 * side effect, so no value comparison could have caught them. Both are fixed;
 * these hold the fix.
 */
describe("evaluation, not just values", () => {
  /** The outcome only, so the two engines' results are directly comparable. */
  const arm = async (factory: () => Promise<any>) => {
    try {
      const engine = await factory();
      const out = engine.query("#out")?.textContent ?? "(none)";
      await engine.unmount();
      return out;
    } catch {
      return "threw";
    }
  };

  const FOLD = `
    function useLevel(options) {
      let { level = 10 } = options;
      if (capped) { level = 1; }
      return { level };
    }
    function App() {
      const { level } = useLevel(source);
      return <p id="out">{String(level)}</p>;
    }
  `;

  it("evaluates a folded initializer even when the guard is taken", async () => {
    // React runs the destructuring whether or not the guard fires. A fold to a
    // plain conditional skipped it, so `options` being null returned the
    // guard's value where React threw — hiding a caller's mistake.
    Object.assign(globalThis, { capped: true, source: null });
    expect(await arm(() => runFgr(FOLD))).toBe(await arm(() => runReact(FOLD)));
    expect(await arm(() => runFgr(FOLD))).toBe("threw");

    Object.assign(globalThis, { capped: true, source: { level: 7 } });
    expect(await arm(() => runFgr(FOLD))).toBe(await arm(() => runReact(FOLD)));
    expect(await arm(() => runFgr(FOLD))).toBe("1");
  });

  it("reads a defaulted property once, as React does", async () => {
    const SOURCE = `
      function useBox(options) {
        const { size = "medium" } = options;
        return { size };
      }
      function App() {
        const { size } = useBox(probe);
        return <p id="out">{String(size)}</p>;
      }
    `;
    // A getter that counts. `value === undefined ? d : value` reads twice.
    const counted = () => {
      let reads = 0;
      return { obj: { get size() { reads++; return "big"; } }, reads: () => reads };
    };
    const r = counted();
    (globalThis as any).probe = r.obj;
    const reactOut = await arm(() => runReact(SOURCE));
    const f = counted();
    (globalThis as any).probe = f.obj;
    expect(await arm(() => runFgr(SOURCE))).toBe(reactOut);
    expect(reactOut).toBe("big");
    expect(f.reads()).toBe(r.reads());
    expect(f.reads()).toBe(1);
  });
});

describe("a throwing argument guard", () => {
  const SOURCE = `
    function useChecked(value) {
      if (typeof value !== "number") {
        throw new Error("guard");
      }
      const scaled = value.toFixed(2);
      return { scaled };
    }
    function Panel() {
      const [value, setValue] = useState(1);
      const { scaled } = useChecked(value);
      return <button id="go" onClick={() => setValue("bad")}>{scaled}</button>;
    }
    function App() {
      return (
        <ErrorBoundary fallback={<p id="fb">refused</p>} onError={(e) => record("caught:" + e.message)}>
          <Panel />
        </ErrorBoundary>
      );
    }
  `;

  it("reaches the boundary with the same error React reports, when the argument goes bad after setup", async () => {
    native(SOURCE, "useChecked", "Panel");
    const { react, fgr } = await differential(SOURCE, async (engine, trace) => {
      trace.take();
      await engine.click("#go");
      return { caught: trace.take(), fallback: engine.query("#fb")?.textContent ?? null };
    });
    // The guard wins the race, which the README's first version of this
    // divergence got wrong: it claimed a derived value could recompute first
    // and hand the boundary a different error. It cannot. React's error is the
    // first one here too.
    expect(fgr.caught[0]).toBe("caught:guard");
    expect(react.caught).toEqual(["caught:guard"]);

    // What does diverge is how many times the boundary hears about it. The
    // guard has no dependency edge to the bindings below it, so those still
    // evaluate against the invalid argument and throw on their own. React
    // abandons the render at the guard and never reaches them.
    expect(fgr.caught).toEqual(["caught:guard", "caught:value(...).toFixed is not a function"]);

    // The end state a user sees is the same, which is why this is a line in the
    // README rather than a defect: same fallback, subtree torn down either way.
    expect(fgr.fallback).toBe(react.fallback);
    expect(fgr.fallback).toBe("refused");
  });

  it("does not fire the boundary twice when nothing below the guard touches the bad value", async () => {
    const SAFE = `
      function useChecked(value) {
        if (typeof value !== "number") {
          throw new Error("guard");
        }
        return { label: "ok" };
      }
      function Panel() {
        const [value, setValue] = useState(1);
        const { label } = useChecked(value);
        return <button id="go" onClick={() => setValue("bad")}>{label}</button>;
      }
      function App() {
        return (
          <ErrorBoundary fallback={<p id="fb">refused</p>} onError={(e) => record("caught:" + e.message)}>
            <Panel />
          </ErrorBoundary>
        );
      }
    `;
    native(SAFE, "useChecked", "Panel");
    const { react, fgr } = await differential(SAFE, async (engine, trace) => {
      trace.take();
      await engine.click("#go");
      return { caught: trace.take(), fallback: engine.query("#fb")?.textContent ?? null };
    });
    // Bounds the divergence above: the extra report comes from the binding
    // below the guard, not from the guard being reported twice.
    expect(fgr).toEqual(react);
    expect(react.caught).toEqual(["caught:guard"]);
  });
});

describe("a block-bodied map callback with computed constants", () => {
  // The everyday nav idiom, found verbatim in the first real Next app tested:
  // a keyed `.map()` whose callback derives values before returning JSX. The
  // derived const must stay reactive per row — the active row has to move.
  const SOURCE = `
    function App() {
      const [pathname, setPathname] = useState("/");
      const links = [
        { name: "Home", href: "/" },
        { name: "Letters", href: "/letters/1" },
        { name: "About", href: "/about" },
      ];
      return (
        <div>
          <button id="go" onClick={() => setPathname("/letters/1")}>go</button>
          <nav>
            {links.map((link) => {
              const isActive = pathname === link.href || (link.href !== "/" && pathname.startsWith(link.href));
              const label = link.name.toUpperCase();
              return (
                <a key={link.href} data-href={link.href} className={isActive ? "on" : "off"}>
                  {label}
                </a>
              );
            })}
          </nav>
        </div>
      );
    }
  `;

  it("derives per-row values and moves the active row when state changes", async () => {
    native(SOURCE, "App");
    const { react, fgr } = await differential(SOURCE, async (engine) => {
      const classes = () =>
        [...engine.find("nav").querySelectorAll("a")].map(
          (a) => `${a.getAttribute("data-href")}:${a.className}:${a.textContent}`,
        );
      const before = classes();
      await engine.click("#go");
      return { before, after: classes() };
    });
    expect(fgr).toEqual(react);
    expect(react.before).toEqual(["/:on:HOME", "/letters/1:off:LETTERS", "/about:off:ABOUT"]);
    expect(react.after).toEqual(["/:off:HOME", "/letters/1:on:LETTERS", "/about:off:ABOUT"]);
  });
});
