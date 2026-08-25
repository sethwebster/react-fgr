import { describe, expect, it } from "vitest";
import { differential } from "./engines.js";

/**
 * The largest claim in `reviews/STATUS.md` — state, context, refs, `useReducer`,
 * `useMemo`/`useCallback`, `useSyncExternalStore`, `useId`,
 * `useImperativeHandle` — rested on `test/semantics.test.ts` and
 * `test/compile.test.ts`, neither of which runs React. That is the shape the
 * `onChange` fault had: a claim believed correct because our own output was the
 * only thing it was compared against.
 *
 * These run the same fixture under React 19 and under the compiled runtime and
 * compare the trace and the DOM. Where a value cannot match by construction it
 * is compared structurally and the reason is named.
 */

describe("state and reducers", () => {
  it("batches within a handler and settles on the same value React does", async () => {
    const { react, fgr } = await differential(
      `
      function App() {
        const [n, setN] = useState(0);
        const [log, dispatch] = useReducer((s, a) => (a === "reset" ? [] : [...s, a]), []);
        const bump = () => { setN(n + 1); setN((c) => c + 1); dispatch("bump"); };
        useEffect(() => { record("effect:" + n); }, [n]);
        return <div><button id="b" onClick={bump}>{n}</button><p id="log">{log.join(",")}</p></div>;
      }
      `,
      async (engine, trace) => {
        const mount = trace.take();
        await engine.click("#b");
        const first = trace.take();
        await engine.click("#b");
        return { mount, first, second: trace.take(), text: engine.find("#b").textContent, log: engine.find("#log").textContent };
      },
    );
    expect(fgr).toEqual(react);
  });

  it("takes a lazy initializer once", async () => {
    const { react, fgr } = await differential(
      `
      function App() {
        const [n, setN] = useState(() => { record("init"); return 5; });
        return <button id="b" onClick={() => setN(n + 1)}>{n}</button>;
      }
      `,
      async (engine, trace) => {
        const mount = trace.take();
        await engine.click("#b");
        return { mount, afterClick: trace.take(), text: engine.text };
      },
    );
    expect(fgr).toEqual(react);
  });
});

describe("context", () => {
  it("gives the nearest provider's value, and updates consumers on change", async () => {
    const { react, fgr } = await differential(
      `
      const Theme = createContext("base");
      function Badge({ id }) { const v = useContext(Theme); return <span id={id}>{v}</span>; }
      function App() {
        const [theme, setTheme] = useState("dark");
        return (
          <Theme.Provider value={theme}>
            <button id="b" onClick={() => setTheme("light")}>go</button>
            <Theme.Provider value="inner"><Badge id="inner" /></Theme.Provider>
            <Badge id="outer" />
          </Theme.Provider>
        );
      }
      `,
      async (engine) => {
        const before = { inner: engine.find("#inner").textContent, outer: engine.find("#outer").textContent };
        await engine.click("#b");
        return { before, inner: engine.find("#inner").textContent, outer: engine.find("#outer").textContent };
      },
    );
    expect(fgr).toEqual(react);
  });
});

describe("refs and useImperativeHandle", () => {
  it("exposes the handle a parent calls, and keeps a ref out of the graph", async () => {
    const { react, fgr } = await differential(
      `
      const Field = forwardRef(function Field(props, ref) {
        const [v, setV] = useState("a");
        useImperativeHandle(ref, () => ({ shout: () => v.toUpperCase(), bump: () => setV(v + "!") }), [v]);
        return <p id="v">{v}</p>;
      });
      function App() {
        const handle = useRef(null);
        const clicks = useRef(0);
        return (
          <div>
            <Field ref={handle} />
            <button id="shout" onClick={() => record(handle.current.shout())}>shout</button>
            <button id="bump" onClick={() => { handle.current.bump(); clicks.current += 1; record("clicks:" + clicks.current); }}>bump</button>
          </div>
        );
      }
      `,
      async (engine, trace) => {
        trace.take();
        await engine.click("#shout");
        await engine.click("#bump");
        await engine.click("#shout");
        return { trace: trace.take(), v: engine.find("#v").textContent };
      },
    );
    expect(fgr).toEqual(react);
  });
});

describe("useSyncExternalStore", () => {
  it("reads the store, subscribes, and re-reads on notification", async () => {
    const { react, fgr } = await differential(
      `
      function App() {
        const value = useSyncExternalStore(store.subscribe, store.read);
        return <div><button id="b" onClick={() => store.bump()}>go</button><p id="v">{value}</p></div>;
      }
      `,
      async (engine, trace) => {
        trace.take();
        await engine.click("#b");
        await engine.click("#b");
        return { trace: trace.take(), v: engine.find("#v").textContent };
      },
      {
        globals: () => {
          let value = 0;
          const listeners = new Set<() => void>();
          return {
            store: {
              read: () => value,
              subscribe: (fn: () => void) => { listeners.add(fn); (globalThis as any).record("subscribe"); return () => listeners.delete(fn); },
              bump: () => { value += 1; for (const fn of listeners) fn(); },
            },
          };
        },
      },
    );
    expect(fgr).toEqual(react);
  });
});

describe("useMemo and useCallback", () => {
  const SOURCE = `
    function App() {
      const [n, setN] = useState(0);
      const [other, setOther] = useState(0);
      const derived = useMemo(() => { record("memo:" + n); return n * 2; }, [n]);
      const cb = useCallback(() => record("cb:" + n), [n]);
      useEffect(() => { record("cb-identity-changed"); }, [cb]);
      return (
        <div>
          <button id="n" onClick={() => setN(n + 1)}>n</button>
          <button id="o" onClick={() => setOther(other + 1)}>o</button>
          <button id="run" onClick={cb}>run</button>
          <p id="d">{derived}</p>
        </div>
      );
    }
  `;

  const drive = () =>
    differential(
      SOURCE,
      async (engine, trace) => {
        const mount = trace.take();
        await engine.click("#o");
        const afterOther = trace.take();
        await engine.click("#n");
        const afterN = trace.take();
        await engine.click("#run");
        return { mount, afterOther, afterN, afterRun: trace.take(), d: engine.find("#d").textContent };
      },
      { compat: { App: ["useCallback-identity"] } },
    );

  it("recomputes a memo exactly when React does, and not on an unrelated update", async () => {
    const { react, fgr } = await drive();
    expect(fgr.mount.filter((e) => e.startsWith("memo:"))).toEqual(react.mount.filter((e) => e.startsWith("memo:")));
    expect(fgr.afterOther).toEqual(react.afterOther);
    expect(fgr.afterN.filter((e) => e.startsWith("memo:"))).toEqual(react.afterN.filter((e) => e.startsWith("memo:")));
    expect(react.afterOther).toEqual([]);
    expect(react.afterN.filter((e) => e.startsWith("memo:"))).toEqual(["memo:1"]);
    expect(fgr.d).toBe(react.d);
  });

  it("calls the callback with the current value, which is what an identity change exists to guarantee", async () => {
    const { react, fgr } = await drive();
    expect(fgr.afterRun).toEqual(react.afterRun);
    expect(react.afterRun).toEqual(["cb:1"]);
  });

  it("does not change a callback's identity when its dependencies change, unlike React", async () => {
    const { react, fgr } = await drive();
    const identity = (trace: string[]) => trace.filter((e) => e === "cb-identity-changed").length;

    // React returns a new function when `[n]` changes, so an Effect keyed on it
    // re-runs. A compiled callback is created once and reads `n` through the
    // graph, so its identity is stable for the life of the component.
    expect(identity(react.mount)).toBe(1);
    expect(identity(react.afterN)).toBe(1);
    expect(identity(fgr.mount)).toBe(1);
    expect(identity(fgr.afterN)).toBe(0);

    // The bound that makes this safe rather than merely different: the reason
    // React changes the identity is to stop a stale closure being called, and
    // the assertion above shows ours is never stale. The end state agrees; only
    // the number of Effect invocations differs, which the README's
    // render-count-agnostic entry already covers.
    expect(fgr.afterRun).toEqual(react.afterRun);
  });

  it("pins React's mount closure against the compiled live read for []", async () => {
    const { react, fgr } = await differential(
      `
      function App() {
        const [n, setN] = useState(0);
        const callback = useCallback(() => record("cb:" + n), []);
        return <div>
          <button id="increment" onClick={() => setN(n + 1)}>increment</button>
          <button id="run" onClick={callback}>run</button>
        </div>;
      }
      `,
      async (engine, trace) => {
        trace.take();
        await engine.click("#increment");
        await engine.click("#run");
        return trace.take();
      },
      { compat: { App: ["callback-deps-inferred"] } },
    );
    expect(react).toEqual(["cb:0"]);
    expect(fgr).toEqual(["cb:1"]);
  });

  it("pins React's partial refresh window for a nonempty array with an omitted read", async () => {
    const { react, fgr } = await differential(
      `
      function App() {
        const [a, setA] = useState(0);
        const [b, setB] = useState(0);
        const callback = useCallback(() => record("cb:" + b), [a]);
        return <div>
          <button id="a" onClick={() => setA(a + 1)}>a</button>
          <button id="b" onClick={() => setB(b + 1)}>b</button>
          <button id="run" onClick={callback}>run</button>
        </div>;
      }
      `,
      async (engine, trace) => {
        trace.take();
        await engine.click("#b");
        await engine.click("#run");
        const beforeWrittenChange = trace.take();
        await engine.click("#a");
        await engine.click("#run");
        return { beforeWrittenChange, afterWrittenChange: trace.take() };
      },
      { compat: { App: ["callback-deps-inferred", "useCallback-identity"] } },
    );
    expect(react).toEqual({ beforeWrittenChange: ["cb:0"], afterWrittenChange: ["cb:1"] });
    expect(fgr).toEqual({ beforeWrittenChange: ["cb:1"], afterWrittenChange: ["cb:1"] });
  });
});

describe("useId", () => {
  it("gives each call a distinct id, stable across updates, and matches label to input", async () => {
    const { react, fgr } = await differential(
      `
      function Field({ label, slot }) {
        const id = useId();
        const helpId = useId();
        return (
          <p id={slot} data-id={id} data-help={helpId}>
            <label htmlFor={id}>{label}</label>
            <input aria-describedby={helpId} id={id} />
            <span id={helpId}>help</span>
          </p>
        );
      }
      function App() {
        const [n, setN] = useState(0);
        return <div><button id="go" onClick={() => setN(n + 1)}>{n}</button><Field label="a" slot="one" /><Field label="b" slot="two" /></div>;
      }
      `,
      async (engine) => {
        // The id strings differ by design: React's are `:r0:`, ours are tree
        // paths. What must match is that every one is distinct, every reference
        // resolves, and none of them moves on an update.
        const read = (slot: string) => {
          const box = engine.find(`#${slot}`);
          const id = box.getAttribute("data-id") ?? "";
          const help = box.getAttribute("data-help") ?? "";
          return { id, help };
        };
        const shape = () =>
          ["one", "two"].map((slot) => {
            const { id, help } = read(slot);
            const box = engine.find(`#${slot}`);
            return {
              nonEmpty: id.length > 0 && help.length > 0,
              distinct: id !== help,
              labelled: box.innerHTML.includes(`for="${id}"`),
              described: box.innerHTML.includes(`aria-describedby="${help}"`),
            };
          });
        const before = shape();
        const ids = ["one", "two"].map((slot) => read(slot).id);
        const helps = ["one", "two"].map((slot) => read(slot).help);
        await engine.click("#go");
        const after = ["one", "two"].map((slot) => read(slot).id);
        return { before, shape: shape(), allDistinct: new Set([...ids, ...helps]).size === 4, stable: ids.join() === after.join() };
      },
    );
    expect(fgr).toEqual(react);
    expect(react).toEqual({
      before: [
        { nonEmpty: true, distinct: true, labelled: true, described: true },
        { nonEmpty: true, distinct: true, labelled: true, described: true },
      ],
      shape: [
        { nonEmpty: true, distinct: true, labelled: true, described: true },
        { nonEmpty: true, distinct: true, labelled: true, described: true },
      ],
      allDistinct: true,
      stable: true,
    });
  });
});
