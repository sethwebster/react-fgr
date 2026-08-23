import { describe, expect, it } from "vitest";
import { differential } from "./engines.js";

/**
 * React-vs-FGR differential traces for #42: render props on a compiled
 * callee, presence toggles inside the callback, and JSX assigned to locals.
 * React is the oracle: both engines must show the same content through
 * updates, reorders, and branch flips.
 */

describe("differential: render props and JSX locals", () => {
  it("invokes a render prop per row and updates through it", async () => {
    const results = await differential(
      `
      function List({ items, renderItem }) {
        return <ul id="list">{items.map((item) => <li key={item.id}>{renderItem(item)}</li>)}</ul>;
      }
      function App() {
        const [n, setN] = useState(0);
        const [items, setItems] = useState([{ id: 1, label: "a" }, { id: 2, label: "b" }]);
        return (
          <div>
            <button id="bump" onClick={() => setN(n + 1)}>+</button>
            <button id="flip" onClick={() => setItems([...items].reverse())}>r</button>
            <List items={items} renderItem={(item) => <b>{item.label}:{n}</b>} />
          </div>
        );
      }
      `,
      async (engine) => {
        const read = () => engine.find("#list").textContent;
        const initial = read();
        await engine.click("#bump");
        const bumped = read();
        await engine.click("#flip");
        const flipped = read();
        return { initial, bumped, flipped };
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({ initial: "a:0b:0", bumped: "a:1b:1", flipped: "b:1a:1" });
  });

  it("toggles presence and keyed identity inside callback-produced rows", async () => {
    const results = await differential(
      `
      function List({ items, renderItem }) {
        return <ul id="list">{items.map((item) => <li key={item}>{renderItem(item)}</li>)}</ul>;
      }
      function App() {
        const [sel, setSel] = useState("a");
        return (
          <div>
            <button id="pick" onClick={() => setSel("b")}>pick</button>
            <List items={["a", "b"]} renderItem={(item) => item === sel ? <b>[{item}]</b> : <i>{item}</i>} />
          </div>
        );
      }
      `,
      async (engine) => {
        const shape = () =>
          [...engine.find("#list").querySelectorAll("li")].map(
            (li) => `${li.firstElementChild?.tagName}:${li.textContent}`,
          );
        const initial = shape();
        await engine.click("#pick");
        return { initial, picked: shape() };
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({
      initial: ["B:[a]", "I:b"],
      picked: ["I:a", "B:[b]"],
    });
  });

  it("renders JSX assigned to a const identically, single and multiple uses", async () => {
    const results = await differential(
      `
      function App() {
        const [title, setTitle] = useState("first");
        const header = <h1 id="h">{title}</h1>;
        const icon = <i className="icon">!</i>;
        return (
          <div id="root">
            <button id="retitle" onClick={() => setTitle("second")}>t</button>
            {header}
            <span>{icon}</span>
            <span>{icon}</span>
          </div>
        );
      }
      `,
      async (engine) => {
        const read = () => ({
          title: engine.find("#h").textContent,
          icons: [...engine.find("#root").querySelectorAll(".icon")].map((el) => el.textContent),
        });
        const initial = read();
        await engine.click("#retitle");
        return { initial, retitled: read() };
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({
      initial: { title: "first", icons: ["!", "!"] },
      retitled: { title: "second", icons: ["!", "!"] },
    });
  });
});
