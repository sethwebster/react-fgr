import { describe, expect, it } from "vitest";
import { build, mount } from "./harness.js";

const SOURCE = `
  function App() {
    const [n, setN] = useState(0);
    useLayoutEffect(() => record("layout:" + n), [n]);
    useEffect(() => record("passive:" + n), [n]);
    return (
      <section
        id="outer"
        onClickCapture={() => {
          record("capture:" + n + ":dom=" + document.getElementById("value").textContent);
          setN(1);
        }}
        onClick={() => {
          record("outer:" + n + ":dom=" + document.getElementById("value").textContent);
          setN(3);
        }}
      >
        <button
          id="target"
          onClick={() => {
            record("inner:" + n + ":dom=" + document.getElementById("value").textContent);
            setN(2);
          }}
        >dispatch</button>
        <output id="value">{n}</output>
      </section>
    );
  }
`;

describe("Phase 7A urgent compiled event transactions (#92)", () => {
  it("shares one entry snapshot and one microtask commit across capture and bubble", async () => {
    const trace: string[] = [];
    (globalThis as any).record = (entry: unknown) => trace.push(String(entry));
    const { exports, report } = build(SOURCE);
    expect(report.find((unit) => unit.name === "App")?.mode).toBe("native");
    const view = mount(exports.App);
    trace.length = 0;

    const target = view.find("#target");
    const nativeTarget = () => trace.push(`native-target:dom=${view.find("#value").textContent}`);
    target.addEventListener("click", nativeTarget);
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    target.removeEventListener("click", nativeTarget);
    trace.push(`after-dispatch:dom=${view.find("#value").textContent}`);

    expect(trace).toEqual([
      "capture:0:dom=0",
      "native-target:dom=0",
      "inner:0:dom=0",
      "outer:0:dom=0",
      "after-dispatch:dom=0",
    ]);

    await Promise.resolve();
    expect(trace).toEqual([
      "capture:0:dom=0",
      "native-target:dom=0",
      "inner:0:dom=0",
      "outer:0:dom=0",
      "after-dispatch:dom=0",
      "layout:3",
      "passive:3",
    ]);
    expect(view.find("#value").textContent).toBe("3");
    view.dispose();
  });

  it("evaluates functional entries once against the accumulated pending replacement", async () => {
    const trace: string[] = [];
    let updaterCalls = 0;
    (globalThis as any).record = (entry: unknown) => trace.push(String(entry));
    (globalThis as any).countUpdater = (value: number) => {
      updaterCalls++;
      return value + 1;
    };
    const { exports } = build(`
      function App() {
        const [count, setCount] = useState(0);
        useLayoutEffect(() => record("layout:" + count), [count]);
        return (
          <button id="compose" onClick={() => {
            setCount(count + 1);
            setCount(value => countUpdater(value));
            setCount(5);
            setCount(value => countUpdater(value));
            record("handler:" + count);
          }}>{count}</button>
        );
      }
    `);
    const view = mount(exports.App);
    trace.length = 0;

    view.find("#compose").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(trace).toEqual(["handler:0"]);
    expect(updaterCalls).toBe(2);
    expect(view.find("#compose").textContent).toBe("0");

    await Promise.resolve();
    expect(trace).toEqual(["handler:0", "layout:6"]);
    expect(updaterCalls).toBe(2);
    expect(view.find("#compose").textContent).toBe("6");
    view.dispose();
  });

  it("joins sibling dispatch and a synchronous direct call before one checkpoint", async () => {
    const trace: string[] = [];
    let updaterCalls = 0;
    (globalThis as any).record = (entry: unknown) => trace.push(String(entry));
    (globalThis as any).incrementPending = (value: number) => {
      updaterCalls++;
      return value + 1;
    };
    const { exports } = build(`
      function App() {
        const [count, setCount] = useState(0);
        const joined = () => {
          record("joined:" + count + ":dom=" + document.getElementById("joined-value").textContent);
          setCount(value => incrementPending(value));
        };
        useLayoutEffect(() => record("layout:" + count), [count]);
        useEffect(() => record("passive:" + count), [count]);
        return (
          <div>
            <button id="first" onClick={() => {
              record("first:" + count + ":dom=" + document.getElementById("joined-value").textContent);
              setCount(1);
            }}>first</button>
            <button id="sibling" onClick={joined}>sibling</button>
            <output id="joined-value">{count}</output>
          </div>
        );
      }
    `);
    const view = mount(exports.App);
    trace.length = 0;
    const output = view.find("#joined-value");
    const mutations = new MutationObserver(() => {});
    mutations.observe(output, { characterData: true, subtree: true });

    view.find("#first").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    view.find("#sibling").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    (view.find("#sibling") as any).$$click(new MouseEvent("click"));
    trace.push(`after-calls:dom=${output.textContent}`);

    expect(trace).toEqual([
      "first:0:dom=0",
      "joined:0:dom=0",
      "joined:0:dom=0",
      "after-calls:dom=0",
    ]);
    expect(updaterCalls).toBe(2);

    await Promise.resolve();
    expect(trace).toEqual([
      "first:0:dom=0",
      "joined:0:dom=0",
      "joined:0:dom=0",
      "after-calls:dom=0",
      "layout:3",
      "passive:3",
    ]);
    expect(output.textContent).toBe("3");
    expect(mutations.takeRecords()).toHaveLength(1);
    mutations.disconnect();
    view.dispose();
  });

  it("keeps the internal scripted queue after its stored path and handler mutate", () => {
    const trace: string[] = [];
    (globalThis as any).record = (entry: unknown) => trace.push(String(entry));
    (globalThis as any).mutateCapturedClick = () => {
      const target = document.getElementById("captured-target") as any;
      target.$$click = () => trace.push("replacement-target");
      document.getElementById("captured-parent")?.remove();
    };
    const { exports, report } = build(`
      function App() {
        return (
          <section
            id="captured-outer"
            onClickCapture={(event) => {
              record("capture:" + event.currentTarget.id);
              mutateCapturedClick();
            }}
            onClick={(event) => record("bubble:" + event.currentTarget.id)}
          >
            <div id="captured-parent" onClick={(event) => record("bubble:" + event.currentTarget.id)}>
              <button id="captured-target" onClick={(event) => record("original:" + event.currentTarget.id)}>
                dispatch
              </button>
            </div>
          </section>
        );
      }
    `);
    expect(report.find((unit) => unit.name === "App")?.mode).toBe("native");
    const view = mount(exports.App);

    view.find("#captured-target").dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(trace).toEqual([
      "capture:captured-outer",
      "original:captured-target",
      "bubble:captured-parent",
      "bubble:captured-outer",
    ]);
    view.dispose();
  });

  it("lets a user microtask queued ahead of the first write join", async () => {
    const trace: string[] = [];
    (globalThis as any).record = (entry: unknown) => trace.push(String(entry));
    (globalThis as any).queueDirectHandler = () => {
      queueMicrotask(() => (document.getElementById("sealed-direct") as any).$$click(new MouseEvent("click")));
    };
    const { exports, report } = build(`
      function App() {
        const [count, setCount] = useState(0);
        useLayoutEffect(() => record("layout:" + count), [count]);
        return (
          <div>
            <button id="sealed-first" onClick={() => {
              queueDirectHandler();
              setCount(5);
            }}>first</button>
            <button id="sealed-direct" onClick={() => setCount(value => value + 1)}>direct</button>
            <output id="sealed-value">{count}</output>
          </div>
        );
      }
    `);
    expect(report.find((unit) => unit.name === "App")?.mode).toBe("native");
    const view = mount(exports.App);
    trace.length = 0;

    view.find("#sealed-first").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await Promise.resolve();

    expect(trace).toEqual(["layout:6"]);
    expect(view.find("#sealed-value").textContent).toBe("6");
    view.dispose();
  });
});
