import { describe, expect, it, vi } from "vitest";
import { build, mount } from "./harness.js";

/**
 * `if (typeof x !== "boolean") throw new Error(...)` — an argument guard.
 *
 * `useBoolean` and `useCounter` open with one and refused as `control-flow`,
 * because `earlyReturn` accepts only an `if` that returns markup. React runs a
 * guard on every render; a compiled body runs once, so a guard whose test reads
 * a reactive value becomes a render effect and re-checks on change.
 *
 * The divergence this leaves is measured in
 * `test/differential/compiler-coverage.test.ts`, against React 19, and it is
 * not the one first recorded here. The guard's error wins the race, as React's
 * does. What differs is that the bindings below the guard still evaluate
 * against the invalid argument, so one bad update can report to the boundary
 * more than once. Same fallback, same teardown.
 */

const SOURCE = `
  function useChecked(value) {
    if (typeof value !== "number") {
      throw new Error("value must be a number");
    }
    return { doubled: value * 2 };
  }
  function Panel({ value }) {
    const { doubled } = useChecked(value);
    return <p id="out">{doubled}</p>;
  }
  function App({ value, onError }) {
    return (
      <ErrorBoundary fallback={<p id="fb">refused</p>} onError={onError}>
        <Panel value={value} />
      </ErrorBoundary>
    );
  }
`;

describe("an argument guard that throws", () => {
  it("compiles the hook and passes a valid argument through", () => {
    const { exports, report } = build(SOURCE);
    expect(report.every((unit) => unit.mode === "native")).toBe(true);
    const view = mount(exports.App, { value: 21, onError: () => {} });
    expect(view.find("#out").textContent).toBe("42");
    view.dispose();
  });

  it("reaches the error boundary when the argument is invalid at mount", () => {
    const onError = vi.fn();
    const { exports } = build(SOURCE);
    const view = mount(exports.App, { value: "no", onError });
    expect(view.find("#fb").textContent).toBe("refused");
    expect(onError).toHaveBeenCalledOnce();
    view.dispose();
  });

  it("re-checks when the argument goes bad after setup, which React does by re-rendering", () => {
    const onError = vi.fn();
    const { exports } = build(`
      function useChecked(value) {
        if (typeof value !== "number") {
          throw new Error("value must be a number");
        }
        return { doubled: value * 2 };
      }
      function Panel() {
        const [value, setValue] = useState(21);
        const { doubled } = useChecked(value);
        return <button onClick={() => setValue("no")}>{doubled}</button>;
      }
      function App({ onError }) {
        return (
          <ErrorBoundary fallback={<p id="fb">refused</p>} onError={onError}>
            <Panel />
          </ErrorBoundary>
        );
      }
    `);
    const view = mount(exports.App, { onError });
    expect(view.text).toBe("42");
    view.click("button");
    expect(view.find("#fb").textContent).toBe("refused");
    expect(onError).toHaveBeenCalled();
    view.dispose();
  });

  it("keeps a guard on a non-reactive test as an ordinary setup statement", () => {
    (globalThis as any).SUPPORTED = false;
    const onError = vi.fn();
    const { exports, report } = build(`
      function useFeature(value) {
        if (!SUPPORTED) {
          throw new Error("unsupported");
        }
        return { value };
      }
      function Panel({ value }) {
        const { value: out } = useFeature(value);
        return <p>{out}</p>;
      }
      function App({ onError }) {
        return (
          <ErrorBoundary fallback={<p id="fb">refused</p>} onError={onError}>
            <Panel value={1} />
          </ErrorBoundary>
        );
      }
    `);
    expect(report.every((unit) => unit.mode === "native")).toBe(true);
    const view = mount(exports.App, { onError });
    expect(view.find("#fb").textContent).toBe("refused");
    view.dispose();
  });

  it("still refuses conditional logic that is not a guard", () => {
    const { report, diagnostics } = build(`
      function useThing(value) {
        if (value > 1) {
          log(value);
        }
        return { value };
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.map((d) => d.code)).toContain("control-flow");
  });
});

/**
 * `control-flow` covers shapes with nothing in common but an `if`, and one of
 * them will never be supported. Adjusting state during render needs the
 * in-flight render discarded and restarted; a compiled body runs once. The code
 * stays, so a consumer learns one name, and the message says which it hit.
 */
describe("what control-flow says", () => {
  const messageFor = (source: string) => {
    const { diagnostics } = build(source);
    return diagnostics.find((d) => d.code === "control-flow")?.message ?? "";
  };

  it("names the adjust-state-during-render idiom when the branch writes state", () => {
    const message = messageFor(`
      function usePrevious(value) {
        const [current, setCurrent] = useState(value);
        const [previous, setPrevious] = useState(null);
        if (value !== current) {
          setPrevious(current);
          setCurrent(value);
        }
        return { previous };
      }
    `);
    expect(message).toContain("adjust-state-during-render");
    expect(message).toContain("runs once");
  });

  it("names it for a ref written in the branch, which is the same idiom", () => {
    const message = messageFor(`
      function useIsFirstRender() {
        const renderRef = useRef(true);
        if (renderRef.current === true) {
          renderRef.current = false;
          return { first: true };
        }
        return { first: renderRef.current };
      }
    `);
    expect(message).toContain("adjust-state-during-render");
  });

  it("names the side-effecting statement when the branch does more than derive and return", () => {
    const message = messageFor(`
      function useInfo(name) {
        if (name) {
          const info = { name };
          log(info);
          return { info };
        }
        return { info: null };
      }
    `);
    expect(message).toContain("side-effecting statement");
    expect(message).not.toContain("adjust-state-during-render");
  });
});
