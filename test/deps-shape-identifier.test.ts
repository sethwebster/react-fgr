import { describe, expect, it } from "vitest";
import { build, mount } from "./harness.js";

/**
 * A hook dependency array referenced by identifier (#46). A `const`
 * declared with an array literal — in the unit body or at module level —
 * resolves by inlining its elements, so extracting deps for reuse or lint
 * appeasement costs nothing. Anything reassignable, imported, or opaque
 * refuses by name.
 */

const codes = (result: { diagnostics: Array<{ code: string }> }) => result.diagnostics.map((d) => d.code);
type ValueHook = "useMemo" | "useCallback";
const valueHook = (hook: ValueHook, body: string, deps: string) =>
  `const result = ${hook}(() => ${body}, ${deps});`;

describe("dependency arrays referenced by identifier", () => {
  it("resolves a unit-local const array and stays tracked", () => {
    const runs: number[] = [];
    (globalThis as any).__logRun = (n: number) => runs.push(n);
    const result = build(`
      function App() {
        const [n, setN] = useState(0);
        const deps = [n];
        useEffect(() => { __logRun(n); }, deps);
        return <button onClick={() => setN(n + 1)}>{n}</button>;
      }
    `);
    expect(codes(result)).not.toContain("deps-shape");
    expect(result.report[0].mode).toBe("native");
    const view = mount(result.exports.App);
    expect(runs).toEqual([0]);
    view.click("button");
    expect(runs).toEqual([0, 1]);
    view.dispose();
    delete (globalThis as any).__logRun;
  });

  it("treats a named empty array exactly like an inline []", () => {
    const runs: number[] = [];
    (globalThis as any).__logMount = (n: number) => runs.push(n);
    const result = build(`
      const NO_DEPS = [];
      function App() {
        const [n, setN] = useState(0);
        useEffect(() => { __logMount(n); }, NO_DEPS);
        return <button onClick={() => setN(n + 1)}>{n}</button>;
      }
    `);
    expect(codes(result)).not.toContain("deps-shape");
    // The same mount-snapshot note an inline [] earns.
    expect(codes(result)).toContain("mount-snapshot");
    const view = mount(result.exports.App);
    view.click("button");
    view.click("button");
    expect(runs).toEqual([0]);
    view.dispose();
    delete (globalThis as any).__logMount;
  });

  it("resolves a module-level const array shared between effects", () => {
    const result = build(`
      const SHARED = [];
      function App() {
        const [n, setN] = useState(0);
        useEffect(() => {}, SHARED);
        useLayoutEffect(() => {}, SHARED);
        return <button onClick={() => setN(n + 1)}>{n}</button>;
      }
    `);
    expect(codes(result)).not.toContain("deps-shape");
    expect(result.report[0].mode).toBe("native");
  });

  it("still reports an omitted read against the named array", () => {
    const result = build(`
      function App() {
        const [a, setA] = useState(0);
        const [b, setB] = useState(0);
        const deps = [a];
        useEffect(() => { console.log(a, b); }, deps);
        return <button onClick={() => setA(a + 1)}>{a}{b}</button>;
      }
    `);
    const note = result.diagnostics.find((d) => d.code === "deps-inferred");
    expect(note?.message).toContain("b");
  });

  it("resolves an identifier deps array on useImperativeHandle too", () => {
    const result = build(`
      function Field(props) {
        const box = useRef(null);
        const deps = [];
        useImperativeHandle(props.handle, () => ({ focus: () => {} }), deps);
        return <input ref={box} />;
      }
    `);
    expect(codes(result)).not.toContain("deps-shape");
    expect(result.report[0].mode).toBe("native");
  });

  it("refuses a reassignable array by name", () => {
    const result = build(`
      function App() {
        const [n, setN] = useState(0);
        let deps = [];
        useEffect(() => {}, deps);
        return <button onClick={() => setN(n + 1)}>{n}</button>;
      }
    `);
    const refusal = result.diagnostics.find((d) => d.code === "deps-shape");
    expect(refusal?.message).toContain("`deps` is declared with `let`");
  });

  it("refuses an imported array by name", () => {
    const result = build(`
      import { DEPS } from "./constants";
      function App() {
        const [n, setN] = useState(0);
        useEffect(() => {}, DEPS);
        return <button onClick={() => setN(n + 1)}>{n}</button>;
      }
    `);
    const refusal = result.diagnostics.find((d) => d.code === "deps-shape");
    expect(refusal?.message).toContain("`DEPS` is imported");
  });

  it("does not resolve a module array through a shadowing local", () => {
    const result = build(`
      const DEPS = [];
      function App() {
        const [n, setN] = useState(0);
        const DEPS = makeDeps();
        useEffect(() => {}, DEPS);
        return <button onClick={() => setN(n + 1)}>{n}</button>;
      }
    `);
    const refusal = result.diagnostics.find((d) => d.code === "deps-shape");
    expect(refusal?.message).toContain("does not resolve");
  });

  it("keeps the refusal for an opaque dependency expression", () => {
    const result = build(`
      function App(props) {
        useEffect(() => {}, props.deps);
        return <p>x</p>;
      }
    `);
    const refusal = result.diagnostics.find((d) => d.code === "deps-shape");
    expect(refusal?.message).toContain("array literal or a `const` identifier");
  });
});

describe.each(["useMemo", "useCallback"] as const)("%s dependency-array resolution", (hook) => {
  it("resolves a unit-local const array", () => {
    const result = build(`
      function App() {
        const [n] = useState(0);
        const deps = [n];
        ${valueHook(hook, "n", "deps")}
        return <p>x</p>;
      }
    `);
    expect(codes(result)).not.toContain("deps-shape");
    expect(result.report[0].mode).not.toBe("bailout");
  });

  it("resolves a module-level const array", () => {
    const result = build(`
      const DEPS = [];
      function App() {
        ${valueHook(hook, "1", "DEPS")}
        return <p>x</p>;
      }
    `);
    expect(codes(result)).not.toContain("deps-shape");
    expect(result.report[0].mode).not.toBe("bailout");
  });

  it("refuses a reassignable array by name", () => {
    const result = build(`
      function App() {
        let deps = [];
        ${valueHook(hook, "1", "deps")}
        return <p>x</p>;
      }
    `);
    expect(result.diagnostics.find((d) => d.code === "deps-shape")?.message).toContain("declared with `let`");
    expect(result.report[0].mode).toBe("bailout");
  });

  it("refuses an imported array by name", () => {
    const result = build(`
      import { DEPS } from "./constants";
      function App() {
        ${valueHook(hook, "1", "DEPS")}
        return <p>x</p>;
      }
    `);
    expect(result.diagnostics.find((d) => d.code === "deps-shape")?.message).toContain("is imported");
    expect(result.report[0].mode).toBe("bailout");
  });

  it("refuses an unresolvable local array by name", () => {
    const result = build(`
      function App() {
        const deps = makeDeps();
        ${valueHook(hook, "1", "deps")}
        return <p>x</p>;
      }
    `);
    expect(result.diagnostics.find((d) => d.code === "deps-shape")?.message).toContain("does not resolve");
    expect(result.report[0].mode).toBe("bailout");
  });

  it("refuses a non-array dependency argument", () => {
    const result = build(`
      function App(props) {
        ${valueHook(hook, "1", "props.deps")}
        return <p>x</p>;
      }
    `);
    expect(result.diagnostics.find((d) => d.code === "deps-shape")?.message).toContain("array literal or a `const` identifier");
    expect(result.report[0].mode).toBe("bailout");
  });
});
