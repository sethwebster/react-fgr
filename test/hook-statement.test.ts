import { describe, expect, it } from "vitest";
import { build, mount } from "./harness.js";

/**
 * A custom hook called for its effects: `useEventListener("click", handler)`.
 *
 * The result is discarded, so nothing binds the call, and the analyzer used to
 * see only an expression statement reading a reactive value and refuse it as
 * `reactive-statement`. That code was the largest single reason `usehooks-ts`
 * stayed on React — `useHover`, `useOnClickOutside` and `useClickAnyWhere` are
 * bodies made almost entirely of this shape.
 *
 * The guarantee is the calling convention, not the compilation: arguments cross
 * as accessors, so the callee sees a later value without anyone re-running the
 * caller, and its cleanup still belongs to the caller's scope.
 */

describe("a custom hook called in statement position", () => {
  it("keeps its arguments live, so the callee sees a change the caller never re-runs for", () => {
    const seen: string[] = [];
    (globalThis as any).record = (value: string) => seen.push(value);
    let setups = 0;
    (globalThis as any).setup = () => setups++;

    const { exports, report } = build(`
      function useReporter(label, value) {
        useEffect(() => { record(label + ":" + value); });
      }
      function Panel() {
        setup();
        const [n, setN] = useState(0);
        useReporter("n", n);
        return <button onClick={() => setN(n + 1)}>{n}</button>;
      }
    `);

    expect(report).toContainEqual({ name: "useReporter", kind: "hook", mode: "native" });
    expect(report).toContainEqual({ name: "Panel", kind: "component", mode: "native" });

    const view = mount(exports.Panel);
    expect(seen).toEqual(["n:0"]);
    view.click("button");
    expect(view.text).toBe("1");
    // The argument reached the hook without Panel running a second time.
    expect(seen).toEqual(["n:0", "n:1"]);
    expect(setups).toBe(1);
    view.dispose();
  });

  it("runs the cleanup the discarded hook registered when its caller is disposed", () => {
    const events: string[] = [];
    (globalThis as any).note = (value: string) => events.push(value);

    const { exports } = build(`
      function useSubscription(topic) {
        useEffect(() => {
          note("on:" + topic);
          return () => note("off:" + topic);
        }, []);
      }
      function Feed({ topic }) {
        useSubscription(topic);
        return <p>{topic}</p>;
      }
    `);

    const view = mount(exports.Feed, { topic: "sports" });
    expect(events).toEqual(["on:sports"]);
    view.dispose();
    expect(events).toEqual(["on:sports", "off:sports"]);
  });

  it("still refuses a bare expression that is not a hook call", () => {
    const { report, diagnostics } = build(`
      function App() {
        const [n, setN] = useState(0);
        console.log(n);
        return <button onClick={() => setN(n + 1)}>{n}</button>;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.map((d) => d.code)).toContain("reactive-statement");
  });
});
