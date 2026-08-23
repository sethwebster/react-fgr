import { describe, expect, it } from "vitest";
import { build, mount } from "./harness.js";

/**
 * `useEffect(handler, DEPS)` where DEPS is an identifier (#46). A `const`
 * declared with an array literal — in the unit body or at module level —
 * resolves by inlining its elements, so extracting deps for reuse or lint
 * appeasement costs nothing. Anything reassignable, imported, or opaque
 * refuses by name.
 */

const codes = (result: { diagnostics: Array<{ code: string }> }) => result.diagnostics.map((d) => d.code);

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
    expect(codes(result)).not.toContain("effect-deps");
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
    expect(codes(result)).not.toContain("effect-deps");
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
    expect(codes(result)).not.toContain("effect-deps");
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
    expect(codes(result)).not.toContain("effect-deps");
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
    const refusal = result.diagnostics.find((d) => d.code === "effect-deps");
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
    const refusal = result.diagnostics.find((d) => d.code === "effect-deps");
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
    const refusal = result.diagnostics.find((d) => d.code === "effect-deps");
    expect(refusal?.message).toContain("does not resolve");
  });

  it("keeps the refusal for an opaque dependency expression", () => {
    const result = build(`
      function App(props) {
        useEffect(() => {}, props.deps);
        return <p>x</p>;
      }
    `);
    const refusal = result.diagnostics.find((d) => d.code === "effect-deps");
    expect(refusal?.message).toContain("array literal or a `const` identifier");
  });
});
