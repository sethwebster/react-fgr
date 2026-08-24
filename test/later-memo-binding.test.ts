import { describe, expect, it } from "vitest";
import { compile } from "../src/compiler/index.js";

describe("module bindings collected before JSX resolution (#52)", () => {
  it("resolves a memo component declared after its use without changing TDZ runtime order", () => {
    const result = compile(`
      import { memo } from "react";
      export function DocumentPreview({ value }) {
        return <section><HitboxLayer value={value} /><Unrelated /></section>;
      }
      function PureHitboxLayer({ value }) { return <button>{value}</button>; }
      const HitboxLayer = memo(PureHitboxLayer);
      function Unrelated() { return <aside>still compiled</aside>; }
    `);
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain("unknown-component");
    expect(result.report).toEqual([
      { name: "DocumentPreview", kind: "component", mode: "native" },
      { name: "PureHitboxLayer", kind: "component", mode: "native" },
      { name: "Unrelated", kind: "component", mode: "native" },
    ]);
    expect(result.componentModes).toEqual({ DocumentPreview: "native" });
    expect(result.code.indexOf("DocumentPreview")).toBeLessThan(result.code.indexOf("HitboxLayer"));
  });
});
