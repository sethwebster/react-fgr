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

  it("unwraps an in-body props destructure and keeps later derivation behind the guard", () => {
    const source = `
      function ShareDialog(props) {
        const { bot, shares } = props;
        if (!bot) return null;
        const botShares = shares.filter((share) => share.bot === bot.slug);
        return <output id="count">{botShares.length}</output>;
      }
      function App() {
        const [bot, setBot] = useState(null);
        const [shares, setShares] = useState([{ bot: "ada" }, { bot: "grace" }]);
        return (
          <div>
            <button id="open" onClick={() => setBot({ slug: "ada" })}>open</button>
            <button id="add" onClick={() => setShares([...shares, { bot: "ada" }])}>add</button>
            <ShareDialog bot={bot} shares={shares} />
          </div>
        );
      }
    `;
    const { exports, report, diagnostics, code } = build(source);
    expect(report).toContainEqual({ name: "ShareDialog", kind: "component", mode: "native" });
    expect(diagnostics.filter((diagnostic) => diagnostic.component === "ShareDialog")).toEqual([]);
    expect(code).not.toMatch(/\bshares\.filter/);
    const compiled = compile(source, { inject: true });
    expect(compiled.report).toContainEqual({ name: "ShareDialog", kind: "component", mode: "native" });
    expect(compiled.code).not.toMatch(/\bshares\.filter/);
    expect(compiled.code).toContain("computed(() => shares().filter");

    // Both values arrive as compiled inputs. The null guard must win before
    // `.filter()` or `bot.slug` can execute.
    const view = mount(exports.App);
    expect(view.container.querySelector("#count")).toBeNull();
    view.click("#open");
    expect(view.find("#count").textContent).toBe("1");
    view.click("#add");
    expect(view.find("#count").textContent).toBe("2");
    view.dispose();
  });

  it("bails explicitly when an in-body props destructure cannot preserve the record shape", () => {
    const unsupported = [
      "const { value, ...rest } = props; return <div>{value}:{rest.label}</div>",
      "const { value = record('eager') } = props; return <div>{value}</div>",
      "let { value } = props; return <div>{value}</div>",
      "const input = props; return <div>{input.value}</div>",
      "const { value: { label } } = props; return <div>{label}</div>",
      "const key = 'value'; const { [key]: value } = props; return <div>{value}</div>",
      "const { value } = props ?? {}; return <div>{value}</div>",
      "const { value } = { ...props }; return <div>{value}</div>",
      "const input = true ? props : props; const { value } = input; return <div>{value}</div>",
      "let value; ({ value } = props); return <div>{value}</div>",
      "{ const { value } = props; return <div>{value}</div> }",
      "const { onPick } = props; return <div>{onPick === undefined ? 'missing' : 'present'}</div>",
      "const key = 'value'; return <div>{props[key]}</div>",
      "var props = { value: 'local' }; const { value } = props; return <div>{value}</div>",
      "{ var props = { value: 'local' }; } return <div>{props.value}</div>",
      "for (var props of []) {} return <div>{props.value}</div>",
      "return <div {...(props as { value: string })}>{props.value}</div>",
      "const { children } = props; return <section>{children}</section>",
      "return <button onClick={() => { props.value = 1; }}>set</button>",
      "return <button onClick={() => { props.value++; }}>increment</button>",
      "return <button onClick={() => { delete props.value; }}>delete</button>",
      "const next = {}; ({ value: props.value } = next); return <div>{props.value}</div>",
      "[props] = [{ value: 'local' }]; return <div>{props.value}</div>",
      "[props = { value: 'local' }] = []; return <div>{props.value}</div>",
      "[...props] = []; return <div>{props.value}</div>",
      "for ([props] of []) {} return <div>{props.value}</div>",
      "for (props.value of []) {} return <div>{props.value}</div>",
      "const input = arguments[0]; return <div>{typeof input.value}</div>",
      "const { value } = arguments[0]; return <div>{typeof value}</div>",
      "eval('props.value'); return <div>{props.value}</div>",
      "function read() { return eval('props.value'); } return <div>{read()}</div>",
      "const obj = { [consume(props)](props) {} }; return <div>{obj ? props.value : ''}</div>",
      "class Box { [consume(props)](props) {} } return <div>{Box ? props.value : ''}</div>",
      "const obj = { [(() => arguments[0])()](props) {} }; return <div>{obj ? props.value : ''}</div>",
      "function leak(x = consume(props)) { let props; return x; } return <div>{leak()}</div>",
      "const leak = (x = consume(props)) => { let props; return x; }; return <div>{leak()}</div>",
      "const obj = { leak(x = consume(props)) { let props; return x; } }; return <div>{obj.leak()}</div>",
      "class Box { leak(x = consume(props)) { let props; return x; } } return <div>{new Box().leak()}</div>",
      "function read() { function useValue(input) { return input; } return useValue(props).value; } return <div>{read()}</div>",
    ];
    for (const body of unsupported) {
      const result = compile(`function Panel(props) { ${body} }`);
      expect(result.report).toEqual([{ name: "Panel", kind: "component", mode: "bailout" }]);
      expect(result.diagnostics).toContainEqual(expect.objectContaining({
        component: "Panel",
        code: "props-destructure",
        severity: "error",
      }));
    }
  });

  it("keeps aliases and syntax-only TypeScript wrappers on the per-key input path", () => {
    const result = compile(`
      function List(props: { items: string[] }) {
        type PropsSnapshot = typeof props;
        const { items: values } = props as typeof props;
        return <output>{values.filter(Boolean).length}</output>;
      }
    `, { inject: true });
    expect(result.report).toEqual([{ name: "List", kind: "component", mode: "native" }]);
    expect(result.diagnostics).toEqual([]);
    expect(result.code).not.toMatch(/\bvalues\.filter/);
    expect(result.code).toContain("values().filter");
  });

  it("does not treat class-local bindings as component props", () => {
    const { exports, report, diagnostics, code } = build(`
      function Panel(props) {
        class Box {
          static { if (false) var props = {}; void props; }
          #method() { if (false) var props = {}; return consume(props); }
        }
        const Named = class props {
          static value = () => "local";
          static result = props.value;
        };
        return <output>{Box ? typeof Named.result : ""}:{props.value}</output>;
      }
      function App() { return <Panel value="outer" />; }
    `);
    expect(report).toEqual([
      { name: "Panel", kind: "component", mode: "native" },
      { name: "App", kind: "component", mode: "native" },
    ]);
    expect(diagnostics).toEqual([]);
    expect(code).toContain("static result = props.value");
    const view = mount(exports.App);
    expect(view.container.textContent).toBe("function:outer");
    view.dispose();

    const typed = compile(`
      function TypedPanel(props: { value: string }) {
        class Box {
          constructor(private props: object) { void this.props; }
        }
        return <output>{Box ? props.value : ""}</output>;
      }
    `);
    expect(typed.report).toEqual([{ name: "TypedPanel", kind: "component", mode: "native" }]);
    expect(typed.diagnostics).toEqual([]);
  });

  it("keeps a switch-case lexical props binding local to the switch", () => {
    const result = compile(`
      function Panel(props) {
        switch (props.kind) {
          case "local":
            const props = { value: "inner" };
            const result = identity(props);
            return <output>{result.value}</output>;
          default:
            return <output>fallback</output>;
        }
      }
    `);
    expect(result.report).toEqual([{ name: "Panel", kind: "component", mode: "native" }]);
    expect(result.diagnostics).toEqual([]);

    const escaped = compile(`
      function Panel(props) {
        switch (consume(props)) {
          case 1:
            const props = { value: "inner" };
            return <output>one</output>;
          default:
            return <output>fallback</output>;
        }
      }
    `);
    expect(escaped.report).toEqual([{ name: "Panel", kind: "component", mode: "bailout" }]);
    expect(escaped.diagnostics).toContainEqual(expect.objectContaining({
      component: "Panel",
      code: "props-destructure",
      severity: "error",
    }));
  });

  it("leaves established bare record conventions and direct handler calls available", () => {
    const result = compile(`
      function useValue(input) { return input.value; }
      function Panel(props) {
        const value = useValue(props);
        return <button {...props} onClick={() => props.onPick()}>{value}</button>;
      }
    `);
    expect(result.report).toEqual([
      { name: "useValue", kind: "hook", mode: "native" },
      { name: "Panel", kind: "component", mode: "native" },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it("forwards the whole record only to hooks proven to use the compiled convention", () => {
    const source = `
      import { useThing } from "hook-lib";
      function Panel(props) {
        const value = useThing(props);
        return <output>{value}</output>;
      }
    `;
    const opaque = compile(source);
    expect(opaque.report).toEqual([{ name: "Panel", kind: "component", mode: "bailout" }]);
    expect(opaque.diagnostics).toContainEqual(expect.objectContaining({
      component: "Panel",
      code: "props-destructure",
      severity: "error",
    }));

    const compiled = compile(source, {
      manifests: {
        "hook-lib": {
          hooks: {
            useThing: { shape: "value", fields: { value: "accessor" }, runtime: "compiled" },
          },
        },
      },
    });
    expect(compiled.report).toEqual([{ name: "Panel", kind: "component", mode: "native" }]);
    expect(compiled.diagnostics).toEqual([]);

    const mismatched = compile(source.replace('"hook-lib"', '"./hook-lib"'), {
      manifests: {
        "./hook-lib": {
          abi: 999,
          hooks: {
            useThing: { shape: "value", fields: { value: "accessor" }, runtime: "compiled" },
          },
        },
      },
    });
    expect(mismatched.report).toEqual([{ name: "Panel", kind: "component", mode: "bailout" }]);
    expect(mismatched.diagnostics).toContainEqual(expect.objectContaining({
      component: "Panel",
      code: "manifest-abi",
      severity: "error",
    }));
  });

  it("bails when a component declares parameters native code generation would drop", () => {
    const result = compile(`
      function Panel(props, snapshot = props.value) {
        return <output>{snapshot}</output>;
      }
    `);
    expect(result.report).toEqual([{ name: "Panel", kind: "component", mode: "bailout" }]);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      component: "Panel",
      code: "props-pattern",
      severity: "error",
    }));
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

/**
 * The field's shape (letterstopushkin `FocusMode/useFocusMode.ts`): a word
 * count decides a level and the colour that presents it. Pinned here because
 * it is the reason the set fold exists — before it, one `if` assigning two
 * `let`s refused, and the refusal landed on a hook, stranding its consumer
 * behind `cross-module-hook`.
 */
const WARMTH = `
  function useWordCountWarmth(text) {
    const wordCount = text.split(/\\s+/).filter((w) => w.length > 0).length;
    let warmthLevel = 0;
    let warmthColor = "#FAF8F5";
    if (wordCount >= 300) { warmthLevel = 2; warmthColor = "#FAF4ED"; }
    else if (wordCount >= 100) { warmthLevel = 1; warmthColor = "#FAF6F0"; }
    return { wordCount, warmthLevel, warmthColor };
  }
`;

const words = (count: number) => new Array(count).fill("w").join(" ");

describe("a conditional narrowing several lets", () => {
  const APP = `
    ${WARMTH}
    function App() {
      const [text, setText] = useState("one two three");
      const { wordCount, warmthLevel, warmthColor } = useWordCountWarmth(text);
      return (
        <div>
          <button id="warm" onClick={() => setText(warm)}>warm</button>
          <button id="hot" onClick={() => setText(hot)}>hot</button>
          <button id="cold" onClick={() => setText("one two three")}>cold</button>
          <p id="level">{warmthLevel}</p>
          <p id="color">{warmthColor}</p>
          <p id="count">{wordCount}</p>
        </div>
      );
    }
  `;

  it("compiles the field's hook native and gives each branch's pair of values", () => {
    (globalThis as any).warm = words(150);
    (globalThis as any).hot = words(400);
    const { exports, report, diagnostics } = build(APP);
    expect(report).toContainEqual({ name: "useWordCountWarmth", kind: "hook", mode: "native" });
    expect(report).toContainEqual({ name: "App", kind: "component", mode: "native" });
    expect(diagnostics.filter((d) => d.severity !== "info")).toEqual([]);

    const view = mount(exports.App);
    // No branch taken: both bindings keep their declared initializers.
    expect([view.find("#level").textContent, view.find("#color").textContent]).toEqual(["0", "#FAF8F5"]);
    view.click("#warm");
    expect([view.find("#level").textContent, view.find("#color").textContent]).toEqual(["1", "#FAF6F0"]);
    view.click("#hot");
    expect([view.find("#level").textContent, view.find("#color").textContent]).toEqual(["2", "#FAF4ED"]);
    view.click("#cold");
    expect([view.find("#level").textContent, view.find("#color").textContent]).toEqual(["0", "#FAF8F5"]);
    view.dispose();
  });

  it("updates only the value whose branch changed it, in place", () => {
    const seen: string[] = [];
    (globalThis as any).record = (value: string) => seen.push(value);
    const { exports } = build(`
      function useWarmth(count) {
        let level = 0;
        let color = "#cold";
        if (count >= 20) { level = 2; color = "#hot"; }
        else if (count >= 10) { level = 1; color = "#hot"; }
        return { level, color };
      }
      function App() {
        const [count, setCount] = useState(0);
        const { level, color } = useWarmth(count);
        useEffect(() => { record("level:" + level); }, [level]);
        useEffect(() => { record("color:" + color); }, [color]);
        return (
          <div>
            <button id="warm" onClick={() => setCount(10)}>w</button>
            <button id="hot" onClick={() => setCount(20)}>h</button>
            <p id="level">{level}</p>
            <p id="color">{color}</p>
          </div>
        );
      }
    `);
    const view = mount(exports.App);
    const colorNode = view.find("#color");
    const levelNode = view.find("#level");
    expect(seen).toEqual(["level:0", "color:#cold"]);
    view.click("#warm");
    expect(seen).toEqual(["level:0", "color:#cold", "level:1", "color:#hot"]);
    // The second flip crosses a threshold that changes the level and not the
    // colour: each narrowed value is its own derived, so only one re-runs.
    view.click("#hot");
    expect(seen).toEqual(["level:0", "color:#cold", "level:1", "color:#hot", "level:2"]);
    expect(view.find("#level").textContent).toBe("2");
    expect(view.find("#color").textContent).toBe("#hot");
    expect(view.find("#color")).toBe(colorNode);
    expect(view.find("#level")).toBe(levelNode);
    view.dispose();
  });

  it("narrows a set in a component body, into attributes and text alike", () => {
    const { exports, report } = build(`
      function Card({ n }) {
        let label = "cold";
        let tone = "blue";
        if (n >= 10) { label = "hot"; tone = "red"; }
        return <p id="c" className={tone}>{label}</p>;
      }
      function App() {
        const [n, setN] = useState(0);
        return <div><button id="b" onClick={() => setN(20)}>b</button><Card n={n} /></div>;
      }
    `);
    expect(report).toContainEqual({ name: "Card", kind: "component", mode: "native" });
    const view = mount(exports.App);
    const node = view.find("#c");
    expect([node.textContent, node.className]).toEqual(["cold", "blue"]);
    view.click("#b");
    expect([view.find("#c").textContent, view.find("#c").className]).toEqual(["hot", "red"]);
    expect(view.find("#c")).toBe(node);
    view.dispose();
  });

  it("takes an else that covers every path, and the initializer when none does", () => {
    const { exports, report } = build(`
      function useBand(n) {
        let band = "none";
        let weight = 0;
        if (n > 10) { band = "high"; weight = 3; } else { band = "low"; weight = 1; }
        let extra = "-";
        if (n > 100) { extra = "!"; }
        return { band, weight, extra };
      }
      function App() {
        const [n, setN] = useState(0);
        const { band, weight, extra } = useBand(n);
        return <div><button id="b" onClick={() => setN(50)}>b</button><p id="o">{band}/{weight}/{extra}</p></div>;
      }
    `);
    expect(report).toContainEqual({ name: "useBand", kind: "hook", mode: "native" });
    const view = mount(exports.App);
    expect(view.find("#o").textContent).toBe("low/1/-");
    view.click("#b");
    expect(view.find("#o").textContent).toBe("high/3/-");
    view.dispose();
  });

  it("narrows a set inside a branch that returns, composing with the guard tree", () => {
    const { exports, report } = build(`
      function Gate({ user, n }) {
        if (user) {
          let label = "cold";
          let tone = "blue";
          if (n >= 10) { label = "hot"; tone = "red"; }
          return <p id="hi" className={tone}>{label}</p>;
        }
        return <p id="anon">sign in</p>;
      }
      function App() {
        const [n, setN] = useState(0);
        const [user, setUser] = useState(null);
        return (
          <div>
            <button id="in" onClick={() => setUser({})}>in</button>
            <button id="up" onClick={() => setN(20)}>up</button>
            <Gate user={user} n={n} />
          </div>
        );
      }
    `);
    expect(report).toContainEqual({ name: "Gate", kind: "component", mode: "native" });
    const view = mount(exports.App);
    expect(view.find("#anon").textContent).toBe("sign in");
    view.click("#in");
    expect([view.find("#hi").textContent, view.find("#hi").className]).toEqual(["cold", "blue"]);
    view.click("#up");
    expect([view.find("#hi").textContent, view.find("#hi").className]).toEqual(["hot", "red"]);
    view.dispose();
  });

  it("resolves natively in a consumer module, clearing the cross-module cascade", () => {
    const producer = build(WARMTH);
    expect(producer.report).toContainEqual({ name: "useWordCountWarmth", kind: "hook", mode: "native" });
    expect(producer.manifest.useWordCountWarmth).toEqual({
      shape: "object",
      fields: { wordCount: "accessor", warmthLevel: "accessor", warmthColor: "accessor" },
    });
    (globalThis as any).useWordCountWarmth = producer.exports.useWordCountWarmth;

    const consumer = build(
      `
        import { useWordCountWarmth } from "focus-lib";
        function App() {
          const [text, setText] = useState("one two three");
          const { warmthLevel, warmthColor } = useWordCountWarmth(text);
          return <div><button id="b" onClick={() => setText(warm)}>b</button><p id="o">{warmthLevel}/{warmthColor}</p></div>;
        }
      `,
      { manifests: { "focus-lib": { hooks: producer.manifest } } },
    );
    expect(consumer.report[0].mode).toBe("native");
    expect(consumer.diagnostics.map((d) => d.code)).not.toContain("cross-module-hook");
    expect(consumer.code).not.toContain("useReactHook");

    (globalThis as any).warm = words(150);
    const view = mount(consumer.exports.App);
    expect(view.find("#o").textContent).toBe("0/#FAF8F5");
    view.click("#b");
    expect(view.find("#o").textContent).toBe("1/#FAF6F0");
    view.dispose();
  });
});

describe("narrowing refusals", () => {
  it("refuses a condition it cannot prove pure once more than one `let` narrows", () => {
    const { report, diagnostics } = build(`
      function useTier(n) {
        let tier = 0;
        let color = "a";
        if (check(n)) { tier = 2; color = "b"; }
        return { tier, color };
      }
    `);
    expect(report[0].mode).toBe("bailout");
    const message = diagnostics.find((d) => d.code === "control-flow")?.message ?? "";
    expect(message).toContain("once per value");
    expect(message).toContain("check(...)");
  });

  it("still folds a single `let` behind an opaque condition, which is evaluated once", () => {
    const { report } = build(`
      function useTier(n) {
        let tier = 0;
        if (check(n)) { tier = 2; }
        return { tier };
      }
    `);
    expect(report).toContainEqual({ name: "useTier", kind: "hook", mode: "native" });
  });

  it("refuses a branch that does more than assign, naming what it saw", () => {
    const { report, diagnostics } = build(`
      function useTier(n) {
        let tier = 0;
        let color = "a";
        if (n > 1) { tier = 2; color = "b"; report(tier); }
        return { tier, color };
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.find((d) => d.code === "control-flow")?.message).toContain("a side-effecting statement");
  });

  it("refuses a nested conditional inside a branch, naming the flattening", () => {
    const { report, diagnostics } = build(`
      function useTier(n, m) {
        let tier = 0;
        let color = "a";
        if (n > 1) { if (m) { tier = 2; color = "c"; } else { tier = 3; color = "d"; } }
        else { tier = 1; color = "b"; }
        return { tier, color };
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.find((d) => d.code === "control-flow")?.message).toContain("Flatten it into one");
  });

  it("keeps refusing a hook called inside a narrowing branch, as conditional-hook", () => {
    const { report, diagnostics } = build(`
      function useTier(n) {
        let tier = 0;
        let color = "a";
        if (n > 1) { tier = useMemo(() => 2, []); color = "b"; }
        return { tier, color };
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.map((d) => d.code)).toContain("conditional-hook");
  });

  it("refuses a narrowed name the body also assigns outside the chain", () => {
    const { report, diagnostics } = build(`
      function useTier(n) {
        let tier = 0;
        let color = "a";
        if (n > 1) { tier = 2; color = "b"; }
        tier = tier + 1;
        return { tier, color };
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.find((d) => d.code === "control-flow")?.message).toContain("assigned elsewhere in the body");
  });

  it("refuses an initializer with effects when a branch leaves its name alone", () => {
    const { report, diagnostics } = build(`
      function useTier(n) {
        let tier = seed();
        let color = "a";
        if (n > 10) { tier = 2; } else if (n > 5) { color = "b"; }
        return { tier, color };
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.find((d) => d.code === "control-flow")?.message).toContain("not assigned by every branch");
  });

  it("keeps refusing reassignment after a set has entered a view", () => {
    const { report, diagnostics } = build(`
      function Gate({ on }) {
        let label = "first";
        let tone = "t";
        if (on) return <p>{label}{tone}</p>;
        label = "second";
        tone = "u";
        return <p>{label}{tone}</p>;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.find((d) => d.code === "control-flow")?.message).toContain(
      "reassigned after an earlier branch returned",
    );
  });

  it("refuses a narrowed name read while it still holds its initializer", () => {
    const { report, diagnostics } = build(`
      function useTier(n) {
        let tier = 0;
        let doubled = tier * 2;
        if (n > 1) { tier = 2; doubled = 9; }
        return { tier, doubled };
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.find((d) => d.code === "control-flow")?.message).toContain(
      "read between its declaration and the conditional",
    );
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

describe("nested early returns inside a guard branch (#95)", () => {
  const source = `
    function FileBody({ file }) {
      if (!file.ready) {
        if (file.error) return <p id="err">{file.error}</p>;
        return <p id="spin">loading</p>;
      }
      return <p id="body">{file.text}</p>;
    }
    function App() {
      const [file, setFile] = useState({ ready: false, error: null, text: "" });
      return (
        <div>
          <button id="fail" onClick={() => setFile({ ready: false, error: "boom", text: "" })}>f</button>
          <button id="load" onClick={() => setFile({ ready: true, error: null, text: "hello" })}>l</button>
          <FileBody file={file} />
        </div>
      );
    }
  `;

  it("compiles native and folds the nested guard into a conditional", () => {
    const { report, diagnostics } = build(source);
    expect(report).toContainEqual({ name: "FileBody", kind: "component", mode: "native" });
    expect(diagnostics.filter((d) => d.component === "FileBody")).toEqual([]);
  });

  it("selects among all three arms as the value changes", () => {
    const { exports } = build(source);
    const view = mount(exports.App);
    expect(view.find("#spin").textContent).toBe("loading");
    view.click("#fail");
    expect(view.find("#err").textContent).toBe("boom");
    expect(view.container.querySelector("#spin")).toBeNull();
    view.click("#load");
    expect(view.find("#body").textContent).toBe("hello");
    view.dispose();
  });

  it("keeps branch consts lazy ahead of the nested guard", () => {
    const { exports, report } = build(`
      function Gate({ user }) {
        if (!user.ready) {
          const label = user.pending.name.toUpperCase();
          if (user.pending.vip) return <p id="vip">{label}</p>;
          return <p id="wait">{label}</p>;
        }
        return <p id="in">in</p>;
      }
      function App() {
        const [user, setUser] = useState({ ready: true, pending: null });
        return <div><button onClick={() => setUser({ ready: false, pending: { name: "ada", vip: true } })}>x</button><Gate user={user} /></div>;
      }
    `);
    expect(report).toContainEqual({ name: "Gate", kind: "component", mode: "native" });
    const view = mount(exports.App);
    // user.pending is null while ready: the branch const must not evaluate.
    expect(view.find("#in").textContent).toBe("in");
    view.click("button");
    expect(view.find("#vip").textContent).toBe("ADA");
    view.dispose();
  });

  it("folds an if/else chain that returns on every path, with no trailing return", () => {
    const { exports, report } = build(`
      function Tri({ n }) {
        if (n !== 0) {
          if (n > 0) return <p id="pos">+</p>;
          else return <p id="neg">-</p>;
        }
        return <p id="zero">0</p>;
      }
      function App() {
        const [n, setN] = useState(0);
        return <div><button id="up" onClick={() => setN(1)}>u</button><button id="dn" onClick={() => setN(-1)}>d</button><Tri n={n} /></div>;
      }
    `);
    expect(report).toContainEqual({ name: "Tri", kind: "component", mode: "native" });
    const view = mount(exports.App);
    expect(view.find("#zero").textContent).toBe("0");
    view.click("#up");
    expect(view.find("#pos").textContent).toBe("+");
    view.click("#dn");
    expect(view.find("#neg").textContent).toBe("-");
    view.dispose();
  });

  it("still refuses a nested if with a non-returning arm, naming the innermost statement", () => {
    const { report, diagnostics } = build(`
      function Gate({ file, log }) {
        if (!file.ready) {
          if (file.error) log(file.error);
          return <p>loading</p>;
        }
        return <p>{file.text}</p>;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.find((d) => d.code === "control-flow")?.message).toContain("a side-effecting statement");
  });

  it("still refuses a nested if whose arm falls through with nothing to lower", () => {
    const { report, diagnostics } = build(`
      function Gate({ file }) {
        if (!file.ready) {
          if (file.error) {}
          return <p>loading</p>;
        }
        return <p>{file.text}</p>;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.find((d) => d.code === "control-flow")?.message).toContain("must itself return on every path");
  });

  it("still refuses a hook call inside the nested guard, as conditional-hook", () => {
    const { report, diagnostics } = build(`
      function Gate({ ready }) {
        if (!ready) {
          if (useContext(Ctx)) return <p>ctx</p>;
          return <p>loading</p>;
        }
        return <p>in</p>;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.find((d) => d.code === "conditional-hook")).toBeTruthy();
  });
});
