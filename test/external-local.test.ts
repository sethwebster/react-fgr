import * as React from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { compile, type ManifestSet } from "../src/compiler/index.js";
import { batch, externalComputed, registerExternalSource, signal } from "../src/runtime/index.js";
import { bridge } from "../src/runtime/react.js";
import { buildWithModules, mount, tick } from "./harness.js";

type Store = { get(): any; set(next: any): void; listeners: Set<() => void> };

function library() {
  const stores: Store[] = [];
  const prepared = new WeakSet<object>();
  const bindings: { store: object; path: readonly string[]; operation: string }[] = [];
  let registrations = 0;
  let unmounts = 0;
  function create(initial: any): Store {
    let value = initial;
    const listeners = new Set<() => void>();
    const store = {
      get: () => value,
      set(next: any) {
        value = typeof next === "function" ? next(value) : next;
        batch(() => { for (const listener of listeners) listener(); });
      },
      listeners,
    };
    stores.push(store);
    return store;
  }
  function useBox(initial: any) {
    const ref = React.useRef<ReturnType<typeof create> | null>(null);
    if (!ref.current) ref.current = create(initial);
    React.useEffect(() => () => { unmounts++; }, []);
    return ref.current;
  }
  function prepare(handle: ReturnType<typeof create>) {
    if (prepared.has(handle)) return;
    prepared.add(handle);
    registrations++;
    const read = (path: readonly string[], operation: string) => {
      const value = path.reduce((value, key) => value[key], handle.get());
      return operation === "keys" ? Object.keys(value) : value;
    };
    registerExternalSource(handle, (path, operation) => externalComputed(() => read(path, operation), invalidate => {
      const record = { store: handle, path, operation };
      bindings.push(record);
      handle.listeners.add(invalidate);
      return () => {
        handle.listeners.delete(invalidate);
        bindings.splice(bindings.indexOf(record), 1);
      };
    }, { equals: (previous, next) => Object.is(previous, next) && (previous === null || typeof previous !== 'object') }), read, (path, name) => {
      if (path.length) throw new Error("fixture methods belong to the root handle");
      const method = (handle as any)[name];
      return (...args) => Reflect.apply(method, handle, args);
    });
  }
  const manifests: ManifestSet = { "box-library": {
    hooks: { useBox: { runtime: "react", shape: "value", fields: { value: "value" } } },
    sources: [{ factories: ["create", "useBox"], constructors: ["Box"], curriedFactories: ["curried"],
      readMethods: ["get"], methods: ["set"], handles: ["identity"],
      setup: { module: "box-adapter", export: "prepare" } }],
  } };
  // Curried factories are also factories, as for createStore<T>()(initial).
  manifests["box-library"].sources![0].factories!.push("curried");
  return { stores, bindings, manifests, get registrations() { return registrations; }, get unmounts() { return unmounts; },
    modules: { "box-library": { create, useBox, curried: () => create, Box: class { constructor(initial: any) { return create(initial); } }, identity: (value: any) => value }, "box-adapter": { prepare } } };
}

describe("component-local source factories", () => {
  it("creates before readers, forwards paths without intermediate subscriptions and isolates instances", async () => {
    const f = library();
    const result = await buildWithModules(`import { create } from "box-library";
      function Person({ person }) { return <i>{person.name.get()}</i>; }
      function App({ initial }) {
        const state = create({ count: initial, person: { name: 'Ada' } });
        return <div><b>{state.count.get()}</b><Person person={state.person}/><button onClick={() => state.set(s => ({ ...s, count: s.count + 1 }))}>+</button></div>;
      }`, f.modules, { manifests: f.manifests });
    const initial = signal(1);
    const first = mount(result.exports.App, { initial });
    const second = mount(result.exports.App, { initial: () => 10 });
    expect(first.text).toBe("1Ada+");
    expect(second.text).toBe("10Ada+");
    initial.set(99);
    expect(first.text).toBe("1Ada+");
    expect(f.stores).toHaveLength(2);
    expect(f.bindings.map(binding => binding.path.join("."))).toEqual(["count", "person.name", "count", "person.name"]);
    const node = first.find("b");
    first.click("button");
    expect(first.text).toBe("2Ada+");
    expect(second.text).toBe("10Ada+");
    expect(first.find("b")).toBe(node);
    expect(f.stores).toHaveLength(2);
    first.dispose(); second.dispose();
    expect(f.bindings).toHaveLength(0);
  });

  it("consumes a React factory hook's actual handle and retains its native lifecycle", async () => {
    const f = library();
    const received: any[] = [];
    const result = await buildWithModules(`import { useBox, identity } from "box-library";
      import { record } from "evidence";
      function App() {
        const state = useBox({ count: 1 });
        return <button onClick={() => { record(identity(state)); state.set(s => ({ count: s.count + 1 })); }}>{state.count.get()}</button>;
      }`, { ...f.modules, evidence: { record: (value: any) => received.push(value) } }, { manifests: f.manifests });
    const view = mount(result.exports.App);
    await tick();
    expect(view.text).toBe("1");
    expect(f.stores).toHaveLength(1);
    expect(f.registrations).toBe(1);
    expect(f.bindings.map(binding => binding.path)).toEqual([["count"]]);
    view.click("button");
    expect(view.text).toBe("2");
    expect(received[0]).toBe(f.stores[0]);
    view.dispose();
    await tick();
    expect(f.bindings).toHaveLength(0);
    expect(f.unmounts).toBe(1);
  });

  it("handles delayed hook publication under a React bridge and releases bindings on unmount", async () => {
    const f = library();
    const result = await buildWithModules(`import { useBox } from "box-library";
      function Person({ person }) { return <i>{person.name.get()}</i>; }
      function App() {
        const state = useBox({ count: 1, person: { name: 'Ada' }, items: { a: 1 } });
        return <div><b>{state.count}</b><Person person={state.person}/><span>{Object.keys(state.items).join(',')}</span></div>;
      }`, f.modules, { manifests: f.manifests });
    const container = document.createElement("div"); document.body.appendChild(container);
    const root = createRoot(container);
    root.render(React.createElement(React.StrictMode, null, React.createElement(bridge(result.exports.App))));
    await tick(8);
    expect(container.textContent).toBe("1Adaa");
    expect(f.bindings.map(binding => [binding.path.join('.'), binding.operation]).sort()).toEqual([
      ["count", "value"], ["items", "keys"], ["person.name", "value"],
    ]);
    const native = f.bindings[0].store as typeof f.stores[number];
    native.set({ count: 2, person: { name: 'Grace' }, items: { b: 1 } });
    expect(container.textContent).toBe("2Graceb");
    root.unmount(); await tick(8); container.remove();
    expect(f.bindings).toHaveLength(0);
    expect(f.stores.every(store => store.listeners.size === 0)).toBe(true);
  });

  it("releases old store bindings when a React factory hook changes its returned handle", async () => {
    const f = library();
    const first = f.modules["box-library"].create({ count: 1 });
    const second = f.modules["box-library"].create({ count: 10 });
    f.manifests["box-library"].hooks!.usePick = { runtime: "react", shape: "value", fields: { value: "value" } };
    f.manifests["box-library"].sources![0].factories!.push("usePick");
    const result = await buildWithModules(`import { usePick } from "box-library";
      import { useState } from "react";
      function App() {
        const [second, setSecond] = useState(false);
        const state = usePick(second);
        return <button onClick={() => setSecond(s => !s)}>{state.count}</button>;
      }`, { ...f.modules, "box-library": { ...f.modules["box-library"], usePick: (pick: boolean) => pick ? second : first } }, { manifests: f.manifests });
    const view = mount(result.exports.App);
    await tick(); expect(view.text).toBe("1");
    view.click("button"); await tick(); expect(view.text).toBe("10");
    expect(first.listeners.size).toBe(0);
    expect(second.listeners.size).toBe(1);
    first.set({ count: 2 }); expect(view.text).toBe("10");
    second.set({ count: 11 }); expect(view.text).toBe("11");
    view.click("button"); await tick(); expect(view.text).toBe("2");
    expect(f.registrations).toBe(2);
    view.dispose(); await tick(); expect(f.bindings).toHaveLength(0);
  });

  it("supports dynamic paths and branch cleanup on a locally created observable", async () => {
    const f = library();
    const result = await buildWithModules(`import { useBox } from "box-library";
      function Person({ person }) { return <i>{person.name.get()}</i>; }
      function App() {
        const state = useBox({ selected: 'a', show: true, people: { a: { name: 'Ada' }, b: { name: 'Grace' } } });
        return <div>{state.show && <Person person={state.people[state.selected]}/>}</div>;
      }`, f.modules, { manifests: f.manifests });
    const view = mount(result.exports.App); await tick();
    const native = f.stores[0];
    expect(view.text).toBe("Ada");
    native.set((s: any) => ({ ...s, selected: 'b' }));
    expect(view.text).toBe("Grace");
    expect(f.bindings.some(b => b.path.join('.') === 'people.a.name')).toBe(false);
    expect(f.bindings.map(b => b.path.join('.')).sort()).toEqual(['people.b.name', 'selected', 'show']);
    native.set((s: any) => ({ ...s, show: false }));
    expect(view.text).toBe("");
    expect(f.bindings.map(b => b.path.join('.'))).toEqual(['show']);
    view.dispose(); await tick(); expect(f.bindings).toHaveLength(0);
  });

  it("accepts hook factories without a hook shape manifest and preserves handle-only escapes", async () => {
    const f = library(); delete f.manifests["box-library"].hooks;
    const result = await buildWithModules(`import { useBox } from "box-library";
      function App() { const state = useBox({ count: 1 }); return <b>{state.count.get()}</b>; }`, f.modules, { manifests: f.manifests });
    const view = mount(result.exports.App); await tick();
    expect(view.text).toBe("1"); view.dispose(); await tick();
    const received: any[] = [];
    const handles = await buildWithModules(`import { useBox, identity } from "box-library";
      import { record } from "evidence";
      function App() { const state = useBox({ count: 3 }); return <button onClick={() => record(identity(state))}>handle</button>; }`,
      { ...f.modules, evidence: { record: (value: any) => received.push(value) } }, { manifests: f.manifests });
    const handleView = mount(handles.exports.App); await tick();
    handleView.click('button'); expect(received[0]).toBe(f.stores[1]);
    expect(f.bindings).toHaveLength(0);
    handleView.dispose(); await tick();
  });

  it("supports namespace factories, local factory aliases, currying and constructors", async () => {
    const f = library();
    const result = await buildWithModules(`import * as lib from "box-library";
      function App() {
        const make = lib.create;
        const first = make({ count: 1 });
        const second = lib.curried()({ count: 2 });
        const third = new lib.Box({ count: 3 });
        return <b>{first.count + second.count + third.count}</b>;
      }`, f.modules, { manifests: f.manifests });
    const view = mount(result.exports.App);
    expect(view.text).toBe("6");
    expect(f.stores).toHaveLength(3);
    view.dispose(); expect(f.bindings).toHaveLength(0);
  });

  it("preserves native metadata, namespaces and detached method identities from a hook result", async () => {
    const f = library();
    f.manifests["box-library"].sources![0].handleProperties = ['listeners', 'actions'];
    const received: any[] = [];
    const actualHook = (initial: any) => {
      const handle = f.modules["box-library"].useBox(initial) as Store & { actions?: any };
      handle.actions ??= { handle() { return handle; } };
      return handle;
    };
    const result = await buildWithModules(`import { useBox } from "box-library"; import {record} from "evidence";
      function App() { const state = useBox({count:1});
        return <button onClick={() => record(state.set, state.listeners, state.actions.handle())}>{state.count}</button>; }`,
      { ...f.modules, "box-library": { ...f.modules["box-library"], useBox: actualHook }, evidence: { record: (...values: any[]) => received.push(values) } }, { manifests: f.manifests });
    const view = mount(result.exports.App); await tick();
    view.click('button');
    expect(received[0]).toEqual([f.stores[0].set, f.stores[0].listeners, f.stores[0]]);
    view.dispose(); await tick(); expect(f.bindings).toHaveLength(0);
  });

  it("uses the same source policy for compiled factory hooks", async () => {
    for (const role of ["value", "accessor"] as const) {
      const f = library();
      f.manifests["box-library"].hooks!.useBox = { runtime: "compiled", shape: "value", fields: { value: role } };
      const nativeHook = (initial: () => any) => {
        const store = f.modules["box-library"].create(initial());
        return role === "accessor" ? () => store : store;
      };
      const result = await buildWithModules(`import { useBox } from "box-library";
        function App() { const state = useBox({ count: 1 }); return <b>{state.count.get()}</b>; }`,
        { ...f.modules, "box-library": { ...f.modules["box-library"], useBox: nativeHook } }, { manifests: f.manifests });
      const view = mount(result.exports.App);
      expect(view.text).toBe("1");
      expect(result.code).not.toContain("useReactHook");
      f.stores[0].set({ count: 2 }); expect(view.text).toBe("2");
      view.dispose(); expect(f.bindings).toHaveLength(0);
    }
  });

  it("rewrites callbacks declared before their local source factory", async () => {
    const f = library();
    const result = await buildWithModules(`import { create } from "box-library";
      function App() {
        function read() { return state.count.get(); }
        const state = create({ count: 1 });
        return <b>{read()}</b>;
      }`, f.modules, { manifests: f.manifests });
    const view = mount(result.exports.App);
    expect(view.text).toBe("1");
    f.stores[0].set({ count: 2 }); expect(view.text).toBe("2");
    view.dispose(); expect(f.bindings).toHaveLength(0);
  });

  it("does not mistake a shadowed factory or nested source name for a configured source", async () => {
    const f = library();
    const result = await buildWithModules(`import { create } from "box-library";
      function App() {
        const state = create({ count: 1 });
        const other = ((state) => state.count)({ count: 9 });
        return <b>{state.count + other}</b>;
      }
      function Plain({ create }) { const state = create(); return <i>{state.count}</i>; }`, f.modules, { manifests: f.manifests });
    const view = mount(result.exports.App);
    expect(view.text).toBe("10");
    const plain = mount(result.exports.Plain, { create: () => () => ({ count: 5 }) });
    expect(plain.text).toBe("5");
    view.dispose(); plain.dispose();
  });

  it("does not rewrite an application's function named externalHandle", async () => {
    const result = await buildWithModules(`import {externalHandle} from "utility";
      function App() { return <b>{externalHandle(2)}</b>; }`, { utility: { externalHandle: (value: number) => value + 1 } });
    const view = mount(result.exports.App); expect(view.text).toBe("3"); view.dispose();
  });

  it("rejects mutable local roots and leaves unused source factories unregistered", async () => {
    const f = library();
    expect(() => compile(`import { create } from "box-library"; function App() { let state = create({ count: 1 }); return <b>{state.count}</b>; }`, { manifests: f.manifests })).toThrow("const declarations");
    const result = await buildWithModules(`import { create } from "box-library"; function App() { const state = create({ count: 1 }); return <b>unused</b>; }`, f.modules, { manifests: f.manifests });
    const view = mount(result.exports.App);
    expect(f.stores).toHaveLength(1);
    expect(f.registrations).toBe(0);
    expect(result.code).not.toContain("externalSourceReference");
    view.dispose();
  });
});

describe("compiled hooks with external sources", () => {
  it("binds explicit and dynamic store reads in a hook's returned fields", async () => {
    const f = library();
    const result = await buildWithModules(`import { create } from "box-library";
      const state = create({ count: 1, selected: 'a', people: { a: { name: 'Ada' }, b: { name: 'Grace' } } });
      function useDetails() { return { count: state.count.get(), name: state.people[state.selected].name }; }
      function App() { const { count, name } = useDetails(); return <b>{count}:{name}</b>; }`, f.modules, { manifests: f.manifests });
    const view = mount(result.exports.App);
    expect(view.text).toBe("1:Ada");
    expect(f.bindings.map(b => b.path.join('.')).sort()).toEqual(['count', 'people.a.name', 'selected']);
    f.stores[0].set((s: any) => ({ ...s, count: 2, selected: 'b' }));
    expect(view.text).toBe("2:Grace");
    expect(f.bindings.map(b => b.path.join('.')).sort()).toEqual(['count', 'people.b.name', 'selected']);
    view.dispose(); expect(f.bindings).toHaveLength(0);
  });

  it("retains only the consumed leaf through hook arguments and returned paths", async () => {
    const f = library();
    const result = await buildWithModules(`import { create } from "box-library"; import { useState } from "react";
      const state = create({ people: { a: { name: 'Ada' }, b: { name: 'Grace' } } });
      function usePerson(source, id) { return source.people[id]; }
      function useName(person) { return person.name.get(); }
      function App() {
        const [id, setId] = useState('a');
        const person = usePerson(state, id);
        const name = useName(person);
        return <button onClick={() => setId(id => id === 'a' ? 'b' : 'a')}>{name}</button>;
      }`, f.modules, { manifests: f.manifests });
    const view = mount(result.exports.App);
    expect(view.text).toBe('Ada');
    expect(f.bindings.map(b => b.path.join('.'))).toEqual(['people.a.name']);
    view.click('button'); expect(view.text).toBe('Grace');
    expect(f.bindings.map(b => b.path.join('.'))).toEqual(['people.b.name']);
    f.stores[0].set((s: any) => ({ people: { ...s.people, b: { name: 'Augusta' } } }));
    expect(view.text).toBe('Augusta');
    view.dispose(); expect(f.bindings).toHaveLength(0);
  });

  it("creates a hook-local source once and forwards its handle to a compiled child", async () => {
    const f = library();
    const result = await buildWithModules(`import { create } from "box-library"; import { useState } from "react";
      function useSource(initial) { const state = create({ person: { name: initial } }); return state; }
      function Person({ person }) { return <b>{person.name.get()}</b>; }
      function App() {
        const [initial, setInitial] = useState('Ada'); const source = useSource(initial);
        return <div><Person person={source.person}/><button onClick={() => setInitial('ignored')}>change</button></div>;
      }`, f.modules, { manifests: f.manifests });
    const view = mount(result.exports.App);
    expect(view.text).toBe('Adachange'); expect(f.stores).toHaveLength(1);
    expect(f.bindings.map(b => b.path.join('.'))).toEqual(['person.name']);
    view.click('button'); expect(view.text).toBe('Adachange'); expect(f.stores).toHaveLength(1);
    f.stores[0].set({ person: { name: 'Grace' } }); expect(view.text).toBe('Gracechange');
    view.dispose(); expect(f.bindings).toHaveLength(0);
  });

  it("preserves React factory lifecycle inside a compiled hook under Strict Mode", async () => {
    const f = library();
    const result = await buildWithModules(`import { useBox } from "box-library";
      function useSource() { const state = useBox({ person: { name: 'Ada' } }); return state; }
      function Person({ person }) { return <b>{person.name}</b>; }
      function App() { const source = useSource(); return <Person person={source.person}/>; }`, f.modules, { manifests: f.manifests });
    const container = document.createElement('div'); document.body.appendChild(container);
    const root = createRoot(container);
    try {
      root.render(React.createElement(React.StrictMode, null, React.createElement(bridge(result.exports.App))));
      await tick(8); expect(container.textContent).toBe('Ada');
      expect(f.bindings.map(b => b.path.join('.'))).toEqual(['person.name']);
      const store = f.bindings[0].store as Store;
      store.set({ person: { name: 'Grace' } }); expect(container.textContent).toBe('Grace');
    } finally { root.unmount(); await tick(8); container.remove(); }
    expect(f.bindings).toHaveLength(0);
    expect(f.stores.every(store => store.listeners.size === 0)).toBe(true);
    expect(f.unmounts).toBeGreaterThan(0);
  });

  it("forwards source paths into separately compiled hooks using their manifests", async () => {
    const f = library();
    const hooks = await buildWithModules(`export function useName(person) { return person.name.get(); }
      export function usePerson(source) { return source.person; }`, f.modules, { manifests: f.manifests });
    const result = await buildWithModules(`import { create } from "box-library"; import { useName, usePerson } from "compiled-hooks";
      const state = create({ person: { name: 'Ada' } });
      function App() { const person = usePerson(state); const name = useName(person); return <b>{name}</b>; }`,
      { ...f.modules, 'compiled-hooks': hooks.exports },
      { manifests: { ...f.manifests, 'compiled-hooks': { hooks: hooks.manifest } } });
    const view = mount(result.exports.App);
    expect(view.text).toBe('Ada'); expect(f.bindings.map(b => b.path.join('.'))).toEqual(['person.name']);
    f.stores[0].set({ person: { name: 'Grace' } }); expect(view.text).toBe('Grace');
    view.dispose(); expect(f.bindings).toHaveLength(0);
  });

  it.each(['direct', 'alias', 'forwarded'])("preserves mutable object invalidation through a %s getter return", async mode => {
    const f = library();
    const body = mode === 'alias' ? 'const person = state.person.get(); return person;'
      : mode === 'forwarded' ? 'return source.person.get();' : 'return state.person.get();';
    const result = await buildWithModules(`import { create } from "box-library";
      const state = create({ person: { name: 'Ada' } });
      function usePerson(source) { ${body} }
      function App() { const person = usePerson(state); return <b>{person.name}</b>; }`, f.modules, { manifests: f.manifests });
    const view = mount(result.exports.App);
    const person = f.stores[0].get().person;
    expect(view.text).toBe('Ada'); expect(f.bindings.map(b => b.path.join('.'))).toEqual(['person']);
    person.name = 'Grace'; f.stores[0].set((s: any) => s);
    expect(f.stores[0].get().person).toBe(person); expect(view.text).toBe('Grace');
    expect(f.bindings.map(b => b.path.join('.'))).toEqual(['person']);
    view.dispose(); expect(f.bindings).toHaveLength(0);
  });

  it("memoizes ordinary getters when unrelated source manifests are enabled", async () => {
    const f = library();
    let reads = 0;
    const source = { get: () => { reads++; return { count: 1 }; } };
    const result = await buildWithModules(`import { source } from "ordinary";
      function usePair(source) { const value = source.get(); return { first: value, second: value }; }
      function App() { const { first, second } = usePair(source); return <b>{first === second ? 'same' : 'different'}</b>; }`,
      { ordinary: { source } }, { manifests: f.manifests });
    const view = mount(result.exports.App);
    expect(view.text).toBe('same'); expect(reads).toBe(1);
    expect(f.bindings).toHaveLength(0);
    view.dispose();
  });

  it.each(['fallback', 'conditional', 'nested-alias', 'child-prop'])("propagates mutable object invalidation through %s expressions", async mode => {
    const f = library();
    const expression = mode === 'fallback' ? 'state.person.get() ?? state.fallback.get()'
      : mode === 'conditional' ? 'state.show.get() ? state.person.get() : state.fallback.get()'
      : 'state.get().person';
    const body = mode === 'nested-alias' ? `const whole = state.get(); const person = whole.person; return person;`
      : `return ${expression};`;
    const result = await buildWithModules(`import { create } from "box-library";
      const state = create({ show: true, person: { name: 'Ada' }, fallback: { name: 'Grace' } });
      function usePerson() { ${body} }
      function Person({ person }) { return <b>{person.name}</b>; }
      function App() { const person = usePerson(); return ${mode === 'child-prop' ? '<Person person={person}/>' : '<b>{person.name}</b>'}; }`,
      f.modules, { manifests: f.manifests });
    const view = mount(result.exports.App);
    const paths = f.bindings.map(b => b.path.join('.')).sort();
    expect(view.text).toBe('Ada');
    f.stores[0].get().person.name = 'Augusta'; f.stores[0].set((s: any) => s);
    expect(view.text).toBe('Augusta');
    expect(f.bindings.map(b => b.path.join('.')).sort()).toEqual(paths);
    if (mode === 'fallback') {
      f.stores[0].set((s: any) => { s.person = null; return s; });
      expect(view.text).toBe('Grace');
      expect(f.bindings.map(b => b.path.join('.')).sort()).toEqual(['fallback', 'person']);
      f.stores[0].get().fallback.name = 'Katherine'; f.stores[0].set((s: any) => s);
      expect(view.text).toBe('Katherine');
      f.stores[0].set((s: any) => { s.person = { name: 'Ada' }; return s; });
      expect(view.text).toBe('Ada');
      expect(f.bindings.map(b => b.path.join('.'))).toEqual(['person']);
    }
    view.dispose(); expect(f.bindings).toHaveLength(0);
  });

  it.each(['object', 'array', 'nested', 'return-container'])("forwards references in %s containers without intermediate bindings", async mode => {
    const f = library();
    const hook = mode === 'array' ? 'function useCount(options) { return options[0].count.get(); }'
      : mode === 'nested' ? 'function useCount(options) { return options.options.source.count.get(); }'
      : 'function useCount({ source }) { return source.count.get(); }';
    const argument = mode === 'array' ? '[state]' : mode === 'nested' ? '{ options: { source: state } }'
      : '{ source: state }';
    const result = await buildWithModules(`import { create } from "box-library";
      const state = create({ count: 1 });
      function useOptions(source) { return { options: { source } }; }
      ${hook}
      function App() { ${mode === 'return-container' ? 'const { options } = useOptions(state);' : ''} const count = useCount(${mode === 'return-container' ? 'options' : argument}); return <b>{count}</b>; }`, f.modules, { manifests: f.manifests });
    const view = mount(result.exports.App);
    expect(view.text).toBe('1'); expect(f.bindings.map(b => b.path.join('.'))).toEqual(['count']);
    f.stores[0].set({ count: 2 }); expect(view.text).toBe('2');
    view.dispose(); expect(f.bindings).toHaveLength(0);
  });

  it("rejects a hook bailout with compiler-only source reads", () => {
    const f = library();
    expect(() => compile(`import { create } from "box-library";
      const state = create({ count: 1 });
      function useBad() { return <b>{state.count}</b>; }
      function App() { const value = useBad(); return <div>{value}</div>; }`, { manifests: f.manifests }))
      .toThrow('useBad cannot fall back to React with compiler-only values');
  });
});

describe("forwarded source syntax guards", () => {
  it.each(["source.count = 2", "source.count += 1", "source.count++", "delete source.count", "source.person.name = 'Grace'"])("rejects %s without a snapshot write or binding", async expression => {
    const f = library();
    const errors: unknown[] = [];
    const result = await buildWithModules(`import { create } from 'box-library'; import { report } from 'reporter';
      function Child({ source }) { return <button onClick={() => { try { ${expression}; } catch (error) { report(error); } }}>write</button>; }
      function App() { const state = create({ count: 1, person: { name: 'Ada' } }); return <Child source={state}/>; }`,
      { ...f.modules, reporter: { report: (error: unknown) => errors.push(error) } }, { manifests: f.manifests });
    const view = mount(result.exports.App);
    view.click('button');
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain('handle API for writes');
    expect(f.stores[0].get()).toEqual({ count: 1, person: { name: 'Ada' } });
    expect(f.bindings).toHaveLength(0);
    view.dispose();
  });

  it.each(["source?.person", "source.person?.name", "source?.get()", "source.person.name.get?.()"])("rejects forwarded optional access %s before binding", async expression => {
    const f = library();
    const errors: unknown[] = [];
    const result = await buildWithModules(`import { create } from 'box-library'; import { report } from 'reporter';
      function Child({ source }) { return <button onClick={() => { try { const value = ${expression}; } catch (error) { report(error); } }}>read</button>; }
      function App() { const state = create({ person: { name: 'Ada' } }); return <Child source={state}/>; }`,
      { ...f.modules, reporter: { report: (error: unknown) => errors.push(error) } }, { manifests: f.manifests });
    const view = mount(result.exports.App);
    view.click('button');
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain('optional paths are not supported');
    expect(f.bindings).toHaveLength(0);
    view.dispose();
  });

  it("preserves ordinary writes and optional access in source-enabled modules", async () => {
    const f = library();
    const value = { count: 1, person: undefined as { name: string } | undefined };
    const result = await buildWithModules(`function Child({ source }) { return <button onClick={() => { source.count += 1; source.person = { name: 'Ada' }; }}>write</button>; }
      function App({ value }) { return <div><Child source={value}/><b>{value.person?.name ?? 'none'}</b></div>; }`, f.modules, { manifests: f.manifests });
    const view = mount(result.exports.App, { value: () => value });
    expect(view.text).toBe('writenone');
    view.click('button');
    expect(value).toEqual({ count: 2, person: { name: 'Ada' } });
    expect(f.bindings).toHaveLength(0);
    view.dispose();
  });

  it("preserves ordinary optional chains and native receivers", async () => {
    const f = library();
    const result = await buildWithModules(`function App({ value }) { return <b>{value?.person.name?.toUpperCase() ?? 'none'}</b>; }`, f.modules, { manifests: f.manifests });
    const view = mount(result.exports.App, { value: () => undefined });
    expect(view.text).toBe('none');
    view.dispose();
    const present = mount(result.exports.App, { value: () => ({ person: { name: 'Ada' } }) });
    expect(present.text).toBe('ADA');
    present.dispose();
  });

  it.each(["const { count } = create({ count: 1 });", "const [count] = create([1]);"])("diagnoses destructured factory results: %s", declaration => {
    const f = library();
    expect(() => compile(`import { create } from 'box-library'; function App() { ${declaration} return <b>{count.get()}</b>; }`, { manifests: f.manifests }))
      .toThrow('source factory results cannot be destructured');
  });

  it.each([false, true])("updates native metadata and aliases without value bindings (declared hook: %s)", async declared => {
    const f = library();
    const first = Object.assign(f.modules['box-library'].create({}), { id: 'first', actions: { label: () => 'A' } });
    const second = Object.assign(f.modules['box-library'].create({}), { id: 'second', actions: { label: () => 'B' } });
    f.manifests['box-library'].sources![0].factories!.push('usePick');
    f.manifests['box-library'].sources![0].handleProperties = ['id', 'actions'];
    if (declared) f.manifests['box-library'].hooks!.usePick = { runtime: 'react', shape: 'value', fields: { value: 'value' } };
    const result = await buildWithModules(`import { useState } from 'react'; import { usePick } from 'box-library';
      function App() { const [pick, setPick] = useState(false); const state = usePick(pick);
        const label = state.id; const actions = state.actions;
        return <button onClick={() => setPick(p => !p)}>{state.id}:{label}:{actions.label()}</button>; }`,
      { ...f.modules, 'box-library': { ...f.modules['box-library'], usePick: (pick: boolean) => pick ? second : first } }, { manifests: f.manifests });
    const view = mount(result.exports.App);
    await tick();
    expect(view.text).toBe('first:first:A');
    view.click('button'); await tick();
    expect(view.text).toBe('second:second:B');
    expect(f.bindings).toHaveLength(0);
    view.dispose();
  });
});

it("preserves forwarded native field writes and optional native method receivers", async () => {
  const f = library();
  const source = Object.assign(f.modules['box-library'].create({ count: 1 }), { id: 'first', actions: { count: 0 } });
  f.manifests['box-library'].sources![0].handleProperties = ['id', 'actions'];
  const result = await buildWithModules(`function Child({ source }) { return <button onClick={() => {
    source.id = 'second'; source.actions.count++; source.set?.({ count: 2 });
  }}>write</button>; } function App({ source }) { return <Child source={source}/>; }`, f.modules, { manifests: f.manifests });
  f.modules['box-adapter'].prepare(source);
  const surface = f.manifests['box-library'].sources![0];
  const { configureExternalSource } = await import('../src/runtime/index.js');
  configureExternalSource(source, surface);
  const view = mount(result.exports.App, { source: () => source });
  view.click('button');
  expect(source.id).toBe('second');
  expect(source.actions.count).toBe(1);
  expect(source.get()).toEqual({ count: 2 });
  expect(f.bindings).toHaveLength(0);
  view.dispose();
});

it("diagnoses a configured root's optional read call", () => {
  const f = library();
  expect(() => compile(`import { create } from 'box-library'; function App() { const source = create({ count: 1 }); return <b>{source.get?.()}</b>; }`, { manifests: f.manifests }))
    .toThrow('optional paths are not supported');
});

it("rejects a source reached inside an ordinary optional container", async () => {
  const f = library();
  const errors: unknown[] = [];
  const result = await buildWithModules(`import { create } from 'box-library'; import { report } from 'reporter';
    function Child({ options }) { return <button onClick={() => { try { const value = options?.source.count; } catch (error) { report(error); } }}>read</button>; }
    function App() { const state = create({ count: 1 }); return <Child options={{ source: state }}/>; }`,
    { ...f.modules, reporter: { report: (error: unknown) => errors.push(error) } }, { manifests: f.manifests });
  const view = mount(result.exports.App); view.click('button');
  expect(String(errors[0])).toContain('optional paths are not supported');
  expect(f.bindings).toHaveLength(0); view.dispose();
});

it("preserves awaited keys, null short-circuit and optional deletion in ordinary callbacks", async () => {
  const f = library(); const values: unknown[] = []; let keys = 0;
  const result = await buildWithModules(`import { key, report } from 'reporter'; function App({ value }) {
    return <button onClick={async () => { report(value?.[await key()]?.name); report(delete value?.person); }}>read</button>; }`,
    { ...f.modules, reporter: { key: async () => { keys++; return 'person'; }, report: (value: unknown) => values.push(value) } }, { manifests: f.manifests });
  const empty = mount(result.exports.App, { value: () => undefined }); empty.click('button'); await tick();
  expect(values).toEqual([undefined, true]); expect(keys).toBe(0); empty.dispose(); values.length = 0;
  const value = { person: { name: 'Ada' } };
  const present = mount(result.exports.App, { value: () => value }); present.click('button'); await tick();
  expect(values).toEqual(['Ada', true]); expect(keys).toBe(1); expect(value).toEqual({}); present.dispose();
});

it.each(['as any', '!'])("retains the React boundary for typed source hooks (%s)", async suffix => {
  const f = library();
  const result = await buildWithModules(`import { useBox } from 'box-library'; function App() { const state = useBox({ count: 1 })${suffix}; return <button onClick={() => state.set({ count: 2 })}>{state.count.get()}</button>; }`, f.modules, { manifests: f.manifests });
  const view = mount(result.exports.App); await tick(); expect(view.text).toBe('1');
  view.click('button'); await tick(); expect(view.text).toBe('2');
  view.dispose(); await tick(); expect(f.bindings).toHaveLength(0); expect(f.unmounts).toBe(1);
});

it.each([['value?.get().name', undefined], ['value.get?.().name', {}]])("preserves optional call short-circuit through its continuation (%s)", async (expression, value) => {
  const f = library();
  const result = await buildWithModules(`function App({ value }) { return <b>{${expression} ?? 'none'}</b>; }`, f.modules, { manifests: f.manifests });
  const view = mount(result.exports.App, { value: () => value }); expect(view.text).toBe('none'); view.dispose();
  const present = mount(result.exports.App, { value: () => ({ label: 'Ada', get() { return { name: this.label }; } }) });
  expect(present.text).toBe('Ada'); present.dispose();
});

it.each(['const { count } = create({ count: 1 });', 'const [count] = create([1]);'])("diagnoses module-level destructured source factories (%s)", declaration => {
  const f = library();
  expect(() => compile(`import { create } from 'box-library'; ${declaration} function App() { return <b>{count}</b>; }`, { manifests: f.manifests }))
    .toThrow('source factory results cannot be destructured');
});
