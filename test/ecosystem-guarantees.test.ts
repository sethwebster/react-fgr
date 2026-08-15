/**
 * The two guarantees the ecosystem apps must actually *prove*, not just pass:
 *
 * NO TEARING — every observer of a value that crosses the library boundary
 *   sees the same version at every observable instant. Proved by placing two
 *   independent readers of the same source (one compiled-native, one through
 *   the library hook), instrumenting every effect that runs during an update,
 *   and asserting no effect ever observed the two disagreeing.
 *
 * NO DEOPT — a compiled component's function runs once, and an update touches
 *   a bounded number of graph nodes: no silent fallback to whole-component
 *   re-execution, no O(components) fan-out. Proved with component-call
 *   counters and the runtime's effect counter around each interaction.
 */

import { describe, expect, it } from "vitest";
import { buildWithModules, mount, tick, measure } from "./harness.js";
import * as zustand from "zustand";
import * as jotai from "jotai";
import * as rtk from "@reduxjs/toolkit";
import * as reactRedux from "react-redux";
import * as reactQuery from "@tanstack/react-query";
import * as router from "react-router-dom";

/** Runs an update and returns every (a, b) pair any effect observed during it. */
function observed(): { pairs: Array<[unknown, unknown]>; record: (a: unknown, b: unknown) => void } {
  const pairs: Array<[unknown, unknown]> = [];
  return { pairs, record: (a, b) => pairs.push([a, b]) };
}

describe("no tearing", () => {
  it("zustand: a native useSyncExternalStore reader and an adapter reader never disagree", async () => {
    const store = zustand.create<{ n: number }>(() => ({ n: 0 }));
    const obs = observed();
    (globalThis as any).__store = store;
    (globalThis as any).__observe = obs.record;
    const app = await buildWithModules(
      `
        import { useStore } from "zustand";
        function App() {
          const viaHook = useStore(__store, (s) => s.n);
          const viaSub = useSyncExternalStore(__store.subscribe, () => __store.getState().n);
          useEffect(() => { __observe(viaHook, viaSub); });
          return <p>{viaHook}:{viaSub}</p>;
        }
      `,
      { zustand },
    );
    const view = mount(app.exports.App);
    await tick(2);
    for (let i = 1; i <= 5; i++) {
      store.setState({ n: i });
      await tick(2);
    }
    // Every observation the effect ever made agreed, including the intermediate
    // instants during each update.
    const disagreements = obs.pairs.filter(([a, b]) => a !== b);
    expect(disagreements).toEqual([]);
    expect(view.text).toBe("5:5");
    view.dispose();
  });

  it("jotai: writer, atom reader and derived value agree at every instant", async () => {
    const countAtom = jotai.atom(0);
    const obs = observed();
    (globalThis as any).__atom = countAtom;
    (globalThis as any).__observe = obs.record;
    const app = await buildWithModules(
      `
        import { useAtom, useAtomValue } from "jotai";
        function App() {
          const [count, setCount] = useAtom(__atom);
          const again = useAtomValue(__atom);
          const doubled = count * 2;
          useEffect(() => { __observe(count, again); __observe(doubled, again * 2); });
          return <button onClick={() => setCount(count + 1)}>{count}/{again}/{doubled}</button>;
        }
      `,
      { jotai },
    );
    const view = mount(app.exports.App);
    await tick(2);
    view.click("button");
    await tick(3);
    view.click("button");
    await tick(3);
    expect(obs.pairs.filter(([a, b]) => a !== b)).toEqual([]);
    expect(view.text).toBe("2/2/4");
    view.dispose();
  });

  it("redux: two selectors over one store agree; store and DOM agree after every dispatch", async () => {
    const slice = rtk.createSlice({
      name: "c",
      initialState: { a: 0, b: 0 },
      reducers: { both: (s) => { s.a += 1; s.b += 1; } },
    });
    const store = rtk.configureStore({ reducer: { c: slice.reducer } });
    const obs = observed();
    (globalThis as any).__rs = store;
    (globalThis as any).__both = slice.actions.both;
    (globalThis as any).__observe = obs.record;
    const app = await buildWithModules(
      `
        import { Provider, useSelector, useDispatch } from "react-redux";
        function Pair() {
          const a = useSelector((s) => s.c.a);
          const b = useSelector((s) => s.c.b);
          const dispatch = useDispatch();
          useEffect(() => { __observe(a, b); });
          return <button onClick={() => dispatch(__both())}>{a}:{b}</button>;
        }
        function App() { return <Provider store={__rs}><Pair /></Provider>; }
      `,
      { "react-redux": reactRedux },
    );
    const view = mount(app.exports.App);
    await tick(3);
    for (let i = 0; i < 4; i++) {
      view.click("button");
      await tick(3);
      // Store and DOM agree after each dispatch (no stale frame).
      expect(view.find("button").textContent).toBe(`${store.getState().c.a}:${store.getState().c.b}`);
    }
    // a and b are updated in one reducer: no effect ever saw them differ.
    expect(obs.pairs.filter(([a, b]) => a !== b)).toEqual([]);
    view.dispose();
  });
});

describe("no deopt", () => {
  it("zustand: component functions run once; a store write touches O(1) effects", async () => {
    const store = zustand.create<{ n: number; other: string }>(() => ({ n: 0, other: "x" }));
    let calls = 0;
    (globalThis as any).__store = store;
    (globalThis as any).__called = () => calls++;
    const app = await buildWithModules(
      `
        import { useStore } from "zustand";
        function Reader() {
          __called();
          const n = useStore(__store, (s) => s.n);
          return <b>{n}</b>;
        }
        function App() {
          __called();
          return <div><Reader /><Reader /><Reader /></div>;
        }
      `,
      { zustand },
    );
    const view = mount(app.exports.App);
    await tick(2);
    expect(calls).toBe(4); // App + 3 Readers, once each

    const { effects } = measure(() => store.setState({ n: 1 }));
    await tick(2);
    // No component re-ran.
    expect(calls).toBe(4);
    // Each Reader's island re-published and its one text binding updated: a
    // handful of effects, not a re-render of anything.
    expect(effects).toBeLessThanOrEqual(12);
    expect([...view.container.querySelectorAll("b")].map((b) => b.textContent)).toEqual(["1", "1", "1"]);

    // An unrelated slice does not wake selectors that ignore it.
    const before = { ...(await import("../src/runtime/index.js")).stats };
    store.setState({ other: "y" });
    await tick(2);
    const after = (await import("../src/runtime/index.js")).stats;
    // zustand's selector equality stops the hook host from publishing; the
    // graph sees nothing.
    expect(after.effects - before.effects).toBeLessThanOrEqual(3);
    view.dispose();
  });

  it("react-query: data arrival updates only the consumer, no component re-runs", async () => {
    let resolveFetch!: (v: string) => void;
    const fetched = new Promise<string>((r) => (resolveFetch = r));
    const client = new reactQuery.QueryClient({ defaultOptions: { queries: { retry: false } } });
    let calls = 0;
    (globalThis as any).__qc = client;
    (globalThis as any).__fetch = () => fetched;
    (globalThis as any).__called = () => calls++;
    const app = await buildWithModules(
      `
        import { QueryClientProvider, useQuery } from "@tanstack/react-query";
        function Sibling() { __called(); return <i id="sib">static</i>; }
        function Thing() {
          __called();
          const { data, isPending } = useQuery({ queryKey: ["g"], queryFn: __fetch });
          return <p id="thing">{isPending ? "loading" : data}</p>;
        }
        function App() { __called(); return <QueryClientProvider client={__qc}><Thing /><Sibling /></QueryClientProvider>; }
      `,
      { "@tanstack/react-query": reactQuery },
    );
    const view = mount(app.exports.App);
    await tick(4);
    const callsAfterMount = calls;
    expect(view.find("#thing").textContent).toBe("loading");
    resolveFetch("ready");
    await tick(8);
    expect(view.find("#thing").textContent).toBe("ready");
    // Data arriving re-published the hook island; no compiled function re-ran.
    expect(calls).toBe(callsAfterMount);
    view.dispose();
  });

  it("react-router: navigating re-runs nothing outside the swapped page", async () => {
    let calls: Record<string, number> = {};
    (globalThis as any).__called = (n: string) => (calls[n] = (calls[n] ?? 0) + 1);
    const app = await buildWithModules(
      `
        import { MemoryRouter, Routes, Route, useNavigate } from "react-router-dom";
        function Nav() {
          __called("Nav");
          const navigate = useNavigate();
          return <button id="go" onClick={() => navigate("/b")}>go</button>;
        }
        function A() { __called("A"); return <h1 id="page">A</h1>; }
        function B() { __called("B"); return <h1 id="page">B</h1>; }
        function App() {
          __called("App");
          return (
            <MemoryRouter initialEntries={["/"]}>
              <Nav />
              <Routes>
                <Route path="/" element={<A />} />
                <Route path="/b" element={<B />} />
              </Routes>
            </MemoryRouter>
          );
        }
      `,
      { "react-router-dom": router },
    );
    const view = mount(app.exports.App);
    await tick(4);
    expect(view.find("#page").textContent).toBe("A");
    expect(calls).toEqual({ App: 1, Nav: 1, A: 1 });
    view.click("#go");
    await tick(6);
    expect(view.find("#page").textContent).toBe("B");
    // Only the newly-mounted page ran. App and Nav did not re-execute even
    // though the router (a React island) re-rendered around them.
    expect(calls).toEqual({ App: 1, Nav: 1, A: 1, B: 1 });
    view.dispose();
  });
});
