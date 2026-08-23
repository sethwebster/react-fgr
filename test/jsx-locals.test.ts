import { describe, expect, it } from "vitest";
import { build, mount } from "./harness.js";

/**
 * JSX assigned to locals (#42): a `const` holding JSX is a view local. It
 * inlines at each view-position use — every position gets its own
 * materialization, matching React's per-position evaluation, never shared DOM.
 * Escapes into positions the module cannot see refuse by name.
 */

describe("JSX assigned to a const", () => {
  it("inlines a single view-position use and stays reactive", () => {
    const { report, exports } = build(`
      function App() {
        const [title, setTitle] = useState("first");
        const header = <h1 id="h">{title}</h1>;
        return <div><button onClick={() => setTitle("second")}>t</button>{header}</div>;
      }
    `);
    expect(report).toEqual([{ name: "App", kind: "component", mode: "native" }]);
    const view = mount(exports.App);
    expect(view.find("#h").textContent).toBe("first");
    const h = view.find("#h");
    view.click("button");
    expect(view.find("#h").textContent).toBe("second");
    expect(view.find("#h")).toBe(h);
    view.dispose();
  });

  it("materializes each of multiple uses independently, not as shared DOM", () => {
    const { report, exports } = build(`
      function App() {
        const icon = <i className="icon">!</i>;
        return <div><span>{icon}</span><span>{icon}</span></div>;
      }
    `);
    expect(report).toEqual([{ name: "App", kind: "component", mode: "native" }]);
    const view = mount(exports.App);
    const icons = [...view.container.querySelectorAll(".icon")];
    expect(icons.length).toBe(2);
    expect(icons[0]).not.toBe(icons[1]);
    view.dispose();
  });

  it("composes a JSX local passed as a component prop", () => {
    const { report, exports } = build(`
      function Frame({ header, children }) {
        return <section>{header}{children}</section>;
      }
      function App() {
        const [title] = useState("t");
        const header = <h2 id="h">{title}</h2>;
        return <Frame header={header}><p id="body">b</p></Frame>;
      }
    `);
    expect(report.map((r) => r.mode)).toEqual(["native", "native"]);
    const view = mount(exports.App);
    expect(view.find("#h").textContent).toBe("t");
    expect(view.find("#body").textContent).toBe("b");
    view.dispose();
  });

  it("claims a map pipeline stored in a const before rendering", () => {
    const { report, exports } = build(`
      function App({ items }) {
        const rows = items.map((item) => <li key={item} className="row">{item}</li>);
        return <ul>{rows}</ul>;
      }
    `);
    expect(report).toEqual([{ name: "App", kind: "component", mode: "native" }]);
    const view = mount(exports.App, { items: ["a", "b"] });
    expect([...view.container.querySelectorAll(".row")].map((el) => el.textContent)).toEqual(["a", "b"]);
    view.dispose();
  });

  it("folds a guarded let holding JSX into the conditional it was", () => {
    const { report, exports } = build(`
      function App() {
        const [warn, setWarn] = useState(false);
        let banner = null;
        if (warn) banner = <b id="banner">careful</b>;
        return <div><button onClick={() => setWarn(!warn)}>t</button>{banner}</div>;
      }
    `);
    expect(report).toEqual([{ name: "App", kind: "component", mode: "native" }]);
    const view = mount(exports.App);
    expect(view.container.querySelector("#banner")).toBeNull();
    view.click("button");
    expect(view.find("#banner").textContent).toBe("careful");
    view.click("button");
    expect(view.container.querySelector("#banner")).toBeNull();
    view.dispose();
  });

  it("composes a JSX const scoped to a guard branch", () => {
    const { report, exports } = build(`
      function App({ warn }) {
        const [n, setN] = useState(0);
        if (warn) {
          const icon = <i id="icon">!{n}</i>;
          return <p id="warned"><button onClick={() => setN(n + 1)}>+</button>{icon}</p>;
        }
        return <p id="calm">ok</p>;
      }
    `);
    expect(report).toEqual([{ name: "App", kind: "component", mode: "native" }]);
    const view = mount(exports.App, { warn: true });
    expect(view.find("#icon").textContent).toBe("!0");
    view.click("button");
    expect(view.find("#icon").textContent).toBe("!1");
    view.dispose();

    const calm = mount(exports.App, { warn: false });
    expect(calm.find("#calm").textContent).toBe("ok");
    calm.dispose();
  });

  it("composes a JSX const scoped to a list row", () => {
    const { report, exports } = build(`
      function App({ items }) {
        return <ul>{items.map((item) => {
          const badge = <b className="badge">{item}</b>;
          return <li key={item} className="row">{badge}</li>;
        })}</ul>;
      }
    `);
    expect(report).toEqual([{ name: "App", kind: "component", mode: "native" }]);
    const view = mount(exports.App, { items: ["a", "b"] });
    expect([...view.container.querySelectorAll(".badge")].map((el) => el.textContent)).toEqual(["a", "b"]);
    view.dispose();
  });
});

describe("escapes refuse by name", () => {
  it("refuses a JSX const flowing into an opaque call", () => {
    const { report, diagnostics } = build(`
      function App() {
        const el = <b>x</b>;
        return <div>{wrap(el)}</div>;
      }
      function wrap(x) { return x; }
    `);
    expect(report[0].mode).toBe("bailout");
    const refusal = diagnostics.find((d) => d.code === "jsx-expression");
    expect(refusal).toBeDefined();
    expect(refusal!.message).toContain("view positions");
  });

  it("refuses a JSX const captured by a handler", () => {
    const { report, diagnostics } = build(`
      function App() {
        const [m, setM] = useState(null);
        const el = <b>x</b>;
        return <button onClick={() => setM(el)}>{m}</button>;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.map((d) => d.code)).toContain("jsx-expression");
  });

  it("refuses JSX in a reassignable binding that no guarded-let fold claims", () => {
    const { report, diagnostics } = build(`
      function App({ flip }) {
        let el = <b>x</b>;
        el = flip ? <i>y</i> : el;
        return <div>{el}</div>;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    const refusal = diagnostics.find((d) => d.code === "jsx-expression" || d.code === "mutable-reactive");
    expect(refusal).toBeDefined();
  });
});
