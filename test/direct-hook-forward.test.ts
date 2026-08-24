import { describe, expect, it } from "vitest";
import { compile } from "../src/compiler/index.js";
import { build, mount } from "./harness.js";

describe("a custom hook that directly forwards another hook result", () => {
  it("preserves useState's tuple roles and behavior", () => {
    const { exports, manifest } = build(`
      function useCount() {
        return useState(0);
      }
      function App() {
        const [count, setCount] = useCount();
        return <button onClick={() => setCount(count + 1)}>{count}</button>;
      }
    `);
    expect(manifest.useCount).toEqual({
      shape: "array",
      fields: { "0": "accessor", "1": "setter" },
    });
    const view = mount(exports.App);
    expect(view.text).toBe("0");
    view.click("button");
    expect(view.text).toBe("1");
    view.dispose();
  });

  it("preserves a value-shaped useMemo result and accessor arguments", () => {
    const { exports, manifest } = build(`
      function useDouble(value) {
        return useMemo(() => value * 2, [value]);
      }
      function App() {
        const [value, setValue] = useState(2);
        const doubled = useDouble(value);
        return <button onClick={() => setValue(value + 1)}>{doubled}</button>;
      }
    `);
    expect(manifest.useDouble).toEqual({ shape: "value", fields: { value: "accessor" } });
    const view = mount(exports.App);
    expect(view.text).toBe("4");
    view.click("button");
    expect(view.text).toBe("6");
    view.dispose();
  });

  it("forwards a compiled hook's object shape without flattening its fields", () => {
    const { exports, manifest } = build(`
      function useStats(value) {
        return { doubled: value * 2, label: "stats" };
      }
      function useForwardedStats(value) {
        return useStats(value);
      }
      function App() {
        const [value, setValue] = useState(2);
        const { doubled, label } = useForwardedStats(value);
        return <button onClick={() => setValue(value + 1)}>{label}:{doubled}</button>;
      }
    `);
    expect(manifest.useForwardedStats).toEqual({
      shape: "object",
      fields: { doubled: "accessor", label: "value" },
    });
    const view = mount(exports.App);
    expect(view.text).toBe("stats:4");
    view.click("button");
    expect(view.text).toBe("stats:6");
    view.dispose();
  });

  it("preserves useReducer's tuple convention", () => {
    const { exports, manifest } = build(`
      function useCount() {
        return useReducer((value) => value + 1, 0);
      }
      function App() {
        const [count, increment] = useCount();
        return <button onClick={() => increment()}>{count}</button>;
      }
    `);
    expect(manifest.useCount).toEqual({
      shape: "array",
      fields: { "0": "accessor", "1": "value" },
    });
    const view = mount(exports.App);
    expect(view.text).toBe("0");
    view.click("button");
    expect(view.text).toBe("1");
    view.dispose();
  });

  it("sees through transparent TypeScript wrappers around the returned call", () => {
    const result = compile(`
      const StringContext = React.createContext("default");
      function useAsserted() {
        return useContext(StringContext) as string;
      }
      function useNonNull() {
        return useContext(StringContext)!;
      }
    `, { inject: true });
    expect(result.manifest.useAsserted).toEqual({ shape: "value", fields: { value: "accessor" } });
    expect(result.manifest.useNonNull).toEqual({ shape: "value", fields: { value: "accessor" } });
  });

  it("refuses direct forwarding of an effect hook, which has no result", () => {
    const result = compile(`
      function useMounted() {
        return useEffect(() => {}, []);
      }
    `, { inject: true });
    expect(result.report).toEqual([{ name: "useMounted", kind: "hook", mode: "bailout" }]);
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "hook-return", component: "useMounted" }),
    ]));
  });

  it("still refuses JSX hidden inside a directly forwarded useCallback", () => {
    const result = compile(`
      function useRenderer() {
        return useCallback(() => <span>rendered</span>, []);
      }
    `, { inject: true });
    expect(result.report).toEqual([{ name: "useRenderer", kind: "hook", mode: "bailout" }]);
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "jsx-in-function", component: "useRenderer" }),
    ]));
  });
});
