import { describe, expect, it } from "vitest";
import { differential } from "./engines.js";

/**
 * React-vs-FGR differential traces for spread and rest props (#41): merge
 * order in both directions, a rest record forwarded through a component
 * chain, handlers and controlled values arriving through spreads, and keys
 * appearing and disappearing through a conditional spread. Read-and-forward
 * wrappers (#55) join them: a static-key read off the rest binding must agree
 * with React in the DOM and in effect re-runs, including for a key that comes
 * and goes.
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

  it("a wrapper that reads one rest key and forwards the remainder agrees", async () => {
    const results = await differential(
      `
      function Textarea(props) {
        return <textarea {...props} />;
      }
      function TextArea({ name, ...otherProps }) {
        useEffect(() => {
          record("init:" + name + ":" + String(otherProps.defaultValue ?? otherProps.value));
        }, [name, otherProps.defaultValue, otherProps.value]);
        return <Textarea {...otherProps} id={otherProps.id ?? name} name={name} />;
      }
      function App() {
        const [dv, setDv] = useState("seed");
        const [ph, setPh] = useState("hint");
        return (
          <div>
            <button id="dv" onClick={() => setDv("changed")}>dv</button>
            <button id="ph" onClick={() => setPh("other")}>ph</button>
            <TextArea name="body" defaultValue={dv} placeholder={ph} aria-label="notes" />
          </div>
        );
      }
      `,
      async (engine, trace) => {
        const read = () => {
          const t = engine.find("textarea");
          return [
            `id=${t.getAttribute("id")}`,
            `name=${t.getAttribute("name")}`,
            `placeholder=${t.getAttribute("placeholder")}`,
            `aria=${t.getAttribute("aria-label")}`,
          ];
        };
        const steps = [{ dom: read(), trace: trace.take() }];
        await engine.click("#ph");
        steps.push({ dom: read(), trace: trace.take() });
        await engine.click("#dv");
        steps.push({ dom: read(), trace: trace.take() });
        return steps;
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react[0].trace).toEqual(["init:body:seed"]);
    expect(results.react[0].dom).toContain("id=body");
    expect(results.react[2].trace).toEqual(["init:body:changed"]);
  });

  it("a rest key that appears and disappears reads undefined on both engines", async () => {
    const results = await differential(
      `
      function Field({ name, ...rest }) {
        return <p id="p" {...rest}>{String(rest.title)}|{String(rest["aria-label"])}</p>;
      }
      function App() {
        const [on, setOn] = useState(false);
        return (
          <div>
            <button id="t" onClick={() => setOn(!on)}>t</button>
            <Field name="n" {...(on ? { title: "up", "aria-label": "shown" } : {})} />
          </div>
        );
      }
      `,
      async (engine) => {
        const read = () => `${engine.find("#p").textContent} title=${engine.find("#p").getAttribute("title")}`;
        const steps = [read()];
        await engine.click("#t");
        steps.push(read());
        await engine.click("#t");
        steps.push(read());
        return steps;
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react[0]).toContain("undefined|undefined");
    expect(results.react[1]).toContain("up|shown");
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
