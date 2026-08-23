import { describe, expect, it } from "vitest";
import { build, compileModule, mount, tick } from "./harness.js";

/**
 * Render props (#42): a function-valued prop whose return is a view compiles
 * as a view-returning function. A compiled callee calls it and materializes
 * the result through the normal child-view machinery; a React island receives
 * a callback returning real elements. Local JSX-returning helpers are the same
 * shape bound to a name.
 */

describe("render props on a compiled callee", () => {
  const source = `
    function List({ items, renderItem }) {
      return <ul id="list">{items.map((item) => <li key={item.id} className="row">{renderItem(item)}</li>)}</ul>;
    }
    function App() {
      const [suffix, setSuffix] = useState("!");
      const [items, setItems] = useState([{ id: "a", label: "A" }, { id: "b", label: "B" }]);
      return (
        <div>
          <button id="suffix" onClick={() => setSuffix("?")}>s</button>
          <button id="reverse" onClick={() => setItems([...items].reverse())}>r</button>
          <button id="rename" onClick={() => setItems(items.map((x) => x.id === "a" ? { ...x, label: "AA" } : x))}>n</button>
          <List items={items} renderItem={(item) => <b>{item.label}{suffix}</b>} />
        </div>
      );
    }
  `;

  it("compiles both sides native with no jsx refusals", () => {
    const { report, diagnostics } = build(source);
    expect(report).toEqual([
      { name: "List", kind: "component", mode: "native" },
      { name: "App", kind: "component", mode: "native" },
    ]);
    expect(diagnostics.map((d) => d.code)).not.toContain("jsx-expression");
    expect(diagnostics.map((d) => d.code)).not.toContain("jsx-in-function");
  });

  it("invokes the callback per row and renders its view", () => {
    const view = mount(build(source).exports.App);
    expect([...view.container.querySelectorAll(".row b")].map((el) => el.textContent)).toEqual(["A!", "B!"]);
    view.dispose();
  });

  it("updates only the affected text when a caller signal read inside the callback changes", () => {
    const view = mount(build(source).exports.App);
    const rows = [...view.container.querySelectorAll(".row")];
    const bolds = [...view.container.querySelectorAll(".row b")];
    view.click("#suffix");
    expect([...view.container.querySelectorAll(".row b")].map((el) => el.textContent)).toEqual(["A?", "B?"]);
    // Fine-grained: the produced elements were not rebuilt for a text change.
    expect([...view.container.querySelectorAll(".row")]).toEqual(rows);
    expect([...view.container.querySelectorAll(".row b")]).toEqual(bolds);
    view.dispose();
  });

  it("keeps keyed row identity through a reorder, render-prop content included", () => {
    const view = mount(build(source).exports.App);
    const [first, second] = [...view.container.querySelectorAll(".row")];
    view.click("#reverse");
    const after = [...view.container.querySelectorAll(".row")];
    expect(after.map((el) => el.textContent)).toEqual(["B!", "A!"]);
    expect(after[0]).toBe(second);
    expect(after[1]).toBe(first);
    view.dispose();
  });

  it("re-materializes a row's callback content when its argument changes, like a when-branch", () => {
    const view = mount(build(source).exports.App);
    const [rowA] = [...view.container.querySelectorAll(".row")];
    const boldA = rowA.querySelector("b");
    view.click("#rename");
    const nextRowA = [...view.container.querySelectorAll(".row")][0];
    expect(nextRowA).toBe(rowA);
    expect(nextRowA.textContent).toBe("AA!");
    // The argument changed, so the callee re-invoked the callback for that row.
    expect(nextRowA.querySelector("b")).not.toBe(boldA);
    view.dispose();
  });
});

describe("render props on a React island", () => {
  const source = `
    function Table({ items, renderItem, stuck }) {
      while (stuck) {}
      return <ul id="tbl">{items.map((item) => <li key={item} className="row">{renderItem(item)}</li>)}</ul>;
    }
    function App() {
      const [n, setN] = useState(0);
      return (
        <div>
          <button id="bump" onClick={() => setN(n + 1)}>+</button>
          <Table items={["x", "y"]} renderItem={(item) => <b>{item}:{n}</b>} />
        </div>
      );
    }
  `;

  it("islands the callee and claims the callback, with no jsx refusals", () => {
    const { report, diagnostics } = build(source);
    expect(report).toEqual([
      { name: "Table", kind: "component", mode: "bailout" },
      { name: "App", kind: "component", mode: "native" },
    ]);
    expect(diagnostics.map((d) => d.code)).not.toContain("jsx-in-function");
  });

  it("hands React a callback whose result it can compose per row", async () => {
    const view = mount(build(source).exports.App);
    await tick(3);
    expect([...view.container.querySelectorAll(".row b")].map((el) => el.textContent)).toEqual(["x:0", "y:0"]);
    view.dispose();
  });

  it("updates the produced view fine-grained without re-rendering the island", async () => {
    const view = mount(build(source).exports.App);
    await tick(3);
    const bolds = [...view.container.querySelectorAll(".row b")];
    view.click("#bump");
    await tick(2);
    expect([...view.container.querySelectorAll(".row b")].map((el) => el.textContent)).toEqual(["x:1", "y:1"]);
    // The signal is read inside the produced view, not by the island's render
    // effect, so the update lands in place: same elements, new text.
    expect([...view.container.querySelectorAll(".row b")]).toEqual(bolds);
    view.dispose();
  });
});

describe("function-as-children render props", () => {
  it("claims a callback child of a compiled callee", () => {
    const { report, exports } = build(`
      function Provider({ children }) {
        return <div id="frame">{children(42)}</div>;
      }
      function App() {
        const [n, setN] = useState(0);
        return (
          <div>
            <button id="bump" onClick={() => setN(n + 1)}>+</button>
            <Provider>{(value) => <b id="v">{value}:{n}</b>}</Provider>
          </div>
        );
      }
    `);
    expect(report.map((r) => r.mode)).toEqual(["native", "native"]);
    const view = mount(exports.App);
    expect(view.find("#v").textContent).toBe("42:0");
    view.click("#bump");
    expect(view.find("#v").textContent).toBe("42:1");
    view.dispose();
  });

  it("hands React function-as-children it can call", async () => {
    const { report, exports } = build(`
      function Provider({ children, stuck }) {
        while (stuck) {}
        return <div id="frame">{children(42)}</div>;
      }
      function App() {
        const [n, setN] = useState(0);
        return (
          <div>
            <button id="bump" onClick={() => setN(n + 1)}>+</button>
            <Provider>{(value) => <b id="v">{value}:{n}</b>}</Provider>
          </div>
        );
      }
    `);
    expect(report.map((r) => r.mode)).toEqual(["bailout", "native"]);
    const view = mount(exports.App);
    await tick(3);
    expect(view.find("#v").textContent).toBe("42:0");
    view.click("#bump");
    await tick(2);
    expect(view.find("#v").textContent).toBe("42:1");
    view.dispose();
  });

  it("keeps refusing a function child of a host element", () => {
    const { report, diagnostics } = build(`
      function App() {
        return <div>{(x) => <b>{x}</b>}</div>;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.map((d) => d.code)).toContain("jsx-expression");
  });
});

describe("local JSX-returning helpers", () => {
  it("inlines a by-reference `.map(renderRow)` into the keyed list", () => {
    const { report, exports } = build(`
      function App() {
        const [items, setItems] = useState(["a", "b"]);
        const renderRow = (item) => <li key={item} className="row">{item}</li>;
        return (
          <div>
            <button id="reverse" onClick={() => setItems([...items].reverse())}>r</button>
            <ul>{items.map(renderRow)}</ul>
          </div>
        );
      }
    `);
    expect(report).toEqual([{ name: "App", kind: "component", mode: "native" }]);
    const view = mount(exports.App);
    const [first, second] = [...view.container.querySelectorAll(".row")];
    expect([first.textContent, second.textContent]).toEqual(["a", "b"]);
    view.click("#reverse");
    const after = [...view.container.querySelectorAll(".row")];
    expect(after.map((el) => el.textContent)).toEqual(["b", "a"]);
    // By-reference callbacks lower to the same keyed list an inline arrow does.
    expect(after[0]).toBe(second);
    expect(after[1]).toBe(first);
    view.dispose();
  });

  it("materializes a helper called from a view position, with live reads inside", () => {
    const { report, exports } = build(`
      function App() {
        const [n, setN] = useState(1);
        const renderBadge = (label) => <b className="badge">{label}:{n}</b>;
        return (
          <p>
            <button id="bump" onClick={() => setN(n + 1)}>+</button>
            {renderBadge("hits")}
          </p>
        );
      }
    `);
    expect(report).toEqual([{ name: "App", kind: "component", mode: "native" }]);
    const view = mount(exports.App);
    expect(view.find(".badge").textContent).toBe("hits:1");
    const badge = view.find(".badge");
    view.click("#bump");
    expect(view.find(".badge").textContent).toBe("hits:2");
    expect(view.find(".badge")).toBe(badge);
    view.dispose();
  });

  it("claims a function declaration helper the same way", () => {
    const { report, exports } = build(`
      function App({ items }) {
        function renderRow(item) {
          const shout = item.toUpperCase();
          return <li key={item} className="row">{shout}</li>;
        }
        return <ul>{items.map(renderRow)}</ul>;
      }
    `);
    expect(report).toEqual([{ name: "App", kind: "component", mode: "native" }]);
    const view = mount(exports.App, { items: ["a", "b"] });
    expect([...view.container.querySelectorAll(".row")].map((el) => el.textContent)).toEqual(["A", "B"]);
    view.dispose();
  });

  it("refuses a helper that escapes into an opaque position, naming the rewrite", () => {
    const { report, diagnostics } = build(`
      function App() {
        const renderRow = (x) => <li>{x}</li>;
        return <ul>{transform(renderRow)}</ul>;
      }
      function transform(f) { return f("x"); }
    `);
    expect(report[0].mode).toBe("bailout");
    const refusal = diagnostics.find((d) => d.code === "jsx-in-function");
    expect(refusal).toBeDefined();
    expect(refusal!.message).toContain("view positions");
  });

  it("refuses a hook that owns markup", () => {
    const { diagnostics } = compileModule(`
      function useRow() {
        const renderRow = (x) => <li>{x}</li>;
        return { renderRow };
      }
      function App() {
        const { renderRow } = useRow();
        return <ul>{renderRow("a")}</ul>;
      }
    `);
    expect(diagnostics.map((d) => d.code)).toContain("jsx-in-function");
  });
});

describe("residual refusals name the supported rewrites", () => {
  it("names render props and helpers for JSX in an opaque call", () => {
    const { diagnostics } = build(`
      function App() {
        return <div>{wrap(<b>x</b>)}</div>;
      }
      function wrap(x) { return x; }
    `);
    const refusal = diagnostics.find((d) => d.code === "jsx-expression");
    expect(refusal).toBeDefined();
    expect(refusal!.message).toMatch(/render prop/);
    expect(refusal!.message).toMatch(/helper/);
  });

  it("keeps refusing JSX handed to a setter inside a handler", () => {
    const { diagnostics } = build(`
      function App() {
        const [modal, setModal] = useState(null);
        return <button onClick={() => setModal(<b>x</b>)}>{modal}</button>;
      }
    `);
    expect(diagnostics.map((d) => d.code)).toContain("jsx-in-function");
  });

  it("keeps refusing JSX pushed into a mutated collection", () => {
    const { diagnostics } = build(`
      function App({ items }) {
        const rows = [];
        items.forEach((item) => { rows.push(<li key={item}>{item}</li>); });
        return <ul>{rows}</ul>;
      }
    `);
    expect(diagnostics.some((d) => d.severity === "error")).toBe(true);
  });
});
