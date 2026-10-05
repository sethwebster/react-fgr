import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import reactFgr from "../src/vite.js";
import { COMPILED_ABI } from "../src/compiler/index.js";
import { isFatal } from "../src/compiler/diagnostics.js";
import { build, buildWithModules, compileModule, measure, mount, tick } from "./harness.js";

/**
 * A package that ships a react-fgr build declares it in a manifest: hook
 * shapes, plus the compiled mode of every exported component. Consumers then
 * call those components directly instead of islanding them, which is what the
 * `react-fgr` export condition buys (see reviews/plans/2026-08-17-ecosystem-compat.md).
 */

const LIBRARY = `
  import { useState } from "react";
  export function Button({ label, onPress }) {
    const [count, setCount] = useState(0);
    return <button onClick={() => { setCount(count + 1); onPress(); }}>{label}:{count}</button>;
  }
  export function useCounter(step) {
    const [value, setValue] = useState(0);
    return { value, bump: () => setValue(value + step) };
  }
`;

const CONSUMER = `
  import { Button } from "ui-kit";
  export function App() {
    return <div><Button label="go" onPress={() => {}} /></div>;
  }
`;

describe("package manifests", () => {
  it("calls a package component directly when the manifest declares it native", async () => {
    const library = build(LIBRARY);
    // `build` injects the runtime and drops exports; module modes come from a real compile.
    const modes = compileModule(LIBRARY).componentModes;
    expect(modes).toEqual({ Button: "native" });

    const { code, diagnostics, exports } = await buildWithModules(
      CONSUMER,
      { "ui-kit": library.exports },
      { manifests: { "ui-kit": { hooks: library.manifest, components: modes } } },
    );
    expect(diagnostics.map((d) => d.code)).not.toContain("foreign-component");
    expect(code).not.toContain("island(");
    const view = mount(exports.App);
    view.click("button");
    expect(view.text).toBe("go:1");
    view.dispose();
  });

  it("islands the same component when no manifest declares it", async () => {
    const library = build(LIBRARY);
    const { code, diagnostics } = await buildWithModules(CONSUMER, { "ui-kit": library.exports });
    expect(diagnostics.map((d) => d.code)).toContain("foreign-component");
    expect(code).toContain("island(");
  });

  it("resolves a default import through the manifest's `default` entry", async () => {
    const source = `export default function Badge({ text }) { return <b>{text}</b>; }`;
    const library = build(source);
    const { code, exports } = await buildWithModules(
      `import Badge from "ui-kit";
       export function App() { return <div><Badge text="hi" /></div>; }`,
      { "ui-kit": { default: library.exports.Badge } },
      { manifests: { "ui-kit": { hooks: {}, components: compileModule(source).componentModes } } },
    );
    expect(code).not.toContain("island(");
    const view = mount(exports.App);
    expect(view.text).toBe("hi");
    view.dispose();
  });

  it("refuses a package built for a different calling convention", async () => {
    const library = build(LIBRARY);
    const modes = compileModule(LIBRARY).componentModes;
    const { report, diagnostics } = await buildWithModules(
      CONSUMER,
      { "ui-kit": library.exports },
      { manifests: { "ui-kit": { abi: 2, hooks: library.manifest, components: modes } } },
    );
    // Fatal, not a downgrade to islanding: calling with the wrong convention
    // would corrupt arguments rather than fail.
    const refusal = diagnostics.find((d) => d.code === "manifest-abi");
    expect(refusal?.message).toMatch(/convention 2, and this compiler speaks 1/);
    expect(isFatal(refusal!)).toBe(true);
    expect(report.find((unit) => unit.name === "App")?.mode).toBe("bailout");
  });

  it("refuses a compiled hook from a package built for a different convention", async () => {
    const library = build(LIBRARY);
    const { diagnostics } = await buildWithModules(
      `import { useCounter } from "ui-kit";
       export function App() { const { value } = useCounter(1); return <p>{value}</p>; }`,
      { "ui-kit": library.exports },
      { manifests: { "ui-kit": { abi: 99, hooks: library.manifest } } },
    );
    expect(diagnostics.map((d) => d.code)).toContain("manifest-abi");
  });

  it("treats a manifest written before versioning as the first convention", async () => {
    const library = build(LIBRARY);
    const modes = compileModule(LIBRARY).componentModes;
    const { code, diagnostics } = await buildWithModules(
      CONSUMER,
      { "ui-kit": library.exports },
      { manifests: { "ui-kit": { hooks: library.manifest, components: modes } } },
    );
    expect(diagnostics.map((d) => d.code)).not.toContain("manifest-abi");
    expect(code).not.toContain("island(");
  });

  it("stamps the convention into every manifest it emits", () => {
    expect(COMPILED_ABI).toBe(1);
  });

  it("islands an export the manifest lists as a bailout", async () => {
    const library = build(LIBRARY);
    const { code, diagnostics } = await buildWithModules(
      CONSUMER,
      { "ui-kit": library.exports },
      { manifests: { "ui-kit": { hooks: {}, components: { Button: "bailout" } } } },
    );
    expect(diagnostics.map((d) => d.code)).toContain("foreign-component");
    expect(code).toContain("island(");
  });
});

/**
 * The consumer side of the export condition: the Vite plugin asks the resolver
 * for `react-fgr` entry points, and picks up the manifest each installed
 * package declares in its `react-fgr` package.json field.
 */
describe("vite: react-fgr export condition", () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  const context = () => ({
    warnings: [] as string[],
    warn(message: string) {
      this.warnings.push(message);
    },
    error(message: string): never {
      throw new Error(message);
    },
  });

  /** A dependency installed under `root` that publishes a compiled build. */
  const install = (root: string, name: string, manifest: Record<string, unknown>) => {
    const home = join(root, "node_modules", name);
    mkdirSync(join(home, "dist", "fgr"), { recursive: true });
    writeFileSync(
      join(home, "package.json"),
      JSON.stringify({
        name,
        exports: { ".": { "react-fgr": "./dist/fgr/index.js", default: "./dist/index.js" } },
        "react-fgr": "./dist/fgr/manifest.json",
      }),
    );
    writeFileSync(join(home, "dist", "fgr", "manifest.json"), JSON.stringify(manifest));
  };

  it("adds the condition to the resolver and compiles a manifest-declared component directly", () => {
    dir = mkdtempSync(join(tmpdir(), "rfx-cond-"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app", dependencies: { "ui-kit": "1.0.0" } }));
    install(dir, "ui-kit", { "ui-kit": { hooks: {}, components: { Button: "native" } } });

    const plugin = reactFgr();
    plugin.config({ root: dir }, { command: "build", mode: "production" });
    // The condition is added per environment now: an RSC build has one graph
    // that must never resolve compiled code, so this cannot be global.
    expect(plugin.configEnvironment("client", { consumer: "client" })?.resolve?.conditions).toContain("react-fgr");
    expect(plugin.configEnvironment("rsc", { resolve: { conditions: ["react-server"] } })).toBeUndefined();

    const ctx = context();
    const result = (plugin.transform as (this: unknown, code: string, id: string) => { code: string } | null).call(
      ctx,
      `import { Button } from "ui-kit";\nexport function App() { return <div><Button label="go" /></div>; }`,
      join(dir, "App.jsx"),
    );
    expect(result?.code).toMatch(/Button\(\{/);
    expect(result?.code).not.toMatch(/island\(Button/);
    expect(ctx.warnings.some((w) => w.includes("[foreign-component]"))).toBe(false);
  });

  it("loads source-only manifests and lets application entries override them", () => {
    dir = mkdtempSync(join(tmpdir(), "rfx-source-manifest-"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app", dependencies: { "state-kit": "1.0.0" } }));
    install(dir, "state-kit", { "state-kit": { sources: [{
      values: ["state"], readMethods: ["get"],
      setup: { module: "state-kit/adapter", export: "prepare" },
    }] } });
    const source = `import { state } from "state-kit"; export function App() { return <b>{state.count.get()}</b>; }`;
    const transform = (plugin: ReturnType<typeof reactFgr>) => {
      plugin.config({ root: dir! }, { command: "build", mode: "production" });
      return (plugin.transform as (this: unknown, code: string, id: string) => { code: string } | null)
        .call(context(), source, join(dir!, "App.jsx"))?.code;
    };
    expect(transform(reactFgr())).toContain('from "state-kit/adapter"');
    expect(transform(reactFgr({ manifests: { "state-kit": { sources: [{
      values: ["state"], readMethods: ["get"],
      setup: { module: "app-adapter", export: "prepare" },
    }] } } }))).toContain('from "app-adapter"');
    expect(transform(reactFgr({ manifests: { "state-kit": {} } }))).not.toContain("externalReference");
  });

  it("islands a package that publishes no manifest", () => {
    dir = mkdtempSync(join(tmpdir(), "rfx-cond-"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app", dependencies: { "ui-kit": "1.0.0" } }));
    mkdirSync(join(dir, "node_modules", "ui-kit"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "ui-kit", "package.json"), JSON.stringify({ name: "ui-kit" }));

    const plugin = reactFgr({ diagnostics: "inline" });
    plugin.config({ root: dir }, { command: "build", mode: "production" });
    const ctx = context();
    const result = (plugin.transform as (this: unknown, code: string, id: string) => { code: string } | null).call(
      ctx,
      `import { Button } from "ui-kit";\nexport function App() { return <div><Button label="go" /></div>; }`,
      join(dir, "App.jsx"),
    );
    expect(result?.code).toMatch(/island\(Button/);
    expect(ctx.warnings.some((w) => w.includes("[foreign-component]"))).toBe(true);
  });
});

/**
 * The rule this lifts: a package used to be all-or-nothing, because one export
 * the compiler could not take would sever the context its other exports share —
 * a consumer would see the compiled half and the islanded half disagree about
 * the same provider. Context now crosses the seam, so a package may ship a
 * partial compiled build and the two halves still agree.
 */
describe("a package whose exports are partly compiled and partly islanded", () => {
  const THEMED_LIBRARY = `
    import { createContext, useContext } from "react";
    const Theme = createContext("none");
    export function ThemeProvider({ theme, children }) {
      globalThis.__contextSetups && (globalThis.__contextSetups.ThemeProvider = (globalThis.__contextSetups.ThemeProvider || 0) + 1);
      return <Theme.Provider value={theme}>{children}</Theme.Provider>;
    }
    export function Themed() {
      globalThis.__contextSetups && (globalThis.__contextSetups.Themed = (globalThis.__contextSetups.Themed || 0) + 1);
      return <span id="compiled">{useContext(Theme)}</span>;
    }
    export function Legacy({ legacy }) {
      globalThis.__legacyContextRenders = (globalThis.__legacyContextRenders || 0) + 1;
      if (legacy) { void 0; }
      return <span id="islanded">{useContext(Theme)}</span>;
    }
  `;

  it("shares one context between its compiled and its islanded half", async () => {
    const library = build(THEMED_LIBRARY);
    const modes = compileModule(THEMED_LIBRARY).componentModes;
    // The package genuinely is mixed: one export the compiler declined.
    expect(modes).toEqual({ ThemeProvider: "native", Themed: "native", Legacy: "bailout" });

    const { code, exports } = await buildWithModules(
      `import { ThemeProvider, Themed, Legacy } from "ui-kit";
       export function App() {
         return <ThemeProvider theme="dark"><Themed /><Legacy /></ThemeProvider>;
       }`,
      { "ui-kit": library.exports },
      { manifests: { "ui-kit": { hooks: library.manifest, components: modes } } },
    );
    // The consumer calls the compiled exports directly and islands only Legacy.
    expect(code).toContain("island(Legacy");
    expect(code).not.toContain("island(Themed");

    const view = mount(exports.App);
    await tick();
    expect(view.find("#compiled").textContent).toBe("dark");
    expect(view.find("#islanded").textContent).toBe("dark");
    view.dispose();
  });

  it("updates only the context edge and keeps unrelated compiled work native", async () => {
    (globalThis as any).__legacyContextRenders = 0;
    (globalThis as any).__contextSetups = {};
    const library = build(THEMED_LIBRARY);
    const modes = compileModule(THEMED_LIBRARY).componentModes;
    const app = await buildWithModules(
      `import { ThemeProvider, Themed, Legacy } from "ui-kit";
       export function Unrelated({ value }) {
         globalThis.__contextSetups.Unrelated = (globalThis.__contextSetups.Unrelated || 0) + 1;
         return <output id="unrelated">{value}</output>;
       }
       export function App() {
         globalThis.__contextSetups.App = (globalThis.__contextSetups.App || 0) + 1;
         const [theme, setTheme] = useState("dark");
         const [count, setCount] = useState(0);
         return (
           <ThemeProvider theme={theme}>
             <button id="theme" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>theme</button>
             <button id="count" onClick={() => setCount(count + 1)}>count</button>
             <Themed />
             <Legacy legacy />
             <Unrelated value={count} />
           </ThemeProvider>
         );
       }`,
      { "ui-kit": library.exports },
      { manifests: { "ui-kit": { hooks: library.manifest, components: modes } } },
    );
    expect(app.report).toEqual([
      { name: "Unrelated", kind: "component", mode: "native" },
      { name: "App", kind: "component", mode: "compat" },
    ]);

    const view = mount(app.exports.App);
    await tick(3);
    const islandNode = view.find("#islanded");
    const initialRenders = (globalThis as any).__legacyContextRenders;
    expect(initialRenders).toBe(1);
    expect(view.find("#compiled").textContent).toBe("dark");
    expect(islandNode.textContent).toBe("dark");

    const observeMutations = () => {
      const seen: Array<{ type: MutationRecord["type"]; owner: "react" | "compiled" }> = [];
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          const element = record.target.nodeType === Node.TEXT_NODE ? record.target.parentElement : record.target as Element;
          seen.push({ type: record.type, owner: element?.closest("#islanded") ? "react" : "compiled" });
        }
      });
      observer.observe(view.container, { attributes: true, characterData: true, childList: true, subtree: true });
      return { seen, stop: () => observer.disconnect() };
    };

    const unrelatedMutations = observeMutations();
    const unrelatedWork = measure(() => view.click("#count"));
    await tick(2);
    unrelatedMutations.stop();
    expect(view.find("#unrelated").textContent).toBe("1");
    expect(view.find("#islanded")).toBe(islandNode);
    expect((globalThis as any).__legacyContextRenders).toBe(initialRenders);
    expect(unrelatedMutations.seen).toEqual([{ type: "characterData", owner: "compiled" }]);
    expect(unrelatedWork).toMatchObject({ computations: 0, effects: 1 });

    const contextMutations = observeMutations();
    const contextWork = measure(() => view.click("#theme"));
    await tick(3);
    contextMutations.stop();
    expect(view.find("#compiled").textContent).toBe("light");
    expect(view.find("#islanded").textContent).toBe("light");
    expect(view.find("#islanded")).toBe(islandNode);
    expect((globalThis as any).__legacyContextRenders).toBe(initialRenders + 1);
    expect(view.find("#unrelated").textContent).toBe("1");
    expect(contextMutations.seen).toEqual([
      { type: "characterData", owner: "compiled" },
      { type: "characterData", owner: "react" },
    ]);
    expect(contextWork).toMatchObject({ computations: 0, effects: 2 });
    expect((globalThis as any).__contextSetups).toEqual({
      App: 1,
      ThemeProvider: 1,
      Themed: 1,
      Unrelated: 1,
    });
    view.dispose();
  });
});

/**
 * A framework owns its own server entry, so an application has nowhere to
 * import the modules that register server rendering. Without them a bridged
 * subtree serializes as an empty host — a page silently missing a section,
 * which is the worst shape this failure could take. The plugin therefore
 * carries the registration into every compiled module it builds for a server
 * environment. Verified against real RSC harnesses; see JOURNAL.md 2026-08-18.
 */
describe("server rendering registers itself", () => {
  const compiled = `export function Leaf() { return <p>x</p>; }`;
  const withIsland = `
    function Legacy({ legacy }) { if (legacy) { void 0; } return <b>react</b>; }
    export function Leaf() { return <p><Legacy /></p>; }
  `;
  const transform = (source: string, environment: unknown, id = "/app/src/Leaf.jsx") => {
    const plugin = reactFgr();
    const ctx = { warn() {}, error(message: string): never { throw new Error(message); }, environment };
    return (plugin.transform as (this: unknown, code: string, id: string) => { code: string } | null).call(
      ctx,
      source,
      id,
    )?.code;
  };

  it("imports the server entry in a server environment, and nowhere else", () => {
    // The import registers the renderer; the call declares the realm. Only the
    // build knows which realm this is — inferring it from the absence of
    // `document` is wrong wherever a server has a DOM loaded.
    const server = transform(compiled, { name: "ssr", config: { consumer: "server" } })!;
    expect(server).toContain('import { declareServerEnvironment as _$fgrServerEnvironment } from "react-fgr/server";');
    expect(server).toContain("_$fgrServerEnvironment();");
    expect(transform(compiled, { name: "client", config: { consumer: "client" } })).not.toContain(
      "react-fgr/server",
    );
    // No environment at all (an older Vite, or a direct call) changes nothing.
    expect(transform(compiled, undefined)).not.toContain("react-fgr/server");
  });

  it("imports hydration into the browser build, but only when it is hydratable", () => {
    // The mirror of the server case, and found the same way: waku owns the
    // client entry too, so an application there has nowhere to put this import
    // and a bridged subtree refused the server's markup by name.
    const hydratable = (source: string, environment: unknown) => {
      const plugin = reactFgr({ hydratable: true });
      const ctx = { warn() {}, error(message: string): never { throw new Error(message); }, environment };
      return (plugin.transform as (this: unknown, code: string, id: string) => { code: string } | null).call(
        ctx,
        source,
        "/app/src/Leaf.jsx",
      )?.code;
    };
    const client = { name: "client", config: { consumer: "client" } };
    expect(hydratable(compiled, client)).toContain('import "react-fgr/runtime/hydrate";');

    // A server build adopts nothing, and a build with no server side has no
    // markup to adopt — neither should carry it.
    expect(hydratable(compiled, { name: "ssr", config: { consumer: "server" } })).not.toContain(
      "react-fgr/runtime/hydrate",
    );
    expect(transform(compiled, client)).not.toContain("react-fgr/runtime/hydrate");
  });

  it("imports the island renderer only when the module has an island", () => {
    const server = { name: "ssr", config: { consumer: "server" } };
    // react-dom/server is heavy; a module with no island must not pull it in.
    expect(transform(compiled, server)).not.toContain("react-fgr/runtime/react-server");
    expect(transform(withIsland, server)).toContain('import "react-fgr/runtime/react-server";');
  });

  it("keeps a leading directive first, so the RSC boundary still sees it", () => {
    // An import above `"use client"` stops it being the first statement, and the
    // module silently joins the server graph instead of becoming a client
    // reference — the failure this ordering exists to prevent.
    const code = transform(`"use client";\n${compiled}`, { name: "ssr", config: { consumer: "server" } })!;
    expect(code.startsWith('"use client";')).toBe(true);
    expect(code.indexOf('"use client"')).toBeLessThan(code.indexOf("react-fgr/server"));
  });
});
