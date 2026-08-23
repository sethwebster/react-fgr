import { describe, expect, it } from "vitest";
import { differential } from "./engines.js";

/**
 * React-vs-FGR differential traces for dynamic component tags (#44): a
 * computed tag switching element types after mount, effect lifecycles across
 * a component-arm flip, and the `as`-prop dispatch — string values, the
 * default, and element semantics through the dispatch. React is the oracle:
 * changing the resolved tag remounts the subtree.
 */

describe("differential: dynamic component tags", () => {
  it("a computed string tag switches element type and remounts, as React does", async () => {
    const results = await differential(
      `
      function App() {
        const [fancy, setFancy] = useState(false);
        const [n, setN] = useState(0);
        const Tag = fancy ? "a" : "button";
        return (
          <div>
            <button id="flip" onClick={() => setFancy(!fancy)}>flip</button>
            <button id="bump" onClick={() => setN(n + 1)}>bump</button>
            <Tag id="t" data-n={n}>{"v" + n}</Tag>
          </div>
        );
      }
      `,
      async (engine) => {
        const read = () => {
          const el = engine.find("#t");
          return `${el.tagName}:${el.getAttribute("data-n")}:${el.textContent}`;
        };
        const steps = [read()];
        await engine.click("#bump");
        steps.push(read());
        await engine.click("#flip");
        steps.push(read());
        await engine.click("#bump");
        steps.push(read());
        await engine.click("#flip");
        steps.push(read());
        return steps;
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual(["BUTTON:0:v0", "BUTTON:1:v1", "A:1:v1", "A:2:v2", "BUTTON:2:v2"]);
  });

  it("a component-arm flip runs React's unmount/mount lifecycle", async () => {
    const results = await differential(
      `
      function Red() {
        useEffect(() => {
          record("setup:red");
          return () => record("cleanup:red");
        }, []);
        return <p id="p">red</p>;
      }
      function Blue() {
        useEffect(() => {
          record("setup:blue");
          return () => record("cleanup:blue");
        }, []);
        return <em id="p">blue</em>;
      }
      function App() {
        const [hot, setHot] = useState(true);
        const Tag = hot ? Red : Blue;
        return (
          <div>
            <button id="flip" onClick={() => setHot(!hot)}>flip</button>
            <Tag />
          </div>
        );
      }
      `,
      async (engine, trace) => {
        await engine.settle();
        const steps = [[...trace.take()], engine.find("#p").tagName];
        await engine.click("#flip");
        steps.push([...trace.take()], engine.find("#p").tagName);
        await engine.click("#flip");
        steps.push([...trace.take()], engine.find("#p").tagName);
        return steps;
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual([
      ["setup:red"],
      "P",
      ["cleanup:red", "setup:blue"],
      "EM",
      ["cleanup:blue", "setup:red"],
      "P",
    ]);
  });

  it("the as prop agrees with React: default, string value, and events through the dispatch", async () => {
    const results = await differential(
      `
      function Card({ as: Tag = "div", children }) {
        const [n, setN] = useState(0);
        return <Tag id="c" className={"k" + n} onClick={() => setN(n + 1)}>{children}{":" + n}</Tag>;
      }
      function App() {
        const [as, setAs] = useState(undefined);
        return (
          <div>
            <button id="mk" onClick={() => setAs("button")}>mk</button>
            <Card as={as}>body</Card>
          </div>
        );
      }
      `,
      async (engine) => {
        const read = () => {
          const el = engine.find("#c");
          return `${el.tagName}.${el.getAttribute("class")}:${el.textContent}`;
        };
        const steps = [read()];
        await engine.click("#c");
        steps.push(read());
        // Identity change: div -> button. The element remounts; Card's own
        // state survives, because the component instance did not move.
        await engine.click("#mk");
        steps.push(read());
        await engine.click("#c");
        steps.push(read());
        return steps;
      },
      // Card reports compat: the dispatch's island assumption is a named
      // semantic warning, not a native lowering.
      { islands: ["Card"] },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual(["DIV.k0:body:0", "DIV.k1:body:1", "BUTTON.k1:body:1", "BUTTON.k2:body:2"]);
  });
});
