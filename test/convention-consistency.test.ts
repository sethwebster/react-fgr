import { describe, expect, it } from "vitest";
import { compileLean } from "../src/compiler/index.js";

/**
 * One calling convention per module edge. Found in the wild: a React-mode
 * component — while the sibling hook it calls compiled to the accessor
 * convention, and the emitted module handed React code an accessor where the
 * source had a string (`slug is not a function`, after two silently wrong
 * reads). The original trigger was a no-JSX `return children` gate emitted
 * verbatim; #39 claimed that shape and #41 compiled the spread/rest fixtures
 * that replaced it, so these fixtures now bail their caller the remaining
 * honest way — an `if` whose branch does more than return (control-flow) —
 * which keeps it on React and keeps the demotion rule under test.
 */
describe("convention consistency across a module", () => {
  it("demotes a hook called by a component that stays on React", () => {
    const result = compileLean(
      `
      function useHasReported(slug) {
        const [value, setValue] = useState(false);
        useEffect(() => {
          setValue(window.localStorage.getItem("reported-" + slug) === "true");
        }, [slug]);
        return value;
      }
      export default function CanReport(props) {
        const hasReported = useHasReported(props.slug);
        if (props.legacy) { void 0; }
        return <p data-on={hasReported} />;
      }
      `,
      { inject: true, clientBoundary: true, hydratable: true },
    );
    const hook = result.report.find((unit) => unit.name === "useHasReported");
    expect(hook?.mode).toBe("bailout");
    // The emitted module never calls the parameter as an accessor.
    expect(result.code).not.toMatch(/slug\(\)/);
    expect(result.diagnostics.some((d) => d.code === "convention-follows-caller")).toBe(true);
  });

  it("cascades: a native unit calling a demoted hook goes React-mode too", () => {
    const result = compileLean(
      `
      function useShared(key) {
        const [v] = useState(key);
        return v;
      }
      function usePanel(key) {
        return useShared(key) + "!";
      }
      export function Panel({ k }) {
        const label = usePanel(k);
        return <p>{label}</p>;
      }
      export function Verbatim({ k }) {
        useShared(k);
        if (k) { void 0; }
        return <div />;
      }
      `,
      { inject: true, clientBoundary: true, hydratable: true },
    );
    const modes = Object.fromEntries(result.report.map((unit) => [unit.name, unit.mode]));
    // Verbatim bails (control-flow) and stays React-mode; useShared
    // must bail for it; usePanel and Panel call into the demoted chain and
    // follow it.
    expect(modes.useShared).toBe("bailout");
    expect(modes.usePanel).toBe("bailout");
    expect(modes.Panel).toBe("bailout");
  });

  it("leaves unrelated hooks native", () => {
    const result = compileLean(
      `
      function useCount() {
        const [n, setN] = useState(0);
        return [n, setN];
      }
      function useShared(key) {
        const [v] = useState(key);
        return v;
      }
      export function Counter() {
        const [n, setN] = useCount();
        return <button onClick={() => setN(n + 1)}>{n}</button>;
      }
      export function Verbatim({ k }) {
        useShared(k);
        if (k) { void 0; }
        return <div />;
      }
      `,
      { inject: true, clientBoundary: true, hydratable: true },
    );
    const modes = Object.fromEntries(result.report.map((unit) => [unit.name, unit.mode]));
    expect(modes.useShared).toBe("bailout");
    expect(modes.useCount).toBe("native");
    expect(modes.Counter).toBe("native");
  });
});
