// @vitest-environment node
/**
 * The compilation census (issue #29): deopts are visible but were uncounted.
 * These pin the fold (last record per file wins — the layer/environment
 * dedupe), the fallback rule (a module left on React must not read as
 * "no deopts"), the summary line, the regression gate, and the Vite plugin's
 * wiring end to end at the hook level.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCensus } from "../src/compiler/index.js";
import reactFgr from "../src/vite.js";

const unit = (name: string, mode: string, kind: "component" | "hook" = "component") => ({ name, kind, mode });

describe("the census fold", () => {
  it("keeps one copy per file, last record winning", () => {
    const census = createCensus();
    census.record({ file: "/app/a.tsx", units: [unit("A", "native")], diagnostics: [] });
    census.record({ file: "/app/a.tsx", units: [unit("A", "native"), unit("useA", "native", "hook")], diagnostics: [] });
    expect(census.toJSON().totals).toEqual({ native: 2, compat: 0, bailout: 0, plain: 0, fallbackModules: 0 });
  });

  it("counts a fallback module's units as react-fallback, never as clean modes", () => {
    const census = createCensus();
    census.record({
      file: "/app/b.tsx",
      units: [unit("B", "native"), unit("useB", "native", "hook")],
      diagnostics: [],
      fallback: { code: "hook-island", message: "useLocalStorage has no declared shape" },
    });
    const json = census.toJSON();
    // The units would have compiled native — but the module runs on React,
    // and the census must say so instead of reading as "no deopts".
    expect(json.totals.native).toBe(0);
    expect(json.totals.fallbackModules).toBe(1);
    expect(json.modules["/app/b.tsx"].fallback?.code).toBe("hook-island");
    expect(json.modules["/app/b.tsx"].units.B.mode).toBe("react-fallback");
  });

  it("collects islands by import specifier from the foreign-component diagnostics", () => {
    const census = createCensus();
    census.record({
      file: "/app/nav.tsx",
      units: [unit("Nav", "native")],
      diagnostics: [
        { severity: "warning", code: "foreign-component", message: '`Link` comes from "next/link", which is not compiled; it will run as a React island.' },
        { severity: "warning", code: "foreign-component", message: '`Link` comes from "next/link", which is not compiled; it will run as a React island.' },
        { severity: "warning", code: "foreign-component", message: '`Menu` comes from "lucide-react", which is not compiled; it will run as a React island.' },
      ],
    });
    expect(census.toJSON().islands).toEqual({ "next/link": ["Link"], "lucide-react": ["Menu"] });
  });

  it("writes the one-line summary in the documented shape", () => {
    const census = createCensus();
    census.record({ file: "/a.tsx", units: [unit("A", "native"), unit("B", "native"), unit("C", "compat")], diagnostics: [] });
    census.record({
      file: "/b.tsx",
      units: [unit("D", "bailout")],
      diagnostics: [{ severity: "warning", code: "foreign-component", message: '`X` comes from "pkg", islands.' }],
    });
    census.record({ file: "/c.tsx", units: [unit("E", "native")], diagnostics: [], fallback: { code: "hook-island", message: "m" } });
    expect(census.summaryLine()).toBe("react-fgr: 2 native, 1 compat, 1 bailout · 1 island · 1 module on React");
  });

  it("reports diagnostics once per file content, fresh again after an edit", () => {
    const census = createCensus();
    expect(census.shouldReport("/a.tsx", "v1")).toBe(true);
    expect(census.shouldReport("/a.tsx", "v1")).toBe(false); // another layer, same content
    expect(census.shouldReport("/a.tsx", "v2")).toBe(true); // an edit
  });
});

describe("the regression gate", () => {
  const baselineOf = () => {
    const census = createCensus();
    census.record({ file: "a.tsx", units: [unit("A", "native"), unit("useA", "native", "hook")], diagnostics: [] });
    census.record({ file: "b.tsx", units: [unit("B", "compat")], diagnostics: [] });
    return census.toJSON();
  };

  it("flags a native unit regressing and a module newly falling back", () => {
    const baseline = baselineOf();
    const census = createCensus();
    census.record({ file: "a.tsx", units: [unit("A", "bailout"), unit("useA", "native", "hook")], diagnostics: [] });
    census.record({ file: "b.tsx", units: [unit("B", "compat")], diagnostics: [], fallback: { code: "hook-island", message: "m" } });
    const regressions = census.regressions(baseline);
    expect(regressions).toHaveLength(2);
    expect(regressions[0]).toContain("A regressed from native to bailout");
    expect(regressions[1]).toContain("fell back to React (hook-island)");
  });

  it("does not flag removed files, removed units, or new code", () => {
    const baseline = baselineOf();
    const census = createCensus();
    // a.tsx deleted; b.tsx lost a unit and gained a bailing one — additions
    // and deletions are development, not deopts of existing wins.
    census.record({ file: "b.tsx", units: [unit("New", "bailout")], diagnostics: [] });
    expect(census.regressions(baseline)).toEqual([]);
  });
});

describe("the Vite plugin census wiring", () => {
  afterEach(() => vi.restoreAllMocks());

  const drive = (plugin: any, files: Record<string, string>, times = 1) => {
    const warnings: string[] = [];
    const context = { warn: (m: string) => warnings.push(m), error: (m: string) => { throw new Error(m); } };
    plugin.buildStart?.call(context);
    for (let pass = 0; pass < times; pass++) {
      for (const [file, code] of Object.entries(files)) plugin.transform.call(context, code, file);
    }
    return { warnings, context };
  };

  it("prints one summary and deduplicates per-file warnings across passes", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const plugin: any = reactFgr({ include: (id) => id.endsWith(".tsx"), diagnostics: "inline" });
    const { warnings, context } = drive(
      plugin,
      {
        "/app/box.tsx": `
          import { Widget } from "some-pkg";
          export function Box() { return <div><Widget /></div>; }
        `,
      },
      3, // three environments compiling the same content
    );
    expect(warnings.filter((w) => w.includes("foreign-component"))).toHaveLength(1);
    plugin.buildEnd.call(context);
    plugin.buildEnd.call(context); // second environment's buildEnd
    const summaries = log.mock.calls.map((c) => String(c[0])).filter((line) => line.startsWith("react-fgr:"));
    expect(summaries).toEqual(["react-fgr: 0 native, 1 compat · 1 island"]);
  });

  it("summary mode renders one grouped block at build end (#30)", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const plugin: any = reactFgr({ include: (id) => id.endsWith(".tsx") });
    const { warnings, context } = drive(
      plugin,
      {
        "/app/box.tsx": `
          import { Widget } from "some-pkg";
          export function Box() { return <div><Widget /></div>; }
        `,
      },
      2,
    );
    // Buffered, not warned inline.
    expect(warnings.filter((w) => w.includes("foreign-component"))).toHaveLength(0);
    plugin.buildEnd.call(context);
    plugin.buildEnd.call(context);
    const printed = log.mock.calls.map((c) => String(c[0])).filter((line) => line.startsWith("react-fgr"));
    expect(printed).toHaveLength(1);
    const lines = printed[0].split("\n");
    expect(lines[0]).toBe("react-fgr: 0 native, 1 compat · 1 island");
    expect(lines[1].trim()).toBe("/app/box.tsx");
    expect(lines[2]).toContain("foreign-component");
  });

  it("fails the build against a regressed baseline", () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const dir = mkdtempSync(join(tmpdir(), "fgr-census-"));
    const baselinePath = join(dir, "baseline.json");
    // Baseline: Box was native with no islands.
    const baseline = createCensus();
    baseline.record({ file: "/app/box.tsx", units: [unit("Box", "native")], diagnostics: [] });
    writeFileSync(baselinePath, JSON.stringify(baseline.toJSON()));

    const plugin: any = reactFgr({ include: (id) => id.endsWith(".tsx"), censusBaseline: baselinePath, diagnostics: "inline" });
    const { context } = drive(plugin, {
      "/app/box.tsx": `
        export function Box({ items }) { if (items) { void 0; } return <div>{items.length}</div>; }
      `,
    });
    expect(() => plugin.buildEnd.call(context)).toThrow(/regressed from native/);
  });
});
