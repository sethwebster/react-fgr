import { describe, expect, it } from "vitest";
import { differential } from "./engines.js";

/**
 * React-vs-FGR differential traces. Every `it` runs the same fixture under
 * React 19 and react-fgr and asserts the two produce the same observable
 * sequence and DOM. Where React's behaviour is only "current implementation"
 * rather than documented contract, the case says so.
 */

/**
 * Fixtures are written render-count-agnostic: explicit dependency arrays and
 * stable ref callbacks. React re-runs a no-deps Effect and re-attaches an
 * inline ref callback on every parent render; the compiled runtime has no
 * re-renders, so those React behaviours are the model boundary, not a target.
 */
const HOOK_ORDER = `
  function Child({ id }) {
    useInsertionEffect(() => { record("insertion:setup:" + id); return () => record("insertion:cleanup:" + id); }, [id]);
    useLayoutEffect(() => { record("layout:setup:" + id); return () => record("layout:cleanup:" + id); }, [id]);
    useEffect(() => { record("passive:setup:" + id); return () => record("passive:cleanup:" + id); }, [id]);
    const ref = useCallback((el) => { record("ref:" + (el ? "attach:" : "detach:") + id + (el ? ":" + el.isConnected : "")); }, [id]);
    return <span ref={ref}>{id}</span>;
  }
  function App() {
    const [show, setShow] = useState(true);
    const [tick, setTick] = useState(0);
    useLayoutEffect(() => { record("layout:setup:app:" + tick); return () => record("layout:cleanup:app:" + tick); }, [tick]);
    useEffect(() => { record("passive:setup:app:" + tick); return () => record("passive:cleanup:app:" + tick); }, [tick]);
    return (
      <div>
        <button id="toggle" onClick={() => setShow(!show)}>toggle</button>
        <button id="tick" onClick={() => setTick(tick + 1)}>tick</button>
        {show ? <><Child id="a" /><Child id="b" /></> : null}
      </div>
    );
  }
`;

describe("differential: effect phases", () => {
  it("mount, dependency update, and conditional deletion produce React's trace", async () => {
    const results = await differential(
      HOOK_ORDER,
      async (engine, trace) => {
        const mount = trace.take();
        await engine.click("#tick");
        const update = trace.take();
        await engine.click("#toggle");
        const deletion = trace.take();
        const html = engine.html;
        await engine.click("#toggle");
        const remount = trace.take();
        return { mount, update, deletion, html, remount };
      },
      { compat: { Child: ["useCallback-identity"] } },
    );
    expect(results.fgr).toEqual(results.react);
    // Documented contract: layout before passive; refs attach after DOM insertion.
    expect(results.react.mount).toEqual([
      "insertion:setup:a",
      "insertion:setup:b",
      "ref:attach:a:true",
      "layout:setup:a",
      "ref:attach:b:true",
      "layout:setup:b",
      "layout:setup:app:0",
      "passive:setup:a",
      "passive:setup:b",
      "passive:setup:app:0",
    ]);
  });

  it("root unmount runs deletion cleanup in React's order", async () => {
    const results = await differential(
      HOOK_ORDER,
      async (engine, trace) => {
        trace.take();
        await engine.unmount();
        return trace.take();
      },
      { compat: { Child: ["useCallback-identity"] } },
    );
    expect(results.fgr).toEqual(results.react);
  });
});

const KEYED_ROWS = `
  function Row({ id, onRemove }) {
    const [count, setCount] = useState(0);
    useLayoutEffect(() => () => record("layout:cleanup:" + id), []);
    useEffect(() => () => record("passive:cleanup:" + id), []);
    return (
      <li id={"row-" + id}>
        <button className="inc" onClick={() => setCount(count + 1)}>{count}</button>
        <button className="rm" onClick={() => { setCount(count + 1); onRemove(id); }}>x</button>
      </li>
    );
  }
  function App() {
    const [rows, setRows] = useState([1, 2, 3]);
    return <ul>{rows.map((id) => <Row key={id} id={id} onRemove={(gone) => setRows(rows.filter((r) => r !== gone))} />)}</ul>;
  }
`;

describe("differential: keyed rows", () => {
  it("removing a row in the same batch as its own state update leaves no zombie work", async () => {
    const results = await differential(KEYED_ROWS, async (engine, trace) => {
      await engine.click("#row-2 .inc");
      const bumped = engine.find("#row-2 .inc").textContent;
      await engine.click("#row-2 .rm");
      return { bumped, trace: trace.take(), html: engine.html };
    });
    expect(results.fgr).toEqual(results.react);
    expect(results.react.html).toBe(
      '<ul><li id="row-1"><button class="inc">0</button><button class="rm">x</button></li><li id="row-3"><button class="inc">0</button><button class="rm">x</button></li></ul>',
    );
  });
});

const EFFECT_WRITES = `
  function App() {
    const [count, setCount] = useState(0);
    const [mirror, setMirror] = useState(-1);
    useLayoutEffect(() => { record("layout:" + count + ":" + mirror); if (mirror !== count) setMirror(count); }, [count, mirror]);
    useEffect(() => { record("passive:" + count + ":" + mirror); }, [count, mirror]);
    return <button onClick={() => setCount(count + 1)}>{count}:{mirror}</button>;
  }
`;

describe("differential: state written from effects", () => {
  it("a layout effect write is folded before passive effects observe it", async () => {
    const results = await differential(EFFECT_WRITES, async (engine, trace) => {
      const mount = trace.take();
      await engine.click("button");
      return { mount, update: trace.take(), text: engine.text };
    });
    // Contract shared by both engines: the layout Effect for a state precedes
    // the passive Effect for that state, and the final DOM agrees.
    expect(results.react).toEqual({
      mount: ["layout:0:-1", "passive:0:-1", "layout:0:0", "passive:0:0"],
      update: ["layout:1:0", "passive:1:0", "layout:1:1", "passive:1:1"],
      text: "1:1",
    });
    // Known divergence: React re-renders and runs the passive Effect for the
    // intermediate state as well; the fine-grained runtime has no snapshots,
    // so one passive run observes the final state.
    expect(results.fgr).toEqual({
      mount: ["layout:0:-1", "layout:0:0", "passive:0:0"],
      update: ["layout:1:0", "layout:1:1", "passive:1:1"],
      text: "1:1",
    });
  });
});

const EXTERNAL_STORE = `
  function Consumer({ id }) {
    const value = useSyncExternalStore(store.subscribe, store.get);
    useLayoutEffect(() => { record("layout:" + id + ":" + value); }, [value]);
    return <span id={id}>{value}</span>;
  }
  function App() {
    const [show, setShow] = useState(true);
    return (
      <div>
        <button onClick={() => { setShow(false); store.set(store.get() + 1); }}>go</button>
        {show ? <Consumer id="inner" /> : null}
        <Consumer id="outer" />
      </div>
    );
  }
`;

describe("differential: external store", () => {
  it("a store update racing an ancestor deletion never runs the deleted consumer", async () => {
    const results = await differential(
      EXTERNAL_STORE,
      async (engine, trace) => {
        trace.take();
        await engine.click("button");
        return { trace: trace.take(), html: engine.html };
      },
      {
        globals: () => {
          let value = 0;
          const listeners = new Set<() => void>();
          return {
            store: {
              get: () => value,
              set: (next: number) => {
                value = next;
                for (const listener of listeners) listener();
              },
              subscribe: (listener: () => void) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
              },
            },
          };
        },
      },
    );
    expect(results.fgr).toEqual(results.react);
  });
});
