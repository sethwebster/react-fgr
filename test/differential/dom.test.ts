import { describe, expect, it } from "vitest";
import { differential } from "./engines.js";

/**
 * React-vs-FGR differential traces for host-element lowering: namespaces,
 * event naming and phases, delegated `currentTarget`, reactive handler
 * selection, and `&&` rendering of a falsy left operand.
 */

describe("differential: DOM lowering", () => {
  it("creates svg descendants in the SVG namespace and foreignObject content in HTML", async () => {
    const results = await differential(
      `
      function App() {
        return (
          <svg id="root" viewBox="0 0 10 10">
            <g id="group"><circle id="dot" r="1" /></g>
            <foreignObject id="fo"><div id="html"><span id="deep" /></div></foreignObject>
          </svg>
        );
      }
      `,
      async (engine) =>
        ["#root", "#group", "#dot", "#fo", "#html", "#deep"].map((id) => `${id}=${engine.find(id).namespaceURI}`),
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual([
      "#root=http://www.w3.org/2000/svg",
      "#group=http://www.w3.org/2000/svg",
      "#dot=http://www.w3.org/2000/svg",
      "#fo=http://www.w3.org/2000/svg",
      "#html=http://www.w3.org/1999/xhtml",
      "#deep=http://www.w3.org/1999/xhtml",
    ]);
  });

  it("maps onDoubleClick to dblclick and runs Capture handlers before bubbling ones", async () => {
    const results = await differential(
      `
      function App() {
        return (
          <div id="outer"
            onClickCapture={() => record("outer:capture")}
            onClick={() => record("outer:bubble")}
            onDoubleClick={() => record("outer:dbl")}>
            <button id="inner"
              onClickCapture={() => record("inner:capture")}
              onClick={() => record("inner:bubble")}
              onDoubleClick={() => record("inner:dbl")}>x</button>
          </div>
        );
      }
      `,
      async (engine, trace) => {
        await engine.click("#inner");
        const click = trace.take();
        await engine.act(() => {
          engine.find("#inner").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
        });
        const dbl = trace.take();
        return { click, dbl };
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({
      click: ["outer:capture", "inner:capture", "inner:bubble", "outer:bubble"],
      dbl: ["inner:dbl", "outer:dbl"],
    });
  });

  it("gives each delegated handler its own element as currentTarget", async () => {
    const results = await differential(
      `
      function App() {
        return (
          <div id="outer" onClick={(e) => record("outer:" + e.currentTarget.id + ":" + e.target.id)}>
            <button id="inner" onClick={(e) => record("inner:" + e.currentTarget.id + ":" + e.target.id)}>x</button>
          </div>
        );
      }
      `,
      async (engine, trace) => {
        await engine.click("#inner");
        return trace.take();
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual(["inner:inner:inner", "outer:outer:inner"]);
  });

  it("exposes the underlying native event through React's nativeEvent field", async () => {
    const results = await differential(
      `
      function App() {
        return (
          <section>
            <input
              id="composer"
              onKeyDown={(event) => record(
                event.nativeEvent.type + ":" +
                event.nativeEvent.isComposing
              )}
            />
            <img id="asset" onLoad={(event) => record(event.nativeEvent.type)} />
          </section>
        );
      }
      `,
      async (engine, trace) => {
        await engine.act(() => {
          engine.find("#composer").dispatchEvent(new KeyboardEvent("keydown", {
            bubbles: true,
            isComposing: true,
          }));
          engine.find("#asset").dispatchEvent(new Event("load"));
        });
        return trace.take();
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual(["keydown:true", "load"]);
  });

  it("re-reads a reactive handler selection on every event", async () => {
    const results = await differential(
      `
      function App() {
        const [flip, setFlip] = useState(false);
        const a = useCallback(() => record("a"), []);
        const b = useCallback(() => record("b"), []);
        return (
          <div>
            <button id="toggle" onClick={() => setFlip(!flip)}>toggle</button>
            <button id="target" onClick={flip ? b : a}>go</button>
          </div>
        );
      }
      `,
      async (engine, trace) => {
        await engine.click("#target");
        await engine.click("#toggle");
        await engine.click("#target");
        await engine.click("#toggle");
        await engine.click("#target");
        return trace.take();
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual(["a", "b", "a"]);
  });

  it("renders the falsy left operand of && when it is a number, and nothing when it is not", async () => {
    const results = await differential(
      `
      function App() {
        const [items, setItems] = useState([]);
        const [label, setLabel] = useState("");
        return (
          <div>
            <button id="add" onClick={() => setItems([...items, items.length])}>add</button>
            <button id="clear" onClick={() => setItems([])}>clear</button>
            <button id="name" onClick={() => setLabel("named")}>name</button>
            <section id="count">{items.length && <ul>{items.map((item) => <li key={item}>{item}</li>)}</ul>}</section>
            <section id="label">{label && <b>{label}</b>}</section>
            <section id="flag">{items.length > 0 && <i>some</i>}</section>
          </div>
        );
      }
      `,
      async (engine) => {
        const snapshot = () => ({
          count: engine.find("#count").innerHTML,
          label: engine.find("#label").innerHTML,
          flag: engine.find("#flag").innerHTML,
        });
        const empty = snapshot();
        await engine.click("#add");
        await engine.click("#name");
        const filled = snapshot();
        await engine.click("#clear");
        const cleared = snapshot();
        return { empty, filled, cleared };
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react.empty).toEqual({ count: "0", label: "", flag: "" });
    expect(results.react.filled).toEqual({ count: "<ul><li>0</li></ul>", label: "<b>named</b>", flag: "<i>some</i>" });
    expect(results.react.cleared).toEqual({ count: "0", label: "<b>named</b>", flag: "" });
  });
});
