import * as React from "react";
import { describe, expect, it } from "vitest";
import { compile } from "../src/compiler/index.js";
import * as runtime from "../src/runtime/index.js";
import * as reactCompat from "../src/runtime/react.js";
import { renderToString } from "../src/runtime/server.js";
import { hydrate } from "../src/runtime/hydrate.js";

/**
 * Hydration claims server text in evaluation order, so evaluation order must be
 * document order. The emitter used to fuse same-dependency slots globally —
 * slots 0 and 2 of a row evaluated together, then the computed slot 1 after —
 * and the claims walked the markup out of order: the mismatch reported values
 * that were both present and both correct. Found by the Next store's market
 * grid, whose every row has that shape.
 */

const injected = { ...runtime, ...reactCompat, React };

function build(source: string) {
  const result = compile(source, { inject: true, hydratable: true });
  const names = [...result.ir.components.map((c) => c.name), ...result.ir.hooks.map((h) => h.name)];
  return new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`)(injected) as Record<string, any>;
}

function roundTrip(source: string) {
  const exports = build(source);
  const html = renderToString(() => exports.App({}));
  const container = document.createElement("div");
  document.body.appendChild(container);
  container.innerHTML = html;
  const dispose = hydrate(() => exports.App({}), container);
  return { container, dispose };
}

describe("claim order survives slot fusion", () => {
  it("hydrates a computed slot between two same-dependency slots", () => {
    const { container, dispose } = roundTrip(`
      function Row({ item }) {
        const change = item.p - item.o;
        return <p><b>{item.id}</b><b>{change.toFixed(2)}</b><b>{item.b.toFixed(2)}</b></p>;
      }
      function App() {
        const [item] = useState({ id: 1, o: 314.95, p: 312.59, b: 312.56 });
        return <div><Row item={item} /></div>;
      }
    `);
    expect(container.textContent).toBe("1-2.36312.56");
    dispose();
  });

  it("hydrates the market-grid row shape and updates after adoption", async () => {
    const { container, dispose } = roundTrip(`
      function Row({ item, onSelect }) {
        const change = item.p - item.o;
        const d = change >= 0 ? "up" : "down";
        return (
          <tr className={item.sel ? "danger" : ""} data-direction={d}>
            <td className="rn">{item.id}</td>
            <td className="sym"><a onClick={() => onSelect(item.id)}>{item.sym}</a></td>
            <td className={"n p " + d}>{item.p.toFixed(2)}</td>
            <td className={"n " + d}>{change.toFixed(2)}</td>
            <td className={"n " + d}>{(change / item.o * 100).toFixed(2)}%</td>
            <td className="n depth">{item.b.toFixed(2)}</td>
          </tr>
        );
      }
      function App() {
        const [selected, setSelected] = useState(0);
        const [rows] = useState([
          { id: 1, sym: "ALTG", o: 314.95, p: 312.59, b: 312.56 },
          { id: 2, sym: "BRKX", o: 100.0, p: 101.5, b: 101.4 },
        ]);
        return (
          <table><tbody>
            {rows.map((item) => <Row key={item.id} item={{ ...item, sel: item.id === selected }} onSelect={setSelected} />)}
          </tbody></table>
        );
      }
    `);
    const rows = container.querySelectorAll("tr");
    expect(rows.length).toBe(2);
    expect(rows[0].textContent).toBe("1ALTG312.59-2.36-0.75%312.56");

    // Adopted, and alive: selection flips the class on the adopted nodes.
    (container.querySelector("tr a") as HTMLElement).dispatchEvent(new Event("click", { bubbles: true }));
    await new Promise((settle) => setTimeout(settle, 0));
    expect(container.querySelectorAll("tr")[0].className).toBe("danger");
    dispose();
  });
});

describe("claim order survives an eager sibling after a lazy slot", () => {
  it("hydrates a fragment whose conditional precedes a compiled component call", async () => {
    // The store's /expand shape (issue #36): `{open && <div/>}` then a
    // compiled sibling. The component call used to claim its <button> during
    // array construction, before the conditional's lazily-claimed marker —
    // "expected <button>, found comment". Islands masked this; a direct
    // compiled call must defer behind the slot instead.
    const { container, dispose } = roundTrip(`
      function ReadMore({ onClick, children }) {
        return <button data-testid="read-more" onClick={onClick}>{children}</button>;
      }
      function App() {
        const [open, setOpen] = useState(false);
        return (
          <>
            {open && <div className="body">body</div>}
            <ReadMore onClick={() => setOpen(!open)}>{open ? "less" : "more"}</ReadMore>
          </>
        );
      }
    `);
    const button = container.querySelector("[data-testid=read-more]") as HTMLElement;
    expect(button.textContent).toBe("more");

    // Adopted and alive: the toggle reveals the conditional and flips the label.
    button.dispatchEvent(new Event("click", { bubbles: true }));
    await new Promise((settle) => setTimeout(settle, 0));
    expect(container.querySelector(".body")?.textContent).toBe("body");
    expect(container.querySelector("[data-testid=read-more]")?.textContent).toBe("less");
    dispose();
  });
});

describe("render-prop views claim at materialize position (#42)", () => {
  it("hydrates rows a compiled render prop produced, and they stay alive", async () => {
    // The callback is a value at construction; its views exist only once the
    // callee's row slot materializes them, so the claims walk the server
    // markup in document order like any other slot content.
    const { container, dispose } = roundTrip(`
      function List({ items, renderItem }) {
        return <ul>{items.map((item) => <li key={item.id}>{renderItem(item)}</li>)}</ul>;
      }
      function App() {
        const [suffix, setSuffix] = useState("!");
        const [items] = useState([{ id: 1, label: "a" }, { id: 2, label: "b" }]);
        return (
          <div>
            <button id="s" onClick={() => setSuffix("?")}>s</button>
            <List items={items} renderItem={(item) => <b>{item.label}{suffix}</b>} />
          </div>
        );
      }
    `);
    const rows = container.querySelectorAll("li");
    expect(rows.length).toBe(2);
    expect(container.querySelector("ul")?.textContent).toBe("a!b!");

    // Adopted, not rebuilt: the update lands on the server's own elements.
    const adopted = container.querySelector("li b");
    (container.querySelector("#s") as HTMLElement).dispatchEvent(new Event("click", { bubbles: true }));
    await new Promise((settle) => setTimeout(settle, 0));
    expect(container.querySelector("ul")?.textContent).toBe("a?b?");
    expect(container.querySelector("li b")).toBe(adopted);
    dispose();
  });

  it("hydrates a JSX const inlined after a lazy slot", async () => {
    // A view local inlines as its use position's view, so it defers behind an
    // earlier conditional slot exactly as the written-out element would.
    const { container, dispose } = roundTrip(`
      function App() {
        const [open, setOpen] = useState(false);
        const footer = <p id="footer">end</p>;
        return (
          <div>
            {open && <div className="body">body</div>}
            <button id="t" onClick={() => setOpen(!open)}>t</button>
            {footer}
          </div>
        );
      }
    `);
    expect(container.querySelector("#footer")?.textContent).toBe("end");
    (container.querySelector("#t") as HTMLElement).dispatchEvent(new Event("click", { bubbles: true }));
    await new Promise((settle) => setTimeout(settle, 0));
    expect(container.querySelector(".body")?.textContent).toBe("body");
    expect(container.querySelector("#footer")?.textContent).toBe("end");
    dispose();
  });
});

describe("inline IIFE views claim at materialize position (#57)", () => {
  it("hydrates an IIFE's guard branch and keeps the adopted nodes alive", async () => {
    // The IIFE frame is gone by lowering: what claims is the `when` the guard
    // became, in the slot it occupies, exactly as a written-out conditional in
    // the same position would.
    const { container, dispose } = roundTrip(`
      function App() {
        const [body, setBody] = useState("one two three four");
        return (
          <form>
            <button id="shrink" onClick={() => setBody("one")}>-</button>
            {(() => {
              const count = body.split(" ").length;
              const remaining = 6 - count;
              if (count >= 4) return <div id="warn">{remaining} words remaining</div>;
              return null;
            })()}
          </form>
        );
      }
    `);
    expect(container.querySelector("#warn")?.textContent).toBe("2 words remaining");
    const adopted = container.querySelector("#warn");

    // Adopted, not rebuilt: the guard flips on the server's own markup.
    (container.querySelector("#shrink") as HTMLElement).dispatchEvent(new Event("click", { bubbles: true }));
    await new Promise((settle) => setTimeout(settle, 0));
    expect(container.querySelector("#warn")).toBeNull();
    expect(adopted).not.toBeNull();
    dispose();
  });

  it("hydrates an IIFE sitting behind a lazy conditional slot", async () => {
    // The scope wrapper an IIFE's leading `const`s produce runs when the view
    // it carries would have been built, so it defers behind the earlier
    // conditional's marker like any other eager child.
    const { container, dispose } = roundTrip(`
      function App() {
        const [open, setOpen] = useState(false);
        return (
          <div>
            {open && <div className="body">body</div>}
            <button id="t" onClick={() => setOpen(!open)}>t</button>
            {(() => {
              const label = "end";
              return <p id="footer">{label}</p>;
            })()}
          </div>
        );
      }
    `);
    expect(container.querySelector("#footer")?.textContent).toBe("end");
    const adopted = container.querySelector("#footer");
    (container.querySelector("#t") as HTMLElement).dispatchEvent(new Event("click", { bubbles: true }));
    await new Promise((settle) => setTimeout(settle, 0));
    expect(container.querySelector(".body")?.textContent).toBe("body");
    expect(container.querySelector("#footer")).toBe(adopted);
    dispose();
  });
});

describe("claim order inside a component's children array", () => {
  it("hydrates a conditional before a compiled call in children", async () => {
    // Same family one level down: the children array claims when its thunk
    // runs, and the compiled call used to claim during array construction,
    // ahead of the leading conditional's marker.
    const { container, dispose } = roundTrip(`
      function Inner() { return <button>inner</button>; }
      function Wrap({ children }) { return <section>{children}</section>; }
      function App() {
        const [open, setOpen] = useState(false);
        return (
          <Wrap>
            {open && <div className="body">body</div>}
            <Inner />
          </Wrap>
        );
      }
    `);
    expect(container.querySelector("button")?.textContent).toBe("inner");
    dispose();
  });
});

describe("local helpers keep their adopted subtree (#101)", () => {
  it("claims a helper after a lazy sibling and retains its image on refresh", async () => {
    const exports = build(`
      function Avatar({ item }) { return <img src={item.url} alt={item.label} />; }
      function App() {
        const [item, setItem] = useState({ url: "/avatar.png", label: "A" });
        const contents = (item, show = true) => <>{show && <b>{item.label}</b>}<Avatar item={item} /></>;
        return <div>
          <button onClick={() => setItem({ ...item, label: "B" })}>refresh</button>
          {item.label && <i>before</i>}
          {contents(item)}
          <em>after</em>
        </div>;
      }
    `);
    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = renderToString(() => exports.App({}));
    const image = container.querySelector("img");
    const dispose = hydrate(() => exports.App({}), container);
    try {
      expect(container.querySelector("img")).toBe(image);
      container.querySelector("button")!.dispatchEvent(new Event("click", { bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(container.querySelector("img")).toBe(image);
      expect(image?.getAttribute("alt")).toBe("B");
      expect(container.querySelector("b")?.textContent).toBe("B");
      expect(container.querySelector("em")?.textContent).toBe("after");
    } finally {
      dispose();
      container.remove();
    }
  });
});
