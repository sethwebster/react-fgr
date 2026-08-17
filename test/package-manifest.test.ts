import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import reactFgr from "../src/vite.js";
import { COMPILED_ABI } from "../src/compiler/index.js";
import { isFatal } from "../src/compiler/diagnostics.js";
import { build, buildWithModules, compileModule, mount } from "./harness.js";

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
    const config = plugin.config({ root: dir }, { command: "build", mode: "production" });
    expect(config?.resolve?.conditions).toContain("react-fgr");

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

  it("islands a package that publishes no manifest", () => {
    dir = mkdtempSync(join(tmpdir(), "rfx-cond-"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app", dependencies: { "ui-kit": "1.0.0" } }));
    mkdirSync(join(dir, "node_modules", "ui-kit"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "ui-kit", "package.json"), JSON.stringify({ name: "ui-kit" }));

    const plugin = reactFgr();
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
