import { describe, expect, it } from "vitest";
import { build, mount, tick } from "./harness.js";

/**
 * Spread and rest props compile (#41): a rest pattern in unit props becomes a
 * reactive remainder record, a JSX spread on an element reconciles a merged
 * attribute set in source order (later-wins, as React merges), and a spread
 * onto a component forwards the record through the ordinary accessor seam.
 * These tests assert external behavior only — rendered DOM, attribute values
 * after updates, handler firing, controlled round-trips — plus the census
 * contract: formerly-bailing shapes report native with no spread diagnostics.
 */

/** Simulates typing: the native prototype setter, so the value tracker sees a user edit. */
const type = (el: HTMLInputElement, text: string) => {
  const proto = Object.getPrototypeOf(el);
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, text);
  el.dispatchEvent(new Event("input", { bubbles: true }));
};

describe("spread shapes report native", () => {
  it("compiles rest props and element spread with no spread diagnostics", () => {
    const { report, diagnostics } = build(`
      function Field({ label, ...rest }) {
        return <label>{label}<input {...rest} /></label>;
      }
    `);
    expect(report).toEqual([{ name: "Field", kind: "component", mode: "native" }]);
    expect(diagnostics.filter((d) => d.severity !== "info")).toEqual([]);
  });

  it("compiles a whole-props spread from a props-object unit", () => {
    const { report, diagnostics } = build(`
      function Pass(props) {
        return <div {...props} />;
      }
    `);
    expect(report).toEqual([{ name: "Pass", kind: "component", mode: "native" }]);
    expect(diagnostics.filter((d) => d.severity !== "info")).toEqual([]);
  });

  it("compiles an arbitrary-expression spread", () => {
    const { report, diagnostics } = build(`
      function Toggle({ on }) {
        return <p {...(on ? { "data-mode": "a" } : { "data-mode": "b", title: "off" })}>x</p>;
      }
    `);
    expect(report).toEqual([{ name: "Toggle", kind: "component", mode: "native" }]);
    expect(diagnostics.filter((d) => d.severity !== "info")).toEqual([]);
  });

  it("compiles a spread onto a compiled component", () => {
    const { report, diagnostics } = build(`
      function Inner({ a, b }) {
        return <p>{a}:{b}</p>;
      }
      function Outer({ x, ...rest }) {
        return <Inner {...rest} a={x} />;
      }
    `);
    expect(report.map((unit) => unit.mode)).toEqual(["native", "native"]);
    expect(diagnostics.filter((d) => d.severity !== "info")).toEqual([]);
  });
});

describe("residue keeps its codes, narrowed", () => {
  it("refuses a rest binding read as a value", () => {
    const { report, diagnostics } = build(`
      function App({ label, ...rest }) {
        const keys = Object.keys(rest);
        return <div {...rest}>{keys.length}</div>;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    const diagnostic = diagnostics.find((d) => d.code === "rest-props");
    expect(diagnostic?.message).toContain("JSX spread");
  });

  it("refuses JSX spread children with the rewrite named", () => {
    const { diagnostics } = build(`
      function App({ items }) {
        return <ul>{...items}</ul>;
      }
    `);
    const diagnostic = diagnostics.find((d) => d.code === "spread-child");
    expect(diagnostic?.message).toContain("{expr}");
  });

  it("keeps the hook-params refusal for rest in hook parameters", () => {
    const { diagnostics } = build(`
      function useThing({ a, ...rest }) {
        const [v] = useState(a);
        return v;
      }
    `);
    expect(diagnostics.map((d) => d.code)).toContain("hook-params");
  });
});

describe("element spread behavior", () => {
  it("merges later-wins in both directions", () => {
    const first = build(`
      function App(props) {
        return <input {...props} className="static" />;
      }
    `);
    const view1 = mount(first.exports.App, { className: "spread", "data-k": "v" });
    expect(view1.find("input").getAttribute("class")).toBe("static");
    expect(view1.find("input").getAttribute("data-k")).toBe("v");
    view1.dispose();

    const second = build(`
      function App(props) {
        return <input className="static" {...props} />;
      }
    `);
    const view2 = mount(second.exports.App, { className: "spread" });
    expect(view2.find("input").getAttribute("class")).toBe("spread");
    view2.dispose();
  });

  it("updates one attribute when one forwarded prop changes", () => {
    const { exports } = build(`
      function Field({ label, ...rest }) {
        return <label>{label}<input {...rest} /></label>;
      }
      function App() {
        const [ph, setPh] = useState("start");
        return <div><button onClick={() => setPh("end")}>go</button><Field label="L" placeholder={ph} maxLength={4} /></div>;
      }
    `);
    const view = mount(exports.App);
    const input = view.find("input");
    expect(input.getAttribute("placeholder")).toBe("start");
    expect(input.getAttribute("maxlength")).toBe("4");
    view.click("button");
    expect(view.find("input")).toBe(input); // same node, no rebuild
    expect(input.getAttribute("placeholder")).toBe("end");
    view.dispose();
  });

  it("fires a handler forwarded through the spread, and rebinds when it changes", () => {
    const { exports } = build(`
      function Btn({ label, ...rest }) {
        return <button {...rest}>{label}</button>;
      }
      function App({ onLog }) {
        const [phase, setPhase] = useState("a");
        return <Btn label={phase} onClick={() => { onLog(phase); setPhase("b"); }} />;
      }
    `);
    const seen: string[] = [];
    const view = mount(exports.App, { onLog: (entry: string) => seen.push(entry) });
    view.click("button");
    view.click("button");
    expect(seen).toEqual(["a", "b"]);
    view.dispose();
  });

  it("round-trips a controlled input whose value and onChange arrive through the spread", () => {
    const { exports } = build(`
      function Field(props) {
        return <input id="f" {...props} />;
      }
      function App() {
        const [text, setText] = useState("seed");
        return <div><Field value={text} onChange={(e) => setText(e.target.value)} /><p id="echo">{text}</p></div>;
      }
    `);
    const view = mount(exports.App);
    const input = view.find("#f") as HTMLInputElement;
    expect(input.value).toBe("seed");
    type(input, "typed");
    expect(view.find("#echo").textContent).toBe("typed");
    expect(input.value).toBe("typed");
    view.dispose();
  });

  it("adds and removes a key that appears through a conditional spread", () => {
    const { exports } = build(`
      function App() {
        const [on, setOn] = useState(false);
        return <p {...(on ? { "data-x": "1", title: "t" } : {})} onClick={() => setOn(!on)}>x</p>;
      }
    `);
    const view = mount(exports.App);
    const p = view.find("p");
    expect(p.getAttribute("data-x")).toBe(null);
    view.click("p");
    expect(p.getAttribute("data-x")).toBe("1");
    expect(p.getAttribute("title")).toBe("t");
    view.click("p");
    expect(p.getAttribute("data-x")).toBe(null);
    expect(p.getAttribute("title")).toBe(null);
    view.dispose();
  });

  it("routes style objects through the spread with property diffing", () => {
    const { exports } = build(`
      function Box(props) {
        return <div id="box" {...props} />;
      }
      function App() {
        const [wide, setWide] = useState(false);
        const style = wide ? { width: 10 } : { color: "red", opacity: 0.5 };
        return <div><button onClick={() => setWide(true)}>w</button><Box style={style} /></div>;
      }
    `);
    const view = mount(exports.App);
    const box = view.find("#box") as HTMLElement;
    expect(box.style.color).toBe("red");
    expect(box.style.opacity).toBe("0.5");
    view.click("button");
    expect(box.style.width).toBe("10px");
    expect(box.style.color).toBe(""); // stale property removed
    view.dispose();
  });

  it("keeps a ref that arrives through the spread", () => {
    const { exports } = build(`
      function Field(props) {
        return <input {...props} />;
      }
      function App({ box }) {
        return <Field box={undefined} ref={box} placeholder="p" />;
      }
    `);
    const box: { current: HTMLElement | null } = { current: null };
    const view = mount(exports.App, { box });
    expect(box.current?.tagName).toBe("INPUT");
    view.dispose();
  });

  it("drops miscased handler names arriving through a spread, as React does", () => {
    const { exports } = build(`
      function App(props) {
        return <button {...props}>x</button>;
      }
    `);
    const view = mount(exports.App, { onclick: "alert(1)" });
    expect(view.find("button").getAttribute("onclick")).toBe(null);
    view.dispose();
  });
});

describe("component spread behavior", () => {
  it("forwards the record to a compiled child and stays fine-grained", () => {
    const { exports } = build(`
      function Inner({ a, b }) {
        return <p id="inner">{a}:{b}</p>;
      }
      function Outer({ label, ...rest }) {
        return <div><em>{label}</em><Inner {...rest} /></div>;
      }
      function App() {
        const [n, setN] = useState(1);
        return <div><button onClick={() => setN(n + 1)}>go</button><Outer label="L" a={"a" + n} b="fixed" /></div>;
      }
    `);
    const view = mount(exports.App);
    const inner = view.find("#inner");
    expect(inner.textContent).toBe("a1:fixed");
    view.click("button");
    expect(view.find("#inner")).toBe(inner);
    expect(inner.textContent).toBe("a2:fixed");
    view.dispose();
  });

  it("merges later-wins across the component seam in both directions", () => {
    const { exports } = build(`
      function Inner({ a }) {
        return <p id="inner">{a}</p>;
      }
      function App(props) {
        return <div><Inner {...props} a="static-wins" /><Inner a="static-loses" {...props} /></div>;
      }
    `);
    const view = mount(exports.App, { a: "spread" });
    const [first, second] = [...view.container.querySelectorAll("#inner")];
    expect(first.textContent).toBe("static-wins");
    expect(second.textContent).toBe("spread");
    view.dispose();
  });

  it("keeps JSX children over children arriving through a spread, as React does", () => {
    const { exports } = build(`
      function Frame({ children }) {
        return <div id="frame">{children}</div>;
      }
      function App(props) {
        return <Frame {...props}><b>jsx</b></Frame>;
      }
    `);
    const view = mount(exports.App, { children: "spread" });
    expect(view.find("#frame b").textContent).toBe("jsx");
    view.dispose();
  });

  it("forwards a chain of rests end to end, updating fine-grained", () => {
    const { exports } = build(`
      function Leaf(props) {
        return <input {...props} />;
      }
      function Mid({ x, ...rest }) {
        return <Leaf {...rest} />;
      }
      function App() {
        const [ph, setPh] = useState("one");
        return <div><button onClick={() => setPh("two")}>go</button><Mid x="drop" placeholder={ph} /></div>;
      }
    `);
    const view = mount(exports.App);
    const input = view.find("input");
    expect(input.getAttribute("placeholder")).toBe("one");
    expect(input.getAttribute("x")).toBe(null); // destructured away by Mid
    view.click("button");
    expect(view.find("input")).toBe(input);
    expect(input.getAttribute("placeholder")).toBe("two");
    view.dispose();
  });

  it("delivers plain values to an island child, and its handlers fire", async () => {
    const { exports, report } = build(`
      function Legacy({ label, onPing }) {
        if (label) { void 0; }
        return <button id="legacy" onClick={() => onPing(label)}>{label}</button>;
      }
      function App({ onLog }) {
        const [tag, setTag] = useState("first");
        const rest = { label: tag, onPing: (got) => { onLog(got); setTag("second"); } };
        return <Legacy {...rest} />;
      }
    `);
    expect(report.find((unit) => unit.name === "Legacy")?.mode).toBe("bailout");
    const seen: string[] = [];
    const view = mount(exports.App, { onLog: (entry: string) => seen.push(entry) });
    await tick();
    expect(view.find("#legacy").textContent).toBe("first");
    view.find("#legacy").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await tick();
    expect(seen).toEqual(["first"]);
    expect(view.find("#legacy").textContent).toBe("second");
    view.dispose();
  });

  it("applies destructuring defaults before the rest excludes the key", () => {
    const { exports } = build(`
      function Field({ label = "fallback", ...rest }) {
        return <label><b>{label}</b><input {...rest} /></label>;
      }
      function App() {
        return <Field placeholder="p" />;
      }
    `);
    const view = mount(exports.App);
    expect(view.find("b").textContent).toBe("fallback");
    expect(view.find("input").getAttribute("placeholder")).toBe("p");
    expect(view.find("input").getAttribute("label")).toBe(null);
    view.dispose();
  });
});
