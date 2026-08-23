import { describe, expect, it } from "vitest";
import * as React from "react";
import { build, mount, tick } from "./harness.js";

/**
 * Rest patterns and default values when destructuring a hook island's result
 * (#46). A rest materializes as a remainder record over the island's declared
 * fields — a derived read off the island's one published signal, so it stays
 * as live as the explicit per-field reads beside it. A default lowers to the
 * same fallback-read wrapper a destructured reactive value uses. A rest over
 * an undeclared shape stays a refusal, since the remainder cannot be
 * enumerated.
 */

// A genuine React hook, opaque to the compiler.
function useForeignCounter(step: number) {
  const [count, setCount] = React.useState(0);
  const increment = React.useCallback(() => setCount((c) => c + step), [step]);
  return { count, increment, step };
}

const declaredIsland = {
  "counter-lib": {
    hooks: {
      useCounter: {
        shape: "object" as const,
        fields: { count: "accessor" as const, step: "accessor" as const, increment: "value" as const },
        runtime: "react" as const,
      },
    },
  },
};

describe("rest patterns on a declared island result", () => {
  it("claims and materializes the remainder over the declared fields", () => {
    const { report, diagnostics, code } = build(
      `
        import { useCounter } from "counter-lib";
        function App() {
          const { count, ...rest } = useCounter(5);
          return <button onClick={() => rest.increment()}>{count}:{rest.step}</button>;
        }
      `,
      { manifests: declaredIsland },
    );
    expect(report[0].mode).toBe("native");
    expect(diagnostics.filter((d) => d.code === "hook-pattern")).toEqual([]);
    // The remainder excludes the explicitly bound field.
    expect(code).toContain("step:");
    expect(code).toContain("increment:");
    expect(code).not.toMatch(/rest = .*count:/);
  });

  it("keeps the remainder's fields live and its functions callable", async () => {
    (globalThis as any).useCounter = useForeignCounter;
    const { exports } = build(
      `
        import { useCounter } from "counter-lib";
        function App() {
          const { count, ...rest } = useCounter(5);
          return <button onClick={() => rest.increment()}>{count}:{rest.step}</button>;
        }
      `,
      { manifests: declaredIsland },
    );
    const view = mount(exports.App);
    await tick();
    expect(view.text).toBe("0:5");
    view.click("button");
    await tick();
    expect(view.text).toBe("5:5");
    view.dispose();
    delete (globalThis as any).useCounter;
  });

  it("refuses a rest over an undeclared shape, naming the fix", () => {
    const { diagnostics, report } = build(`
      import { useForeign } from "some-pkg";
      function useMine() {
        const { a, ...rest } = useForeign();
        return { a, rest };
      }
    `);
    expect(report[0].mode).toBe("bailout");
    const refusal = diagnostics.find((d) => d.code === "hook-pattern");
    expect(refusal?.message).toContain("Ship a manifest declaring its fields");
  });

  it("refuses a nested rest, where no field list exists", () => {
    const { diagnostics } = build(
      `
        import { useCounter } from "counter-lib";
        function App() {
          const { count: { ...inner } } = useCounter(1);
          return <p>{String(inner)}</p>;
        }
      `,
      { manifests: declaredIsland },
    );
    const refusal = diagnostics.find((d) => d.code === "hook-pattern");
    expect(refusal?.message).toContain("cannot be enumerated");
  });
});

describe("default values in an island destructuring", () => {
  it("claims a defaulted field on an unknown-shape island", async () => {
    (globalThis as any).useForeignCounter = useForeignCounter;
    const { exports, report, diagnostics } = build(`
      import { useForeignCounter } from "some-hooks-lib";
      function App() {
        const { count = 42, missing = "fallback" } = useForeignCounter(2);
        return <button onClick={() => {}}>{count}/{missing}</button>;
      }
    `);
    expect(diagnostics.filter((d) => d.code === "hook-pattern")).toEqual([]);
    expect(report[0].mode).toBe("compat");
    const view = mount(exports.App);
    await tick();
    // A present field reads its value; an absent one reads its default — the
    // same undefined-only rule React's destructuring applies.
    expect(view.text).toBe("0/fallback");
    view.dispose();
    delete (globalThis as any).useForeignCounter;
  });

  it("re-checks the default against the live island result", async () => {
    function useMaybe(on: boolean) {
      return { value: on ? "picked" : undefined };
    }
    (globalThis as any).useMaybe = useMaybe;
    const { exports } = build(`
      import { useMaybe } from "some-hooks-lib";
      function App() {
        const [on, setOn] = useState(false);
        const { value = "default" } = useMaybe(on);
        return <button onClick={() => setOn(true)}>{value}</button>;
      }
    `);
    const view = mount(exports.App);
    await tick();
    expect(view.text).toBe("default");
    view.click("button");
    await tick();
    expect(view.text).toBe("picked");
    view.dispose();
    delete (globalThis as any).useMaybe;
  });

  it("applies a default to a declared island field too", async () => {
    (globalThis as any).useCounter = (step: number) => ({ count: undefined, step, increment: () => {} });
    const { exports, diagnostics } = build(
      `
        import { useCounter } from "counter-lib";
        function App() {
          const { count = 9, step } = useCounter(3);
          return <p>{count}:{step}</p>;
        }
      `,
      { manifests: declaredIsland },
    );
    expect(diagnostics.filter((d) => d.code === "hook-pattern")).toEqual([]);
    const view = mount(exports.App);
    await tick();
    expect(view.text).toBe("9:3");
    view.dispose();
    delete (globalThis as any).useCounter;
  });
});
