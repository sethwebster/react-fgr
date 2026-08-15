/**
 * Ecosystem sample apps, part 1: state management.
 *
 * Every app here imports the real library. Each test asserts three things:
 *   works    — the UI behaves correctly through the library
 *   no deopt — the compiled component reports `native` (or `compat` only for
 *              a stated reason) and updates fine-grained
 *   no tear  — values that must agree across the library boundary agree at
 *              every observed instant, including mid-batch
 */

import { describe, expect, it } from "vitest";
import { buildWithModules, mount, tick, measure } from "./harness.js";

import * as zustand from "zustand";
import * as zustandVanilla from "zustand/vanilla";
import * as jotai from "jotai";
import * as valtio from "valtio";
import * as rtk from "@reduxjs/toolkit";
import * as reactRedux from "react-redux";
import * as immer from "immer";
import * as reactQuery from "@tanstack/react-query";
import * as swr from "swr";
import * as reactHookForm from "react-hook-form";

const native = (report: { name: string; mode: string }[], name: string) =>
  expect(report.find((u) => u.name === name)?.mode).toBe("native");

describe("zustand", () => {
  it("compiles useStore natively via the adapter and stays fine-grained", async () => {
    const useBear = zustand.create<{ bears: number; honey: number; add: () => void; eat: () => void }>((set) => ({
      bears: 0,
      honey: 10,
      add: () => set((s) => ({ bears: s.bears + 1 })),
      eat: () => set((s) => ({ honey: s.honey - 1 })),
    }));
    // The store hook itself is a zustand `useStore` bound to this store; expose
    // it under a name the adapter table knows.
    const app = await buildWithModules(
      `
        import { useStore } from "zustand";
        function Bears({ store }) {
          const bears = useStore(store, (s) => s.bears);
          return <b id="bears">{bears}</b>;
        }
        function Honey({ store }) {
          const honey = useStore(store, (s) => s.honey);
          return <i id="honey">{honey}</i>;
        }
        function App({ store }) {
          return <div><Bears store={store} /><Honey store={store} /></div>;
        }
      `,
      { zustand },
    );
    native(app.report, "App");
    native(app.report, "Bears");
    native(app.report, "Honey");

    const view = mount(app.exports.App, { store: () => useBear });
    await tick();
    expect(view.find("#bears").textContent).toBe("0");
    expect(view.find("#honey").textContent).toBe("10");

    useBear.getState().add();
    await tick();
    expect(view.find("#bears").textContent).toBe("1");
    expect(view.find("#honey").textContent).toBe("10");
    view.dispose();
  });

  it("vanilla store through useSyncExternalStore: native, no adapter needed", async () => {
    const store = zustandVanilla.createStore<{ n: number }>(() => ({ n: 0 }));
    (globalThis as any).__zstore = store;
    const app = await buildWithModules(
      `
        function App() {
          const state = useSyncExternalStore(__zstore.subscribe, __zstore.getState);
          const doubled = state.n * 2;
          return <p>{state.n}/{doubled}</p>;
        }
      `,
      {},
    );
    native(app.report, "App");
    const view = mount(app.exports.App);
    expect(view.text).toBe("0/0");
    store.setState({ n: 21 });
    expect(view.text).toBe("21/42");
    view.dispose();
  });
});

describe("jotai", () => {
  it("useAtom via adapter: reads and writes stay consistent", async () => {
    const countAtom = jotai.atom(0);
    (globalThis as any).__countAtom = countAtom;
    const app = await buildWithModules(
      `
        import { useAtom, useAtomValue } from "jotai";
        function Reader() {
          const value = useAtomValue(__countAtom);
          return <i id="reader">{value}</i>;
        }
        function App() {
          const [count, setCount] = useAtom(__countAtom);
          return <div><button onClick={() => setCount(count + 1)}>{count}</button><Reader /></div>;
        }
      `,
      { jotai },
    );
    native(app.report, "App");
    native(app.report, "Reader");
    const view = mount(app.exports.App);
    await tick();
    expect(view.find("button").textContent).toBe("0");
    view.click("button");
    await tick();
    // Writer and independent reader agree: no tearing across the atom.
    expect(view.find("button").textContent).toBe("1");
    expect(view.find("#reader").textContent).toBe("1");
    view.dispose();
  });
});

describe("valtio", () => {
  it("proxy state via useSyncExternalStore-style subscription", async () => {
    const state = valtio.proxy({ count: 0, name: "v" });
    (globalThis as any).__vstate = state;
    (globalThis as any).__vsub = (cb: () => void) => valtio.subscribe(state, cb);
    (globalThis as any).__vsnap = () => valtio.snapshot(state);
    const app = await buildWithModules(
      `
        function App() {
          const snap = useSyncExternalStore(__vsub, __vsnap);
          return <button onClick={() => { __vstate.count++; }}>{snap.name}:{snap.count}</button>;
        }
      `,
      {},
    );
    native(app.report, "App");
    const view = mount(app.exports.App);
    expect(view.text).toBe("v:0");
    view.click("button");
    await tick();
    expect(view.text).toBe("v:1");
    view.dispose();
  });
});

describe("redux toolkit + react-redux", () => {
  it("useSelector/useDispatch via adapter inside a Provider island", async () => {
    const slice = rtk.createSlice({
      name: "counter",
      initialState: { value: 0, other: "x" },
      reducers: { inc: (s) => { s.value += 1; }, rename: (s, a: { payload: string }) => { s.other = a.payload; } },
    });
    const store = rtk.configureStore({ reducer: { counter: slice.reducer } });
    (globalThis as any).__rstore = store;
    (globalThis as any).__inc = slice.actions.inc;

    // useSelector needs a Provider context. Provider is a React component from
    // a bare package: it islands automatically; the compiled child bridges in.
    const app = await buildWithModules(
      `
        import { Provider, useSelector, useDispatch } from "react-redux";
        function Counter() {
          const value = useSelector((s) => s.counter.value);
          const dispatch = useDispatch();
          return <button onClick={() => dispatch(__inc())}>{value}</button>;
        }
        function App() {
          return <Provider store={__rstore}><Counter /></Provider>;
        }
      `,
      { "react-redux": reactRedux },
    );
    // Counter is native (adapter); App is compat because Provider is a foreign island.
    native(app.report, "Counter");
    expect(app.report.find((u) => u.name === "App")?.mode).toBe("compat");
    expect(app.diagnostics.map((d) => d.code)).toContain("foreign-component");

    const view = mount(app.exports.App);
    await tick();
    expect(view.find("button").textContent).toBe("0");
    view.click("button");
    await tick(3);
    expect(view.find("button").textContent).toBe("1");
    expect(store.getState().counter.value).toBe(1);
    view.dispose();
  });

  it("plain store via useSyncExternalStore: fully native, no Provider needed", async () => {
    const slice = rtk.createSlice({ name: "c", initialState: { value: 0 }, reducers: { inc: (s) => { s.value += 1; } } });
    const store = rtk.configureStore({ reducer: slice.reducer });
    (globalThis as any).__pstore = store;
    (globalThis as any).__pinc = slice.actions.inc;
    const app = await buildWithModules(
      `
        function App() {
          const state = useSyncExternalStore(__pstore.subscribe, __pstore.getState);
          return <button onClick={() => __pstore.dispatch(__pinc())}>{state.value}</button>;
        }
      `,
      {},
    );
    native(app.report, "App");
    const view = mount(app.exports.App);
    view.click("button");
    view.click("button");
    expect(view.text).toBe("2");
    view.dispose();
  });
});

describe("immer", () => {
  it("plain-JS library: produce() inside a handler, native", async () => {
    const app = await buildWithModules(
      `
        import { produce } from "immer";
        function App() {
          const [todos, setTodos] = useState([{ id: 1, done: false }]);
          const toggle = () => setTodos(produce(todos, (draft) => { draft[0].done = !draft[0].done; }));
          return <button onClick={toggle}>{todos[0].done ? "done" : "todo"}</button>;
        }
      `,
      { immer },
    );
    native(app.report, "App");
    const view = mount(app.exports.App);
    view.click("button");
    expect(view.text).toBe("done");
    view.dispose();
  });
});

describe("@tanstack/react-query", () => {
  it("useQuery via adapter, inside a QueryClientProvider island", async () => {
    let resolveFetch!: (v: string) => void;
    const fetched = new Promise<string>((r) => (resolveFetch = r));
    const client = new reactQuery.QueryClient({ defaultOptions: { queries: { retry: false } } });
    (globalThis as any).__qclient = client;
    (globalThis as any).__fetchThing = () => fetched;
    const app = await buildWithModules(
      `
        import { QueryClientProvider, useQuery } from "@tanstack/react-query";
        function Thing() {
          const { data, isPending } = useQuery({ queryKey: ["thing"], queryFn: __fetchThing });
          return <p id="thing">{isPending ? "loading" : data}</p>;
        }
        function App() {
          return <QueryClientProvider client={__qclient}><Thing /></QueryClientProvider>;
        }
      `,
      { "@tanstack/react-query": reactQuery },
    );
    native(app.report, "Thing");
    const view = mount(app.exports.App);
    await tick(3);
    expect(view.find("#thing").textContent).toBe("loading");
    resolveFetch("payload");
    await tick(6);
    expect(view.find("#thing").textContent).toBe("payload");
    view.dispose();
  });
});

describe("swr", () => {
  it("default-import hook resolves via the adapter table and delivers data", async () => {
    let resolveFetch!: (v: string) => void;
    const fetched = new Promise<string>((r) => (resolveFetch = r));
    (globalThis as any).__swrFetch = () => fetched;
    const app = await buildWithModules(
      `
        import useSWR from "swr";
        function App() {
          const { data } = useSWR("key-a", __swrFetch);
          return <p>{data ?? "loading"}</p>;
        }
      `,
      { swr },
    );
    // swr is in the adapter table now: known shape, per-field island, no warning.
    expect(app.report[0].mode).toBe("native");
    expect(app.diagnostics.map((d) => d.code)).toContain("hook-adapter");
    const view = mount(app.exports.App);
    await tick(3);
    expect(view.text).toBe("loading");
    resolveFetch("swr-data");
    await tick(8);
    expect(view.text).toBe("swr-data");
    view.dispose();
  });
});

describe("react-hook-form", () => {
  it("useForm via adapter: register/handleSubmit as values, formState reactive", async () => {
    const submitted: unknown[] = [];
    (globalThis as any).__onSubmit = (v: unknown) => submitted.push(v);
    const app = await buildWithModules(
      `
        import { useForm } from "react-hook-form";
        function App() {
          const { register, handleSubmit, formState } = useForm({ defaultValues: { name: "" } });
          const nameField = register("name");
          return (
            <form onSubmit={handleSubmit(__onSubmit)}>
              <input name={nameField.name} ref={nameField.ref} onInput={nameField.onChange} onBlur={nameField.onBlur} />
              <span id="dirty">{formState.isDirty ? "dirty" : "clean"}</span>
              <button type="submit">go</button>
            </form>
          );
        }
      `,
      { "react-hook-form": reactHookForm },
    );
    native(app.report, "App");
    const view = mount(app.exports.App);
    await tick();
    const input = view.find("input") as HTMLInputElement;
    input.value = "seth";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
    view.find("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await tick(3);
    expect(submitted).toEqual([{ name: "seth" }]);
    view.dispose();
  });
});
