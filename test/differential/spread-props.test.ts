import { describe, expect, it } from "vitest";
import { differential } from "./engines.js";

/**
 * React-vs-FGR differential traces for spread and rest props (#41): merge
 * order in both directions, a rest record forwarded through a component
 * chain, handlers and controlled values arriving through spreads, and keys
 * appearing and disappearing through a conditional spread.
 */

describe("differential: spread and rest props", () => {
  it("merges static and spread attributes in source order, later-wins", async () => {
    const results = await differential(
      `
      function Field({ label, ...rest }) {
        return <label><b>{label}</b><input id="f" {...rest} className="from-static" /></label>;
      }
      function App() {
        const [n, setN] = useState(0);
        return (
          <div>
            <button id="bump" onClick={() => setN(n + 1)}>go</button>
            <Field label={"L" + n} className="from-rest" placeholder={"p" + n} data-fixed="k" />
            <input id="g" data-x="static-first" {...{ "data-x": "spread-wins", title: "t" }} />
          </div>
        );
      }
      `,
      async (engine) => {
        const read = () => {
          const f = engine.find("#f");
          const g = engine.find("#g");
          return [
            `f.class=${f.getAttribute("class")}`,
            `f.placeholder=${f.getAttribute("placeholder")}`,
            `f.data-fixed=${f.getAttribute("data-fixed")}`,
            `g.data-x=${g.getAttribute("data-x")}`,
            `g.title=${g.getAttribute("title")}`,
            `label=${engine.find("b").textContent}`,
          ];
        };
        const before = read();
        await engine.click("#bump");
        return { before, after: read() };
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react.after).toContain("f.placeholder=p1");
    expect(results.react.after).toContain("f.class=from-static");
  });

  it("keys appearing and disappearing through a conditional spread agree", async () => {
    const results = await differential(
      `
      function App() {
        const [on, setOn] = useState(false);
        return (
          <div>
            <button id="t" onClick={() => setOn(!on)}>t</button>
            <p id="p" {...(on ? { "data-x": "1", title: "up" } : { "data-y": "2" })}>x</p>
          </div>
        );
      }
      `,
      async (engine) => {
        const read = () => {
          const p = engine.find("#p");
          return `x=${p.getAttribute("data-x")} y=${p.getAttribute("data-y")} title=${p.getAttribute("title")}`;
        };
        const steps = [read()];
        await engine.click("#t");
        steps.push(read());
        await engine.click("#t");
        steps.push(read());
        return steps;
      },
    );
    expect(results.fgr).toEqual(results.react);
  });

  it("a controlled input driven through a forwarded rest round-trips identically", async () => {
    const results = await differential(
      `
      function Inner(props) {
        return <input id="i" {...props} />;
      }
      function Outer({ hint, ...rest }) {
        return <div><em id="hint">{hint}</em><Inner {...rest} /></div>;
      }
      function App() {
        const [v, setV] = useState("a");
        return <div><Outer hint={v} value={v} onChange={(e) => { record("change:" + e.target.value); setV(e.target.value); }} /><p id="out">{v}</p></div>;
      }
      `,
      async (engine, trace) => {
        const input = engine.find("#i") as HTMLInputElement;
        const proto = Object.getPrototypeOf(input);
        await engine.act(async () => {
          Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, "ab");
          input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        return {
          trace: trace.take(),
          out: engine.find("#out").textContent,
          hint: engine.find("#hint").textContent,
          value: (engine.find("#i") as HTMLInputElement).value,
        };
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react.trace).toEqual(["change:ab"]);
  });

  it("handlers replaced through a spread call the newest implementation, as React does", async () => {
    const results = await differential(
      `
      function Btn(props) {
        return <button id="b" {...props} />;
      }
      function App() {
        const [phase, setPhase] = useState("a");
        const rest = { onClick: () => { record("hit:" + phase); setPhase(phase + "+"); }, children: "go" };
        return <div><Btn {...rest} /><p id="phase">{phase}</p></div>;
      }
      `,
      async (engine, trace) => {
        await engine.click("#b");
        await engine.click("#b");
        return { trace: trace.take(), phase: engine.find("#phase").textContent };
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react.trace).toEqual(["hit:a", "hit:a+"]);
  });
});
