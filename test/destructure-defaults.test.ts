import { describe, expect, it } from "vitest";
import { build, mount } from "./harness.js";

/**
 * Two shapes that were the last of `destructure-shape` and `state-pattern`
 * between `usehooks-ts` and a build with no React in it.
 *
 * A default in a destructuring of a reactive value is re-checked on every read,
 * because the source can change without the declaration running again — the
 * same reason a hook parameter's default is an accessor. And `useState` may
 * destructure its value: the state is still one signal, and each field is a
 * derived read off it.
 */

describe("a default in a destructuring of a reactive value", () => {
  it("re-checks the default when the source changes after setup", () => {
    const { exports, report } = build(`
      function useBox(options) {
        const { size = "medium", tone } = options;
        return { size, tone };
      }
      function App() {
        const [size, setSize] = useState(undefined);
        const { size: out, tone } = useBox({ size, tone: "warm" });
        return <button onClick={() => setSize("large")}>{out}/{tone}</button>;
      }
    `);
    expect(report.every((unit) => unit.mode === "native")).toBe(true);

    const view = mount(exports.App);
    expect(view.text).toBe("medium/warm");
    view.click("button");
    // Not a value captured at setup: the default gave way to the argument.
    expect(view.text).toBe("large/warm");
    view.dispose();
  });

  it("applies the default to undefined and not to null", () => {
    const { exports } = build(`
      function useBox(options) {
        const { size = "medium" } = options;
        return { size };
      }
      function App({ from }) {
        const { size } = useBox({ size: from });
        return <p>{String(size)}</p>;
      }
    `);
    const nulled = mount(exports.App, { from: null });
    expect(nulled.text).toBe("null");
    nulled.dispose();
    const missing = mount(exports.App, { from: undefined });
    expect(missing.text).toBe("medium");
    missing.dispose();
  });

  it("takes a default in an array destructuring too", () => {
    const { exports } = build(`
      function usePair(options) {
        const [first = "a", second = "b"] = options;
        return { first, second };
      }
      function App({ from }) {
        const { first, second } = usePair(from);
        return <p>{first}{second}</p>;
      }
    `);
    const view = mount(exports.App, { from: [undefined, "z"] });
    expect(view.text).toBe("az");
    view.dispose();
  });
});

describe("useState destructuring its value", () => {
  it("keeps one signal and derives each field, so a write moves both", () => {
    const { exports, report } = build(`
      function Size() {
        const [{ width, height }, setSize] = useState({ width: 1, height: 2 });
        return <button onClick={() => setSize({ width: 10, height: 20 })}>{width}x{height}</button>;
      }
    `);
    expect(report.every((unit) => unit.mode === "native")).toBe(true);

    const view = mount(exports.Size);
    expect(view.text).toBe("1x2");
    view.click("button");
    expect(view.text).toBe("10x20");
    view.dispose();
  });

  it("still refuses a shape it cannot name a field of", () => {
    const { report, diagnostics } = build(`
      function Size() {
        const [{ ...rest }, setSize] = useState({ width: 1 });
        return <p>{rest.width}</p>;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.map((d) => d.code)).toContain("state-pattern");
  });
});
