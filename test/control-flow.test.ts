import * as React from "react";
import { describe, expect, it } from "vitest";
import { build, mount } from "./harness.js";
import { compile } from "../src/compiler/index.js";
import * as runtime from "../src/runtime/index.js";
import * as reactCompat from "../src/runtime/react.js";
import { renderToString } from "../src/runtime/server.js";
import { hydrate } from "../src/runtime/hydrate.js";

/**
 * Extended control flow in unit bodies (#43): a body is a guard tree — early
 * returns and returning switches over an unconditional prefix — lowered onto
 * the existing `when`/`match`/`each` primitives. Hook calls stay legal only in
 * the prefix, exactly React's rules-of-hooks line, and a conditional hook call
 * refuses under its own code. What these tests hold is external behavior:
 * which branch renders, what happens when the selection changes, effect and
 * cleanup order across switches, and hydration by adoption.
 */

describe("guard ladders in components", () => {
  const source = `
    function Gate({ state }) {
      if (state === "loading") return <p id="l">loading</p>;
      if (state === "error") return <p id="e">failed</p>;
      return <p id="r">ready</p>;
    }
    function App() {
      const [state, setState] = useState("loading");
      return (
        <div>
          <button id="err" onClick={() => setState("error")}>e</button>
          <button id="ok" onClick={() => setState("ready")}>r</button>
          <Gate state={state} />
        </div>
      );
    }
  `;

  it("compiles native and renders the first passing guard", () => {
    const { exports, report } = build(source);
    expect(report).toContainEqual({ name: "Gate", kind: "component", mode: "native" });
    const view = mount(exports.App);
    expect(view.find("#l").textContent).toBe("loading");
    view.dispose();
  });

  it("switches branches as guards flip, in ladder order", () => {
    const { exports } = build(source);
    const view = mount(exports.App);
    view.click("#err");
    expect(view.find("#e").textContent).toBe("failed");
    expect(view.container.querySelector("#l")).toBeNull();
    view.click("#ok");
    expect(view.find("#r").textContent).toBe("ready");
    view.dispose();
  });

  it("keeps the branch's DOM when an update does not change the selection", () => {
    const { exports } = build(`
      function Gate({ count }) {
        if (count < 0) return <p>negative</p>;
        return <p id="v">{count}</p>;
      }
      function App() {
        const [count, setCount] = useState(0);
        return <div><button onClick={() => setCount(count + 1)}>+</button><Gate count={count} /></div>;
      }
    `);
    const view = mount(exports.App);
    const node = view.find("#v");
    view.click("button");
    expect(view.find("#v").textContent).toBe("1");
    expect(view.find("#v")).toBe(node);
    view.dispose();
  });

  it("supports statements between guards, evaluated only past them", () => {
    const { exports, report } = build(`
      function Gate({ user }) {
        if (!user) return <p id="anon">sign in</p>;
        const name = user.name.toUpperCase();
        if (!name.length) return <p>unnamed</p>;
        return <p id="hi">{name}</p>;
      }
      function App() {
        const [user, setUser] = useState(null);
        return <div><button onClick={() => setUser({ name: "ada" })}>in</button><Gate user={user} /></div>;
      }
    `);
    expect(report).toContainEqual({ name: "Gate", kind: "component", mode: "native" });
    const view = mount(exports.App);
    // user is null: the derived name must not evaluate (it would throw).
    expect(view.find("#anon").textContent).toBe("sign in");
    view.click("button");
    expect(view.find("#hi").textContent).toBe("ADA");
    view.dispose();
  });
});

describe("branch-local computation", () => {
  it("lowers consts inside a returning branch, scoped to it and reactive", () => {
    const { exports, report } = build(`
      function Badge({ user }) {
        if (user) {
          const initials = user.name.slice(0, 2).toUpperCase();
          return <span id="b">{initials}</span>;
        }
        return <span id="anon">?</span>;
      }
      function App() {
        const [user, setUser] = useState({ name: "ada" });
        return <div><button onClick={() => setUser({ name: "grace" })}>n</button><Badge user={user} /></div>;
      }
    `);
    expect(report).toContainEqual({ name: "Badge", kind: "component", mode: "native" });
    const view = mount(exports.App);
    expect(view.find("#b").textContent).toBe("AD");
    view.click("button");
    // Same branch, new value: the branch const recomputes without remounting.
    expect(view.find("#b").textContent).toBe("GR");
    view.dispose();
  });

  it("lowers an if/else where both sides return", () => {
    const { exports, report } = build(`
      function Toggle({ on }) {
        if (on) {
          const label = "yes";
          return <em id="y">{label}</em>;
        } else {
          return <em id="n">no</em>;
        }
      }
      function App() {
        const [on, setOn] = useState(false);
        return <div><button onClick={() => setOn(!on)}>t</button><Toggle on={on} /></div>;
      }
    `);
    expect(report).toContainEqual({ name: "Toggle", kind: "component", mode: "native" });
    const view = mount(exports.App);
    expect(view.find("#n").textContent).toBe("no");
    view.click("button");
    expect(view.find("#y").textContent).toBe("yes");
    view.dispose();
  });

  it("lowers an else that returns while the then-side continues", () => {
    const { exports, report } = build(`
      function Gate({ ready, value }) {
        if (ready) {
          // falls through
        } else {
          return <p id="w">waiting</p>;
        }
        const doubled = value * 2;
        return <p id="d">{doubled}</p>;
      }
      function App() {
        const [ready, setReady] = useState(false);
        return <div><button onClick={() => setReady(true)}>go</button><Gate ready={ready} value={21} /></div>;
      }
    `);
    expect(report).toContainEqual({ name: "Gate", kind: "component", mode: "native" });
    const view = mount(exports.App);
    expect(view.find("#w").textContent).toBe("waiting");
    view.click("button");
    expect(view.find("#d").textContent).toBe("42");
    view.dispose();
  });
});

describe("guard ladders in hooks", () => {
  // The field repro's shape: useWordCountWarmth at letterstopushkin — a hook
  // whose branch does more than return, deriving between guards, returning a
  // different value per branch. Pinned because v0.2.22 and earlier silently
  // dropped the guard and always returned the final branch.
  const warmth = `
    function useWordCountWarmth(text) {
      const count = text.trim() ? text.trim().split(/\\s+/).length : 0;
      if (count < 3) return "cold";
      const ratio = count / 10;
      if (ratio < 1) return "warm";
      return "hot";
    }
    function App() {
      const [text, setText] = useState("");
      const warmth = useWordCountWarmth(text);
      return (
        <div>
          <button id="few" onClick={() => setText("one two three")}>f</button>
          <button id="many" onClick={() => setText("a b c d e f g h i j")}>m</button>
          <p id="w">{warmth}</p>
        </div>
      );
    }
  `;

  it("compiles the hook native and takes the guarded branch", () => {
    const { exports, report } = build(warmth);
    expect(report).toContainEqual({ name: "useWordCountWarmth", kind: "hook", mode: "native" });
    const view = mount(exports.App);
    expect(view.find("#w").textContent).toBe("cold");
    view.dispose();
  });

  it("re-selects the branch as the input crosses each guard", () => {
    const { exports } = build(warmth);
    const view = mount(exports.App);
    view.click("#few");
    expect(view.find("#w").textContent).toBe("warm");
    view.click("#many");
    expect(view.find("#w").textContent).toBe("hot");
    view.dispose();
  });

  it("lowers branch-local consts inside a hook branch", () => {
    const { exports, report } = build(`
      function useLabel(user) {
        if (user) {
          const trimmed = user.name.trim();
          return trimmed.toUpperCase();
        }
        return "anonymous";
      }
      function App() {
        const [user, setUser] = useState(null);
        const label = useLabel(user);
        return <button onClick={() => setUser({ name: " ada " })}>{label}</button>;
      }
    `);
    expect(report).toContainEqual({ name: "useLabel", kind: "hook", mode: "native" });
    const view = mount(exports.App);
    // user is null: the branch const must not evaluate (it would throw).
    expect(view.text).toBe("anonymous");
    view.click("button");
    expect(view.text).toBe("ADA");
    view.dispose();
  });

  it("desugars a switch over a plain read in a hook body", () => {
    const { exports, report } = build(`
      function useStep(phase) {
        switch (phase) {
          case "draft": return 1;
          case "review": return 2;
          default: return 0;
        }
      }
      function App() {
        const [phase, setPhase] = useState("draft");
        const step = useStep(phase);
        return <button onClick={() => setPhase("review")}>{step}</button>;
      }
    `);
    expect(report).toContainEqual({ name: "useStep", kind: "hook", mode: "native" });
    const view = mount(exports.App);
    expect(view.text).toBe("1");
    view.click("button");
    expect(view.text).toBe("2");
    view.dispose();
  });
});

describe("switch over a discriminant", () => {
  const machine = `
    function Machine({ state }) {
      switch (state) {
        case "idle": return <p id="i">idle</p>;
        case "running": {
          const label = "running".toUpperCase();
          return <p id="r">{label}</p>;
        }
        default: return <p id="d">done</p>;
      }
    }
    function App() {
      const [state, setState] = useState("idle");
      return (
        <div>
          <button id="run" onClick={() => setState("running")}>r</button>
          <button id="end" onClick={() => setState("finished")}>e</button>
          <Machine state={state} />
        </div>
      );
    }
  `;

  it("compiles to the runtime's match and selects per case", () => {
    const { exports, report, graph } = build(machine);
    expect(report).toContainEqual({ name: "Machine", kind: "component", mode: "native" });
    expect(graph).toContain("match <-");
    const view = mount(exports.App);
    expect(view.find("#i").textContent).toBe("idle");
    view.click("#run");
    expect(view.find("#r").textContent).toBe("RUNNING");
    view.click("#end");
    expect(view.find("#d").textContent).toBe("done");
    view.dispose();
  });

  it("keeps switch's strict comparison: a number never matches a string case", () => {
    const { exports } = build(`
      function Pick({ value }) {
        switch (value) {
          case "1": return <p id="s">string one</p>;
          case 1: return <p id="n">number one</p>;
          default: return <p id="d">other</p>;
        }
      }
      function App() {
        const [value, setValue] = useState(1);
        return <div><button onClick={() => setValue("1")}>s</button><Pick value={value} /></div>;
      }
    `);
    const view = mount(exports.App);
    expect(view.find("#n").textContent).toBe("number one");
    view.click("button");
    expect(view.find("#s").textContent).toBe("string one");
    view.dispose();
  });

  it("falls through to the body's final return when there is no default", () => {
    const { exports, report } = build(`
      function Gate({ state }) {
        switch (state) {
          case "closed": return <p id="c">closed</p>;
        }
        return <p id="o">{state}</p>;
      }
      function App() {
        const [state, setState] = useState("closed");
        return <div><button onClick={() => setState("open")}>o</button><Gate state={state} /></div>;
      }
    `);
    expect(report).toContainEqual({ name: "Gate", kind: "component", mode: "native" });
    const view = mount(exports.App);
    expect(view.find("#c").textContent).toBe("closed");
    view.click("button");
    expect(view.find("#o").textContent).toBe("open");
    view.dispose();
  });
});

describe("static loop accumulation", () => {
  it("lowers an appending for...of to the keyed list machinery", () => {
    const { exports, report, graph } = build(`
      function Options({ items }) {
        const out = [];
        for (const item of items) {
          out.push(<li key={item.id}>{item.label}</li>);
        }
        return <ul>{out}</ul>;
      }
      function App() {
        const [items, setItems] = useState([{ id: 1, label: "a" }, { id: 2, label: "b" }]);
        return (
          <div>
            <button onClick={() => setItems([...items].reverse())}>rev</button>
            <Options items={items} />
          </div>
        );
      }
    `);
    expect(report).toContainEqual({ name: "Options", kind: "component", mode: "native" });
    expect(graph).toContain("each <-");
    const view = mount(exports.App);
    const rows = () => [...view.container.querySelectorAll("li")];
    expect(rows().map((li) => li.textContent)).toEqual(["a", "b"]);
    const [first, second] = rows();
    view.click("button");
    // Keyed identity survives the reorder, exactly as .map() would.
    expect(rows().map((li) => li.textContent)).toEqual(["b", "a"]);
    expect(rows()[0]).toBe(second);
    expect(rows()[1]).toBe(first);
    view.dispose();
  });

  it("supports loop-body consts as row bindings", () => {
    const { exports, report } = build(`
      function Options({ items, selected }) {
        const out = [];
        for (const item of items) {
          const active = item.id === selected;
          out.push(<li key={item.id} className={active ? "on" : "off"}>{item.label}</li>);
        }
        return <ul>{out}</ul>;
      }
      function App() {
        const [selected, setSelected] = useState(1);
        return (
          <div>
            <button onClick={() => setSelected(2)}>sel</button>
            <Options items={[{ id: 1, label: "a" }, { id: 2, label: "b" }]} selected={selected} />
          </div>
        );
      }
    `);
    expect(report).toContainEqual({ name: "Options", kind: "component", mode: "native" });
    const view = mount(exports.App);
    const classes = () => [...view.container.querySelectorAll("li")].map((li) => li.className);
    expect(classes()).toEqual(["on", "off"]);
    view.click("button");
    expect(classes()).toEqual(["off", "on"]);
    view.dispose();
  });

  it("refuses a loop that does more than append, by name", () => {
    const { report, diagnostics } = build(`
      function Totals({ items }) {
        let total = 0;
        const out = [];
        for (const item of items) {
          total += item.price;
          out.push(<li key={item.id}>{item.label}</li>);
        }
        return <ul data-total={total}>{out}</ul>;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    const message = diagnostics.find((d) => d.code === "unsupported-statement")?.message ?? "";
    expect(message).toContain("static accumulation");
  });
});

describe("conditional hook refusals", () => {
  it("refuses a hook declared after an early return, by name", () => {
    const { report, diagnostics } = build(`
      function Gate({ ready }) {
        if (!ready) return null;
        const [n] = useState(0);
        return <p>{n}</p>;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.map((d) => d.code)).toContain("conditional-hook");
    expect(diagnostics.find((d) => d.code === "conditional-hook")?.message).toContain("rules of hooks");
  });

  it("refuses a hook called inside a branch", () => {
    const { report, diagnostics } = build(`
      function Gate({ ready }) {
        if (ready) {
          const value = useMemo(() => 1, []);
          return <p>{value}</p>;
        }
        return null;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.map((d) => d.code)).toContain("conditional-hook");
  });

  it("refuses an effect after a guard in a hook body", () => {
    const { report, diagnostics } = build(`
      function useThing(active) {
        if (!active) return null;
        useEffect(() => {
          log(active);
        });
        return active;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.map((d) => d.code)).toContain("conditional-hook");
  });
});

describe("post-view reassignment", () => {
  it("refuses reassigning a binding after an earlier branch returned it, by name", () => {
    const { report, diagnostics } = build(`
      function Gate({ on }) {
        let label = "first";
        if (on) return <p>{label}</p>;
        label = "second";
        return <p>{label}</p>;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    const message = diagnostics.find((d) => d.code === "control-flow")?.message ?? "";
    expect(message).toContain("reassigned after an earlier branch returned");
  });
});

describe("switch refusals", () => {
  it("refuses a computed case label, by name", () => {
    const { report, diagnostics } = build(`
      function Pick({ value, target }) {
        switch (value) {
          case target: return <p>hit</p>;
          default: return <p>miss</p>;
        }
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.find((d) => d.code === "control-flow")?.message).toContain("literal");
  });

  it("refuses a case that falls through, by name", () => {
    const { report, diagnostics } = build(`
      function Pick({ value }) {
        switch (value) {
          case "a":
            log(value);
          case "b": return <p>b</p>;
          default: return <p>d</p>;
        }
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.find((d) => d.code === "control-flow")?.message).toContain("return");
  });
});

describe("effects across branch switches", () => {
  it("cleans up the leaving branch and mounts the entering one, as React would", () => {
    const seen: string[] = [];
    (globalThis as any).record = (value: string) => seen.push(value);
    const { exports } = build(`
      function Panel({ label }) {
        useEffect(() => {
          record("setup:" + label);
          return () => record("cleanup:" + label);
        }, []);
        return <p>{label}</p>;
      }
      function Gate({ state }) {
        if (state === "a") return <Panel label="a" />;
        if (state === "b") return <Panel label="b" />;
        return <Panel label="rest" />;
      }
      function App() {
        const [state, setState] = useState("a");
        return (
          <div>
            <button id="b" onClick={() => setState("b")}>b</button>
            <button id="r" onClick={() => setState("c")}>r</button>
            <Gate state={state} />
          </div>
        );
      }
    `);
    const view = mount(exports.App);
    expect(seen).toEqual(["setup:a"]);
    view.click("#b");
    expect(seen).toEqual(["setup:a", "cleanup:a", "setup:b"]);
    view.click("#r");
    expect(seen).toEqual(["setup:a", "cleanup:a", "setup:b", "cleanup:b", "setup:rest"]);
    view.dispose();
    expect(seen).toEqual(["setup:a", "cleanup:a", "setup:b", "cleanup:b", "setup:rest", "cleanup:rest"]);
  });

  it("cleans up across match case switches", () => {
    const seen: string[] = [];
    (globalThis as any).record = (value: string) => seen.push(value);
    const { exports } = build(`
      function Panel({ label }) {
        useEffect(() => {
          record("setup:" + label);
          return () => record("cleanup:" + label);
        }, []);
        return <p>{label}</p>;
      }
      function Machine({ state }) {
        switch (state) {
          case "a": return <Panel label="a" />;
          default: return <Panel label="d" />;
        }
      }
      function App() {
        const [state, setState] = useState("a");
        return <div><button onClick={() => setState("z")}>z</button><Machine state={state} /></div>;
      }
    `);
    const view = mount(exports.App);
    expect(seen).toEqual(["setup:a"]);
    view.click("button");
    expect(seen).toEqual(["setup:a", "cleanup:a", "setup:d"]);
    view.dispose();
  });
});

/* ------------------------------------------------------------------ */
/* Hydration                                                           */
/* ------------------------------------------------------------------ */

const injected = { ...runtime, ...reactCompat, React };

function buildHydratable(source: string) {
  const result = compile(source, { inject: true, hydratable: true });
  const names = [...result.ir.components.map((c) => c.name), ...result.ir.hooks.map((h) => h.name)];
  return new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`)(injected) as Record<string, any>;
}

function roundTrip(source: string) {
  const exports = buildHydratable(source);
  const html = renderToString(() => exports.App({}));
  const container = document.createElement("div");
  document.body.appendChild(container);
  container.innerHTML = html;
  const dispose = hydrate(() => exports.App({}), container);
  return { container, dispose };
}

describe("guard ladders hydrate by adoption", () => {
  it("claims the server's branch markup exactly as the equivalent ternary would", () => {
    const { container, dispose } = roundTrip(`
      function Gate({ state }) {
        if (state === "loading") return <p>loading</p>;
        if (state === "error") return <p>failed</p>;
        return <p><b>ready</b></p>;
      }
      function App() {
        const [state] = useState("ready");
        return <div><span>head</span><Gate state={state} /><span>tail</span></div>;
      }
    `);
    expect(container.textContent).toBe("headreadytail");
    dispose();
  });

  it("hydrates a switch branch through the runtime's match", () => {
    const { container, dispose } = roundTrip(`
      function Machine({ state }) {
        switch (state) {
          case "on": return <em>on</em>;
          default: return <em>off</em>;
        }
      }
      function App() {
        const [state] = useState("on");
        return <div><Machine state={state} /><span>after</span></div>;
      }
    `);
    expect(container.textContent).toBe("onafter");
    dispose();
  });
});
