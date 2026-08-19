import { describe, expect, it } from "vitest";
import { build, mount } from "./harness.js";

/**
 * `let { x = d } = options; if (SERVER) { x = false; }`
 *
 * Three `usehooks-ts` hooks narrow an option this way, and it refused twice:
 * the reassignable binding held a reactive value (`mutable-reactive`) and the
 * `if` returned no markup (`control-flow`). It is a conditional value written
 * imperatively, so it folds to `const x = SERVER ? false : (options.x ?? d)`.
 *
 * What the tests hold is that the fold is behavior-preserving, not that it
 * happens: both branches, the default's exact `undefined`-only rule, the value
 * staying live afterwards, and the shapes that must keep refusing.
 */

describe("a let narrowed by a guard", () => {
  it("takes the guard's value, the default, or the argument, and stays live", () => {
    (globalThis as any).capped = false;
    const { exports, report } = build(`
      function useLevel(options) {
        let { level = 10 } = options;
        if (capped) {
          level = 1;
        }
        return { level };
      }
      function App() {
        const [n, setN] = useState(undefined);
        const { level } = useLevel({ level: n });
        return <button onClick={() => setN(5)}>{level}</button>;
      }
    `);

    expect(report).toContainEqual({ name: "useLevel", kind: "hook", mode: "native" });

    const view = mount(exports.App);
    // The argument is undefined, so the destructuring default applies.
    expect(view.text).toBe("10");
    view.click("button");
    // Folded to a derived value, so a later argument reaches it.
    expect(view.text).toBe("5");
    view.dispose();
  });

  it("applies the guard when its test holds", () => {
    (globalThis as any).capped = true;
    const { exports } = build(`
      function useLevel(options) {
        let { level = 10 } = options;
        if (capped) {
          level = 1;
        }
        return { level };
      }
      function App() {
        const { level } = useLevel({ level: 7 });
        return <p>{level}</p>;
      }
    `);
    const view = mount(exports.App);
    expect(view.text).toBe("1");
    view.dispose();
  });

  it("gives a default to undefined and not to null, as destructuring does", () => {
    (globalThis as any).capped = false;
    const { exports } = build(`
      function useLevel(options) {
        let { level = 10 } = options;
        if (capped) {
          level = 1;
        }
        return { level };
      }
      function App({ from }) {
        const { level } = useLevel({ level: from });
        return <p>{String(level)}</p>;
      }
    `);
    const nulled = mount(exports.App, { from: null });
    expect(nulled.text).toBe("null");
    nulled.dispose();
    const missing = mount(exports.App, { from: undefined });
    expect(missing.text).toBe("10");
    missing.dispose();
  });

  it("still refuses a let assigned outside a guard", () => {
    const { report, diagnostics } = build(`
      function useLevel(options) {
        let { level = 10 } = options;
        if (capped) {
          level = 1;
        }
        level = level + 1;
        return { level };
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.map((d) => d.code)).toContain("mutable-reactive");
  });

  it("still refuses a guard that does more than assign", () => {
    const { report, diagnostics } = build(`
      function useLevel(options) {
        let { level = 10 } = options;
        if (capped) {
          level = 1;
          report(level);
        }
        return { level };
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.map((d) => d.code)).toContain("mutable-reactive");
  });
});
