import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import reactFgr from "../src/vite.js";
import { compileDependencies, describeDependency } from "../src/compile-deps.js";
import { buildWithModules, mount } from "./harness.js";

/**
 * WP-C: a dependency that ships no compiled build is compiled where it is
 * installed, and the result is resolved only for compiled importers. The
 * package used here is written as a package really ships — plain ESM, already
 * transpiled — because that, not its source tree, is what a consumer has.
 *
 * The temporary root lives inside this repository's `node_modules` so that
 * `react` resolves from a vendored module exactly as it would in a real
 * application; a directory under /tmp would resolve nothing.
 */

const LIBRARY = `
import { useState } from "react";

export function useCounter(step) {
  const [value, setValue] = useState(0);
  return { value, bump: () => setValue(value + step) };
}

// A default parameter value, and an options object with its own defaults. Hook
// parameters are accessors, so both are re-checked on each read rather than
// resolved once — the argument can change without the hook running again.
export function useFlag(initial = false) {
  const [on, setOn] = useState(initial);
  return { on, toggle: () => setOn(!on) };
}

export function useLabelled(name, { prefix = "x", loud = false } = {}) {
  const [count, setCount] = useState(0);
  return { count, prefix, loud, name, bump: () => setCount(count + 1) };
}

// A rest element has no accessor form: there is no way to name the properties
// it would collect. This is the partial build the report exists to describe.
export function useRest({ ...options }) {
  const [seen, setSeen] = useState(options);
  return { seen, setSeen };
}
`;

const CONSUMER = `
  import { useCounter } from "tiny-hooks";
  export function App() {
    const { value, bump } = useCounter(2);
    return <button onClick={bump}>{value}</button>;
  }
`;

/** An installed package, with a `require` branch that must never be chosen. */
function install(root: string, name = "tiny-hooks"): void {
  const home = join(root, "node_modules", name);
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, "package.json"),
    JSON.stringify({
      name,
      version: "1.0.0",
      type: "module",
      main: "./index.cjs",
      exports: { ".": { require: "./index.cjs", import: "./index.js" } },
    }),
  );
  writeFileSync(join(home, "index.js"), LIBRARY);
  writeFileSync(join(home, "index.cjs"), "throw new Error('the require branch was compiled');\n");
}

// Absolute paths, so a vendored module in a temporary root still finds this
// repository's runtime; a real application resolves `react-fgr/runtime` instead.
const runtimeModule = join(process.cwd(), "src", "runtime", "index.ts");
const reactCompatModule = join(process.cwd(), "src", "runtime", "react.ts");

describe("rfx compile-deps", () => {
  let root = "";
  const make = () => {
    root = mkdtempSync(join(process.cwd(), "node_modules", ".rfx-deps-"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "app", dependencies: { "tiny-hooks": "1.0.0" } }));
    install(root);
    return root;
  };
  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = "";
  });

  const compileTiny = () =>
    compileDependencies(["tiny-hooks"], { root: make(), runtimeModule, reactCompatModule })[0];

  it("compiles the installed ESM build and reports every export it could not take", () => {
    const report = compileTiny();

    expect(report.source.endsWith("index.js")).toBe(true);
    expect(report.units).toEqual([
      { name: "useCounter", kind: "hook", mode: "native", because: [] },
      { name: "useFlag", kind: "hook", mode: "native", because: [] },
      { name: "useLabelled", kind: "hook", mode: "native", because: [] },
      { name: "useRest", kind: "hook", mode: "bailout", because: ["hook-params"] },
    ]);
    // The manifest publishes only what a caller may call directly; the rest is
    // absent, which is what makes a compiled consumer island it.
    expect(Object.keys(report.manifest.hooks ?? {})).toEqual(["useCounter", "useFlag", "useLabelled"]);
    expect(describeDependency(report)).toContain("react   hook useRest — hook-params");
  });

  it("writes a vendored mirror the plugin can find, and never the require branch", () => {
    const report = compileTiny();
    const vendored = readFileSync(join(report.out, "index.js"), "utf8");

    expect(vendored).toContain(runtimeModule);
    expect(vendored).not.toContain("the require branch was compiled");
    const sidecar = JSON.parse(readFileSync(join(report.out, "fgr.json"), "utf8"));
    expect(sidecar).toMatchObject({ package: "tiny-hooks", entry: "index.js", injected: [runtimeModule, reactCompatModule] });
  });

  it("runs: a compiled consumer calls the vendored hook directly and it drives the DOM", async () => {
    const report = compileTiny();
    const library = await import(join(report.out, "index.js"));

    const { code, exports } = await buildWithModules(
      CONSUMER,
      { "tiny-hooks": library },
      { manifests: { "tiny-hooks": report.manifest } },
    );
    // Called by the compiled convention, not published into a hook island.
    expect(code).not.toContain("island(");
    expect(code).not.toContain("useReactHook");

    const view = mount(exports.App);
    expect(view.text).toBe("0");
    view.click("button");
    expect(view.text).toBe("2");
    view.click("button");
    expect(view.text).toBe("4");
    view.dispose();
  });

  it("islands the same package when no build has been vendored", async () => {
    const { code } = await buildWithModules(CONSUMER, { "tiny-hooks": {} });
    expect(code).toContain("useReactHook(useCounter");
  });

  it("compiles a real installed dependency, and its compiled half runs", async () => {
    // usehooks-ts is a devDependency here and ships exactly the shape this
    // command exists for: a transpiled ESM bundle with no react-fgr entry.
    // A partial result is the expectation — most of it stays on React.
    const out = mkdtempSync(join(process.cwd(), ".rfx-tmp-"));
    try {
      const [report] = compileDependencies(["usehooks-ts"], { out, runtimeModule, reactCompatModule });
      expect(report.units.filter((unit) => unit.mode === "native").length).toBeGreaterThan(0);
      expect(report.units.filter((unit) => unit.mode !== "native").length).toBeGreaterThan(0);
      expect(report.manifest.hooks?.useCounter).toBeDefined();

      const library = await import(join(report.out, report.entryFile));
      const { code, exports } = await buildWithModules(
        `import { useCounter } from "usehooks-ts";
         export function App() {
           const { count, increment } = useCounter(0);
           return <button onClick={increment}>{count}</button>;
         }`,
        { "usehooks-ts": library },
        { manifests: { "usehooks-ts": report.manifest } },
      );
      expect(code).not.toContain("useReactHook");

      const view = mount(exports.App);
      expect(view.text).toBe("0");
      view.click("button");
      expect(view.text).toBe("1");
      view.dispose();
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  it("refuses a package that is not installed", () => {
    expect(() => compileDependencies(["absent-pkg"], { root: make() })).toThrow(/not installed/);
  });
});

/**
 * The redirect is per importer, and that is the point: a compiled hook takes
 * and returns accessors, so React code in the same application has to keep
 * resolving the package it always did. An export condition cannot say this.
 */
describe("the plugin routes a vendored build", () => {
  let root = "";
  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = "";
  });

  const plugin = () => {
    root = mkdtempSync(join(tmpdir(), "rfx-route-"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "app", dependencies: { "tiny-hooks": "1.0.0" } }));
    install(root);
    const report = compileDependencies(["tiny-hooks"], { root, runtimeModule, reactCompatModule })[0];
    const created = reactFgr();
    created.config({ root }, { command: "build", mode: "production" });
    return { plugin: created, report };
  };

  const resolve = (created: ReturnType<typeof reactFgr>, source: string, importer: string, resolved: string[] = []) =>
    (created.resolveId as (this: unknown, source: string, importer?: string) => Promise<string | { id: string } | null>).call(
      {
        async resolve(specifier: string, from?: string) {
          resolved.push(`${specifier} from ${from}`);
          return { id: `/resolved/${specifier}` };
        },
      },
      source,
      importer,
    );

  it("sends a compiled importer to the vendored build and a React importer to the package", async () => {
    const { plugin: created, report } = plugin();

    expect(await resolve(created, "tiny-hooks", join(root, "src", "App.jsx"))).toBe(join(report.out, "index.js"));
    // `.js` is not compiled by the default predicate: ordinary React code.
    expect(await resolve(created, "tiny-hooks", join(root, "src", "Legacy.js"))).toBeNull();
  });

  it("resolves a vendored module's own bare imports from where the package is installed", async () => {
    const { plugin: created, report } = plugin();
    const seen: string[] = [];

    await resolve(created, "react", join(report.out, "index.js"), seen);
    expect(seen).toEqual([`react from ${join(root, "node_modules", "tiny-hooks", "package.json")}`]);

    // The runtime specifier is the compiler's, not the package's, so it is left
    // to resolve from the application as any other import would.
    expect(await resolve(created, runtimeModule, join(report.out, "index.js"))).toBeNull();
    expect(await resolve(created, "./chunk.js", join(report.out, "index.js"))).toBeNull();
  });

  it("declares the vendored hooks so a compiled module calls them directly", () => {
    const { plugin: created } = plugin();
    const warnings: string[] = [];
    const result = (created.transform as (this: unknown, code: string, id: string) => { code: string } | null).call(
      { warn: (m: string) => warnings.push(m), error(m: string): never { throw new Error(m); } },
      CONSUMER,
      join(root, "src", "App.jsx"),
    );
    expect(result?.code).toContain("useCounter(");
    expect(result?.code).not.toContain("useReactHook");
    expect(warnings.join()).not.toContain("hook-island");
  });
});
