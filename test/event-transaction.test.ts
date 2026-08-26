import { describe, expect, it } from "vitest";
import { applyProp, finishControlledTextEvent } from "../src/runtime/dom.js";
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
  it("finishes controlled text restoration synchronously before dispatch returns", async () => {
    const trace: string[] = [];
    (globalThis as any).record = (entry: unknown) => trace.push(String(entry));
    const { exports, report } = build(`
      function App() {
        const [value, setValue] = useState("seed");
        useLayoutEffect(() => record("layout:" + value), [value]);
        useEffect(() => record("passive:" + value), [value]);
        return (
          <section>
            <input
              id="controlled"
              value={value}
              onInput={(event) => record("input:" + value + "->" + event.target.value)}
              onChange={(event) => {
                record("change:" + value + "->" + event.target.value);
                setValue(event.target.value.toUpperCase());
              }}
            />
            <input
              id="write-free-controlled"
              value="fixed"
              onInput={(event) => record("write-free-input:" + event.target.value)}
              onChange={(event) => record("write-free-change:" + event.target.value)}
            />
            <output id="controlled-value">{value}</output>
            <button id="later" onClick={() => setValue("LATER")}>later</button>
          </section>
        );
      }
    `);
    expect(report.find((unit) => unit.name === "App")?.mode).toBe("native");
    const view = mount(exports.App);
    trace.length = 0;
    const input = view.find("#controlled") as HTMLInputElement;
    const nativeValue = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(input),
      "value",
    )!.set!;

    nativeValue.call(input, "typed");
    input.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));

    expect(trace).toEqual([
      "input:seed->typed",
      "change:seed->typed",
      "layout:TYPED",
      "passive:TYPED",
    ]);
    expect(input.value).toBe("TYPED");
    expect(view.find("#controlled-value").textContent).toBe("TYPED");

    nativeValue.call(input, "draft-after-dispatch");
    await Promise.resolve();
    expect(input.value).toBe("draft-after-dispatch");

    nativeValue.call(input, "again");
    input.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));
    expect(trace.slice(-4)).toEqual([
      "input:TYPED->again",
      "change:TYPED->again",
      "layout:AGAIN",
      "passive:AGAIN",
    ]);
    expect(input.value).toBe("AGAIN");
    expect(view.find("#controlled-value").textContent).toBe("AGAIN");

    const writeFree = view.find("#write-free-controlled") as HTMLInputElement;
    nativeValue.call(writeFree, "typed");
    writeFree.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));
    expect(writeFree.value).toBe("fixed");
    expect(trace.slice(-2)).toEqual(["write-free-input:typed", "write-free-change:typed"]);
    nativeValue.call(writeFree, "typed");
    writeFree.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));
    expect(writeFree.value).toBe("fixed");
    expect(trace.slice(-4)).toEqual([
      "write-free-input:typed",
      "write-free-change:typed",
      "write-free-input:typed",
      "write-free-change:typed",
    ]);

    await Promise.resolve();
    expect(trace).toHaveLength(12);

    view.find("#later").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(input.value).toBe("AGAIN");
    expect(view.find("#controlled-value").textContent).toBe("AGAIN");
    await Promise.resolve();
    expect(trace.slice(-2)).toEqual(["layout:LATER", "passive:LATER"]);
    expect(input.value).toBe("LATER");
    expect(view.find("#controlled-value").textContent).toBe("LATER");
    view.dispose();
  });

  it("stops restoring after a spread removes the controlled value prop", async () => {
    const trace: string[] = [];
    (globalThis as any).record = (entry: unknown) => trace.push(String(entry));
    const { exports, report } = build(`
      function App() {
        const [controlled, setControlled] = useState(true);
        return (
          <section>
            <input
              id="released"
              {...(controlled ? { value: "fixed" } : {})}
              onInput={(event) => record("input:" + event.target.value)}
              onChange={(event) => record("change:" + event.target.value)}
            />
            <button id="release" onClick={() => setControlled(false)}>release</button>
          </section>
        );
      }
    `);
    expect(report.find((unit) => unit.name === "App")?.mode).toBe("native");
    const view = mount(exports.App);
    const input = view.find("#released") as HTMLInputElement;
    const original = input;
    const nativeValue = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!;

    nativeValue.call(input, "typed");
    input.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));
    expect(input.value).toBe("fixed");

    view.find("#release").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await Promise.resolve();
    expect(view.find("#released")).toBe(original);
    expect(input.value).toBe("fixed");
    trace.length = 0;

    nativeValue.call(input, "typed");
    input.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));
    expect(trace).toEqual(["input:typed", "change:typed"]);
    expect(input.value).toBe("typed");
    view.dispose();
  });

  it("lets a write-free controlled event flush an earlier pending event", async () => {
    const trace: string[] = [];
    (globalThis as any).record = (entry: unknown) => trace.push(String(entry));
    const { exports, report } = build(`
      function App() {
        const [value, setValue] = useState(0);
        useLayoutEffect(() => record("layout:" + value), [value]);
        useEffect(() => record("passive:" + value), [value]);
        return (
          <section>
            <button id="pending-click" onClick={() => {
              record("click:" + value);
              setValue(1);
            }}>pending</button>
            <output id="pending-value">{value}</output>
            <input
              id="write-free-after-click"
              value="fixed"
              onInput={(event) => record("input:" + event.target.value)}
              onChange={(event) => record("change:" + event.target.value)}
            />
          </section>
        );
      }
    `);
    expect(report.find((unit) => unit.name === "App")?.mode).toBe("native");
    const view = mount(exports.App);
    trace.length = 0;
    const input = view.find("#write-free-after-click") as HTMLInputElement;
    const nativeValue = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!;

    view.find("#pending-click").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    nativeValue.call(input, "typed");
    input.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));

    expect(trace).toEqual(["click:0", "input:typed", "change:typed", "layout:1", "passive:1"]);
    expect(input.value).toBe("fixed");
    expect(view.find("#pending-value").textContent).toBe("1");

    await Promise.resolve();
    expect(trace).toEqual(["click:0", "input:typed", "change:typed", "layout:1", "passive:1"]);
    expect(view.find("#pending-value").textContent).toBe("1");
    view.dispose();
  });

  it("does not flush earlier work for a non-semantic controlled input event", async () => {
    const trace: string[] = [];
    (globalThis as any).record = (entry: unknown) => trace.push(String(entry));
    const { exports, report } = build(`
      function App() {
        const [value, setValue] = useState(0);
        const [other, setOther] = useState(0);
        useLayoutEffect(() => record("layout:" + value), [value]);
        useEffect(() => record("passive:" + value), [value]);
        return (
          <section>
            <button id="unchanged-pending-click" onClick={() => {
              record("click:" + value);
              setValue(1);
            }}>pending</button>
            <output id="unchanged-pending-value">{value}</output>
            <input
              id="unchanged-controlled"
              value="fixed"
              onInput={(event) => {
                record("input:" + event.target.value);
                setOther(1);
              }}
              onChange={(event) => record("change:" + event.target.value)}
            />
            <output id="unchanged-own-write">{other}</output>
          </section>
        );
      }
    `);
    expect(report.find((unit) => unit.name === "App")?.mode).toBe("native");
    const view = mount(exports.App);
    trace.length = 0;

    view.find("#unchanged-pending-click").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    view.find("#unchanged-controlled").dispatchEvent(new Event("input", { bubbles: true }));

    expect(trace).toEqual(["click:0", "input:fixed"]);
    expect(view.find("#unchanged-pending-value").textContent).toBe("0");
    expect(view.find("#unchanged-own-write").textContent).toBe("0");
    await Promise.resolve();
    expect(trace).toEqual(["click:0", "input:fixed", "layout:1", "passive:1"]);
    expect(view.find("#unchanged-pending-value").textContent).toBe("1");
    expect(view.find("#unchanged-own-write").textContent).toBe("1");
    view.dispose();
  });

  it("flushes pending work only for an uncontrolled semantic text change", async () => {
    const { exports, report } = build(`
      function App() {
        const [value, setValue] = useState("seed");
        const [semanticPending, setSemanticPending] = useState(0);
        const [unchangedPending, setUnchangedPending] = useState(0);
        return (
          <main>
            <input id="uncontrolled-change" onChange={(event) => setValue(event.target.value)} />
            <output id="uncontrolled-value">{value}</output>
            <button id="uncontrolled-semantic-pending" onClick={() => setSemanticPending(1)}>semantic</button>
            <output id="uncontrolled-semantic-value">{semanticPending}</output>
            <button id="uncontrolled-unchanged-pending" onClick={() => setUnchangedPending(1)}>unchanged</button>
            <output id="uncontrolled-unchanged-value">{unchangedPending}</output>
          </main>
        );
      }
    `);
    expect(report.find((unit) => unit.name === "App")?.mode).toBe("native");
    const view = mount(exports.App);
    const input = view.find("#uncontrolled-change") as HTMLInputElement;
    const nativeValue = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!;

    view.find("#uncontrolled-semantic-pending").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    nativeValue.call(input, "typed");
    input.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));
    expect(input.value).toBe("typed");
    expect(view.find("#uncontrolled-value").textContent).toBe("typed");
    expect(view.find("#uncontrolled-semantic-value").textContent).toBe("1");

    view.find("#uncontrolled-unchanged-pending").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    input.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));
    expect(view.find("#uncontrolled-unchanged-value").textContent).toBe("0");
    await Promise.resolve();
    expect(view.find("#uncontrolled-unchanged-value").textContent).toBe("1");
    view.dispose();
  });

  it("finishes a controlled capture checkpoint when error reporting throws", async () => {
    const { exports, report } = build(`
      function App() {
        const [value, setValue] = useState("seed");
        const [later, setLater] = useState(0);
        return (
          <main>
            <input
              id="capture-error-controlled"
              value={value}
              onInputCapture={() => setValue("BOOM")}
              onChangeCapture={() => { throw new Error("capture-report-boom"); }}
            />
            <output id="capture-error-value">{value}</output>
            <button id="capture-error-reuse" onClick={() => setLater(later + 1)}>reuse</button>
            <output id="capture-error-reuse-value">{later}</output>
          </main>
        );
      }
    `);
    expect(report.find((unit) => unit.name === "App")?.mode).toBe("native");
    const view = mount(exports.App);
    const input = view.find("#capture-error-controlled") as HTMLInputElement;
    const nativeValue = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!;
    const errorTarget = document.defaultView as any;
    const previousReportError = Object.getOwnPropertyDescriptor(errorTarget, "reportError");
    Object.defineProperty(errorTarget, "reportError", {
      configurable: true,
      value: (error: unknown) => { throw error; },
    });

    try {
      nativeValue.call(input, "typed");
      expect(() => {
        input.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));
      }).toThrow("capture-report-boom");
      expect(input.value).toBe("BOOM");
      expect(view.find("#capture-error-value").textContent).toBe("BOOM");

      view.find("#capture-error-reuse").dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(view.find("#capture-error-reuse-value").textContent).toBe("0");
      await Promise.resolve();
      expect(view.find("#capture-error-reuse-value").textContent).toBe("1");
    } finally {
      if (previousReportError) Object.defineProperty(errorTarget, "reportError", previousReportError);
      else delete errorTarget.reportError;
      view.dispose();
    }
  });

  it("restores a controlled host when the trusted capture flush throws", () => {
    const input = document.createElement("input");
    applyProp(input, "value", "seed");
    const nativeValue = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!;
    let observed: string | undefined;
    input.addEventListener("input", (event) => {
      expect(() => finishControlledTextEvent(
        event,
        () => { throw new Error("trusted-checkpoint-boom"); },
        true,
        true,
      )).toThrow("trusted-checkpoint-boom");
      observed = input.value;
    });

    nativeValue.call(input, "typed");
    input.dispatchEvent(new Event("input"));
    expect(observed).toBe("seed");
  });

  it("commits the controlled host before routing a derived checkpoint failure", async () => {
    const trace: string[] = [];
    (globalThis as any).record = (entry: unknown) => trace.push(String(entry));
    const { exports, report } = build(`
      function guard(value) {
        if (value === "BOOM") throw new Error("pre-host-boom");
        return value;
      }
      function Bomb() {
        const [value, setValue] = useState("seed");
        const checked = guard(value);
        return (
          <section>
            <input id="pre-host-controlled" value={value} onChange={() => setValue("BOOM")} />
            <output>{checked}</output>
          </section>
        );
      }
      function App() {
        const [later, setLater] = useState(0);
        return (
          <main>
            <ErrorBoundary
              fallback={<i id="pre-host-failed">failed</i>}
              onError={(error) => record("caught:" + error.message)}
            >
              <Bomb />
            </ErrorBoundary>
            <button id="pre-host-reuse" onClick={() => setLater(later + 1)}>reuse</button>
            <output id="pre-host-reuse-value">{later}</output>
          </main>
        );
      }
    `);
    expect(report.every((unit) => unit.mode === "native")).toBe(true);
    const view = mount(exports.App);
    const input = view.find("#pre-host-controlled") as HTMLInputElement;
    const nativeValue = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!;

    nativeValue.call(input, "typed");
    input.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));
    expect(trace).toEqual(["caught:pre-host-boom"]);
    expect(input.value).toBe("BOOM");
    expect(view.find("#pre-host-failed").textContent).toBe("failed");

    view.find("#pre-host-reuse").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(view.find("#pre-host-reuse-value").textContent).toBe("0");
    await Promise.resolve();
    expect(view.find("#pre-host-reuse-value").textContent).toBe("1");
    view.dispose();
  });

  for (const phase of ["layout", "passive"] as const) {
    it(`retires a controlled checkpoint after a caught ${phase} Effect failure`, async () => {
      const trace: string[] = [];
      (globalThis as any).record = (entry: unknown) => trace.push(String(entry));
      (globalThis as any).failPhase = phase;
      const { exports, report } = build(`
        function Bomb() {
          const [value, setValue] = useState("seed");
          useLayoutEffect(() => {
            if (failPhase === "layout" && value === "BOOM") throw new Error("layout-boom");
          }, [value]);
          useEffect(() => {
            if (failPhase === "passive" && value === "BOOM") throw new Error("passive-boom");
          }, [value]);
          return <input id="failing-controlled" value={value} onChange={() => setValue("BOOM")} />;
        }
        function App() {
          const [later, setLater] = useState(0);
          return (
            <main>
              <ErrorBoundary
                fallback={<i id="controlled-failed">failed</i>}
                onError={(error) => record("caught:" + error.message)}
              >
                <Bomb />
              </ErrorBoundary>
              <button id="reuse" onClick={() => setLater(later + 1)}>reuse</button>
              <output id="reuse-value">{later}</output>
            </main>
          );
        }
      `);
      expect(report.every((unit) => unit.mode === "native")).toBe(true);
      const view = mount(exports.App);
      trace.length = 0;
      const input = view.find("#failing-controlled") as HTMLInputElement;
      const nativeValue = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!;

      nativeValue.call(input, "typed");
      input.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));
      expect(trace).toEqual([`caught:${phase}-boom`]);
      expect(input.value).toBe("BOOM");
      expect(view.find("#controlled-failed").textContent).toBe("failed");

      view.find("#reuse").dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(view.find("#reuse-value").textContent).toBe("0");
      await Promise.resolve();
      expect(view.find("#reuse-value").textContent).toBe("1");
      view.dispose();
    });
  }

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
