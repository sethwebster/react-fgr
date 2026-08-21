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
