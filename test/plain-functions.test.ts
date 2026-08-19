import { describe, expect, it } from "vitest";
import { build, mount } from "./harness.js";

/**
 * A `use*` function that is not a hook.
 *
 * The name convention is the only thing that made these units, and two hook
 * libraries are full of them: the subscribe function `useSyncExternalStore`
 * takes, the reducer `useReducer` takes. Reporting them as exports that stayed
 * on React measures coverage against names rather than against hooks.
 *
 * The rule reads the module, not the function, so the tests that matter are the
 * ones on either side of it: a function only ever handed to a call is left
 * alone, and a function that is called is still compiled even when its own body
 * calls nothing.
 */

const store = {
  value: 0,
  listeners: new Set<() => void>(),
  bump() {
    store.value += 1;
    for (const listener of store.listeners) listener();
  },
};

describe("a use* function that is passed to a hook rather than called", () => {
  it("stays an ordinary function, and the hook it is handed to still drives the DOM", () => {
    (globalThis as any).store = store;
    store.value = 0;
    store.listeners.clear();

    const { exports, report } = build(`
      const useStoreSubscribe = (onChange) => {
        store.listeners.add(onChange);
        return () => store.listeners.delete(onChange);
      };
      function Total() {
        const total = useSyncExternalStore(useStoreSubscribe, () => store.value);
        return <p>{total}</p>;
      }
    `);

    // Reported, so a misclassification is visible — and not counted against
    // coverage, which is the point of the outcome existing.
    expect(report).toContainEqual({ name: "useStoreSubscribe", kind: "hook", mode: "plain" });
    expect(report.filter((unit) => unit.mode === "bailout")).toEqual([]);

    const view = mount(exports.Total);
    expect(view.text).toBe("0");
    store.bump();
    expect(view.text).toBe("1");
    view.dispose();
    // Left untouched means its own cleanup still runs.
    expect(store.listeners.size).toBe(0);
  });

  it("compiles a called use* function that calls no hook, because its caller passes accessors", () => {
    const { exports, report } = build(`
      function useDoubled(value) {
        return { doubled: value * 2 };
      }
      function App() {
        const [n, setN] = useState(2);
        const { doubled } = useDoubled(n);
        return <button onClick={() => setN(n + 1)}>{doubled}</button>;
      }
    `);

    expect(report).toContainEqual({ name: "useDoubled", kind: "hook", mode: "native" });

    const view = mount(exports.App);
    expect(view.text).toBe("4");
    view.click("button");
    expect(view.text).toBe("6");
    view.dispose();
  });
});
