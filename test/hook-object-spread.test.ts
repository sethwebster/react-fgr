import { describe, expect, it } from "vitest";
import { build, buildWithModules, mount } from "./harness.js";

/**
 * The accessor-backed object-spread hook-return protocol, default since #46.
 * `return { ...base, extra }` claims when `base` is a reactive object binding:
 * the spread lowers to `spreadAccessors`, the signature carries the `rest`
 * role, and a consumer resolves spread-provided fields through it. The shape
 * refusals that keep the protocol sound (a non-reactive source, a spread after
 * explicit fields) stay.
 */

const positionModule = `
  export function usePosition() {
    const [x, setX] = useState(1);
    const [y, setY] = useState(10);
    const point = useMemo(() => ({ x, y }), [x, y]);
    return { ...point, bump: () => setX(x + 1), lift: () => setY(y + 1) };
  }
`;

describe("hook object spread is the default", () => {
  it("claims `return { ...base, extra }` without any flag", () => {
    const { report, diagnostics, manifest } = build(positionModule);
    expect(report[0].mode).toBe("native");
    expect(diagnostics.filter((d) => d.code === "hook-return")).toEqual([]);
    expect(manifest.usePosition).toMatchObject({
      shape: "object",
      rest: "accessor",
      fields: { bump: "value", lift: "value" },
    });
  });

  it("keeps the flag accepted as a no-op", async () => {
    const { compile } = await import("../src/compiler/index.js");
    const flagged = compile(positionModule, { allowHookObjectSpread: true });
    const plain = compile(positionModule);
    expect(flagged.diagnostics.map((d) => d.code)).toEqual(plain.diagnostics.map((d) => d.code));
    expect(flagged.manifest).toEqual(plain.manifest);
  });

  it("updates spread-provided fields live, per field", () => {
    const { exports, report } = build(`
      ${positionModule}
      export function App() {
        const { x, y, bump } = usePosition();
        return <button onClick={bump}>{x}/{y}</button>;
      }
    `);
    expect(report.every((unit) => unit.mode === "native")).toBe(true);
    const view = mount(exports.App);
    expect(view.text).toBe("1/10");
    view.click("button");
    expect(view.text).toBe("2/10");
    view.dispose();
  });

  it("does not wake consumers of a field whose value did not change", () => {
    const runs: number[] = [];
    (globalThis as any).__logY = (y: number) => runs.push(y);
    const { exports } = build(`
      ${positionModule}
      export function App() {
        const { x, y, bump } = usePosition();
        useEffect(() => { __logY(y); });
        return <button onClick={bump}>{x}</button>;
      }
    `);
    const view = mount(exports.App);
    expect(runs).toEqual([10]);
    view.click("button");
    view.click("button");
    // x changed twice; the spread's per-field cutoff kept y's consumers asleep.
    expect(runs).toEqual([10]);
    view.dispose();
    delete (globalThis as any).__logY;
  });

  it("reads a never-present rest-resolved field as undefined, like React", () => {
    const { exports, report } = build(`
      ${positionModule}
      export function App() {
        const { x, missing } = usePosition();
        return <p>{x}/{String(missing)}</p>;
      }
    `);
    expect(report.every((unit) => unit.mode === "native")).toBe(true);
    const view = mount(exports.App);
    expect(view.text).toBe("1/undefined");
    view.dispose();
  });

  it("still refuses a spread of a non-reactive binding", () => {
    const { diagnostics, report } = build(`
      const statics = { theme: "dark" };
      export function useTheme() {
        return { ...statics, on: true };
      }
    `);
    expect(report[0].mode).toBe("bailout");
    const refusal = diagnostics.find((d) => d.code === "hook-return");
    expect(refusal?.message).toContain("reactive object binding");
  });

  it("still refuses a spread after explicit fields", () => {
    const { diagnostics, report } = build(`
      export function usePoint() {
        const [x] = useState(0);
        const rest = useMemo(() => ({ y: 1 }), []);
        return { x, ...rest };
      }
    `);
    expect(report[0].mode).toBe("bailout");
    const refusal = diagnostics.find((d) => d.code === "hook-return");
    expect(refusal?.message).toContain("must precede explicit");
  });

  it("resolves a spread-composed hook natively across modules through its manifest", async () => {
    const library = build(positionModule);
    const consumer = await buildWithModules(
      `
        import { usePosition } from "pos-lib";
        export function App() {
          const { x, y, lift } = usePosition();
          return <button onClick={lift}>{x}:{y}</button>;
        }
      `,
      { "pos-lib": { usePosition: library.exports.usePosition } },
      { manifests: { "pos-lib": { hooks: library.manifest } } },
    );
    expect(consumer.report[0].mode).toBe("native");
    expect(consumer.code).not.toContain("useReactHook");
    const view = mount(consumer.exports.App);
    expect(view.text).toBe("1:10");
    view.click("button");
    expect(view.text).toBe("1:11");
    view.dispose();
  });

  it("pins the stated limit: spread keys are captured at hook setup", () => {
    // React would surface `z` once the memo starts returning it; the compiled
    // spread enumerates keys when the hook runs, so a late-added key stays
    // undefined. Documented divergence, not silent: typed hook results have a
    // static key set, and a conditional shape belongs behind explicit fields.
    const { exports } = build(`
      export function useGrows() {
        const [wide, setWide] = useState(false);
        const point = useMemo(() => (wide ? { x: 1, z: 2 } : { x: 1 }), [wide]);
        return { ...point, widen: () => setWide(true) };
      }
      export function App() {
        const { x, z, widen } = useGrows();
        return <button onClick={widen}>{x}/{String(z)}</button>;
      }
    `);
    const view = mount(exports.App);
    expect(view.text).toBe("1/undefined");
    view.click("button");
    expect(view.text).toBe("1/undefined");
    view.dispose();
  });
});
