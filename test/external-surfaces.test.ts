import { describe, expect, it } from "vitest";
import { compile, createSiblingResolver, type ExternalSourceConfig } from "../src/compiler/index.js";
import { batch, configureExternalSource, externalComputed, externalMember, externalReader, externalReference, registerExternalSource } from "../src/runtime/index.js";
import { sourceManifests, buildWithModules, mount } from "./harness.js";

const config: ExternalSourceConfig = {
  module: "library", factories: ["create"], values: ["store"], valueProperties: ["state"],
  handleProperties: ["id", "actions"], readMethods: ["get"], methods: ["set"],
  setup: { module: "adapter", export: "prepare" },
};
function library() {
  let current = { count: 1, person: { name: "Ada" }, get(n: number) { return this.count + n; }, format() { return `#${this.count}`; } };
  const listeners = new Set<() => void>();
  const paths: string[] = [];
  const store = {
    id: "original", get state() { return current; }, get: () => current,
    set(change: Partial<typeof current>) { current = { ...current, ...change }; batch(() => { for (const notify of [...listeners]) notify(); }); },
    actions: { increment: () => { store.set({ count: current.count + 1 }); return current.count; } },
  };
  let registered = false;
  const read = (path: readonly string[], operation: "value" | "keys") => {
    let value: any = current;
    for (const key of path) value = value[key];
    return operation === "keys" ? Object.keys(value) : value;
  };
  function prepare() {
    if (registered) return;
    registered = true;
    registerExternalSource(store, (path, op) => externalComputed(() => read(path, op), notify => {
      paths.push(path.join(".")); listeners.add(notify);
      return () => { listeners.delete(notify); paths.splice(paths.indexOf(path.join(".")), 1); };
    }), read, (path, name) => {
      let handle: any = store; for (const key of path) handle = handle[key];
      const method = handle[name]; return (...args) => Reflect.apply(method, handle, args);
    });
  }
  return { store, prepare, paths, listeners };
}
async function build(source: string, f: ReturnType<typeof library>, extra = {}) {
  return buildWithModules(source, { library: { store: f.store, ...extra }, adapter: { prepare: f.prepare } }, { manifests: sourceManifests([config]) });
}

describe("generic external surfaces", () => {
  it("hoists one surface policy across component setups and avoids occupied names", () => {
    const result = compile(`import { store } from "library";
      const _$externalSurface = "occupied";
      function First() { return <b>{store.state.count}</b>; }
      function Second() { return <i>{store.get().count}</i>; }`, { manifests: sourceManifests([config]) });
    expect(result.code.match(/valueProperties: \["state"\]/g)).toHaveLength(1);
    expect(result.code.match(/configureExternalSource\(store, _\$externalSurface_\d+\)/g)).toHaveLength(2);
  });
  it("canonicalizes explicit getters and value properties before retaining bindings", async () => {
    const f = library();
    const result = await build(`import { store } from "library";
      function App() { return <b>{store.state === store.get() ? store.state.count : -1}</b>; }`, f);
    const view = mount(result.exports.App);
    expect(view.text).toBe("1"); expect(f.paths).toEqual(["", "count"]);
    f.store.set({ count: 2 }); expect(view.text).toBe("2");
    view.dispose(); expect(f.paths).toEqual([]);
  });

  it("normalizes forwarded value-property paths once, with no intermediate bindings", async () => {
    const f = library();
    const result = await build(`import { store } from "library";
      function Child({ value }) { return <b>{value.name}</b>; }
      function App() { return <Child value={store.state.person}/>; }`, f);
    const view = mount(result.exports.App);
    expect(view.text).toBe("Ada"); expect(f.paths).toEqual(["person.name"]);
    f.store.set({ person: { name: "Grace" } }); expect(view.text).toBe("Grace");
    view.dispose(); expect(f.listeners.size).toBe(0);
  });

  it("preserves native properties, namespaces and original method references through forwarding", async () => {
    const f = library();
    const result = await build(`import { store, same } from "library";
      function Child({ source }) { return <button onClick={() => source.actions.increment()}>{source.id}:{same(source.get)}:{source.get().count}</button>; }
      function App() { return <Child source={store}/>; }`, f, { same: (fn: unknown) => fn === f.store.get ? "same" : "wrong" });
    const view = mount(result.exports.App);
    expect(view.text).toBe("original:same:1");
    view.click("button"); expect(view.text).toBe("original:same:2");
    expect(f.paths).toEqual([""]); view.dispose();
  });

  it("data methods inside a value property retain their receiver and arguments", async () => {
    const f = library();
    const result = await build(`import { store } from "library";
      function Child({ value }) { return <b>{value.get(3)}</b>; }
      function App() { return <div><i>{store.state.get(2)}</i><Child value={store.state}/></div>; }`, f);
    const view = mount(result.exports.App);
    expect(view.text).toBe("34");
    f.store.set({ count: 2 }); expect(view.text).toBe("45");
    view.dispose();
  });

  it("canonicalizes dynamic value-property reads and membership", async () => {
    const f = library();
    const result = await build(`import { store, key } from "library";
      function App() { return <b>{store[key].count}:{Object.keys(store.state.person).join(",")}</b>; }`, f, { key: "state" });
    const view = mount(result.exports.App);
    expect(view.text).toBe("1:name"); expect(f.paths).toEqual(["count", "person"]);
    view.dispose();
  });

  it("allows arbitrary data methods and compiles keys in native namespaces", async () => {
    const f = library();
    const result = await build(`import { store } from "library";
      function Child({ value }) { return <b>{value.format()}</b>; }
      function App() { return <div><i>{store.state.format()}</i><Child value={store.state}/><button onClick={() => store.actions[store.state.count > 0 ? "increment" : "missing"]()}>add</button></div>; }`, f);
    const view = mount(result.exports.App);
    expect(view.text).toBe("#1#1add");
    view.click("button"); expect(view.text).toBe("#2#2add");
    expect(f.paths).toEqual(["", ""]); // One whole-value consumer in each component.
    view.dispose(); expect(f.paths).toEqual([]);
  });

  it("supports direct registration and rejects conflicting policies", () => {
    const f = library(); f.prepare(); configureExternalSource(f.store, config);
    configureExternalSource(f.store, config);
    expect(externalReader(f.store)(["state", "count"])).toBe(1);
    const value = externalMember(f.store, "state");
    expect(externalMember(value, "get")).not.toBe(f.store.get);
    expect(externalReference(f.store, ["state"]).read()).toBe(f.store.state);
    expect(() => configureExternalSource(f.store, { valueProperties: ["different"] })).toThrow("conflicting");
    expect(() => configureExternalSource({}, config)).toThrow("registered");
  });

  it("keeps surface helpers out of modules with no consumed source", () => {
    const result = compile(`import { store } from "library"; function App() { return <b>{store.id}</b>; }`, { manifests: sourceManifests([config]) });
    expect(result.code).not.toContain("configureExternalSource");
    expect(result.code).not.toContain('from "adapter"');
  });

  it("discovers configured currying and constructors through aliases and barrels", () => {
    const files: Record<string, string> = {
      "/stores.ts": `import { create, Store } from "library";
        const creator = create(); export const curried = creator({}); export const constructed = new Store({});
        export const factory = create(); export const ordinary = new Unknown({});`,
      "/barrel.ts": `export * from "./stores.js";`,
    };
    const siblings = createSiblingResolver({ readFile: file => files[file] ?? null, resolvePath: (_from, name) => "/" + name.slice(2), analyze: () => { throw new Error("Not compiling stores"); },
      sources: [{ ...config, curriedFactories: ["create"], constructors: ["Store"] }] });
    const lookup = siblings.externalsFor("/App.tsx");
    expect(lookup("curried", "./barrel")).toMatchObject({ kind: "value" });
    expect(lookup("constructed", "./barrel")).toMatchObject({ kind: "value" });
    expect(lookup("factory", "./barrel")).toMatchObject({ kind: "factory", curried: false });
    expect(lookup("ordinary", "./barrel")).toBeNull();
  });
});

it("keeps optional access after explicit getter materialization ordinary", async () => {
  const f = library();
  const result = await build(`import { store } from 'library';
    function Child({ source }) { return <i>{source.get()?.person.name}</i>; }
    function App() { return <div><b>{store.get()?.person.name}</b><Child source={store}/></div>; }`, f);
  const view = mount(result.exports.App); expect(view.text).toBe('AdaAda');
  f.store.set({ person: { name: 'Grace' } }); expect(view.text).toBe('GraceGrace');
  view.dispose(); expect(f.listeners.size).toBe(0);
});
