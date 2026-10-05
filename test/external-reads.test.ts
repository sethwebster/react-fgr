import { describe, expect, it } from "vitest";
import { compile, type ExternalSourceConfig } from "../src/compiler/index.js";
import { computed, createExternalSource, registerExternalSource, createRoot, effect, externalComputed, externalKeys, externalProperty, externalReader, externalReference, externalReferenceReader, getOwner, onCleanup, runWithOwner, signal } from "../src/runtime/index.js";
import { retainResource } from "../src/runtime/signal.js";
import { sourceManifests, buildWithModules, mount } from "./harness.js";

const externalSources: ExternalSourceConfig[] = [{ module: "store-library", factories: ["store"], values: ["state"], handles: ["handle"] }];

describe("external reactive reads", () => {
  it("automatically prepares a native factory source once per component before all readers", async () => {
    const count = signal(1);
    const original = { count: {} };
    let factoryCalls = 0, setupCalls = 0, registrations = 0, active = 0;
    const registered = new WeakSet<object>();
    const prepare = (value: object) => {
      setupCalls++;
      expect(value).toBe(original);
      if (!registered.has(value)) {
        registrations++;
        registerExternalSource(value, (path, operation) => {
          active++;
          onCleanup(() => active--);
          return operation === "keys" ? () => ["count"] : count;
        });
        registered.add(value);
      }
      // The compiler must keep the original source, ignoring this return value.
      return { wrong: true };
    };
    const result = await buildWithModules(`
      import { store as createStore } from "store-library";
      const _$externalSetup = "occupied";
      const state = createStore();
      function App() { return <div><b>{state.count}</b><i>{Object.keys(state).join(",")}</i></div>; }
    `, { "store-library": { store: () => { factoryCalls++; return original; } }, "store-adapter": { prepare } },
    { manifests: sourceManifests([{ ...externalSources[0], setup: { module: "store-adapter", export: "prepare" } }]) });
    expect(factoryCalls).toBe(1);
    expect(setupCalls).toBe(0);
    expect(active).toBe(0);
    const first = mount(result.exports.App);
    expect(first.text).toBe("1count");
    expect(setupCalls).toBe(1);
    expect(active).toBe(2); // One value binding and one membership binding.
    count.set(2);
    expect(first.text).toBe("2count");
    expect(setupCalls).toBe(1);
    const second = mount(result.exports.App);
    expect(second.text).toBe("2count");
    expect(setupCalls).toBe(2);
    expect(registrations).toBe(1);
    first.dispose(); second.dispose();
    expect(active).toBe(0);
  });

  it("imports configured setup exports only for compiled consumers and preserves ordinary factories", () => {
    const options = { manifests: sourceManifests([{ ...externalSources[0], setup: { module: "store-adapter", export: "prepare" } }]) };
    const compiled = compile(`
      import { store } from "store-library";
      const state = store();
      function App() { return <span>{state.count}</span>; }
    `, options);
    expect(compiled.code).toMatch(/import \{ prepare as .* \} from "store-adapter"/);
    expect(compiled.code).toContain("const state = store()");
    expect(compiled.code.indexOf("(state);")).toBeLessThan(compiled.code.indexOf("externalReference(state"));
    const unused = compile(`
      import { store } from "store-library";
      const state = store();
      function App() { return <span>ordinary</span>; }
    `, options);
    expect(unused.code).not.toContain("store-adapter");
    const ordinary = compile(`
      import { store } from "store-library";
      const state = store();
      export function read() { return state.count; }
    `, options);
    expect(ordinary.code).not.toContain("store-adapter");
    expect(ordinary.code).toContain("state.count");
  });

  it("prepares imported sources with their own library setup, including forwarded roots", async () => {
    const first = {}, second = {};
    const order: string[] = [];
    const result = await buildWithModules(`
      import { first as a } from "library-a";
      import { second as b } from "library-b";
      function Child({ source }) { return <b>{source.count}</b>; }
      function App() { return <div><Child source={a}/><i>{b.count}</i></div>; }
    `, { "library-a": { first }, "library-b": { second },
      "adapter-a": { prepare: (value: object) => { expect(value).toBe(first); order.push("a"); registerExternalSource(value, () => () => "A"); } },
      "adapter-b": { prepare: (value: object) => { expect(value).toBe(second); order.push("b"); registerExternalSource(value, () => () => "B"); } },
    }, { manifests: sourceManifests([
      { module: "library-a", values: ["first"], setup: { module: "adapter-a", export: "prepare" } },
      { module: "library-b", values: ["second"], setup: { module: "adapter-b", export: "prepare" } },
    ]) });
    expect(order).toEqual([]);
    const view = mount(result.exports.App);
    expect(view.text).toBe("AB");
    expect(order).toEqual(["a", "b"]);
    view.dispose();
  });

  it("registers existing handles and shares default method reads with bare consumption", async () => {
    const count = signal(1);
    let active = 0, created = 0;
    const original = { count: { get: () => count(), set: (value: number) => count.set(value) } };
    const state = registerExternalSource(original, (path) => {
      expect(path).toEqual(["count"]);
      active++; created++;
      onCleanup(() => active--);
      return count;
    }, () => count(), (path, name) => {
      expect(path).toEqual(["count"]);
      const receiver = original.count;
      const method = receiver[name as "set"];
      return (...args) => Reflect.apply(method, receiver, args);
    });
    expect(state).toBe(original);
    const options = [{ ...externalSources[0], readMethods: ["get"], methods: ["set"] }];
    const result = await buildWithModules(`
      import { state } from "store-library";
      function App() { return <button onClick={() => state.count.set(2)}>{state.count + state.count.get()}</button>; }
    `, { "store-library": { state } }, { manifests: sourceManifests(options) });
    const view = mount(result.exports.App);
    expect(view.text).toBe("2");
    expect(active).toBe(1);
    expect(created).toBe(1);
    view.click("button");
    expect(view.text).toBe("4");
    expect(created).toBe(1);
    view.dispose();
    expect(active).toBe(0);
    expect(() => registerExternalSource(original, () => count)).toThrow("already registered");
  });

  it("keeps ordinary methods and method lookup before argument evaluation", async () => {
    const events: string[] = [];
    const ordinary = { base: 2, get get() { events.push("method"); return function (this: { base: number }, n: number) { return this.base + n; }; } };
    const result = await buildWithModules(`
      function App({ value, next }) { return <span>{value.get(next())}</span>; }
    `, {}, { manifests: sourceManifests([{ module: "store-library", readMethods: ["get"], methods: ["set"] }]) });
    const view = mount(result.exports.App, { value: () => ordinary, next: () => () => { events.push("argument"); return 3; } });
    expect(view.text).toBe("5");
    expect(events).toEqual(["method", "argument"]);
    view.dispose();
  });

  it("rejects configured read options explicitly instead of silently losing tracking", () => {
    expect(() => compile(`
      import { state } from "store-library";
      function App() { return <span>{state.count.get(true)}</span>; }
    `, { manifests: sourceManifests([{ ...externalSources[0], readMethods: ["get"] }]) })).toThrow("require zero arguments");
  });

  it("keeps matching method names library-specific through direct and forwarded reads", async () => {
    const first = registerExternalSource({ count: {} }, () => () => "value-a", () => "value-a",
      (path) => () => externalReader(first)(path));
    let secondBindings = 0;
    const originalSecond = { count: { get: () => "handle-b" } };
    const second = registerExternalSource(originalSecond, () => {
      secondBindings++;
      return () => "wrong-value-b";
    }, () => "wrong-value-b", () => originalSecond.count.get);
    const result = await buildWithModules(`
      import { first } from "library-a";
      import { second } from "library-b";
      function Child({ cell }) { return <b>{cell.get()}</b>; }
      function App() { return <div><i>{first.count.get()}</i><i>{second.count.get()}</i><Child cell={first.count}/><Child cell={second.count}/></div>; }
    `, { "library-a": { first }, "library-b": { second } }, { manifests: sourceManifests([
      { module: "library-a", values: ["first"], readMethods: ["get"] },
      { module: "library-b", values: ["second"], methods: ["get"] },
    ]) });
    const view = mount(result.exports.App);
    expect(view.text).toBe("value-ahandle-bvalue-ahandle-b");
    expect(secondBindings).toBe(0);
    view.dispose();
  });

  it("owns static membership bindings only while a reactive branch consumes them", async () => {
    const keys = signal(["a"]);
    const show = signal(false);
    let active = 0;
    let bound = 0;
    const state = createExternalSource((path, operation) => {
      expect(path).toEqual(["items"]);
      expect(operation).toBe("keys");
      active++; bound++;
      onCleanup(() => active--);
      return keys;
    });
    const result = await buildWithModules(`
      import { state } from "store-library";
      function App({ show }) { return <span>{show ? Object.keys(state.items).join(",") : "hidden"}</span>; }
    `, { "store-library": { state } }, { manifests: sourceManifests(externalSources) });
    const view = mount(result.exports.App, { show });
    expect(active).toBe(0);
    expect(bound).toBe(0);
    show.set(true);
    expect(view.text).toBe("a");
    expect(active).toBe(1);
    keys.set(["a", "b"]);
    expect(view.text).toBe("a,b");
    expect(bound).toBe(1);
    show.set(false);
    expect(view.text).toBe("hidden");
    expect(active).toBe(0);
    keys.set(["c"]);
    show.set(true);
    expect(view.text).toBe("c");
    expect(active).toBe(1);
    expect(bound).toBe(2);
    view.dispose();
    expect(active).toBe(0);
  });

  it("uses untracked membership reads in handlers without creating bindings", async () => {
    let bound = 0;
    let reads = 0;
    let keys = ["a"];
    const recorded: string[][] = [];
    const state = createExternalSource(() => { bound++; return () => keys; }, (path, operation) => {
      expect(path).toEqual(["items"]);
      expect(operation).toBe("keys");
      reads++;
      return keys;
    });
    const result = await buildWithModules(`
      import { state } from "store-library";
      import { record } from "evidence";
      function App() { return <button onClick={() => record(Object.keys(state.items))}>read</button>; }
    `, { "store-library": { state }, evidence: { record: (value: string[]) => recorded.push(value) } }, { manifests: sourceManifests(externalSources) });
    const view = mount(result.exports.App);
    expect(reads).toBe(0);
    view.click("button");
    keys = ["b", "c"];
    view.click("button");
    expect(recorded).toEqual([["a"], ["b", "c"]]);
    expect(reads).toBe(2);
    expect(bound).toBe(0);
    view.dispose();
  });

  it("fuses static forwarded suffixes without binding prefixes or reordering dynamic getters", async () => {
    const bound: string[] = [];
    const state = createExternalSource((path) => { bound.push(path.join(".")); return () => "Ada"; });
    const events: string[] = [];
    const person = { get details() { events.push("details"); return { name: "Grace" }; } };
    const result = await buildWithModules(`
      import { state } from "store-library";
      function Child({ person }) { return <b>{person.details.name}</b>; }
      function Dynamic({ person, nextKey }) { return <i>{person.details[nextKey()].length}</i>; }
      function App({ ordinary, nextKey }) { return <div><Child person={state.person}/><Child person={ordinary}/><Dynamic person={ordinary} nextKey={nextKey}/></div>; }
    `, { "store-library": { state } }, { manifests: sourceManifests(externalSources) });
    expect(result.code).toContain("externalPath");
    const view = mount(result.exports.App, { ordinary: () => person, nextKey: () => () => { events.push("key"); return "name"; } });
    expect(view.text).toBe("AdaGrace5");
    expect(bound).toEqual(["person.details.name"]);
    expect(events).toEqual(["details", "details", "key"]);
    view.dispose();
  });

  it("uses untracked reads in handlers without binding, while reactive reads still bind", async () => {
    const count = signal(1);
    let bound = 0;
    let untracked = 0;
    let disposed = 0;
    const values: unknown[] = [];
    const state = createExternalSource((path) => {
      expect(path).toEqual(["count"]);
      bound++;
      onCleanup(() => disposed++);
      return count;
    }, (path, operation) => {
      expect(path).toEqual(["count"]);
      expect(operation).toBe("value");
      untracked++;
      return count();
    });
    const result = await buildWithModules(`
      import { state } from "store-library";
      import { record } from "evidence";
      function App() { return <button onClick={() => record(state.count)}>{state.count}</button>; }
    `, { "store-library": { state }, evidence: { record: (value: unknown) => values.push(value) } }, { manifests: sourceManifests(externalSources) });
    const view = mount(result.exports.App);
    expect(bound).toBe(1);
    count.set(2);
    view.click("button");
    expect(values).toEqual([2]);
    expect(untracked).toBe(1);
    expect(bound).toBe(1);
    expect(disposed).toBe(0);
    view.dispose();
    expect(disposed).toBe(1);
  });

  it("binds only consumed leaves through deep paths, aliases, and separate components", async () => {
    const data = signal({ people: { a: { details: { name: "Ada" } }, b: { details: { name: "Grace" } } } });
    const id = signal("a");
    const active = new Set<string>();
    const bound: string[] = [];
    const state = createExternalSource((path) => {
      const key = path.join(".");
      bound.push(key); active.add(key);
      onCleanup(() => active.delete(key));
      return computed(() => path.reduce((value: any, part) => value[part], data()));
    });
    const child = await buildWithModules(`
      function Leaf({ details }) { return <b>{details.name}</b>; }
      function Hop({ person }) { const alias = person; return <Leaf details={alias.details}/>; }
      export function Child({ person }) { return <Hop person={person}/>; }
    `, {}, { manifests: sourceManifests(externalSources) });
    const parent = await buildWithModules(`
      import { state } from "store-library";
      import { Child } from "./child";
      function App({ id }) { const person = state.people[id]; return <Child person={person} unused={state.unused}/>; }
    `, { "store-library": { state }, "./child": child.exports }, { manifests: sourceManifests(externalSources), resolveLocalComponent: () => "native" });
    const view = mount(parent.exports.App, { id });
    const element = view.find("b");
    expect(view.text).toBe("Ada");
    expect(bound).toEqual(["people.a.details.name"]);
    id.set("b");
    expect(view.text).toBe("Grace");
    expect([...active]).toEqual(["people.b.details.name"]);
    data.set({ people: { a: { details: { name: "Ada" } }, b: { details: { name: "Lin" } } } });
    expect(view.text).toBe("Lin");
    expect(view.find("b")).toBe(element);
    expect(bound).toEqual(["people.a.details.name", "people.b.details.name"]);
    view.dispose();
    expect(active.size).toBe(0);
  });

  it("keeps conditional and keyed-row aliases as unbound paths", async () => {
    const selected = signal(true);
    const bound: string[] = [];
    const state = createExternalSource((path, operation) => {
      bound.push(`${operation}:${path.join(".")}`);
      return () => operation === "keys" ? ["a"] : path[0] === "selected" ? selected() : path[1];
    });
    const result = await buildWithModules(`
      import { state } from "store-library";
      function Row({ person }) { return <b>{person.name}</b>; }
      function App() { return <div>
        <Row person={state.selected ? (true && state.people.a) : (null ?? state.people.b)}/>
        {Object.keys(state.people).map(id => { const person = state.people[id]; return <Row key={id} person={person}/>; })}
      </div>; }
    `, { "store-library": { state } }, { manifests: sourceManifests(externalSources) });
    const view = mount(result.exports.App);
    expect(view.text).toBe("aa");
    expect(bound.every(path => path === "value:selected" || path === "keys:people" || path.endsWith(".name"))).toBe(true);
    selected.set(false);
    expect(view.text).toBe("ba");
    view.dispose();
  });

  it.each(["||", "??"])("rejects bare %s forwarding through direct paths, aliases and props before binding", async operator => {
    const bound: string[] = [];
    const state = createExternalSource(path => {
      bound.push(path.join("."));
      return () => null;
    });
    const result = await buildWithModules(`
      import { state } from "store-library";
      function Child({ person }) { return <b>{person.name}</b>; }
      function Hop({ person }) { return <Child person={person ${operator} { name: "fallback" }}/>; }
      function Direct() { return <Child person={state.person ${operator} { name: "fallback" }}/>; }
      function Alias() { const person = state.person; const selected = person ${operator} { name: "fallback" }; return <Child person={selected}/>; }
      function Forwarded() { return <Hop person={state.person}/>; }
    `, { "store-library": { state } }, { manifests: sourceManifests(externalSources) });
    for (const name of ["Direct", "Alias", "Forwarded"]) {
      expect(() => createRoot(dispose => {
        try { return result.exports[name]({}); }
        finally { dispose(); }
      })).toThrow("bare fallback forwarding requires an explicit read method");
    }
    expect(bound).toEqual([]);
  });

  it.each(["as unknown", "satisfies unknown"])("guards fallback forwarding through a %s annotation", annotation => {
    const result = compile(`import { state } from "store-library";
      function Child({ person }) { return <b>{person.name}</b>; }
      function App() { return <Child person={(state.person ${annotation}) ?? { name: "fallback" }}/>; }
    `, { manifests: sourceManifests(externalSources) });
    expect(result.code).toMatch(/externalFallback\([^)]*__external\w*\(\)/);
    expect(result.code).not.toContain(".read()");
  });

  it.each(["||", "??"])("supports explicit %s reads while switching between objects and null", async operator => {
    const data = signal<{ person: { name: string } | null; fallback: { name: string } }>({ person: null, fallback: { name: "Lin" } });
    const active = new Set<string>();
    const state = createExternalSource(path => {
      const key = path.join(".");
      active.add(key);
      onCleanup(() => active.delete(key));
      return computed(() => path.reduce((value: any, part) => value[part], data()));
    });
    const result = await buildWithModules(`
      import { state } from "store-library";
      function Child({ person }) { return <b>{person.name}</b>; }
      function App() { return <Child person={state.person.get() ${operator} state.fallback.get()}/>; }
    `, { "store-library": { state } }, { manifests: sourceManifests([{ ...externalSources[0], readMethods: ["get"] }]) });
    const view = mount(result.exports.App);
    expect(view.text).toBe("Lin");
    data.set({ person: { name: "Ada" }, fallback: { name: "Lin" } });
    expect(view.text).toBe("Ada");
    expect([...active]).toEqual(["person"]);
    data.set({ person: { name: "Grace" }, fallback: { name: "New" } });
    expect(view.text).toBe("Grace");
    data.set({ person: null, fallback: { name: "New" } });
    expect(view.text).toBe("New");
    view.dispose(); expect(active.size).toBe(0);
  });

  it("preserves consumed primitive fallbacks and forwarded ordinary objects", async () => {
    const count = signal<number | null>(null);
    const ordinary = signal<{ name: string } | null>(null);
    const state = createExternalSource(() => count);
    const result = await buildWithModules(`
      import { state } from "store-library";
      function Child({ person }) { return <b>{person.name}</b>; }
      function App({ person }) { return <div><i>{state.count ?? 0}:{state.count || 2}</i><Child person={person ?? { name: "fallback" }}/></div>; }
    `, { "store-library": { state } }, { manifests: sourceManifests(externalSources) });
    const view = mount(result.exports.App, { person: ordinary });
    expect(view.text).toBe("0:2fallback");
    count.set(1); ordinary.set({ name: "Ada" });
    expect(view.text).toBe("1:1Ada");
    view.dispose();
  });

  it("consumes values in comparisons and preserves the underlying library's event snapshots", async () => {
    const count = signal(1);
    const recorded: unknown[] = [];
    const state = createExternalSource(() => count);
    const result = await buildWithModules(`
      import { state, handle } from "store-library";
      import { record } from "evidence";
      function App() { return <button onClick={() => {
        const before = state.count;
        handle(state).set(2);
        record(before, state.count);
      }}>{typeof state.count}:{state.count === 1 ? "one" : "other"}</button>; }
    `, { "store-library": { state, handle: () => count }, evidence: { record: (...values: unknown[]) => recorded.push(values) } }, { manifests: sourceManifests(externalSources) });
    const view = mount(result.exports.App);
    expect(view.text).toBe("number:one");
    view.click("button");
    // This adapter reads an FGR signal, whose event frame freezes its value.
    expect(recorded).toEqual([[1, 1]]);
    expect(view.text).toBe("number:other");
    view.dispose();
  });

  it("distinguishes arbitrary path segments, sources and operations while normalizing numeric keys", () => {
    const paths = [["a", "b"], ["a1:b"], ["", "a"], ["0:a"], ["a", ""], ["a0:"], ["💡", ":"], ["1"], [1]];
    const bound: string[] = [];
    const make = (name: string) => createExternalSource((path, operation) => {
      bound.push(`${name}:${operation}:${JSON.stringify(path)}`);
      return () => operation === "keys" ? ["key"] : JSON.stringify(path);
    });
    const state = make("first");
    const read = externalReader(state);
    const other = externalReader(make("second"));
    const dispose = effect(() => {
      for (const path of paths) expect(read(path)).toBe(JSON.stringify(path.map(String)));
      expect(other(["a", "b"])).toBe('["a","b"]');
      expect(externalKeys(state)).toEqual(["key"]);
      expect(read([])).toBe("[]");
      expect(() => read([{} as string])).toThrow("dynamic keys must be strings or numbers");
    });
    expect(bound).toHaveLength(paths.length - 1 + 3);
    dispose();
  });

  it("shares a consumer's direct and forwarded leaf binding without caching a mutable caller path", () => {
    const version = signal(0);
    const bound: string[] = [];
    const state = createExternalSource((path) => {
      bound.push(path.join("."));
      return () => path.length === 1 ? {} : path.join(".");
    });
    const read = externalReader(state);
    const path = ["person", "name"];
    const dispose = effect(() => {
      version();
      const person = externalReference(state, ["person"])();
      expect(externalProperty(person, path[1])).toBe(path.join("."));
      expect(read(path)).toBe(path.join("."));
    });
    expect(bound).toEqual(["person.name"]);
    path[1] = "age";
    version.set(1);
    expect(bound).toEqual(["person.name", "person.age"]);
    dispose();
  });

  it("forwards paths through separately compiled children and ordinary object props", async () => {
    const value = signal({ person: { name: "Ada" } });
    const state = createExternalSource((path) => computed(() => path.reduce((v: any, key) => v[key], value())));
    const child = await buildWithModules(`
      export function Child({ person }) { return <b>{person.name}</b>; }
      export function Plain({ person }) { return <span>{Object.keys(person).length}:{person.name.toUpperCase()}</span>; }
    `, {}, { manifests: sourceManifests(externalSources) });
    const parent = await buildWithModules(`
      import { state } from "store-library";
      import { Child } from "./child";
      function App() { return <Child person={state.person}/>; }
    `, { "store-library": { state }, "./child": child.exports }, {
      manifests: sourceManifests(externalSources), resolveLocalComponent: () => "native",
    });
    const view = mount(parent.exports.App);
    const node = view.find("b");
    expect(view.text).toBe("Ada");
    value.set({ person: { name: "Grace" } });
    expect(view.text).toBe("Grace");
    expect(view.find("b")).toBe(node);
    const plain = mount(child.exports.Plain, { person: () => ({ name: "Lin" }) });
    expect(plain.text).toBe("1:LIN");
    plain.dispose(); view.dispose();
  });

  it("bounds resources across many dynamic keys and cleans all subscriptions after errors", () => {
    const key = signal(0);
    const visible = signal(true);
    let active = 0;
    const state = createExternalSource((path) => {
      active++;
      onCleanup(() => { active--; if (path[0] === "fail") throw new Error("cleanup failed"); });
      return () => path[0];
    });
    const read = externalReader(state);
    const dispose = effect(() => {
      if (visible()) { read([key()]); read(["fail"]); }
    });
    for (let i = 1; i <= 250; i++) {
      key.set(i);
      expect(active).toBe(2);
    }
    expect(() => visible.set(false)).toThrow("cleanup failed");
    expect(active).toBe(0);
    dispose();
  });

  it("retains dynamic subscriptions until the path or consuming branch changes", () => {
    const selected = signal("a");
    const visible = signal(true);
    const values = { a: signal(1), b: signal(2) };
    const subscriptions: string[] = [];
    const disposals: string[] = [];
    const state = createExternalSource((path) => {
      const key = path[0] as "a" | "b";
      subscriptions.push(key);
      onCleanup(() => disposals.push(key));
      return computed(() => values[key]());
    });
    const read = externalReader(state);
    let result: unknown;
    const dispose = effect(() => { result = visible() ? read([selected()]) : "hidden"; });
    values.a.set(3);
    values.a.set(4);
    expect(result).toBe(4);
    expect(subscriptions).toEqual(["a"]);
    expect(disposals).toEqual([]);
    selected.set("b");
    expect(result).toBe(2);
    expect(subscriptions).toEqual(["a", "b"]);
    expect(disposals).toEqual(["a"]);
    visible.set(false);
    expect(disposals).toEqual(["a", "b"]);
    visible.set(true);
    expect(subscriptions).toEqual(["a", "b", "b"]);
    dispose();
    expect(disposals).toEqual(["a", "b", "b"]);
  });

  it("reuses surviving bindings across promotion, deduplication, and branch cleanup", () => {
    const mode = signal(0);
    const value = signal(1);
    const created: string[] = [];
    const removed: string[] = [];
    const state = createExternalSource((path) => {
      created.push(path[0]);
      onCleanup(() => removed.push(path[0]));
      return value;
    });
    const read = externalReader(state);
    const dispose = effect(() => {
      const current = mode();
      if (current !== 3) {
        read(["a"]);
        if (current === 1) read(["b"]);
        read(["a"]);
      }
    });
    value.set(2);
    expect(created).toEqual(["a"]);
    mode.set(1);
    expect(created).toEqual(["a", "b"]);
    mode.set(2);
    value.set(3);
    expect(created).toEqual(["a", "b"]);
    expect(removed).toEqual(["b"]);
    mode.set(3);
    expect(removed).toEqual(["b", "a"]);
    mode.set(4);
    expect(created).toEqual(["a", "b", "a"]);
    dispose();
    expect(removed).toEqual(["b", "a", "a"]);
  });

  it("deduplicates and cleans up when retained paths grow beyond a pair and shrink", () => {
    const mode = signal(0);
    const value = signal(1);
    const active = new Set<string>();
    const created: string[] = [];
    const state = createExternalSource((path) => {
      const key = path.join(".");
      expect(active.has(key)).toBe(false);
      active.add(key);
      created.push(key);
      onCleanup(() => active.delete(key));
      return value;
    });
    const read = externalReader(state);
    const paths = [["a"], ["a", "b"], ["a", "b", "c"], ["b", "c"], ["c"], []];
    const stop = effect(() => {
      for (const key of paths[mode()]) { read([key]); read([key]); }
    });
    for (let i = 0; i < paths.length; i++) {
      mode.set(i);
      value.set(i + 2);
      expect([...active]).toEqual(paths[i]);
    }
    expect(created).toEqual(["a", "b", "c"]);
    stop();
    expect(active.size).toBe(0);
  });

  it("prepares static reads without binding and deduplicates them with dynamic reads", () => {
    const value = signal(1);
    const visible = signal(false);
    let active = 0, created = 0;
    const state = createExternalSource(() => {
      active++; created++;
      onCleanup(() => active--);
      return value;
    });
    const prepared = externalReference(state, ["person", "score"]);
    const dynamic = externalReader(state);
    const forwarded = externalReferenceReader(state);
    expect(active).toBe(0);
    const stop = effect(() => {
      if (visible()) {
        expect(prepared.read()).toBe(value());
        expect(dynamic(["person", "score"])).toBe(value());
        expect(forwarded.read(["person", "score"])).toBe(value());
        expect(externalProperty(forwarded(["person"]), "score")).toBe(value());
      }
    });
    visible.set(true);
    value.set(2);
    expect(active).toBe(1);
    expect(created).toBe(1);
    visible.set(false);
    expect(active).toBe(0);
    visible.set(true);
    expect(created).toBe(2);
    stop();
    expect(active).toBe(0);
  });

  it("coexists with unrelated retained resources in the same consumer", () => {
    const value = signal(1);
    let active = 0;
    const state = createExternalSource(() => {
      active++;
      onCleanup(() => active--);
      return value;
    });
    const read = externalReader(state);
    const dispose = effect(() => {
      retainResource("unrelated", () => undefined);
      expect(read(["value"])).toBe(value());
    });
    value.set(2);
    expect(active).toBe(1);
    dispose();
    expect(active).toBe(0);
  });

  it("owns repeated dynamic paths separately for independent consumers", () => {
    const value = signal(1);
    let active = 0;
    const state = createExternalSource(() => {
      active++;
      onCleanup(() => active--);
      return value;
    });
    const read = externalReader(state);
    const first = effect(() => { read(["a"]); read(["a"]); read(["b"]); });
    const second = effect(() => read(["a"]));
    expect(active).toBe(3);
    value.set(2);
    expect(active).toBe(3);
    first();
    expect(active).toBe(1);
    second();
    expect(active).toBe(0);
    createRoot((dispose) => {
      runWithOwner(getOwner(), () => read(["imperative"]));
      expect(active).toBe(0);
      dispose();
    });
  });

  it("carries a library accessor through derived values and a child without rerunning either component", async () => {
    const count = signal(1);
    const other = signal(7);
    const bound: string[] = [];
    const counters = { parent: 0, child: 0, sibling: 0 };
    const store = () => createExternalSource((path) => {
      bound.push(path.join("."));
      return path[0] === "count" ? count : other;
    });
    const result = await buildWithModules(`
      import { store as makeStore } from "store-library";
      import { counters } from "evidence";
      const state = makeStore({ count: 1, other: 7 });
      function Child({ count }) { counters.child++; return <b>{count * 2}</b>; }
      function Sibling({ value }) { counters.sibling++; return <i>{value}</i>; }
      function App() {
        counters.parent++;
        const count = state.count + 1;
        return <div><Child count={count}/><Sibling value={state.other}/></div>;
      }
    `, { "store-library": { store }, evidence: { counters } }, { manifests: sourceManifests(externalSources) });
    expect(result.report.every((unit) => unit.mode === "native")).toBe(true);
    expect(result.code).toContain('externalReference(state, ["count"])');
    expect(result.code).toContain('.read()');
    expect(result.code).not.toContain("useView");
    const view = mount(result.exports.App);
    const node = view.find("b");
    expect(view.text).toBe("47");
    count.set(2);
    expect(view.text).toBe("67");
    expect(view.find("b")).toBe(node);
    expect(counters).toEqual({ parent: 1, child: 1, sibling: 1 });
    expect(bound).toEqual(["count", "other"]);
    view.dispose();
  });

  it("supports imported roots, static nested paths, and explicit handle calls", async () => {
    const name = signal("Ada");
    const state = createExternalSource((path) => {
      expect(path).toEqual(["profile", "name"]);
      return name;
    });
    const handle = (input: object) => { expect(input).toBe(state); return name; };
    const result = await buildWithModules(`
      import { state as person, handle } from "store-library";
      function App() {
        return <button onClick={() => handle(person).set("Grace")}>{person.profile["name"]}</button>;
      }
    `, { "store-library": { state, handle } }, { manifests: sourceManifests(externalSources) });
    const view = mount(result.exports.App);
    expect(view.text).toBe("Ada");
    view.click("button");
    expect(view.text).toBe("Grace");
    view.dispose();
  });

  it("does not capture props or callback parameters shadowing a store", () => {
    const result = compile(`
      import { state } from "store-library";
      function App({ state }) { return <div>{state.count}</div>; }
      function Other() { return <button onClick={(state) => state.count}>{state.count}</button>; }
    `, { manifests: sourceManifests(externalSources) });
    expect(result.ir.components[0].bindings.some((binding) => binding.kind === "external")).toBe(false);
    expect(result.ir.components[1].bindings.filter((binding) => binding.kind === "external")).toHaveLength(1);
  });

  it("deduplicates repeated paths and preserves opt-in behavior", () => {
    const input = `import { state } from "store-library"; function App() { return <div>{state.count}:{state.count}</div>; }`;
    expect(compile(input).code).not.toContain("bindExternal");
    expect(compile(input, { manifests: sourceManifests(externalSources) }).ir.components[0].bindings.filter((binding) => binding.kind === "external")).toHaveLength(1);
  });

  it("evaluates dynamic keys in their local scope and releases the previous path", async () => {
    const values = { a: signal("Ada"), b: signal("Grace") };
    const active = new Set<string>();
    const state = createExternalSource((path) => computed(() => {
      const id = path[1] as keyof typeof values;
      active.add(id);
      onCleanup(() => active.delete(id));
      return values[id]();
    }));
    const result = await buildWithModules(`
      import { useState } from "react";
      import { state } from "store-library";
      function App() {
        const [id, setId] = useState("a");
        const label = state.items[id].name;
        return <button onClick={() => setId("b")}>{label}</button>;
      }
    `, { "store-library": { state } }, { manifests: sourceManifests(externalSources) });
    expect(result.report[0].mode).toBe("native");
    const view = mount(result.exports.App);
    expect(view.text).toBe("Ada");
    expect([...active]).toEqual(["a"]);
    view.click("button");
    expect(view.text).toBe("Grace");
    expect([...active]).toEqual(["b"]);
    values.a.set("Unselected");
    expect(view.text).toBe("Grace");
    values.b.set("Selected");
    expect(view.text).toBe("Selected");
    view.dispose();
    expect(active.size).toBe(0);
  });

  it("keeps collection membership separate from dynamic row reads", async () => {
    const keys = signal(["a", "b"]);
    const values = { a: signal("Ada"), b: signal("Grace"), c: signal("Lin") };
    const state = createExternalSource((path, operation) => {
      if (operation === "keys") { expect(path).toEqual(["items"]); return keys; }
      return values[path[1] as keyof typeof values];
    });
    const result = await buildWithModules(`
      import { state } from "store-library";
      function App() {
        return <ul>{Object.keys(state.items).map(id => <li key={id} data-id={id}>{state.items[id].name}</li>)}</ul>;
      }
    `, { "store-library": { state } }, { manifests: sourceManifests(externalSources) });
    expect(result.report[0].mode).toBe("native");
    const view = mount(result.exports.App);
    const a = view.find('[data-id="a"]');
    values.a.set("Updated");
    expect(view.text).toBe("UpdatedGrace");
    keys.set(["b", "a", "c"]);
    expect(view.text).toBe("GraceUpdatedLin");
    expect(view.find('[data-id="a"]')).toBe(a);
    keys.set(["c"]);
    expect(view.text).toBe("Lin");
    view.dispose();
  });

  it("tracks a key read from another external field without hoisting its evaluation", async () => {
    const selected = signal("a");
    const values = { a: signal("Ada"), b: signal("Grace") };
    let calls = 0;
    const state = createExternalSource((path) => path[0] === "selected" ? selected : values[path[1] as "a" | "b"]);
    const result = await buildWithModules(`
      import { state } from "store-library";
      import { choose } from "selection";
      function App() { return <span>{state.items[choose(state.selected)].name}</span>; }
    `, { "store-library": { state }, selection: { choose: (key: string) => { calls++; return key; } } }, { manifests: sourceManifests(externalSources) });
    expect(calls).toBe(0);
    const view = mount(result.exports.App);
    expect([view.text, calls]).toEqual(["Ada", 1]);
    selected.set("b");
    expect([view.text, calls]).toEqual(["Grace", 2]);
    view.dispose();
  });

  it("cleans up imperative dynamic reads and rejects unsupported key types", () => {
    let active = 0;
    const state = createExternalSource((path) => {
      active++;
      onCleanup(() => active--);
      return () => path.join(".");
    });
    const read = externalReader(state);
    expect(read(["items", 0, "name"])).toBe("items.0.name");
    expect(active).toBe(0);
    expect(() => read([Symbol("id") as unknown as string])).toThrow("strings or numbers");
    expect(active).toBe(0);
  });

  it("compiles membership reads at the root and below a dynamic path", async () => {
    const group = signal("one");
    const keys = { one: signal(["a"]), two: signal(["b", "c"]) };
    const state = createExternalSource((path, operation) => {
      if (operation === "value") return group;
      if (!path.length) return () => ["groups", "selected"];
      return keys[path[1] as "one" | "two"];
    });
    const result = await buildWithModules(`
      import { state } from "store-library";
      function App() { return <div>{Object.keys(state).length}:{Object.keys(state.groups[state.selected]).length}</div>; }
    `, { "store-library": { state } }, { manifests: sourceManifests(externalSources) });
    const view = mount(result.exports.App);
    expect(view.text).toBe("2:1");
    group.set("two");
    expect(view.text).toBe("2:2");
    view.dispose();
  });

  it("does not assign built-in key semantics to a shadowed Object", async () => {
    const state = createExternalSource((path, operation) => {
      expect(operation).toBe("value");
      expect(path).toEqual(["items"]);
      return () => ({ a: 1 });
    });
    const result = await buildWithModules(`
      import { state } from "store-library";
      import { Object } from "custom";
      function App() { return <span>{Object.keys(state.items).length}</span>; }
      function Local({ Object }) { return <span>{Object.keys(state.items).length}</span>; }
    `, { "store-library": { state }, custom: { Object: { keys: () => ["custom", "keys"] } } }, { manifests: sourceManifests(externalSources) });
    const view = mount(result.exports.App);
    expect(view.text).toBe("2");
    const local = mount(result.exports.Local, { Object: () => ({ keys: () => ["local"] }) });
    expect(local.text).toBe("1");
    view.dispose(); local.dispose();
  });

  it.each([
    "return <span>{state.profile?.name}</span>",
    "state.count++; return <span/>",
    "state.count = 1; return <span/>",
    "const { count } = state; return <span>{count}</span>",
    "return <span>{state.name.toUpperCase()}</span>",
  ])("refuses unsupported external syntax: %s", (body) => {
    expect(() => compile(`import { state } from "store-library"; function App() { ${body} }`, { manifests: sourceManifests(externalSources) })).toThrow("react-fgr external reads:");
  });

  it("fails loudly when a compiler-only source is read without compilation", () => {
    const state = createExternalSource<{ count: number }>(() => () => 1);
    expect(() => state.count).toThrow("direct reads require compilation");
    expect(() => ({ ...state })).toThrow("direct reads require compilation");
    expect(() => "count" in state).toThrow("direct reads require compilation");
    expect(() => Object.getOwnPropertyDescriptor(state, "count")).toThrow("direct reads require compilation");
    expect(() => Reflect.deleteProperty(state, "count")).toThrow("handle API to write");
  });

  it("refuses parameter defaults and React fallback instead of emitting unbound reads", () => {
    expect(() => compile(`import { state } from "store-library"; function App({ count = (state.count = 1) }) { return <span>{count}</span>; }`, { manifests: sourceManifests(externalSources) })).toThrow("parameter defaults");
    expect(() => compile(`import { state } from "store-library"; function App({ count = state.count }) { return <span>{count}</span>; }`, { manifests: sourceManifests(externalSources) })).toThrow("parameter defaults");
    expect(() => compile(`import { state } from "store-library"; function App({ value = state }) { return <span>{value.count}</span>; }`, { manifests: sourceManifests(externalSources) })).toThrow("parameter defaults");
    expect(() => compile(`import { state } from "store-library"; function App() { while (state.count) {} return <span>{state.count}</span>; }`, { manifests: sourceManifests(externalSources) })).toThrow("cannot fall back to React");
  });
});

it("includes original and cascading diagnostics when refusing a source-bearing React fallback", () => {
  const manifests = sourceManifests([{ module: 'library', values: ['state'] }]);
  const source = `import { state } from 'library'; function useNested() { return state.count; }
    function App() { const count = useNested(); try { console.log(count); } catch {} return <b>{count}</b>; }`;
  expect(() => compile(source, { manifests })).toThrow('unsupported-statement');
  expect(() => compile(source, { manifests })).toThrow('App');
  expect(() => compile(source, { manifests })).toThrow('convention-follows-caller');
});

it.each([{ library: null }, { library: { sources: {} } }, { library: { sources: [null] } }, { library: { sources: [{ factories: 'create' }] } }, { library: { sources: [{ setup: {} }] } }])("diagnoses malformed source manifests", manifests => {
  expect(() => compile('function App() { return <b/>; }', { manifests: manifests as any })).toThrow('invalid source manifest for library');
});
