import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compile } from "../src/compiler/index.js";
import reactFgr from "../src/vite.js";

/**
 * Cross-module component linking (RFX-COR-003): a parent must call a sibling
 * by the calling convention that sibling actually compiled to. A sibling that
 * stayed on React is mounted as an island, not invoked as a compiled function.
 */

const PARENT = `
  import Child from "./Child";
  import { Other } from "./Other";
  export function App() { return <div><Child value="ok" /><Other /></div>; }
`;

describe("compile: relative component imports", () => {
  it("emits island(...) for a sibling that bailed out and a direct call for a native one", () => {
    const { code, report } = compile(PARENT, {
      inject: true,
      resolveLocalComponent: (name) => (name === "default" ? "bailout" : "native"),
    });
    expect(report.find((u) => u.name === "App")?.mode).toBe("native");
    expect(code).toMatch(/island\(Child, \{/);
    expect(code).toMatch(/Other\(\{\}\)/);
    expect(code).not.toMatch(/island\(Other/);
  });

  it("bails out when the sibling module cannot be resolved", () => {
    const { report, diagnostics } = compile(PARENT, { inject: true, resolveLocalComponent: () => null });
    expect(report.find((u) => u.name === "App")?.mode).toBe("bailout");
    expect(diagnostics.some((d) => d.code === "cross-module-component")).toBe(true);
  });

  it("keeps the same-pipeline assumption when no resolver is supplied", () => {
    const { code, report } = compile(PARENT, { inject: true });
    expect(report.find((u) => u.name === "App")?.mode).toBe("native");
    expect(code).toMatch(/Child\(\{/);
  });

  it("reports the mode of every exported component under its export name", () => {
    const { componentModes } = compile(`
      import { useState } from "react";
      export default function Main() { const [n] = useState(0); while (n) {} return <p>{n}</p>; }
      function Inner() { return <p>ok</p>; }
      export const Arrow = () => <Inner />;
      export { Inner as Renamed };
    `);
    expect(componentModes).toEqual({ default: "bailout", Arrow: "native", Renamed: "native" });
  });
});

interface FakeContext {
  warnings: string[];
  warn(message: string): void;
  error(message: string): never;
}

describe("vite: two-file component linking", () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  const transformWith = (plugin: ReturnType<typeof reactFgr>, code: string, id: string) => {
    const ctx: FakeContext = {
      warnings: [],
      warn(message) {
        this.warnings.push(message);
      },
      error(message) {
        throw new Error(message);
      },
    };
    const result = (plugin.transform as (this: FakeContext, code: string, id: string) => { code: string } | null).call(ctx, code, id);
    return { code: result?.code ?? "", ctx };
  };

  it("islands a bailed-out sibling whether it is transformed before or after its importer", () => {
    dir = mkdtempSync(join(tmpdir(), "rfx-link-"));
    const child = `import { useState } from "react";
export default function Child({ value }) { const [n] = useState(0); if (value) { void 0; } return <p>{value}{n}</p>; }
export function Leaf({ value }) { return <em>{value}</em>; }`;
    const parent = `import Child, { Leaf } from "./Child";
export function App() { return <div><Child value="a" /><Leaf value="b" /></div>; }`;
    const childPath = join(dir, "Child.jsx");
    const parentPath = join(dir, "App.jsx");
    writeFileSync(childPath, child);
    writeFileSync(parentPath, parent);

    // Importer first: the sibling is analyzed on demand.
    const first = reactFgr({ diagnostics: "inline" });
    const beforeChild = transformWith(first, parent, parentPath);
    expect(beforeChild.code).toMatch(/island\(Child, \{/);
    expect(beforeChild.code).toMatch(/Leaf\(\{/);
    expect(beforeChild.code).not.toMatch(/island\(Leaf/);

    // Sibling first: its registered result answers the importer.
    const second = reactFgr({ diagnostics: "inline" });
    const childResult = transformWith(second, child, childPath);
    expect(childResult.ctx.warnings.some((w) => w.includes("[control-flow]"))).toBe(true);
    const afterChild = transformWith(second, parent, parentPath);
    expect(afterChild.code).toMatch(/island\(Child, \{/);
    expect(afterChild.code).toMatch(/Leaf\(\{/);
  });

  it("islands a sibling the plugin does not compile and bails on one it cannot find", () => {
    dir = mkdtempSync(join(tmpdir(), "rfx-link-"));
    const parentPath = join(dir, "App.jsx");
    writeFileSync(join(dir, "Foreign.jsx"), `export function Foreign() { return <p>react</p>; }`);
    const plugin = reactFgr({ include: (id) => id.endsWith("App.jsx"), diagnostics: "inline" });
    const foreign = transformWith(
      plugin,
      `import { Foreign } from "./Foreign";\nexport function App() { return <Foreign />; }`,
      parentPath,
    );
    expect(foreign.code).toMatch(/island\(Foreign, \{/);

    const missing = transformWith(
      plugin,
      `import { Ghost } from "./Ghost";\nexport function App() { return <Ghost />; }`,
      parentPath,
    );
    expect(missing.ctx.warnings.some((w) => w.includes("[cross-module-component]"))).toBe(true);
  });
});

describe("a JSX-less component export stays in the manifest (#37)", () => {
  // The field shape: a "use client" gate that renders nothing of its own.
  const GATE = `"use client";
    import { useEffect, useState } from "react";
    function useHasReported(slug) {
      const [value, setValue] = useState(false);
      useEffect(() => { setValue(window.localStorage.getItem("reported-" + slug) === "true"); }, [slug]);
      return value;
    }
    export default function CanReport({ slug, children, fallback }) {
      const hasReported = useHasReported(slug);
      if (hasReported) return fallback;
      return children;
    }
    export const Gate = ({ children }) => children;
  `;

  it("reports an unclaimed capitalized function export as bailout", () => {
    const { componentModes, componentBoundary } = compile(GATE, { clientBoundary: true });
    // Across the seam both publish as React components. Behind it, CanReport
    // calls a hook, so #39 claims and compiles it — the boundary map carries
    // it for compiled importers. The hook-free Gate stays unclaimed: its
    // bailout entry is this test's subject, and it never masquerades as
    // compiled behind the seam.
    expect(componentModes).toEqual({ default: "bailout", Gate: "bailout" });
    expect(componentBoundary).toEqual({ default: "native" });
  });

  it("lets the importer compile and island instead of hard-bailing", () => {
    const { code, report, diagnostics } = compile(
      `import CanReport from "./CanReport";
       export function More({ slug }) { return <CanReport slug={slug} fallback={<i>done</i>}><b>report</b></CanReport>; }
      `,
      { inject: true, resolveLocalComponent: (name) => (name === "default" ? "bailout" : null) },
    );
    expect(diagnostics.some((d) => d.code === "cross-module-component")).toBe(false);
    expect(report.find((u) => u.name === "More")?.mode).toBe("native");
    expect(code).toMatch(/island\(CanReport, \{/);
  });
});

describe("wrapped and aliased component exports resolve (#38)", () => {
  it("carries memo(local) and plain aliases at the local unit's mode", () => {
    const { componentModes } = compile(`
      import { memo } from "react";
      function Card({ label }) { return <p>{label}</p>; }
      const Fast = memo(Card);
      const Same = Card;
      export { Fast, Same };
      export default memo(Card);
    `);
    expect(componentModes).toEqual({ Fast: "native", Same: "native", default: "native" });
  });

  it("resolves memo over a JSX-less gate to bailout, and lazy to native", () => {
    const { componentModes } = compile(`
      import { lazy, memo } from "react";
      function Gate({ children }) { return children; }
      export const Guarded = memo(Gate);
      export const Deferred = lazy(() => import("./big"));
    `);
    expect(componentModes).toEqual({ Guarded: "bailout", Deferred: "native" });
  });

  it("keeps memo of an import and unknown wrappers loud", () => {
    const { componentModes } = compile(`
      import { memo } from "react";
      import { Foreign } from "some-package";
      import { styled } from "styler";
      export const Wrapped = memo(Foreign);
      export const Styled = styled("div");
    `);
    // Not knowable module-locally: no entry, so an importer still gets the
    // explicit cross-module-component refusal instead of a silent island.
    expect(componentModes).toEqual({});
  });

  it("bridges a memo default and a lazy export at a client boundary, with raw exports", () => {
    const { code, componentModes, componentBoundary } = compile(
      `"use client";
       import { lazy, memo } from "react";
       function Card({ label }) { return <p>{label}</p>; }
       export const Deferred = lazy(() => import("./big"));
       export default memo(Card);
      `,
      { clientBoundary: true },
    );
    expect(componentModes).toEqual({ Deferred: "bailout", default: "bailout" });
    expect(componentBoundary).toEqual({ Deferred: "native", default: "native" });
    // What crosses the seam is a bridge, never the raw compiled-convention
    // function; the raw units leave under their mangled names for compiled
    // importers.
    expect(code).toMatch(/export \{ _\$bridge_Deferred as Deferred \}/);
    expect(code).toMatch(/export \{ _\$bridge_Default as default \}/);
    expect(code).toMatch(/Deferred as __fgr\$raw\$Deferred/);
    expect(code).toMatch(/Default as __fgr\$raw\$default/);
  });
});

describe("a capitalized hook-calling function is a component, JSX or not (#39)", () => {
  it("claims the `return children` gate and compiles it native, hook included", () => {
    const { report, componentModes, diagnostics } = compile(`
      import { useEffect, useState } from "react";
      function useHasReported(slug) {
        const [value, setValue] = useState(false);
        useEffect(() => { setValue(window.localStorage.getItem("reported-" + slug) === "true"); }, [slug]);
        return value;
      }
      export default function CanReport({ slug, children, fallback }) {
        const hasReported = useHasReported(slug);
        if (hasReported) return fallback;
        return children;
      }
    `);
    // The field fix used to be adding `<>{children}</>` — one character of
    // JSX flipping the module's execution model. React's own rule decides
    // instead: capitalized + calls a hook = component.
    expect(report.find((unit) => unit.name === "CanReport")?.mode).toBe("native");
    expect(report.find((unit) => unit.name === "useHasReported")?.mode).toBe("native");
    expect(componentModes).toEqual({ default: "native" });
    expect(diagnostics.filter((d) => d.code === "convention-follows-caller")).toEqual([]);
  });

  it("leaves a hook-free passthrough unclaimed, on the #37 bailout path", () => {
    const { report, componentModes } = compile(`
      export function Gate({ children }) { return children; }
    `);
    expect(report.find((unit) => unit.name === "Gate")).toBeUndefined();
    expect(componentModes).toEqual({ Gate: "bailout" });
  });
});

describe("consumption claims a component: rendered as a tag means component (#40)", () => {
  it("compiles a hook-free gate its own module renders, consumer and all", () => {
    const { report, componentModes, diagnostics } = compile(`
      function Gate({ children, fallback, on }) {
        if (on) return fallback;
        return children;
      }
      export function Page() {
        return <div><Gate on={false} fallback={<i>off</i>}><p>content</p></Gate></div>;
      }
    `);
    // Before: Gate unclaimed (no JSX, no hook call) and Page hard-bailed with
    // unknown-component. Being rendered as <Gate> is the evidence.
    expect(diagnostics.some((d) => d.code === "unknown-component")).toBe(false);
    expect(report.find((unit) => unit.name === "Gate")?.mode).toBe("native");
    expect(report.find((unit) => unit.name === "Page")?.mode).toBe("native");
    // Consumption evidence reaches the manifest: importers call it direct too.
    expect(componentModes).toEqual({ Page: "native" });
  });

  it("keeps a name both tagged and called as a function unclaimed and refused", () => {
    const { report, diagnostics } = compile(`
      function Badge(props) { return props.label; }
      export function Page({ items }) {
        const labels = items.map((item) => Badge({ label: item }));
        return <div title={labels.join(",")}><Badge label="x" /></div>;
      }
    `);
    // Contradictory consumption: lowering Badge to the compiled convention
    // would break the plain call. The loud refusal stays.
    expect(report.find((unit) => unit.name === "Badge")).toBeUndefined();
    expect(diagnostics.some((d) => d.code === "unknown-component")).toBe(true);
  });
});
