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
export default function Child({ value, ...rest }) { const [n] = useState(0); return <p {...rest}>{value}{n}</p>; }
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
    expect(childResult.ctx.warnings.some((w) => w.includes("[rest-props]"))).toBe(true);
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
    // The analyzer never claims it (no JSX), but the importer still needs an
    // answer: it is a React component and islands like a class component.
    expect(componentModes).toEqual({ default: "bailout", Gate: "bailout" });
    // And it never masquerades as compiled behind the seam.
    expect(componentBoundary).toEqual({});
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
