import { describe, expect, it } from "vitest";
import * as React from "react";
import { build, mount, tick } from "./harness.js";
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
