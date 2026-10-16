vi.hoisted(async () => {
  const {default: refresh} = await import("react-refresh/runtime");
  refresh.injectIntoGlobalHook(globalThis);
});

import * as React from "react";
import refresh from "react-refresh/runtime";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { bridge, registerPreparedRefresh } from "../src/runtime/react.js";
import { buildWithModules, flushEventCheckpoint, tick } from "./harness.js";
import * as runtime from "../src/runtime/index.js";

registerPreparedRefresh(refresh);

it.each([false, true])("tracks module sources without replaying JSX, including a render/commit change (race=%s)", async (race) => {
  const count = runtime.source(0);
  let reads = 0;
  const read = () => { reads++; return runtime.readSource(count); };
  function useSeed() { return React.useState(94)[0]; }
  const {exports} = await buildWithModules(`
    import {read, useSeed} from "probe";
    function Row() { const seed = useSeed(); return <p>{seed}:{read()}</p>; }
  `, {probe: {read, useSeed}});
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  const Row = bridge(exports.Row);
  function Parent() {
    React.useInsertionEffect(() => { if (race) runtime.writeSourceValue(count, 1); }, []);
    return React.createElement(Row);
  }
  try {
    root.render(React.createElement(Parent)); await tick(5);
    expect(container.textContent).toBe(race ? "94:1" : "94:0"); expect(reads).toBe(race ? 2 : 1);
    runtime.writeSourceValue(count, 2); await tick(3);
    expect(container.textContent).toBe("94:2"); expect(reads).toBe(race ? 3 : 2);
  } finally {root.unmount(); container.remove(); await tick(3);}
});

it.each([false, true])("routes a native update's thenable through a prepared Suspense boundary (transition=%s)", async (transition) => {
  let resolve!: (value: string) => void;
  const pending = new Promise<string>(done => {resolve = done;});
  const read = (load: boolean) => load ? runtime.use(pending) : "ready";
  const uncaught: unknown[] = [];
  const {exports} = await buildWithModules(`
    import {read} from "probe";
    function Loader() {
      const [load, setLoad] = useState(false);
      const [, start] = useTransition();
      const content = read(load);
      return <section><button onClick={() => ${transition ? 'start(() => setLoad(true))' : 'setLoad(true)'}}>load</button><b>{content}</b></section>;
    }
    function App({children}) { return <Suspense fallback={<i>loading</i>}>{children}<Loader /></Suspense>; }
  `, {probe: {read}});
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container, {onUncaughtError: error => uncaught.push(error)});
  try {
    root.render(React.createElement(bridge(exports.App))); await tick(5);
    container.querySelector("button")!.dispatchEvent(new Event("click", {bubbles: true}));
    try {flushEventCheckpoint();} catch (error) {uncaught.push(error);}
    await new Promise(done => setTimeout(done, 350));
    expect(uncaught).toEqual([]);
    if (transition) {
      expect(container.querySelector("i")).toBeNull();
      expect(container.querySelector("b")?.textContent).toBe("ready");
    } else expect(container.querySelector("i")?.textContent).toBe("loading");
    resolve("done"); await new Promise(done => setTimeout(done, 350));
    expect(container.querySelector("i")).toBeNull();
    expect(container.querySelector("b")?.textContent).toBe("done");
  } finally {resolve("done"); root.unmount(); container.remove(); await tick(3);}
});

it("keeps the native caller's context and error ownership around a prepared instance", async () => {
  const Theme = runtime.createContext("outside");
  const caught: string[] = [];
  function useSeed() { return React.useState(94)[0]; }
  const {exports} = await buildWithModules(`
    import {useSeed, Theme} from "probe";
    function Row() {
      const value = useSeed();
      const theme = useContext(Theme);
      const [, start] = useTransition();
      return <button onClick={() => start(() => { throw new Error("boom"); })}>{theme}:{value}</button>;
    }
  `, {probe: {useSeed, Theme}});
  const container = document.createElement("div"); document.body.appendChild(container);
  const dispose = runtime.render(() => runtime.provideContext(Theme, "inside", () => runtime.ErrorBoundary({
    fallback: () => runtime.h("p", null, ["caught"]),
    onError: error => caught.push((error as Error).message),
    children: () => exports.Row({}),
  })), container);
  try {
    await tick(5);
    expect(container.querySelector("button")?.textContent).toBe("inside:94");
    container.querySelector("button")!.dispatchEvent(new Event("click", {bubbles: true}));
    flushEventCheckpoint(); await tick(5);
    expect({caught, text: container.textContent}).toEqual({caught: ["boom"], text: "caught"});
  } finally {dispose(); container.remove(); await tick(3);}
});

it.each(["derived", "action"])("routes native %s failures through a prepared error boundary", async (phase) => {
  const caught: string[] = [];
  const uncaught: unknown[] = [];
  const guard = (value: number) => { if (value) throw new Error("boom"); return value; };
  const {exports} = await buildWithModules(`
    import {guard, caught} from "probe";
    function Bomb() {
      const [value, setValue] = useState(0);
      const [, start] = useTransition();
      const checked = guard(value);
      return <button onClick={() => ${phase === "derived" ? 'setValue(1)' : 'start(() => { throw new Error("boom"); })'}}>{checked}</button>;
    }
    function App({children}) {
      return <ErrorBoundary fallback={<p>caught</p>} onError={error => caught.push(error.message)}>{children}<Bomb /></ErrorBoundary>;
    }
  `, {probe: {guard, caught}});
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container, {onUncaughtError: error => uncaught.push(error)});
  try {
    root.render(React.createElement(bridge(exports.App))); await tick(5);
    container.querySelector("button")!.dispatchEvent(new Event("click", {bubbles: true}));
    flushEventCheckpoint(); await tick(5);
    expect({caught, uncaught, text: container.textContent}).toEqual({caught: ["boom"], uncaught: [], text: "caught"});
  } finally {root.unmount(); container.remove(); await tick(3);}
});

it.each([false, true])("keeps a committed instance reactive after Suspense hides and reveals it (foreign=%s)", async (foreign) => {
  function useSeed() { return React.useState(0)[0]; }
  const {exports} = await buildWithModules(`
    import {useSeed} from "seed";
    function Row() {
      const [value, setValue] = useState(${foreign ? 'useSeed()' : '0'});
      return <button onClick={() => setValue(value + 1)}>{value}</button>;
    }
  `, {seed: {useSeed}});
  const Row = bridge(exports.Row);
  let suspend!: (value: boolean) => void;
  let ready = false;
  let resolve!: () => void;
  const pending = new Promise<void>(done => {resolve = done;});
  function Pending({show}: {show: boolean}) { if (show && !ready) throw pending; return null; }
  function Parent() {
    const [show, setShow] = React.useState(false); suspend = setShow;
    return React.createElement(React.Suspense, {fallback: React.createElement("p", {id: "pending"}, "loading")},
      React.createElement(Row), React.createElement(Pending, {show}));
  }
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    root.render(React.createElement(Parent)); await tick(5);
    const button = container.querySelector("button")!;
    button.dispatchEvent(new Event("click", {bubbles: true})); await tick(3);
    expect(button.textContent).toBe("1");
    suspend(true); await new Promise(done => setTimeout(done, 350));
    expect(container.querySelector("#pending")?.textContent).toBe("loading");
    ready = true; resolve(); await new Promise(done => setTimeout(done, 350));
    expect(container.querySelector("#pending")).toBeNull();
    expect(container.querySelector("button")).toBe(button);
    button.dispatchEvent(new Event("click", {bubbles: true})); await tick(3);
    expect(button.textContent).toBe("2");
  } finally {root.unmount(); container.remove(); await tick(3);}
});

it("provides runtime-created contexts through the installed React provider", async () => {
  function useSeed() { return React.useState(94)[0]; }
  const {exports} = await buildWithModules(`
    import {useSeed} from "seed";
    const Theme = createContext("outside");
    function Child() { const theme = useContext(Theme); const seed = useSeed(); return <p>{theme}:{seed}</p>; }
    function App() { return <Theme.Provider value="inside"><Child /></Theme.Provider>; }
  `, {seed: {useSeed}});
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    root.render(React.createElement(bridge(exports.App))); await tick(5);
    expect(container.textContent).toBe("inside:94");
  } finally {root.unmount(); container.remove(); await tick(3);}
});

it.each([false, true])("attaches refs before foreign layout effects and ancestor measurement (strict=%s)", async (strict) => {
  const reads: string[] = [];
  function useMeasure(ref: { current: HTMLElement | null }) {
    React.useLayoutEffect(() => { reads.push(ref.current?.textContent ?? "missing"); }, []);
  }
  const { exports } = await buildWithModules(`
    import { useMeasure } from "measure";
    function Row({ children }) {
      const node = useRef(null);
      useMeasure(node);
      return <div ref={node} style={{height: 94}}>94{children}</div>;
    }
  `, { measure: { useMeasure } });
  const Row = bridge(exports.Row);
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  const ancestor: string[] = [];
  function Parent() {
    React.useLayoutEffect(() => { ancestor.push(container.querySelector("div")?.style.height ?? "missing"); }, []);
    return React.createElement(Row, null, React.createElement("span", null, "child"));
  }
  try {
    const child = React.createElement(Parent);
    root.render(strict ? React.createElement(React.StrictMode, null, child) : child);
    await tick(6);
    expect(reads).toEqual(strict ? ["94child", "94child"] : ["94child"]);
    expect(ancestor).toEqual(strict ? ["94px", "94px"] : ["94px"]);
    expect(container.querySelectorAll("div")).toHaveLength(1);
  } finally { root.unmount(); container.remove(); await tick(2); }
});

it("keeps each keyed child's foreign seed and cleanup on its own fiber", async () => {
  let active = 0;
  function useSeed(id: number) {
    const [value] = React.useState(id);
    React.useEffect(() => { active++; return () => { active--; }; }, []);
    return value;
  }
  const { exports } = await buildWithModules(`
    import { useSeed } from "seed";
    function Row({id}) { const [height] = useState(useSeed(id)); return <div data-id={id}>{height}</div>; }
    function App() {
      const [ids, setIds] = useState([94, 95]);
      return <section><button onClick={() => setIds(ids.length ? [] : [96])}>toggle</button>
        <button id="reverse" onClick={() => setIds([...ids].reverse())}>reverse</button>
        {ids.map(id => <Row key={id} id={id} />)}
      </section>;
    }
  `, { seed: { useSeed } });
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    root.render(React.createElement(bridge(exports.App))); await tick(6);
    const rows = [...container.querySelectorAll("[data-id]")];
    expect(rows.map((row) => row.textContent)).toEqual(["94", "95"]); expect(active).toBe(2);
    container.querySelector("#reverse")!.dispatchEvent(new Event("click", { bubbles: true })); await tick(4);
    const reordered = [...container.querySelectorAll("[data-id]")];
    expect(reordered[0]).toBe(rows[1]);
    expect(reordered[1]).toBe(rows[0]);
    expect(active).toBe(2);
    container.querySelector("button")!.dispatchEvent(new Event("click", { bubbles: true })); await tick(4);
    expect(active).toBe(0);
    container.querySelector("button")!.dispatchEvent(new Event("click", { bubbles: true })); await tick(4);
    expect(container.querySelector("[data-id]")?.textContent).toBe("96"); expect(active).toBe(1);
  } finally { root.unmount(); container.remove(); await tick(2); }
  expect(active).toBe(0);
});

it("withholds draft props and hook results when a transition suspends", async () => {
  const pending = new Promise<never>(() => {});
  const attempts: number[] = [];
  const observed: string[] = [];
  function useHeight(height: number) { React.useState(null); attempts.push(height); return height; }
  const { exports } = await buildWithModules(`
    import { useHeight, observed } from "height";
    function Row({height}) {
      const measured = useHeight(height);
      return <button onClick={() => observed.push(height + ":" + measured)}>{height}:{measured}</button>;
    }
  `, { height: { useHeight, observed } });
  const Row = bridge(exports.Row);
  let update!: React.Dispatch<React.SetStateAction<number>>;
  function Pending({ height }: { height: number }) { if (height === 95) React.use(pending); return null; }
  function Parent() {
    const [height, setHeight] = React.useState(94); update = setHeight;
    return React.createElement(React.Suspense, { fallback: "loading" }, React.createElement(Row, {height}), React.createElement(Pending, {height}));
  }
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    root.render(React.createElement(Parent)); await tick(6);
    const button = container.querySelector("button")!;
    React.startTransition(() => update(95)); await tick(6);
    expect(attempts).toContain(95);
    expect(button.textContent).toBe("94:94");
    button.dispatchEvent(new Event("click", { bubbles: true })); await tick(2);
    expect(observed).toEqual(["94:94"]);
    update(96); await tick(6);
    expect(container.querySelector("button")).toBe(button);
    expect(button.textContent).toBe("96:96");
    button.dispatchEvent(new Event("click", { bubbles: true })); await tick(2);
    expect(observed).toEqual(["94:94", "96:96"]);
  } finally { root.unmount(); container.remove(); await tick(2); }
});

it("prepares a discarded foreign tree without DOM, listener, or subscription work", async () => {
  let active = 0;
  function useSeed() { React.useState(null); return 94; }
  const subscribe = () => { active++; return () => { active--; }; };
  const snapshot = () => "ready";
  const { exports } = await buildWithModules(`
    import { useSeed, subscribe, snapshot } from "store";
    function Row() {
      const seed = useSeed(); const value = useSyncExternalStore(subscribe, snapshot);
      return <button onClick={() => {}}>{seed}:{value}</button>;
    }
  `, { store: { useSeed, subscribe, snapshot } });
  const pending = new Promise<never>(() => {});
  function Pending() { React.use(pending); return null; }
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  const create = vi.spyOn(document, "createElement");
  const listen = vi.spyOn(document, "addEventListener");
  try {
    root.render(React.createElement(React.Suspense, { fallback: "loading" }, React.createElement(bridge(exports.Row)), React.createElement(Pending)));
    await tick(6);
    expect(container.textContent).toBe("loading"); expect(active).toBe(0);
    // React may allocate a detached host in completeWork; fgr must not delegate listeners or subscribe.
    expect(listen.mock.calls.filter(([event]) => event === "click")).toHaveLength(0);
    expect(create.mock.calls.filter(([tag]) => tag.startsWith("fgr-"))).toHaveLength(0);
  } finally { create.mockRestore(); listen.mockRestore(); root.unmount(); container.remove(); await tick(2); }
  expect(active).toBe(0);
});

it("does not attach a speculative conditional child's graph to a committed parent", async () => {
  const { stats } = await import("../src/runtime/signal.js");
  const baseline = { owners: stats.liveOwners, edges: stats.edges };
  const attempts: string[] = [];
  function useSeed() { attempts.push("row"); React.useState(null); return 94; }
  const { exports } = await buildWithModules(`
    import { useSeed } from "seed";
    function Row() { const height = useSeed(); return <div>{height}</div>; }
    function App({show}) { return <section>{show ? <Row /> : null}</section>; }
  `, { seed: { useSeed } });
  const App = bridge(exports.App);
  const pending = new Promise<never>(() => {});
  function Pending({show}: {show: boolean}) { if (show) React.use(pending); return null; }
  let setShow!: React.Dispatch<React.SetStateAction<boolean>>;
  function Parent() {
    const [show, set] = React.useState(false); setShow = set;
    return React.createElement(React.Suspense, {fallback: "loading"}, React.createElement(App, {show}), React.createElement(Pending, {show}));
  }
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    root.render(React.createElement(Parent)); await tick(6);
    const committed = { owners: stats.liveOwners, edges: stats.edges };
    React.startTransition(() => setShow(true)); await tick(6);
    expect(attempts).toContain("row");
    expect({ owners: stats.liveOwners, edges: stats.edges }).toEqual(committed);
  } finally { root.unmount(); container.remove(); await tick(3); }
  expect({ owners: stats.liveOwners, edges: stats.edges }).toEqual(baseline);
});

it("publishes the exact memo object supplied to the foreign hook without recomputing it", async () => {
  const created: unknown[] = [];
  const hooks: unknown[] = [];
  const effects: unknown[] = [];
  function useRecord(value: unknown) { React.useState(null); hooks.push(value); return value; }
  const { exports } = await buildWithModules(`
    import { useRecord, created, effects } from "records";
    function Row({height}) {
      const value = useMemo(() => { const result = {height}; created.push(result); return result; }, [height]);
      const result = useRecord(value);
      useLayoutEffect(() => { effects.push(value); }, [height]);
      return <div>{result.height}</div>;
    }
  `, { records: { useRecord, created, effects } });
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  const Row = bridge(exports.Row);
  try {
    root.render(React.createElement(Row, {height: 94})); await tick(5);
    expect(created).toHaveLength(1);
    expect(hooks.at(-1)).toBe(created.at(-1));
    expect(effects.at(-1)).toBe(hooks.at(-1));
    root.render(React.createElement(Row, {height: 95})); await tick(5);
    expect(created).toHaveLength(2);
    expect(hooks.at(-1)).toBe(created.at(-1));
    expect(effects.at(-1)).toBe(hooks.at(-1));
  } finally { root.unmount(); container.remove(); await tick(2); }
});

it.each([false, true])("preserves interleaved native and foreign layout effect order (strict=%s)", async (strict) => {
  const log: string[] = [];
  function useForeign() {
    React.useState(0);
    React.useLayoutEffect(() => { log.push("foreign"); return () => { log.push("foreign-clean"); }; }, []);
  }
  const { exports } = await buildWithModules(`
    import { useForeign, log } from "log";
    function Row() {
      useLayoutEffect(() => { log.push("before"); return () => { log.push("before-clean"); }; }, []);
      useForeign();
      useLayoutEffect(() => { log.push("after"); return () => { log.push("after-clean"); }; }, []);
      return <div>94</div>;
    }
  `, { log: { useForeign, log } });
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  const Row = bridge(exports.Row);
  try {
    const row = React.createElement(Row);
    root.render(strict ? React.createElement(React.StrictMode, null, row) : row); await tick(5);
    expect(log).toEqual(strict
      ? ["before", "foreign", "after", "before-clean", "foreign-clean", "after-clean", "before", "foreign", "after"]
      : ["before", "foreign", "after"]);
    const mounted = [...log];
    const updated = React.createElement(Row, {revision: 1});
    root.render(strict ? React.createElement(React.StrictMode, null, updated) : updated); await tick(5);
    expect(log).toEqual(mounted);
  } finally { root.unmount(); container.remove(); await tick(2); }
});

it("reads newly added props and context through the draft without publishing them", async () => {
  const Theme = React.createContext(94);
  function useEcho(value: number) { React.useState(null); return value; }
  const { exports } = await buildWithModules(`
    import { Theme, useEcho } from "theme";
    function Row(props) {
      const value = useContext(Theme);
      const echo = useEcho(value);
      return <div {...props} data-theme={echo}>{props.label}</div>;
    }
  `, {theme: {Theme, useEcho}});
  const Row = bridge(exports.Row);
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    root.render(React.createElement(Theme.Provider, {value: 94}, React.createElement(Row, {label: "first"}))); await tick(5);
    const div = container.querySelector("div")!;
    root.render(React.createElement(Theme.Provider, {value: 95}, React.createElement(Row, {label: "next", title: "added"}))); await tick(5);
    expect(container.querySelector("div")).toBe(div);
    expect(div.textContent).toBe("next"); expect(div.title).toBe("added"); expect(div.dataset.theme).toBe("95");
  } finally {root.unmount(); container.remove(); await tick(2);}
});

it("prepares a const component at a native root and replaces its setup on HMR", async () => {
  const runtime = await import("../src/runtime/index.js");
  const compatibility = await import("../src/runtime/react.js");
  const { compile } = await import("../src/compiler/index.js");
  const { transformSync } = await import("esbuild");
  const reads: string[] = [];
  function useMeasure(ref: {current: HTMLElement | null}) {
    React.useLayoutEffect(() => { reads.push(ref.current?.textContent ?? "missing"); }, []);
  }
  const evaluate = (height: number) => {
    const { code } = compile(`
      import { useMeasure } from "measurement";
      export const App = () => {
        const ref = useRef(null); useMeasure(ref);
        return <div id="hot-prepared-row" ref={ref}>${height}</div>;
      };
    `, { inject: true, hmr: {moduleId: "split-setup-native-const", runtimeModule: "react-fgr/runtime"} });
    const executable = transformSync(code, {format: "cjs", define: {"import.meta.hot": "undefined"}}).code;
    return new Function("__rt", "useMeasure", "require", `${executable}; return App;`)(
      {...runtime, ...compatibility, React}, useMeasure, () => runtime,
    );
  };
  const App = evaluate(94);
  const container = document.createElement("div"); document.body.appendChild(container);
  const dispose = runtime.render(() => App({}), container);
  try {
    await tick(5);
    expect(reads).toEqual(["94"]);
    expect(evaluate(95)).toBe(App);
    await tick(5);
    expect(reads).toEqual(["94", "95"]);
    expect(container.querySelectorAll("#hot-prepared-row")).toHaveLength(1);
  } finally {dispose(); container.remove(); await tick(3);}
});

it("evaluates JSX expressions once per prepared render", async () => {
  const values: number[] = [];
  function useSeed(height: number) { React.useState(null); return height; }
  function record(value: number) { values.push(value); return value; }
  const { exports } = await buildWithModules(`
    import { useSeed, record } from "seed";
    function Row() {
      const [height, setHeight] = useState(94);
      const seed = useSeed(height);
      return <button onClick={() => setHeight(height + 1)}>{record(seed)}</button>;
    }
  `, {seed: {useSeed, record}});
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    root.render(React.createElement(bridge(exports.Row))); await tick(5);
    expect(values).toEqual([94]);
    container.querySelector("button")!.dispatchEvent(new Event("click", {bubbles: true})); await tick(5);
    expect(values).toEqual([94, 95]);
  } finally {root.unmount(); container.remove(); await tick(2);}
});

it("keeps a compiled Suspense boundary around its prepared foreign-hook child", async () => {
  let resolve!: (value: number) => void;
  const pending = new Promise<number>((done) => { resolve = done; });
  let active = 0;
  function useSeed() { return React.use(pending); }
  const subscribe = () => { active++; return () => { active--; }; };
  const snapshot = () => "ready";
  const { exports } = await buildWithModules(`
    import { useSeed, subscribe, snapshot } from "seed";
    function Row() {
      const value = useSyncExternalStore(subscribe, snapshot);
      const seed = useSeed();
      return <div id="settled">{seed}:{value}</div>;
    }
    function App() { return <Suspense fallback={<span id="pending">pending</span>}><Row /></Suspense>; }
  `, {seed: {useSeed, subscribe, snapshot}});
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    root.render(React.createElement(bridge(exports.App))); await tick(5);
    expect(container.querySelector("#pending")?.textContent).toBe("pending");
    expect(active).toBe(0);
    resolve(94); await tick(6); await new Promise((done) => setTimeout(done, 350));
    expect(container.querySelector("#settled")?.textContent).toBe("94:ready");
    expect(active).toBe(1);
  } finally {root.unmount(); container.remove(); await tick(3);}
  expect(active).toBe(0);
});
