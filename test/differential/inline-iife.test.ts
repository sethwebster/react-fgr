import { describe, expect, it } from "vitest";
import { differential } from "./engines.js";

/**
 * React-vs-FGR differential traces for #57: an inline IIFE in a view position.
 * React runs the arrow on every render; FGR removes the frame and lowers the
 * body as a guard tree. React is the oracle — branch flips, presence toggles,
 * and per-row IIFEs must show the same content through every update.
 */

describe("differential: inline IIFEs in view position", () => {
  it("agrees on the field word-count shape as the guard crosses", async () => {
    const results = await differential(
      `
      function App() {
        const [body, setBody] = useState("one two three");
        return (
          <div>
            <button id="grow" onClick={() => setBody(body + " more")}>+</button>
            <button id="shrink" onClick={() => setBody("one")}>-</button>
            <section id="out">
              {(() => {
                const count = body.split(" ").length;
                const remaining = 6 - count;
                if (count >= 4) {
                  return <div className={remaining > 1 ? "ok" : "low"}>{remaining} words remaining</div>;
                }
                return null;
              })()}
            </section>
          </div>
        );
      }
      `,
      async (engine) => {
        const read = () => {
          const out = engine.find("#out");
          const child = out.firstElementChild;
          return { text: out.textContent, tag: child?.tagName ?? null, cls: child?.className ?? null };
        };
        const initial = read();
        await engine.click("#grow");
        const shown = read();
        await engine.click("#grow");
        const low = read();
        await engine.click("#shrink");
        return { initial, shown, low, hidden: read() };
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({
      initial: { text: "", tag: null, cls: null },
      shown: { text: "2 words remaining", tag: "DIV", cls: "ok" },
      low: { text: "1 words remaining", tag: "DIV", cls: "low" },
      hidden: { text: "", tag: null, cls: null },
    });
  });

  it("agrees on a switch inside the IIFE across every arm", async () => {
    const results = await differential(
      `
      function App() {
        const [state, setState] = useState("a");
        return (
          <div>
            <button id="b" onClick={() => setState("b")}>b</button>
            <button id="z" onClick={() => setState("z")}>z</button>
            <section id="out">
              {(() => {
                switch (state) {
                  case "a": return <p>alpha</p>;
                  case "b": { const tail = "!"; return <em>beta{tail}</em>; }
                  default: return null;
                }
              })()}
            </section>
          </div>
        );
      }
      `,
      async (engine) => {
        const read = () => {
          const child = engine.find("#out").firstElementChild;
          return `${child?.tagName ?? "-"}:${child?.textContent ?? ""}`;
        };
        const initial = read();
        await engine.click("#b");
        const beta = read();
        await engine.click("#z");
        return { initial, beta, fallback: read() };
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({ initial: "P:alpha", beta: "EM:beta!", fallback: "-:" });
  });

  it("agrees on per-row IIFEs when the rows' values move", async () => {
    const results = await differential(
      `
      function App() {
        const [items, setItems] = useState([{ id: 1, n: 3 }, { id: 2, n: 9 }]);
        return (
          <div>
            <button id="bump" onClick={() => setItems(items.map((i) => ({ id: i.id, n: i.n + 4 })))}>+</button>
            <ul id="list">
              {items.map((item) => (
                <li key={item.id}>
                  {(() => {
                    const doubled = item.n * 2;
                    if (doubled > 10) return <b>big:{doubled}</b>;
                    return <i>small:{doubled}</i>;
                  })()}
                </li>
              ))}
            </ul>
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
        await engine.click("#bump");
        return { initial, bumped: shape() };
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({
      initial: ["I:small:6", "B:big:18"],
      bumped: ["B:big:14", "B:big:26"],
    });
  });
});
