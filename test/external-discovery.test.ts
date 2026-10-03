import { dirname, join, resolve } from "node:path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { compile, createSiblingResolver, type ExternalSourceConfig } from "../src/compiler/index.js";
import { registerExternalSource, signal } from "../src/runtime/index.js";
import reactFgr from "../src/vite.js";
import { sourceManifests, buildWithModules, mount } from "./harness.js";

const library: ExternalSourceConfig = {
  module: "state-library", factories: ["store"], readMethods: ["get"], methods: ["set"],
  setup: { module: "state-adapter", export: "prepare" },
};

function resolver(files: Record<string, string>, configs = [library]) {
  return createSiblingResolver({
    readFile: path => files[path] ?? null,
    resolvePath: (from, specifier) => resolve(dirname(from), specifier),
    sources: configs,
    include: () => { throw new Error("Store discovery must not ask to compile modules"); },
    analyze: () => { throw new Error("Store discovery must not run React analysis"); },
  });
}

describe("external source discovery", () => {
  it("reuses analyzed source provenance when lowering instead of resolving imports twice", () => {
    let resolutions = 0;
    const result = compile(`import { state } from "./store";
      function App() { return <b>{state.count.get()}</b>; }`, {
      manifests: sourceManifests([library]),
      resolveExternalImport: (name, specifier) => {
        expect([name, specifier]).toEqual(["state", "./store"]);
        resolutions++;
        return { kind: "value", config: library, origin: "/store:state" };
      },
    });
    expect(resolutions).toBe(1);
    expect(result.code).toContain('from "state-adapter"');
  });

  it("executes reads discovered through store aliases, renamed barrels and default exports", async () => {
    const files = {
      "/app/store.ts": `import { store as create } from "state-library";
        const original = create(); const alias = original; export { alias as state }; export default alias;`,
      "/app/index.ts": `export { state as renamed, default } from "./store";`,
    };
    const siblings = resolver(files);
    const count = signal(1);
    const original = { count: {} };
    let preparations = 0;
    const result = await buildWithModules(`
      import state, { renamed as other } from "./index";
      function Child({ value }) { return <b>{value}</b>; }
      function App() { return <div><Child value={state.count}/><i>{other.count.get()}</i></div>; }
    `, { "./index": { default: original, renamed: original }, "state-adapter": { prepare: (value: object) => {
      if (preparations++) return;
      expect(value).toBe(original);
      registerExternalSource(value, () => count, () => count());
    } } }, { manifests: sourceManifests([library]), resolveExternalImport: siblings.externalsFor("/app/App.tsx") });
    expect(preparations).toBe(0);
    const view = mount(result.exports.App);
    expect(view.text).toBe("11");
    count.set(2);
    expect(view.text).toBe("22");
    view.dispose();
  });

  it("discovers factory and handle re-exports plus local factory aliases", () => {
    const siblings = resolver({
      "/app/factory.ts": `export { store as default, store as make, handle as unwrap } from "state-library";`,
    }, [{ ...library, handles: ["handle"] }]);
    const result = compile(`
      import create, { make, unwrap } from "./factory";
      const alias = make;
      const first = create(); const second = alias();
      function App() { return <span>{first.count.get() + second.count}<button onClick={() => unwrap(first).count.set(2)}>write</button></span>; }
    `, { manifests: sourceManifests([library]), resolveExternalImport: siblings.externalsFor("/app/App.tsx") });
    expect(result.report[0].mode).toBe("native");
    expect(result.code).toContain('from "state-adapter"');
    expect(result.code).toContain("unwrap(first)");
    expect(result.ir.components[0].bindings.filter(binding => binding.kind === "external").map(binding => binding.root)).toEqual(["first", "second"]);
  });

  it("follows namespace factories and named import aliases without changing source execution", () => {
    const siblings = resolver({
      "/app/store.ts": `import * as lib from "state-library"; export const state = lib.store();`,
    });
    expect(siblings.externalsFor("/app/App.tsx")("state", "./store")?.kind).toBe("value");
    const result = compile(`import { store } from "state-library";
      const state = store(); const alias = state;
      function App() { return <span>{alias.count.get()}</span>; }`, { manifests: sourceManifests([library]) });
    expect(result.code).toContain("const alias = state");
    expect(result.code).toContain("externalReference(alias");
  });

  it("terminates cycles and distinguishes ambiguous stars from diamonds and explicit overrides", () => {
    const siblings = resolver({
      "/app/store.ts": `import { store } from "state-library"; export const state = store();`,
      "/app/other.ts": `import { store } from "state-library"; export const state = store();`,
      "/app/a.ts": `export * from "./b"; export * from "./store";`,
      "/app/b.ts": `export * from "./a";`,
      "/app/diamond.ts": `export * from "./a"; export * from "./b";`,
      "/app/ambiguous.ts": `export * from "./store"; export * from "./other";`,
      "/app/override.ts": `export * from "./store"; export * from "./other"; export { state } from "./store";`,
    });
    const lookup = siblings.externalsFor("/app/App.tsx");
    expect(lookup("state", "./b")?.kind).toBe("value");
    expect(lookup("state", "./diamond")?.kind).toBe("value");
    expect(lookup("missing", "./a")).toBeNull();
    expect(() => lookup("state", "./ambiguous")).toThrow("ambiguous star export");
    expect(lookup("state", "./override")?.kind).toBe("value");
    expect(lookup("default", "./a")).toBeNull();
  });

  it("refreshes transitive metadata when a store changes, disappears or is recreated", () => {
    const files: Record<string, string> = {
      "/app/store.ts": `import { store } from "state-library"; export const state = store();`,
      "/app/index.ts": `export { state } from "./store";`,
    };
    const second = { ...library, module: "other-library", readMethods: [], methods: ["get"] };
    const lookup = resolver(files, [library, second]).externalsFor("/app/App.tsx");
    expect(lookup("state", "./index")?.config).toBe(library);
    files["/app/store.ts"] = `import { store } from "other-library"; export const state = store();`;
    expect(lookup("state", "./index")?.config).toBe(second);
    delete files["/app/store.ts"];
    expect(lookup("state", "./index")).toBeNull();
    files["/app/store.ts"] = `import { store } from "state-library"; export const state = store();`;
    expect(lookup("state", "./index")?.config).toBe(library);
  });

  it("does not infer mutable exports, type exports or arbitrary factory wrappers", () => {
    const lookup = resolver({
      "/app/store.ts": `import { store } from "state-library";
        export let mutable = store(); export const ordinary = 1;
        function make() { return store(); } export const wrapped = make();
        export type { store as TypeOnly } from "state-library";`,
    }).externalsFor("/app/App.tsx");
    for (const name of ["mutable", "ordinary", "wrapped", "TypeOnly"]) expect(lookup(name, "./store")).toBeNull();
    expect(() => compile(`import { store } from "state-library"; let state = store();
      function App() { return <span>{state.count}</span>; }`, { manifests: sourceManifests([library]) })).toThrow("const declarations");
  });

  it("ignores non-JavaScript metadata imports and preserves source-specific method policies", () => {
    const other = { ...library, module: "other-library", readMethods: [], methods: ["get"], setup: { module: "other-adapter", export: "prepare" } };
    const lookup = resolver({
      "/app/store.ts": `import { store } from "other-library"; export default store();`,
      "/app/data.json": `{ "count": 1 }`,
    }, [library, other]).externalsFor("/app/App.tsx");
    expect(lookup("default", "./data.json")).toBeNull();
    const result = compile(`import state from "./store";
      function App() { return <b>{state.count.get(true)}</b>; }`,
    { manifests: sourceManifests([library, other]), resolveExternalImport: lookup });
    expect(result.code).toContain('from "other-adapter"');
    expect(result.code).toContain('"get")(true)');
    expect(result.code).not.toContain('from "state-adapter"');
  });
});

describe("Vite external discovery", () => {
  let dir: string | undefined;
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });

  it("watches ordinary store dependencies and invalidates consumers through unchanged barrels", () => {
    dir = mkdtempSync(join(tmpdir(), "fgr-source-discovery-"));
    const store = join(dir, "store.ts"), barrel = join(dir, "index.ts"), app = join(dir, "App.tsx");
    const source = `import { state } from "./index"; export function App() { return <span>{state.count.get()}</span>; }`;
    const initial = `import { store } from "state-library"; export const state = store();`;
    writeFileSync(store, initial); writeFileSync(barrel, `export { state } from "./store";`);
    const plugin = reactFgr({ include: path => path === app, manifests: sourceManifests([library]), diagnostics: "inline" });
    const watched = new Set<string>();
    const context = { warn() {}, error(message: string): never { throw new Error(message); }, addWatchFile(path: string) { watched.add(path); } };
    const transform = plugin.transform as (this: typeof context, code: string, id: string) => { code: string } | null;
    expect(transform.call(context, source, app)?.code).toContain('from "state-adapter"');
    expect(watched).toEqual(new Set([store, barrel]));
    expect(transform.call(context, initial, store)).toBeNull();
    const consumer = { id: app }, changed = { id: store };
    const invalidated: unknown[] = [];
    const hot = plugin.handleHotUpdate as (context: unknown) => unknown[];
    expect(hot({ file: store, modules: [changed], server: { moduleGraph: {
      getModuleById: (id: string) => id === app ? consumer : undefined,
      invalidateModule: (module: unknown) => invalidated.push(module),
    } } })).toEqual([changed, consumer]);
    expect(invalidated).toEqual([consumer]);
    writeFileSync(store, `export const state = { count: { get: () => 2 } };`);
    expect(transform.call(context, source, app)?.code).not.toContain('from "state-adapter"');
  });

  it("resolves configured Vite file aliases without claiming the store module", () => {
    dir = mkdtempSync(join(tmpdir(), "fgr-source-alias-"));
    const store = join(dir, "store.ts"), app = join(dir, "App.tsx");
    writeFileSync(store, `import { store } from "state-library"; export const state = store();`);
    const plugin = reactFgr({ include: path => path === app, manifests: sourceManifests([library]), diagnostics: "inline" });
    plugin.config({ root: dir, resolve: { alias: { "@stores": store } } }, { command: "build", mode: "test" });
    const context = { warn() {}, error(message: string): never { throw new Error(message); } };
    const transform = plugin.transform as (this: typeof context, code: string, id: string) => { code: string } | null;
    expect(transform.call(context, `import { state } from "@stores";
      export function App() { return <b>{state.count.get()}</b>; }`, app)?.code).toContain('from "state-adapter"');
  });
});
