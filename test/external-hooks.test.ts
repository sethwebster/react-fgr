import { describe, expect, it } from "vitest";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { bridge } from "../src/runtime/react.js";
import { build, buildWithModules, mount, tick } from "./harness.js";
import { signal } from "../src/runtime/index.js";

/**
 * Third-party hooks. Three resolution paths, in priority order:
 *   1. a manifest declares the shape        -> compiles natively
 *   2. the built-in adapter table knows it   -> compiles natively (info diagnostic)
 *   3. nothing knows it                      -> React hook island (warning)
 * Plus the explicit form: `useReactHook(hook, ...args)`.
 *
 * Foreign hooks are simulated by injecting them as globals under the imported
 * name; the compiler only sees the import specifier.
 */

// A genuinely React hook, opaque to the compiler: state + effect + closure identity.
function useForeignCounter(step: number) {
  const [count, setCount] = React.useState(0);
  const increment = React.useCallback(() => setCount((c) => c + step), [step]);
  return { count, increment, step };
}

// A hook that re-derives from its argument on every render — the render-count-
// dependent shape that a hook island must reproduce faithfully.
function useDoubled(value: number) {
  return value * 2;
}

function useForeignRecord(value: number) {
  return { "data-x": value, stable: () => "stable" };
}

describe("hook islands (unknown foreign hooks)", () => {
  it("updates inline callback arguments around nested hooks", async () => {
    function useSeed() { return React.useState(94)[0]; }
    function useProject(read: () => number, seed: number) {
      return React.useMemo(() => read() + seed, [read, seed]);
    }
    const {exports} = await buildWithModules(`
      import {useSeed, useProject} from "probe";
      function Row() {
        const [count, setCount] = useState(0);
        const value = useProject(() => count, useSeed());
        return <button onClick={() => setCount(count + 1)}>{value}</button>;
      }
    `, {probe: {useSeed, useProject}});
    const view = mount(exports.Row);
    try {
      await tick(5); expect(view.text).toBe("94");
      view.click("button"); await tick(5);
      expect(view.text).toBe("95");
    } finally {view.dispose(); await tick(3);}
  });

  it.each(["object", "array"])("refreshes %s callback containers before nested hooks", async (kind) => {
    function useSeed() { return React.useState(94)[0]; }
    function useProject(options: {read: () => number} | [() => number], seed: number) {
      return React.useMemo(() => (Array.isArray(options) ? options[0] : options.read)() + seed, [options, seed]);
    }
    const {exports} = await buildWithModules(`
      import {useSeed, useProject} from "probe";
      function Row() {
        const [count, setCount] = useState(0);
        const value = useProject(${kind === "object" ? "{read: () => count}" : "[() => count]"}, useSeed());
        return <button onClick={() => setCount(count + 1)}>{value}</button>;
      }
    `, {probe: {useSeed, useProject}});
    const view = mount(exports.Row);
    try {
      await tick(5); expect(view.text).toBe("94");
      view.click("button"); await tick(5);
      expect(view.text).toBe("95");
    } finally {view.dispose(); await tick(3);}
  });

  it.each([
    ["object", false], ["array", false], ["object", true], ["array", true],
  ] as const)("memoizes %s arguments in render order (compiled hook=%s)", async (kind, wrapped) => {
    const trace: string[] = [];
    const containers: Array<{read: () => number} | [() => number]> = [];
    let advanceSeed!: () => void;
    const mark = (count: number) => { trace.push(`argument:${count}`); return "read"; };
    function useSeed() {
      trace.push("seed");
      const [seed, setSeed] = React.useState(94);
      advanceSeed = () => setSeed(seed + 1);
      return seed;
    }
    function useProject(options: {read: () => number} | [() => number], seed: number) {
      trace.push("outer"); containers.push(options);
      return React.useMemo(() => (Array.isArray(options) ? options[0] : options.read)() + seed, [options, seed]);
    }
    const call = `useProject(${kind === "object" ? "{read: () => count, tag: mark(count)}" : "[() => count, mark(count)]"}, useSeed())`;
    const {exports} = await buildWithModules(`
      import {mark, useSeed, useProject} from "probe";
      ${wrapped ? `function useValue(count) { const value = ${call}; return value; }` : ""}
      function Row() {
        const [count, setCount] = useState(0);
        const value = ${wrapped ? "useValue(count)" : call};
        return <button onClick={() => setCount(count + 1)}>{value}</button>;
      }
    `, {probe: {mark, useSeed, useProject}});
    const read = (options: typeof containers[number]) => (Array.isArray(options) ? options[0] : options.read)();
    const view = mount(exports.Row);
    try {
      await tick(5);
      expect(trace).toEqual(["argument:0", "seed", "outer"]);
      const first = containers.at(-1)!;
      trace.length = 0;
      view.click("button"); await tick(5);
      expect(trace).toEqual(["argument:1", "seed", "outer"]);
      expect(view.text).toBe("95");
      const second = containers.at(-1)!;
      expect(second).not.toBe(first);
      expect(read(first)).toBe(0);
      expect(read(second)).toBe(1);
      trace.length = 0;
      advanceSeed(); await tick(5);
      expect(trace).toEqual(["seed", "outer"]);
      expect(containers.at(-1)).toBe(second);
      expect(view.text).toBe("96");
    } finally {view.dispose(); await tick(3);}
  });

  it.each(["probe.value", "count + probe.value"])("evaluates %s once before its nested hook on every render", async (argument) => {
    const trace: string[] = [];
    let reads = 0;
    let advance!: () => void;
    const probe = {get value() { trace.push("get"); return ++reads; }};
    function useSeed() {
      trace.push("seed");
      const [seed, setSeed] = React.useState(94);
      advance = () => setSeed(seed + 1);
      return seed;
    }
    function useProject(value: number, seed: number) { trace.push(`outer:${value}`); return value + seed; }
    const {exports} = await buildWithModules(`
      import {probe, useSeed, useProject} from "probe";
      function Row() { const [count] = useState(0); const value = useProject(${argument}, useSeed()); return <p>{value}</p>; }
    `, {probe: {probe, useSeed, useProject}});
    const view = mount(exports.Row);
    try {
      await tick(5);
      expect(trace).toEqual(["get", "seed", "outer:1"]); expect(view.text).toBe("95");
      trace.length = 0; advance(); await tick(5);
      expect(trace).toEqual(["get", "seed", "outer:2"]); expect(view.text).toBe("97");
    } finally {view.dispose(); await tick(3);}
  });

  it.each(["object", "array", "callback", "conditional", "static conditional"])("retains %s identity for unchanged foreign captures", async (kind) => {
    const seen: unknown[] = [];
    let advance!: () => void;
    function useCount() { return React.useState(0)[0]; }
    function useSeed() {
      const [seed, setSeed] = React.useState(94);
      advance = () => setSeed(seed + 1);
      return seed;
    }
    function useProject(options: (() => number) | {read: () => number} | [() => number], seed: number) {
      seen.push(options);
      return React.useMemo(() => (typeof options === "function" ? options : Array.isArray(options) ? options[0] : options.read)() + seed, [options, seed]);
    }
    const argument = kind === "object" ? "{read: () => count}" : kind === "array" ? "[() => count]" : kind === "callback" ? "() => count" : kind === "conditional" ? "count ? () => count : () => count" : "flag ? () => 0 : () => 1";
    const {exports} = await buildWithModules(`
      import {flag, useCount, useSeed, useProject} from "probe";
      function Row() { const count = useCount(); const value = useProject(${argument}, useSeed()); return <p>{value}</p>; }
    `, {probe: {flag: true, useCount, useSeed, useProject}});
    const view = mount(exports.Row);
    try {
      await tick(5); const first = seen.at(-1);
      advance(); await tick(5);
      expect(view.text).toBe("95"); expect(seen.at(-1)).toBe(first);
    } finally {view.dispose(); await tick(3);}
  });

  it.each(["NaN", "signed zero"])("matches React Compiler capture equality for %s", async (kind) => {
    const seen: unknown[] = [];
    let advance!: () => void;
    function useCount() {
      const [count, setCount] = React.useState(kind === "NaN" ? NaN : -0);
      if (kind === "signed zero") advance = () => setCount(0);
      return count;
    }
    function useSeed() {
      const [seed, setSeed] = React.useState(94);
      if (kind === "NaN") advance = () => setSeed(seed + 1);
      return seed;
    }
    function useProject(options: unknown, seed: number) { seen.push(options); return seed; }
    const {exports} = await buildWithModules(`
      import {useCount, useSeed, useProject} from "probe";
      function Row() { const count = useCount(); const value = useProject({read: () => count}, useSeed()); return <p>{value}</p>; }
    `, {probe: {useCount, useSeed, useProject}});
    const view = mount(exports.Row);
    try {
      await tick(5); const first = seen.at(-1); advance(); await tick(5);
      if (kind === "NaN") expect(seen.at(-1)).not.toBe(first);
      else expect(seen.at(-1)).toBe(first);
    } finally {view.dispose(); await tick(3);}
  });

  it("preserves inline callback render snapshots", async () => {
    const seen: Array<() => number> = [];
    function useSeed() { return React.useState(94)[0]; }
    function useProject(read: () => number, seed: number) { seen.push(read); return read() + seed; }
    const {exports} = await buildWithModules(`
      import {useSeed, useProject} from "probe";
      function Row() {
        const [count, setCount] = useState(0);
        const value = useProject(() => count, useSeed());
        return <button onClick={() => setCount(count + 1)}>{value}</button>;
      }
    `, {probe: {useSeed, useProject}});
    const view = mount(exports.Row);
    try {
      await tick(5); const first = seen.at(-1)!;
      view.click("button"); await tick(5);
      expect(view.text).toBe("95"); expect(first()).toBe(0);
    } finally {view.dispose(); await tick(3);}
  });

  it.each(["props.count", "count"])("captures hook argument props through %s", async (read) => {
    const seen: Array<{read: () => number}> = [];
    const trace: string[] = [];
    function useSeed() { trace.push("seed"); return React.useState(94)[0]; }
    function useProject(options: {read: () => number}, seed: number) { trace.push("outer"); seen.push(options); return options.read() + seed; }
    const mark = (value: number) => { trace.push(`argument:${value}`); return value; };
    const {exports} = await buildWithModules(`
      import {mark, useSeed, useProject} from "probe";
      function Row(${read === "count" ? "{count}" : "props"}) {
        const value = useProject({read: () => ${read}, tag: mark(${read})}, useSeed());
        return <p>{value}</p>;
      }
    `, {probe: {mark, useSeed, useProject}});
    const Row = bridge(exports.Row);
    const container = document.createElement("div"); document.body.appendChild(container);
    const root = createRoot(container);
    try {
      root.render(React.createElement(Row, {count: 0})); await tick(5);
      expect(trace).toEqual(["argument:0", "seed", "outer"]); const first = seen.at(-1)!;
      trace.length = 0;
      root.render(React.createElement(Row, {count: 1})); await tick(5);
      expect(trace).toEqual(["argument:1", "seed", "outer"]);
      expect(container.textContent).toBe("95"); expect(seen.at(-1)).not.toBe(first); expect(first.read()).toBe(0);
      const second = seen.at(-1); trace.length = 0;
      root.render(React.createElement(Row, {count: 1})); await tick(5);
      expect(trace).toEqual(["seed", "outer"]); expect(seen.at(-1)).toBe(second);
    } finally {root.unmount(); container.remove(); await tick(3);}
  });

  it.each([false, true])("keeps all-compiled nested hook arguments reactive (bridge=%s)", async (bridged) => {
    const seen: Array<{read: () => number}> = [];
    const project = (options: {read: () => number}, seed: number) => { seen.push(options); return options.read() + seed; };
    const {exports, report} = await buildWithModules(`
      import {project} from "probe";
      function useSeed() { const [seed] = useState(94); return seed; }
      function useProject(options, seed) { const value = project(options, seed); return value; }
      function Row() {
        const [count, setCount] = useState(0);
        const [other, setOther] = useState(0);
        const value = useProject({read: () => count}, useSeed());
        return <section><button onClick={() => setCount(count + 1)}>{value}</button><button onClick={() => setOther(other + 1)}>{other}</button></section>;
      }
    `, {probe: {project}});
    expect(report.every(unit => unit.mode === "native")).toBe(true);
    const container = document.createElement("div"); document.body.appendChild(container);
    const root = bridged ? createRoot(container) : null;
    const view = root ? null : mount(exports.Row);
    const host = view?.container ?? container;
    try {
      root?.render(React.createElement(bridge(exports.Row))); await tick(5);
      const first = seen.at(-1)!;
      const button = host.querySelector("button")!;
      button.dispatchEvent(new Event("click", {bubbles: true})); await tick(5);
      expect(button.textContent).toBe("95"); expect(seen.at(-1)).not.toBe(first); expect(first.read()).toBe(0);
      const second = seen.at(-1);
      host.querySelectorAll("button")[1].dispatchEvent(new Event("click", {bubbles: true})); await tick(5);
      expect(seen.at(-1)).toBe(second);
    } finally {root?.unmount(); view?.dispose(); host.remove(); container.remove(); await tick(3);}
  });

  it.each(["<b />", "{icon: <b />}", "renderIcon()"])("refuses React-valued argument %s before a nested hook", (argument) => {
    const {report, diagnostics} = build(`
      import {useSeed, useProject} from "probe";
      function renderIcon() { return <b />; }
      function Row() { const value = useProject(${argument}, useSeed()); return <p>{value}</p>; }
    `);
    expect(report.find(unit => unit.name === "Row")?.mode).toBe("bailout");
    expect(diagnostics.map(diagnostic => diagnostic.code)).toContain("react-value-position");
  });

  it.each([
    "{read: () => readCount()}", "[() => readCount()]", "() => readCount()",
    "{read: readCount}", "[readCount]", "readCount",
  ].flatMap(argument => [argument, argument.replaceAll("readCount", "alias")])
    .flatMap(argument => [false, true].map(native => [argument, native] as const)))("captures local helpers in %s (native=%s)", async (argument, native) => {
    type Options = (() => number) | {read: () => number} | [() => number];
    const seen: Options[] = [];
    const read = (options: Options) => (typeof options === "function" ? options : Array.isArray(options) ? options[0] : options.read)();
    const project = (options: Options, seed: number) => { seen.push(options); return read(options) + seed; };
    function useSeed() { return React.useState(94)[0]; }
    function useProject(options: Options, seed: number) { return React.useMemo(() => project(options, seed), [options, seed]); }
    const {exports} = await buildWithModules(`
      import {project${native ? "" : ", useSeed, useProject"}} from "probe";
      ${native ? `function useSeed() { const [seed] = useState(94); return seed; }
      function useProject(options, seed) { const value = project(options, seed); return value; }` : ""}
      function Row() {
        const [count, setCount] = useState(0);
        const [other, setOther] = useState(0);
        const inner = () => count;
        const readCount = () => inner();
        const firstAlias = readCount;
        const alias = firstAlias;
        const value = useProject(${argument}, useSeed());
        return <section><button id="count" onClick={() => setCount(count + 1)}>{value}</button><button id="other" onClick={() => setOther(other + 1)}>{other}</button></section>;
      }
    `, {probe: {project, useSeed, useProject}});
    const view = mount(exports.Row);
    try {
      await tick(5); const first = seen.at(-1)!;
      view.click("#count"); await tick(5);
      expect(view.find("#count").textContent).toBe("95"); expect(read(first)).toBe(0);
      const second = seen.at(-1)!; expect(second).not.toBe(first);
      view.click("#other"); await tick(5);
      expect(seen.at(-1)).toBe(second); expect(read(second)).toBe(1);
    } finally {view.dispose(); await tick(3);}
  });

  it("keeps compiled outer memos and effects stable across foreign seed updates", async () => {
    let advance!: () => void;
    let creates = 0;
    const seen: object[] = [];
    function useSeed() {
      const [seed, setSeed] = React.useState(94);
      advance = () => setSeed(seed + 1);
      return seed;
    }
    const make = (options: {read: () => number}) => { creates++; return {value: options.read()}; };
    const {exports} = await buildWithModules(`
      import {useSeed, make, seen} from "probe";
      function useProject(options, seed) {
        const projection = useMemo(() => make(options), [options]);
        useLayoutEffect(() => { seen.push(projection); }, [projection]);
        return {projection};
      }
      function Row() {
        const [count] = useState(0);
        const {projection} = useProject({read: () => count}, useSeed());
        return <p>{projection.value}</p>;
      }
    `, {probe: {useSeed, make, seen}});
    const view = mount(exports.Row);
    try {
      await tick(5); const first = seen.at(-1)!; expect(creates).toBe(1);
      advance(); await tick(5);
      expect(creates).toBe(1); expect(seen).toEqual([first]); expect(view.text).toBe("0");
    } finally {view.dispose(); await tick(3);}
  });

  it("preserves argument order and later plain bindings around a nested hook", async () => {
    const trace: string[] = [];
    const seen: unknown[] = [];
    const before = () => { trace.push("before"); return () => "argument"; };
    function useSeed() { trace.push("seed"); return React.useState(94)[0]; }
    function useRead(callback: () => string, later: () => number, seed: number) {
      trace.push("outer");
      React.useLayoutEffect(() => { seen.push(callback(), later()); }, []);
      return seed;
    }
    const {exports} = await buildWithModules(`
      import {before, useSeed, useRead} from "probe";
      function Row() {
        const value = useRead(before(), () => later, useSeed());
        const later = 95;
        return <p>{value}</p>;
      }
    `, {probe: {before, useSeed, useRead}});
    const view = mount(exports.Row);
    try {
      await tick(5);
      expect(trace).toEqual(["before", "seed", "outer"]);
      expect(seen).toEqual(["argument", 95]);
      expect(view.text).toBe("94");
    } finally {view.dispose(); await tick(3);}
  });

  it("islands an unknown foreign hook and warns", () => {
    (globalThis as any).useForeignCounter = useForeignCounter;
    const { code, diagnostics, report } = build(`
      import { useForeignCounter } from "some-hooks-lib";
      function App() {
        const { count, increment } = useForeignCounter(5);
        return <button onClick={increment}>{count}</button>;
      }
    `);
    expect(report[0].mode).toBe("compat");
    expect(diagnostics.map((d) => d.code)).toContain("hook-island");
    expect(code).toContain("useReactHook(useForeignCounter");
  });

  it("runs the foreign hook inside React and publishes its result into the graph", async () => {
    (globalThis as any).useForeignCounter = useForeignCounter;
    const { exports } = build(`
      import { useForeignCounter } from "some-hooks-lib";
      function App() {
        const { count, increment } = useForeignCounter(5);
        return <button onClick={() => increment()}>{count}</button>;
      }
    `);
    const view = mount(exports.App);
    await tick();
    expect(view.text).toBe("0");
    view.click("button");
    await tick();
    expect(view.text).toBe("5");
    view.click("button");
    await tick();
    expect(view.text).toBe("10");
    view.dispose();
    await tick(3);
    expect(document.querySelector("fgr-hook-islands")).toBeNull();
  });

  it("lowers foreign hooks nested in native and foreign hook arguments", async () => {
    const seen: number[] = [];
    function useSeed() { return React.useState(94)[0]; }
    function useEcho(value: number) { seen.push(value); return React.useState(value)[0]; }
    const { exports, code } = await buildWithModules(`
      import { useSeed, useEcho } from "seed-library";
      function App() {
        const [height] = useState(useEcho(useSeed()));
        const initial = useRef(useSeed());
        return <div>{height}:{initial.current}</div>;
      }
    `, { "seed-library": { useSeed, useEcho } });
    expect(code).not.toContain("initialState(useSeed())");
    const view = mount(exports.App);
    try {
      await tick(4);
      expect(view.text).toBe("94:94");
      expect(seen[0]).toBe(94);
    } finally {
      view.dispose();
      await tick(3);
    }
  });

  it("re-runs the foreign hook when a reactive argument changes", async () => {
    (globalThis as any).useDoubled = useDoubled;
    const { exports } = build(`
      import { useDoubled } from "some-hooks-lib";
      function App() {
        const [n, setN] = useState(1);
        const doubled = useDoubled(n);
        return <button onClick={() => setN(n + 1)}>{doubled}</button>;
      }
    `);
    const view = mount(exports.App);
    await tick();
    expect(view.text).toBe("2");
    view.click("button");
    await tick();
    expect(view.text).toBe("4");
    view.dispose();
  });

  it("forwards an unknown foreign hook's direct return through one hook island", async () => {
    (globalThis as any).useDoubled = useDoubled;
    const { exports, diagnostics, manifest } = build(`
      import { useDoubled } from "some-hooks-lib";
      function useForwardedDoubled(value) {
        return useDoubled(value);
      }
      function App() {
        const [value, setValue] = useState(2);
        const doubled = useForwardedDoubled(value);
        return <button onClick={() => setValue(value + 1)}>{doubled}</button>;
      }
    `);
    expect(diagnostics.map((diagnostic) => diagnostic.code)).toContain("hook-island");
    expect(manifest.useForwardedDoubled).toEqual({ shape: "value", fields: { value: "accessor" } });
    const view = mount(exports.App);
    await tick();
    expect(view.text).toBe("4");
    view.click("button");
    await tick();
    expect(view.text).toBe("6");
    view.dispose();
  });

  it("forwards a closed foreign object shape with computed and stable fields", async () => {
    (globalThis as any).useForeignRecord = useForeignRecord;
    const { code, exports, manifest } = build(
      `
        import { useForeignRecord } from "record-hooks";
        function useForwardedRecord(value) {
          return useForeignRecord(value);
        }
        function App() {
          const [value, setValue] = useState(1);
          const { "data-x": dataX, stable } = useForwardedRecord(value);
          return <button onClick={() => setValue(value + 1)}>{dataX}:{stable()}</button>;
        }
      `,
      {
        manifests: {
          "record-hooks": {
            hooks: {
              useForeignRecord: {
                shape: "object",
                fields: { "data-x": "accessor", stable: "value" },
                runtime: "react",
              },
            },
          },
        },
      },
    );
    expect(manifest.useForwardedRecord).toEqual({
      shape: "object",
      fields: { "data-x": "accessor", stable: "value" },
    });
    expect(code).toContain('?.["data-x"]');
    const view = mount(exports.App);
    await tick();
    expect(view.text).toBe("1:stable");
    view.click("button");
    await tick();
    expect(view.text).toBe("2:stable");
    view.dispose();
  });

  it("refuses to forward a foreign hook whose declared array shape is empty", () => {
    (globalThis as any).useEmpty = () => ["opaque"];
    const { diagnostics, report } = build(
      `
        import { useEmpty } from "empty-hooks";
        function useForwardedEmpty() {
          return useEmpty();
        }
      `,
      {
        manifests: {
          "empty-hooks": {
            hooks: {
              useEmpty: { shape: "array", fields: {}, runtime: "react" },
            },
          },
        },
      },
    );
    expect(report).toEqual([{ name: "useForwardedEmpty", kind: "hook", mode: "bailout" }]);
    expect(diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "hook-return", component: "useForwardedEmpty" }),
    ]));
  });

  it("supports the explicit useReactHook form", async () => {
    (globalThis as any).useDoubled = useDoubled;
    const { exports, report, diagnostics } = build(`
      import { useDoubled } from "some-hooks-lib";
      function App() {
        const [n, setN] = useState(3);
        const doubled = useReactHook(useDoubled, n);
        return <button onClick={() => setN(n + 1)}>{doubled}</button>;
      }
    `);
    // Explicit opt-in is a decision, not a surprise: no warning.
    expect(diagnostics.filter((d) => d.code === "hook-island")).toEqual([]);
    expect(report[0].mode).toBe("native");
    const view = mount(exports.App);
    await tick();
    expect(view.text).toBe("6");
    view.click("button");
    await tick();
    expect(view.text).toBe("8");
    view.dispose();
  });

  it("only imports the compatibility entry when an island is actually needed", () => {
    const { code } = build(`
      function App() {
        const [n, setN] = useState(0);
        return <button onClick={() => setN(n + 1)}>{n}</button>;
      }
    `);
    expect(code).not.toContain("useReactHook");
  });
});

describe("manifests", () => {
  it("compiles a manifest-declared hook natively", () => {
    const { code, report, diagnostics } = build(
      `
        import { useCounter } from "counter-lib";
        function App() {
          const { count, increment } = useCounter(1);
          return <button onClick={increment}>{count}</button>;
        }
      `,
      {
        manifests: {
          "counter-lib": {
            hooks: { useCounter: { shape: "object", fields: { count: "accessor", increment: "value" } } },
          },
        },
      },
    );
    expect(report[0].mode).toBe("native");
    expect(diagnostics.filter((d) => d.severity !== "info")).toEqual([]);
    expect(code).not.toContain("useReactHook");
    // The call site passes accessors, exactly like an in-module custom hook.
    expect(code).toContain("useCounter(() => 1)");
  });

  it("wires a manifest hook's accessor fields into the graph", () => {
    // Simulate a compiled-convention library hook: takes accessors, returns accessors.
    (globalThis as any).useCounter = (start: () => number) => {
      const count = signal(start());
      return { count, increment: () => count.set((c: number) => c + 1) };
    };
    const { exports } = build(
      `
        import { useCounter } from "counter-lib";
        function App() {
          const { count, increment } = useCounter(10);
          const doubled = count * 2;
          return <button onClick={increment}>{count}/{doubled}</button>;
        }
      `,
      { manifests: { "counter-lib": { hooks: { useCounter: { shape: "object", fields: { count: "accessor", increment: "value" } } } } } },
    );
    const view = mount(exports.App);
    expect(view.text).toBe("10/20");
    view.click("button");
    expect(view.text).toBe("11/22");
    view.dispose();
  });

  it("user manifests take priority over the built-in table", () => {
    const { diagnostics } = build(
      `
        import { useStore } from "zustand";
        function App() {
          const value = useStore(s);
          return <p>{value}</p>;
        }
      `,
      { manifests: { zustand: { hooks: { useStore: { shape: "value", fields: { value: "accessor" } } } } } },
    );
    expect(diagnostics.filter((d) => d.code === "hook-adapter")).toEqual([]);
  });
});

describe("built-in adapter table", () => {
  it("islands well-known React hooks with per-field reactivity from their known shape", () => {
    const { report, diagnostics, code } = build(`
      import { useQuery } from "@tanstack/react-query";
      function App() {
        const { data, isPending, refetch } = useQuery({ queryKey: ["x"] });
        return <p onClick={() => refetch()}>{isPending ? "..." : data}</p>;
      }
    `);
    // A genuine React hook must run inside React (it uses the dispatcher); the
    // adapter's value is knowing which result fields are reactive.
    expect(report[0].mode).toBe("native");
    expect(diagnostics.map((d) => d.code)).toContain("hook-adapter");
    expect(diagnostics.map((d) => d.code)).not.toContain("hook-island");
    expect(code).toContain("useReactHook(useQuery");
    // data/isPending are live reads; refetch is a stable-identity forwarder.
    expect(code).toContain("_$hook0()?.data");
    expect(code).toContain("const refetch = stableField(() => _$hook0()?.refetch)");
  });

  it("marks stable function fields as values, not accessors", () => {
    const { code } = build(`
      import { useForm } from "react-hook-form";
      function App() {
        const { register, formState } = useForm();
        const field = register("name");
        return <form><input name={field.name} /><p>{formState.isDirty ? "dirty" : "clean"}</p></form>;
      }
    `);
    // formState is reactive (read as accessor); register is a plain value.
    expect(code).toContain("formState()");
    expect(code).not.toContain("register()");
  });
});

describe("resolution edges", () => {
  it("still refuses a hook that is neither declared nor imported", () => {
    const { diagnostics, report } = build(`
      function App() {
        const value = useNowhere();
        return <p>{value}</p>;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.map((d) => d.code)).toContain("unknown-hook");
  });

  it("names the escape hatch for cross-module application hooks", () => {
    const { diagnostics } = build(`
      import { useThing } from "./hooks";
      function App() {
        const value = useThing();
        return <p>{value}</p>;
      }
    `);
    const d = diagnostics.find((x) => x.code === "cross-module-hook");
    expect(d).toBeDefined();
    expect(d!.message).toContain("useReactHook");
  });
});

describe("manifest generation", () => {
  it("emits the shape of every natively-compiled hook in a module", () => {
    const { manifest } = build(`
      function useCounter(start) {
        const [count, setCount] = useState(start);
        const increment = () => setCount(count + 1);
        return { count, increment };
      }
      function useToggle(initial) {
        const [on, setOn] = useState(initial);
        return [on, () => setOn(!on)];
      }
      function useTotal(items) {
        return items.reduce((sum, n) => sum + n, 0);
      }
    `);
    expect(manifest).toEqual({
      useCounter: { shape: "object", fields: { count: "accessor", increment: "value" } },
      useToggle: { shape: "array", fields: { "0": "accessor", "1": "value" } },
      useTotal: { shape: "value", fields: { value: "accessor" } },
    });
  });

  it("round-trips: a generated manifest lets a consumer compile the hook natively", () => {
    const producer = build(`
      function useCounter(start) {
        const [count, setCount] = useState(start);
        const increment = () => setCount(count + 1);
        return { count, increment };
      }
    `);
    (globalThis as any).useCounter = producer.exports.useCounter;

    const consumer = build(
      `
        import { useCounter } from "counter-lib";
        function App() {
          const { count, increment } = useCounter(5);
          const doubled = count * 2;
          return <button onClick={increment}>{count}/{doubled}</button>;
        }
      `,
      { manifests: { "counter-lib": { hooks: producer.manifest } } },
    );
    expect(consumer.report[0].mode).toBe("native");
    expect(consumer.code).not.toContain("useReactHook");

    const view = mount(consumer.exports.App);
    expect(view.text).toBe("5/10");
    view.click("button");
    expect(view.text).toBe("6/12");
    view.dispose();
  });

  it("resolves relative imports through the local resolver", async () => {
    const { compile } = await import("../src/compiler/index.js");
    const hooks = compile(`
      export function useCounter(start) {
        const [count, setCount] = useState(start);
        return { count, increment: () => setCount(count + 1) };
      }
    `);
    const app = compile(
      `
        import { useCounter } from "./hooks";
        function App() {
          const { count, increment } = useCounter(1);
          return <button onClick={increment}>{count}</button>;
        }
      `,
      {
        resolveLocalHook: (name, specifier) => {
          if (specifier !== "./hooks") return null;
          const entry = hooks.manifest[name];
          return entry ? { name, shape: entry.shape, fields: entry.fields, setterOf: entry.setterOf ?? {} } : null;
        },
      },
    );
    expect(app.report[0].mode).toBe("native");
    expect(app.diagnostics.filter((d) => d.severity !== "info")).toEqual([]);
    expect(app.code).toContain("useCounter(() => 1)");
  });

  it("names the escape hatches when a relative import cannot be resolved", async () => {
    const { compile } = await import("../src/compiler/index.js");
    const app = compile(`
      import { useThing } from "./hooks";
      function App() {
        const value = useThing();
        return <p>{value}</p>;
      }
    `);
    const d = app.diagnostics.find((x) => x.code === "cross-module-hook")!;
    expect(d.message).toContain("--emit-manifest");
    expect(d.message).toContain("useReactHook");
  });

  /**
   * The message used to say the sibling "has not been compiled yet", which
   * reads as a compile-order race and sent readers looking for one. There is
   * none: `manifestFor` analyzes a relative sibling on demand. The gate is the
   * include predicate, and the message has to say so — agents follow this text
   * literally, and "not compiled yet" invites waiting instead of including.
   */
  it("blames the include predicate, never compile order", async () => {
    const { compile } = await import("../src/compiler/index.js");
    const app = compile(`
      import { useThing } from "./hooks";
      function App() {
        const value = useThing();
        return <p>{value}</p>;
      }
    `);
    const d = app.diagnostics.find((x) => x.code === "cross-module-hook")!;
    expect(d.message).toContain("include predicate");
    expect(d.message).toContain("analyzed on demand");
    expect(d.message).not.toContain("has not been compiled yet");
  });

  /**
   * The third cause the message names. `createSiblingResolver` registers a
   * module empty before analyzing it, so a cycle terminates instead of
   * recursing — and the innermost repeat reads that empty manifest. Whether
   * the outer hook survives depends on its return shape: a cycle over scalar
   * returns still recovers (they need nothing from the empty manifest), while
   * a hook whose object shape is built from the other's fields cannot, and
   * bails. The object shape is the one that fails, so it is the one pinned.
   */
  it("reports a hook reached through an import cycle as cross-module-hook", async () => {
    const { compile, createSiblingResolver, parseModule, analyzeModule, moduleManifestOf } = await import(
      "../src/compiler/index.js"
    );
    const { dirname, resolve: resolvePath } = await import("node:path");
    const files: Record<string, string> = {
      "/app/a.ts": `
        import { useState } from "react";
        import { useB } from "./b";
        export function useA() {
          const [n, setN] = useState(0);
          const b = useB();
          return { n, m: b.m, inc: () => setN(n + 1) };
        }
      `,
      "/app/b.ts": `
        import { useState } from "react";
        import { useA } from "./a";
        export function useB() {
          const [m, setM] = useState(0);
          const a = useA();
          return { m, n: a.n, bump: () => setM(m + 1) };
        }
      `,
    };
    const siblings = createSiblingResolver({
      readFile: (path) => files[path] ?? null,
      resolvePath: (importer, specifier) => resolvePath(dirname(importer), specifier),
      analyze: (source, path, resolvers) => {
        const program = parseModule(source, path).program;
        return moduleManifestOf(
          program,
          analyzeModule(program, {
            resolveLocalHook: resolvers.hooks,
            resolveLocalComponent: resolvers.components,
            resolveLocalBoundary: resolvers.boundary,
          }),
          false,
        );
      },
    });
    const app = compile(files["/app/a.ts"], {
      filename: "/app/a.ts",
      resolveLocalHook: siblings.forImporter("/app/a.ts"),
    });
    expect(app.diagnostics.map((d) => d.code)).toContain("cross-module-hook");
  });
});

describe("inline reactive hook returns", () => {
  it("a hook returning a reactive expression directly yields a live accessor", () => {
    const { exports, manifest } = build(`
      function useTotal(items) {
        return items.reduce((sum, n) => sum + n, 0);
      }
      function App() {
        const [items, setItems] = useState([1, 2, 3]);
        const total = useTotal(items);
        return <button onClick={() => setItems([...items, 10])}>{total}</button>;
      }
    `);
    expect(manifest.useTotal).toEqual({ shape: "value", fields: { value: "accessor" } });
    const view = mount(exports.App);
    expect(view.text).toBe("6");
    view.click("button");
    // The consumer's text updates: the return was a thunk, not an eager value.
    expect(view.text).toBe("16");
    view.dispose();
  });

  it("mixed object returns: reactive fields live, function and literal fields plain", () => {
    const { exports, manifest } = build(`
      function useStats(items) {
        return {
          total: items.reduce((s, n) => s + n, 0),
          count: items.length,
          label: "stats",
          double: (n) => n * 2,
        };
      }
      function App() {
        const [items, setItems] = useState([1, 2]);
        const { total, count, label, double } = useStats(items);
        return <button onClick={() => setItems([...items, 3])}>{label}:{count}:{total}:{double(count)}</button>;
      }
    `);
    expect(manifest.useStats).toEqual({
      shape: "object",
      fields: { total: "accessor", count: "accessor", label: "value", double: "value" },
    });
    const view = mount(exports.App);
    expect(view.text).toBe("stats:2:3:4");
    view.click("button");
    expect(view.text).toBe("stats:3:6:6");
    view.dispose();
  });

  it("does not wrap a non-reactive inline return in a thunk", () => {
    const { code, manifest } = build(`
      function useConfig() {
        return { retries: 3, name: "api".toUpperCase() };
      }
    `);
    expect(manifest.useConfig).toEqual({ shape: "object", fields: { retries: "value", name: "value" } });
    // A one-time computation is emitted eagerly: no closure allocated per read.
    expect(code).toContain('name: "api".toUpperCase()');
  });
});
