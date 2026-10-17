import { describe, expect, it } from "vitest";
import { build, compileModule, flushEventCheckpoint, measure, mount } from "./harness.js";
import { bindText, render } from "../src/runtime/index.js";
import { compileLean } from "../src/compiler/index.js";

describe("compiler result lifetime", () => {
  it("offers a build result that does not retain analysis IR", () => {
    const result = compileLean(`function App() { return <p>lean</p>; }`, { inject: true });
    expect(result.code).toContain("function App");
    expect("ir" in result).toBe(false);
  });
});

describe("stable callback transport", () => {
  it("passes a native callback as a value while retaining live state reads", () => {
    const { code, exports } = build(`
      function Child({ onChange }) { return <button onClick={onChange}>change</button>; }
      function App() {
        const [count, setCount] = useState(0);
        const change = () => setCount(count + 1);
        return <div><span>{count}</span><Child onChange={change} /></div>;
      }
    `);
    expect(code).not.toContain("get onChange()");
    const view = mount(exports.App);
    const button = view.find("button");
    view.click("button");
    view.click("button");
    expect(view.find("span").textContent).toBe("2");
    expect(view.find("button")).toBe(button);
    view.dispose();
  });
});

describe("state and derived values", () => {
  const source = `
    function Counter() {
      const [count, setCount] = useState(0);
      const doubled = count * 2;
      return (
        <button onClick={() => setCount(count + 1)}>
          {count} x 2 = {doubled}
        </button>
      );
    }
  `;

  it("renders and updates through the graph", () => {
    const { exports } = build(source);
    const view = mount(exports.Counter);
    expect(view.text).toBe("0 x 2 = 0");
    view.click("button");
    expect(view.text).toBe("1 x 2 = 2");
    view.dispose();
  });

  it("compiles cleanly", () => {
    const { report, diagnostics } = build(source);
    expect(report).toEqual([{ name: "Counter", kind: "component", mode: "native" }]);
    expect(diagnostics).toEqual([]);
  });

  it("fuses a cheap derived value instead of allocating a memo node", () => {
    const { code } = build(source);
    expect(code).toContain("const count = source(0)");
    expect(code).toContain("const doubled = () => readSource(count) * 2");
    expect(code).toContain("writeSource(count,");
    expect(code).not.toContain("const count = signal(0)");
    expect(code).not.toContain("computed(() => readSource(count) * 2)");
  });

  it("caches a derived value that allocates", () => {
    const { code } = build(`
      function List() {
        const [items, setItems] = useState([1, 2, 3]);
        const visible = items.filter(n => n > 1);
        return <p>{visible.length}</p>;
      }
    `);
    expect(code).toContain("computed(");
  });

  it("does not re-run the component when state changes", () => {
    let setups = 0;
    const { exports } = build(`
      function Counter() {
        const [count, setCount] = useState(0);
        track();
        return <button onClick={() => setCount(count + 1)}>{count}</button>;
      }
    `);
    (globalThis as any).track = () => setups++;
    const view = mount(exports.Counter);
    expect(setups).toBe(1);
    view.click("button");
    view.click("button");
    expect(setups).toBe(1);
    expect(view.text).toBe("2");
    view.dispose();
  });
});

describe("independent bindings", () => {
  const source = `
    function Panel() {
      const [a, setA] = useState(0);
      const [b, setB] = useState(0);
      const heavyA = compute(a);
      const heavyB = compute(b);
      return (
        <div>
          <span id="a">{heavyA}</span>
          <span id="b">{heavyB}</span>
          <button id="bumpA" onClick={() => setA(a + 1)}>a</button>
        </div>
      );
    }
  `;

  it("updates only the computations that depend on what changed", () => {
    const calls: number[] = [];
    (globalThis as any).compute = (n: number) => {
      calls.push(n);
      return n * 10;
    };
    const { exports } = build(source);
    const view = mount(exports.Panel);
    calls.length = 0;

    view.click("#bumpA");
    // Only the branch fed by `a` recomputes.
    expect(calls).toEqual([1]);
    expect(view.find("#a").textContent).toBe("10");
    expect(view.find("#b").textContent).toBe("0");
    view.dispose();
  });

  it("touches a bounded amount of graph work per update", () => {
    (globalThis as any).compute = (n: number) => n * 10;
    const { exports } = build(source);
    const view = mount(exports.Panel);

    const { effects } = measure(() => view.click("#bumpA"));
    // One memo for heavyA plus the single text binding that reads it.
    expect(effects).toBe(1);
    view.dispose();
  });
});

describe("hierarchical projections", () => {
  it("reads a projected formatter before its argument and preserves an unbound call", () => {
    const order: string[] = [];
    const argument = { text: "value" };
    const host = document.createElement("div");
    const parent = document.createElement("p");
    const dispose = render(() => {
      bindText(parent, () => { order.push("argument"); return argument; }, undefined, () => {
        order.push("callee");
        return function (this: void, value) {
          expect(this).toBeUndefined();
          expect(value).toBe(argument);
          return value.text;
        };
      });
      return parent;
    }, host);
    expect(order).toEqual(["callee", "argument"]);
    expect(host.textContent).toBe("value");
    dispose();
  });

  it("uses live bare formatters for projected text with and without markers", () => {
    (globalThis as any).formatProjection = (value: number) => `first:${value}`;
    (globalThis as any).replaceProjectionFormatter = () => {
      (globalThis as any).formatProjection = (value: number) => `second:${value}`;
    };
    const { exports, code } = build(`
      function Format() {
        const [state, setState] = useState({ deep: { value: 1 } });
        return <div>
          <button onClick={() => { replaceProjectionFormatter(); setState({ deep: { value: 2 } }); }}>update</button>
          <p>{formatProjection(state.deep.value)}</p>
          <section>before:{formatProjection(state.deep.value)}:after</section>
        </div>;
      }
    `);
    expect(code).toMatch(/bindText\([^;]+void 0, \(\) => formatProjection\)/);
    const view = mount(exports.Format);
    expect(view.find("p").textContent).toBe("first:1");
    expect(view.find("section").textContent).toBe("before:first:1:after");
    view.click("button");
    expect(view.find("p").textContent).toBe("second:2");
    expect(view.find("section").textContent).toBe("before:second:2:after");
    view.dispose();
  });

  it("keeps direct eval in its lexical scope", () => {
    const { exports, report } = build(`
      function DirectEval() {
        const secret = "local";
        const [state, setState] = useState({ deep: { code: "secret" } });
        return <p onClick={() => setState({ deep: { code: 'secret + "!"' } })}>{eval(state.deep.code)}</p>;
      }
    `);
    expect(report[0].mode).toBe("native");
    const view = mount(exports.DirectEval);
    expect(view.text).toBe("local");
    view.click("p");
    expect(view.text).toBe("local!");
    view.dispose();
  });

  it("keeps method receivers in projected text", () => {
    (globalThis as any).projectionFormatter = {
      prefix: "receiver:",
      format(value: number) { return this.prefix + value; },
    };
    const { exports } = build(`
      function Format() {
        const [state, setState] = useState({ deep: { value: 1 } });
        return <p onClick={() => setState({ deep: { value: 2 } })}>{projectionFormatter.format(state.deep.value)}</p>;
      }
    `);
    const view = mount(exports.Format);
    expect(view.text).toBe("receiver:1");
    view.click("p");
    expect(view.text).toBe("receiver:2");
    view.dispose();
  });

  it.each([false, true])("updates a reused nested array (aliased: %s)", (aliased) => {
    (globalThis as any).mutateItems = (previous: { items: number[] }) => {
      previous.items.push(2);
      return { ...previous };
    };
    const { exports, report } = build(`
      function Items() {
        const [state, setState] = useState({ items: [1] });
        ${aliased ? "const items = state.items;" : ""}
        return <div>
          <button onClick={() => setState(previous => mutateItems(previous))}>update</button>
          <ul>${aliased ? "{items.map(item => <li key={item}>{item}</li>)}" : "{state.items.map(item => <li key={item}>{item}</li>)}"}</ul>
        </div>;
      }
    `);
    expect(report[0].mode).toBe("native");
    const view = mount(exports.Items);
    expect(view.find("ul").textContent).toBe("1");
    const work = measure(() => view.click("button"));
    expect(view.find("ul").textContent).toBe("12");
    if (!aliased) expect(work.computations).toBe(0);
    view.dispose();
  });

  it("notifies child components and opaque consumers of reused references", () => {
    (globalThis as any).mutateUser = (previous: { user: { name: string } }) => {
      previous.user.name = "after";
      return { ...previous };
    };
    (globalThis as any).formatUser = (user: { name: string }) => user.name;
    const { exports, report } = build(`
      function Name({ user }) { return <span id="child">{user.name}</span>; }
      function Profile() {
        const [state, setState] = useState({ user: { name: "before" } });
        return <div>
          <button onClick={() => setState(previous => mutateUser(previous))}>update</button>
          <Name user={state.user} />
          <span id="opaque">{formatUser(state.user)}</span>
        </div>;
      }
    `);
    expect(report.every(unit => unit.mode === "native")).toBe(true);
    const view = mount(exports.Profile);
    view.click("button");
    expect(view.find("#child").textContent).toBe("after");
    expect(view.find("#opaque").textContent).toBe("after");
    view.dispose();
  });

  it("reads getters at each nested callback invocation", () => {
    let reads = 0;
    (globalThis as any).nextGetterValue = () => ++reads;
    (globalThis as any).twice = (read: () => number) => `${read()}:${read()}`;
    const { exports, report } = build(`
      function Callbacks() {
        const [state] = useState({ deep: { get value() { return nextGetterValue(); } } });
        return <p>{twice(() => state.deep.value)}</p>;
      }
    `);
    expect(report[0].mode).toBe("native");
    const view = mount(exports.Callbacks);
    expect(view.text).toBe("1:2");
    expect(reads).toBe(2);
    view.dispose();
  });

  it("keeps deferred getter reads inside their callback", () => {
    let reads = 0;
    let deferred: (() => number) | undefined;
    (globalThis as any).nextGetterValue = () => ++reads;
    (globalThis as any).saveRead = (read: () => number) => {
      deferred = read;
      return "saved";
    };
    const { exports } = build(`
      function Deferred() {
        const [state] = useState({ deep: { get value() { return nextGetterValue(); } } });
        return <p>{saveRead(function () { return state.deep.value; })}</p>;
      }
    `);
    const view = mount(exports.Deferred);
    expect(view.text).toBe("saved");
    expect(reads).toBe(0);
    expect(deferred!()).toBe(1);
    expect(deferred!()).toBe(2);
    view.dispose();
  });

  it("propagates reused functions without changing explicit useMemo equality", () => {
    const callback = Object.assign(() => {}, { label: "before" });
    (globalThis as any).makeCallback = () => callback;
    (globalThis as any).mutateCallback = (previous: { callback: typeof callback }) => {
      previous.callback.label = "after";
      return { ...previous };
    };
    (globalThis as any).callbackLabel = (value: typeof callback) => value.label;
    const { exports } = build(`
      function Callbacks() {
        const [state, setState] = useState({ callback: makeCallback() });
        const memo = useMemo(() => state.callback, [state]);
        return <div>
          <button onClick={() => setState(previous => mutateCallback(previous))}>update</button>
          <span id="inferred">{callbackLabel(state.callback)}</span>
          <span id="explicit">{callbackLabel(memo)}</span>
        </div>;
      }
    `);
    const view = mount(exports.Callbacks);
    view.click("button");
    expect(view.find("#inferred").textContent).toBe("after");
    expect(view.find("#explicit").textContent).toBe("before");
    view.dispose();
  });

  it("preserves SameValue for primitive projections without capturing Object", () => {
    const calls: unknown[] = [];
    (globalThis as any).recordValue = (value: number) => {
      calls.push(value);
      return 1 / value;
    };
    const { exports } = build(`
      function Primitives({ Object, equalPrimitives }) {
        const [state, setState] = useState({ value: 0 });
        return <div>
          <button id="negative" onClick={() => setState({ value: -0 })}>negative</button>
          <button id="nan" onClick={() => setState({ value: NaN })}>nan</button>
          <span>{recordValue(state.value)}</span>
        </div>;
      }
    `);
    const view = mount(exports.Primitives, { Object: null, equalPrimitives: null });
    expect(view.find("span").textContent).toBe("Infinity");
    view.click("#negative");
    expect(view.find("span").textContent).toBe("-Infinity");
    view.click("#nan");
    expect(view.find("span").textContent).toBe("NaN");
    const count = calls.length;
    view.click("#nan");
    expect(calls).toHaveLength(count);
    view.dispose();
  });

  it("caches static member derivations with the existing computed helper", () => {
    const { code } = build(`
      function Profile() {
        const [state] = useState({ user: { profile: { name: "initial" } } });
        const name = state.user.profile.name;
        return <span>{name}</span>;
      }
    `);

    expect(code).toContain("const name = computed(() => readSource(state).user.profile.name,");
  });

  it("recovers inline paths and stops unchanged siblings before downstream work", () => {
    const calls: number[] = [];
    (globalThis as any).expensive = (value: number) => {
      calls.push(value);
      return `value:${value}`;
    };
    const { code, exports } = build(`
      function DeepState() {
        const [state, setState] = useState({
          deep: {
            left: { value: 1 },
            right: { value: 2 },
          },
        });
        return <div>
          <button onClick={() => setState({
            ...state,
            deep: {
              ...state.deep,
              right: { value: state.deep.right.value + 1 },
            },
          })}>update right</button>
          <span id="left">{expensive(state.deep.left.value)}</span>
          <span id="right">{expensive(state.deep.right.value)}</span>
        </div>;
      }
    `);

    expect(code).toMatch(/const _\$path(?:_\d+)? = computed\(\(\) => readSource\(state\)\.deep\.left\.value,/);
    expect(code).toMatch(/const _\$path(?:_\d+)? = computed\(\(\) => readSource\(state\)\.deep\.right\.value,/);

    const view = mount(exports.DeepState);
    calls.length = 0;
    view.click("button");
    expect(calls).toEqual([3]);
    expect(view.find("#left").textContent).toBe("value:1");
    expect(view.find("#right").textContent).toBe("value:3");
    view.dispose();
  });

  it("projects static literal paths passed through a component boundary", () => {
    const { code } = build(`
      function Name({ value }) {
        return <span>{value}</span>;
      }
      function Profile() {
        const [state] = useState({ users: [{ name: "initial" }] });
        return <Name value={state?.["users"]?.[0]?.name} />;
      }
    `);

    expect(code).toMatch(/const _\$path(?:_\d+)? = computed\(\(\) => readSource\(state\)/);
  });

  it("preserves repeated getter reads and leaves dynamic and row-local paths alone", () => {
    let getterReads = 0;
    (globalThis as any).nextGetterValue = () => ++getterReads;
    (globalThis as any).identity = (value: unknown) => value;
    const repeated = build(`
      function RepeatedGetter() {
        const [state] = useState({ deep: { get value() { return nextGetterValue(); } } });
        return <p>{identity(state.deep.value)}:{identity(state.deep.value)}</p>;
      }
    `);
    expect(repeated.code.slice(0, repeated.code.indexOf('[Symbol.for("react-fgr.prepare")]')).match(/computed\(\(\) => readSource\(state\)\.deep\.value,/g)).toHaveLength(2);
    const getterView = mount(repeated.exports.RepeatedGetter);
    expect(getterView.text).toBe("1:2");
    getterView.dispose();

    const dynamic = build(`
      function Dynamic() {
        const [state] = useState({ left: 1 });
        const [key] = useState("left");
        return <p>{state[key]}</p>;
      }
    `);
    expect(dynamic.code).not.toMatch(/const _\$path(?:_\d+)? = computed/);

    const rows = build(`
      function Rows() {
        const [items] = useState([{ id: 1, name: "inner" }]);
        return <ul>{items.map((item) => <li key={item.id}>{item.name}</li>)}</ul>;
      }
    `);
    expect(rows.code).not.toContain("computed(() => readSource(item).name)");
    const rowsView = mount(rows.exports.Rows);
    expect(rowsView.text).toBe("inner");
    rowsView.dispose();
  });
});

describe("props", () => {
  it("passes props as accessors so a child updates without the parent rebuilding", () => {
    let childSetups = 0;
    (globalThis as any).childSetup = () => childSetups++;
    const { exports } = build(`
      function Child({ name }) {
        childSetup();
        return <span>{name}</span>;
      }
      function Parent() {
        const [name, setName] = useState("Seth");
        return (
          <div>
            <Child name={name} />
            <button onClick={() => setName("Webster")}>rename</button>
          </div>
        );
      }
    `);

    const view = mount(exports.Parent);
    expect(view.find("span").textContent).toBe("Seth");
    expect(childSetups).toBe(1);

    view.click("button");
    expect(view.find("span").textContent).toBe("Webster");
    expect(childSetups).toBe(1);
    view.dispose();
  });

  it("supports a props object", () => {
    const { exports } = build(`
      function Greeting(props) {
        return <h1>Hello {props.name}</h1>;
      }
      function App() {
        const [name, setName] = useState("world");
        return <div><Greeting name={name} /><button onClick={() => setName("there")}>x</button></div>;
      }
    `);
    const view = mount(exports.App);
    expect(view.text).toContain("Hello world");
    view.click("button");
    expect(view.text).toContain("Hello there");
    view.dispose();
  });

  it("applies default prop values on undefined", () => {
    const { exports } = build(`
      function Badge({ label = "none" }) {
        return <span>{label}</span>;
      }
      function App() {
        return <div><Badge /><Badge label="set" /></div>;
      }
    `);
    const view = mount(exports.App);
    expect(view.text).toBe("noneset");
    view.dispose();
  });

  it("passes children through", () => {
    const { exports } = build(`
      function Card({ children }) {
        return <section class="card">{children}</section>;
      }
      function App() {
        const [n, setN] = useState(1);
        return <Card><b>{n}</b><button onClick={() => setN(n + 1)}>+</button></Card>;
      }
    `);
    const view = mount(exports.App);
    expect(view.find("section.card b").textContent).toBe("1");
    view.click("button");
    expect(view.find("section.card b").textContent).toBe("2");
    view.dispose();
  });
});

describe("attributes and events", () => {
  it("binds a single attribute without touching siblings", () => {
    const { exports } = build(`
      function Box() {
        const [on, setOn] = useState(false);
        const cls = on ? "on" : "off";
        return <div id="box" class={cls} title="static" onClick={() => setOn(!on)}>x</div>;
      }
    `);
    const view = mount(exports.Box);
    const box = view.find("#box");
    expect(box.getAttribute("class")).toBe("off");
    expect(box.getAttribute("title")).toBe("static");
    view.click("#box");
    expect(box.getAttribute("class")).toBe("on");
    view.dispose();
  });

  it("bakes static attributes into the template and binds only the dynamic one", () => {
    const { code } = build(`
      function Box() {
        const [on, setOn] = useState(false);
        return <div class={on ? "on" : "off"} title="static" />;
      }
    `);
    // Static structure is cloned, not rebuilt: the title ships in the HTML.
    expect(code).toContain('template("<div title=\\"static\\">');
    expect(code).toContain('bindProp(');
    expect(code).not.toContain('bindProp(_$r, "title"');
  });

  it("does not write a reactive style object when its CSS values are unchanged", () => {
    (globalThis as any).styleForRevision = (_revision: number) => ({
      color: "red",
      "--accent": "gold",
    });
    const { exports } = build(`
      function Box() {
        const [revision, setRevision] = useState(0);
        const style = styleForRevision(revision);
        return <button style={style} onClick={() => setRevision(revision + 1)}>{revision}</button>;
      }
    `);
    const view = mount(exports.Box);
    const button = view.find("button");
    const observer = new MutationObserver(() => {});
    observer.observe(button, { attributes: true, attributeFilter: ["style"] });

    view.click("button");
    const records = observer.takeRecords();
    observer.disconnect();

    expect(button.textContent).toBe("1");
    expect(button.style.color).toBe("red");
    expect(button.style.getPropertyValue("--accent")).toBe("gold");
    expect(records).toEqual([]);
    view.dispose();
    delete (globalThis as any).styleForRevision;
  });

  it("updates a reused style object and clears properties it drops", () => {
    const sharedStyle: Record<string, string> = { color: "red", "--accent": "gold" };
    (globalThis as any).sharedStyleForRevision = (revision: number) => {
      if (revision > 0) {
        sharedStyle.color = "blue";
        delete sharedStyle["--accent"];
      }
      return sharedStyle;
    };
    const { exports } = build(`
      function Box() {
        const [revision, setRevision] = useState(0);
        return (
          <button style={sharedStyleForRevision(revision)} onClick={() => setRevision(revision + 1)}>
            {revision}
          </button>
        );
      }
    `);
    const view = mount(exports.Box);
    const button = view.find("button");

    view.click("button");

    expect(button.style.color).toBe("blue");
    expect(button.style.getPropertyValue("--accent")).toBe("");
    view.dispose();
    delete (globalThis as any).sharedStyleForRevision;
  });

  it("reads event handler arguments", () => {
    const { exports } = build(`
      function Input() {
        const [text, setText] = useState("");
        return (
          <div>
            <input value={text} onInput={(e) => setText(e.target.value)} />
            <p>{text}</p>
          </div>
        );
      }
    `);
    const view = mount(exports.Input);
    const input = view.find("input") as HTMLInputElement;
    input.value = "typed";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushEventCheckpoint();
    expect(view.find("p").textContent).toBe("typed");
    view.dispose();
  });

  it("builds parser-normalized nesting imperatively and templates the explicit form", () => {
    const implicit = build(`
      function Grid() {
        const [n, setN] = useState(1);
        return <table><tr><td>{n}</td></tr></table>;
      }
    `);
    // A template's innerHTML would gain a tbody and shift the td path.
    expect(implicit.code).toContain('h("table"');
    expect(implicit.code).not.toContain('template("<table');
    const view = mount(implicit.exports.Grid);
    expect(view.find("td").textContent).toBe("1");
    view.dispose();

    const explicit = build(`
      function Grid() {
        const [n, setN] = useState(1);
        return <table><tbody><tr><td>{n}</td></tr></tbody></table>;
      }
    `);
    expect(explicit.code).toContain('template("<table><tbody><tr><td>');
    expect(explicit.code).not.toContain('h("table"');
  });

  it("builds svg subtrees imperatively so descendants keep the SVG namespace", () => {
    const { code } = build(`
      function Icon() {
        return <svg viewBox="0 0 1 1"><g><path d="M0 0" /></g><foreignObject><div /></foreignObject></svg>;
      }
    `);
    expect(code).toContain('svg("path"');
    expect(code).toContain('svg("foreignObject"');
    expect(code).toContain('template("<div>');
  });

  it("emits React event names, capture phase, and per-event handler selection", () => {
    const { code } = build(`
      function Buttons() {
        const [flip, setFlip] = useState(false);
        const a = () => setFlip(true);
        const b = () => setFlip(false);
        return (
          <div onClickCapture={a}>
            <button onDoubleClick={a} onClick={flip ? b : a}>x</button>
          </div>
        );
      }
    `);
    expect(code).toContain('delegate(_$r, "click", a, "onClickCapture", true)');
    expect(code).toContain('delegate(_$n0, "dblclick", a, "onDoubleClick", false)');
    expect(code).toContain('delegate(_$n0, "click", (..._$args) => (readSource(flip) ? b : a)?.(..._$args), "onClick", false)');
  });
});

describe("conditionals", () => {
  const source = `
    function Toggle() {
      const [open, setOpen] = useState(false);
      const [count, setCount] = useState(0);
      return (
        <div>
          <button id="toggle" onClick={() => setOpen(!open)}>toggle</button>
          <button id="inc" onClick={() => setCount(count + 1)}>inc</button>
          {open ? <p id="body">open {count}</p> : <p id="body">closed</p>}
        </div>
      );
    }
  `;

  it("switches branches", () => {
    const { exports } = build(source);
    const view = mount(exports.Toggle);
    expect(view.find("#body").textContent).toBe("closed");
    view.click("#toggle");
    expect(view.find("#body").textContent).toBe("open 0");
    view.click("#inc");
    expect(view.find("#body").textContent).toBe("open 1");
    view.dispose();
  });

  it("keeps the branch alive across updates to its contents", () => {
    const { exports } = build(source);
    const view = mount(exports.Toggle);
    view.click("#toggle");
    const node = view.find("#body");
    view.click("#inc");
    // The branch did not flip, so the element is the same instance.
    expect(view.find("#body")).toBe(node);
    view.dispose();
  });

  it("handles `&&`", () => {
    const { exports } = build(`
      function Maybe() {
        const [show, setShow] = useState(false);
        return <div><button onClick={() => setShow(!show)}>t</button>{show && <span>here</span>}</div>;
      }
    `);
    const view = mount(exports.Maybe);
    expect(view.text).toBe("t");
    view.click("button");
    expect(view.text).toBe("there");
    view.click("button");
    expect(view.text).toBe("t");
    view.dispose();
  });

  it("supports nested conditionals without rebuilding the outer branch", () => {
    const { exports } = build(`
      function Nested() {
        const [outer, setOuter] = useState(true);
        const [inner, setInner] = useState(true);
        return (
          <div>
            <button id="o" onClick={() => setOuter(!outer)}>o</button>
            <button id="i" onClick={() => setInner(!inner)}>i</button>
            {outer ? <div id="wrap">{inner ? <em>yes</em> : <em>no</em>}</div> : <p>gone</p>}
          </div>
        );
      }
    `);
    const view = mount(exports.Nested);
    const wrap = view.find("#wrap");
    expect(view.find("em").textContent).toBe("yes");
    view.click("#i");
    expect(view.find("em").textContent).toBe("no");
    expect(view.find("#wrap")).toBe(wrap);
    view.dispose();
  });

  it("supports early returns of markup", () => {
    const { exports } = build(`
      function Gate({ ready }) {
        if (!ready) return <p>loading</p>;
        return <p>ready</p>;
      }
      function App() {
        const [ready, setReady] = useState(false);
        return <div><Gate ready={ready} /><button onClick={() => setReady(true)}>go</button></div>;
      }
    `);
    const view = mount(exports.App);
    expect(view.text).toContain("loading");
    view.click("button");
    expect(view.text).toContain("ready");
    view.dispose();
  });
});

describe("lists", () => {
  const source = `
    function Todos() {
      const [todos, setTodos] = useState([
        { id: 1, title: "a" },
        { id: 2, title: "b" },
      ]);
      const add = () => setTodos([...todos, { id: todos.length + 1, title: "n" }]);
      const reverse = () => setTodos([...todos].reverse());
      return (
        <div>
          <button id="add" onClick={add}>add</button>
          <button id="rev" onClick={reverse}>rev</button>
          <ul>
            {todos.map(todo => <li key={todo.id}>{todo.title}</li>)}
          </ul>
        </div>
      );
    }
  `;

  it("renders and grows", () => {
    const { exports } = build(source);
    const view = mount(exports.Todos);
    expect([...view.container.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["a", "b"]);
    view.click("#add");
    expect([...view.container.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["a", "b", "n"]);
    view.dispose();
  });

  it("keeps row identity across a reorder", () => {
    const { exports } = build(source);
    const view = mount(exports.Todos);
    const [first, second] = [...view.container.querySelectorAll("li")];
    view.click("#rev");
    const reordered = [...view.container.querySelectorAll("li")];
    expect(reordered.map((li) => li.textContent)).toEqual(["b", "a"]);
    // Same DOM nodes, moved rather than re-rendered.
    expect(reordered[0]).toBe(second);
    expect(reordered[1]).toBe(first);
    view.dispose();
  });

  it("does not re-render untouched rows when one item changes", () => {
    let renders = 0;
    (globalThis as any).rowRender = () => renders++;
    const { exports } = build(`
      function Row({ item }) {
        rowRender();
        return <li>{item.title}</li>;
      }
      function List() {
        const [items, setItems] = useState([{ id: 1, title: "a" }, { id: 2, title: "b" }]);
        const rename = () => setItems(items.map(i => i.id === 1 ? { id: 1, title: "A" } : i));
        return (
          <div>
            <button onClick={rename}>rename</button>
            <ul>{items.map(item => <Row key={item.id} item={item} />)}</ul>
          </div>
        );
      }
    `);
    const view = mount(exports.List);
    expect(renders).toBe(2);
    view.click("button");
    expect([...view.container.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["A", "b"]);
    // Rows are reused; nothing re-rendered.
    expect(renders).toBe(2);
    view.dispose();
  });

  it("exposes the index", () => {
    const { exports } = build(`
      function Ranked() {
        const [names] = useState(["x", "y"]);
        return <ul>{names.map((name, i) => <li key={name}>{i}:{name}</li>)}</ul>;
      }
    `);
    const view = mount(exports.Ranked);
    expect([...view.container.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["0:x", "1:y"]);
    view.dispose();
  });

  it("warns when a list has no key", () => {
    const { diagnostics } = build(`
      function L() {
        const [xs] = useState([1]);
        return <ul>{xs.map(x => <li>{x}</li>)}</ul>;
      }
    `);
    expect(diagnostics.map((d) => d.code)).toContain("missing-key");
  });
});

describe("effects", () => {
  it("runs layout effects after the component DOM and refs commit", () => {
    const seen: Array<string | null> = [];
    (globalThis as any).record = (value: Element | null) => seen.push(value?.tagName ?? null);

    const { exports, report } = build(`
      function App() {
        const element = useRef(null);
        useLayoutEffect(() => record(element.current), []);
        return <section ref={element}>ready</section>;
      }
    `);

    expect(report.every((unit) => unit.mode === "native")).toBe(true);
    const view = mount(exports.App);
    expect(seen).toEqual(["SECTION"]);
    view.dispose();
  });

  it("commits insertion, layout, and passive effects in React tree order", () => {
    const seen: string[] = [];
    (globalThis as any).record = (value: string) => seen.push(value);

    const { exports } = build(`
      function Child() {
        const element = useRef(null);
        useInsertionEffect(() => record("child:insertion:" + !!element.current), []);
        useLayoutEffect(() => record("child:layout:" + !!element.current), []);
        useEffect(() => record("child:passive:" + !!element.current), []);
        return <span ref={element}>child</span>;
      }

      function App() {
        const element = useRef(null);
        useInsertionEffect(() => record("parent:insertion:" + !!element.current), []);
        useLayoutEffect(() => record("parent:layout:" + !!element.current), []);
        useEffect(() => record("parent:passive:" + !!element.current), []);
        return <main ref={element}><Child /></main>;
      }
    `);

    const view = mount(exports.App);
    expect(seen).toEqual([
      "child:insertion:false",
      "parent:insertion:false",
      "child:layout:true",
      "parent:layout:true",
      "child:passive:true",
      "parent:passive:true",
    ]);
    view.dispose();
  });

  it("runs every passive cleanup before any next setup", () => {
    const seen: string[] = [];
    (globalThis as any).record = (value: string) => seen.push(value);

    const { exports } = build(`
      function Child({ value }) {
        useEffect(() => {
          record("child:setup:" + value);
          return () => record("child:cleanup:" + value);
        }, [value]);
        return <span>{value}</span>;
      }

      function App() {
        const [value, setValue] = useState(0);
        useEffect(() => {
          record("parent:setup:" + value);
          return () => record("parent:cleanup:" + value);
        }, [value]);
        return <button onClick={() => setValue(value + 1)}><Child value={value} /></button>;
      }
    `);

    const view = mount(exports.App);
    expect(seen).toEqual(["child:setup:0", "parent:setup:0"]);
    seen.length = 0;

    view.click("button");
    expect(seen).toEqual([
      "child:cleanup:0",
      "parent:cleanup:0",
      "child:setup:1",
      "parent:setup:1",
    ]);
    view.dispose();
  });

  it("runs layout cleanup before removal and passive cleanup after removal", () => {
    const seen: string[] = [];
    (globalThis as any).record = (value: string) => seen.push(value);

    const { exports } = build(`
      function Child() {
        const element = useRef(null);
        useLayoutEffect(() => () => {
          record("layout:" + !!element.current + ":" + element.current.isConnected);
        }, []);
        useEffect(() => () => {
          record("passive:" + !!element.current + ":" + element.current?.isConnected);
        }, []);
        return <span id="child" ref={element}>child</span>;
      }

      function App() {
        const [visible, setVisible] = useState(true);
        return <button onClick={() => setVisible(false)}>{visible && <Child />}</button>;
      }
    `);

    const view = mount(exports.App);
    view.click("button");
    expect(seen).toEqual(["layout:true:true", "passive:false:undefined"]);
    view.dispose();
  });

  it("runs deletion cleanups from parent to child within each effect phase", () => {
    const seen: string[] = [];
    (globalThis as any).record = (value: string) => seen.push(value);

    const { exports } = build(`
      function Child() {
        useLayoutEffect(() => () => record("child:layout"), []);
        useEffect(() => () => record("child:passive"), []);
        return <span>child</span>;
      }

      function Branch() {
        useLayoutEffect(() => () => record("parent:layout"), []);
        useEffect(() => () => record("parent:passive"), []);
        return <section><Child /></section>;
      }

      function App() {
        const [visible, setVisible] = useState(true);
        return <button onClick={() => setVisible(false)}>{visible && <Branch />}</button>;
      }
    `);

    const view = mount(exports.App);
    view.click("button");
    expect(seen).toEqual([
      "parent:layout",
      "child:layout",
      "parent:passive",
      "child:passive",
    ]);
    view.dispose();
  });

  it("skips all child work when the same batch removes its subtree", () => {
    const seen: string[] = [];
    (globalThis as any).derive = (label: string, value: number) => {
      seen.push(`derive:${label}:${value}`);
      return value + 1;
    };
    (globalThis as any).record = (value: string) => seen.push(value);

    const { exports, report } = build(`
      function Child({ value }) {
        const first = derive("first", value);
        const second = derive("second", first);
        const result = derive("third", second);
        useEffect(() => {
          record("effect:" + result);
          return () => record("cleanup:" + result);
        }, [result]);
        return <p id="child">{result}</p>;
      }

      function App() {
        const [visible, setVisible] = useState(true);
        const [value, setValue] = useState(0);
        const remove = () => {
          setValue(value + 1);
          setVisible(false);
        };
        return <button onClick={remove}>{visible && <Child value={value} />}</button>;
      }
    `);

    expect(report.every((unit) => unit.mode === "native")).toBe(true);
    const view = mount(exports.App);
    const removedChild = view.find("#child");
    expect(seen).toEqual([
      "derive:first:0",
      "derive:second:1",
      "derive:third:2",
      "effect:3",
    ]);

    seen.length = 0;
    view.click("button");

    expect(view.container.querySelector("#child")).toBeNull();
    expect(removedChild.textContent).toBe("3");
    expect(seen).toEqual(["cleanup:3"]);
    view.dispose();
  });

  it("infers dependencies and re-runs on change", () => {
    const seen: string[] = [];
    (globalThis as any).record = (value: string) => seen.push(value);
    const { code, exports } = build(`
      function Title() {
        const [count, setCount] = useState(0);
        useEffect(() => {
          record("count:" + count);
        });
        return <button onClick={() => setCount(count + 1)}>go</button>;
      }
    `);
    expect(code).toContain("passiveEffect(");
    const view = mount(exports.Title);
    expect(seen).toEqual(["count:0"]);
    view.click("button");
    expect(seen).toEqual(["count:0", "count:1"]);
    view.dispose();
  });

  it("preserves explicit dependency identity when the effect body reads an equal projection", () => {
    const seen: string[] = [];
    (globalThis as any).record = (value: string) => seen.push(value);
    const { exports } = build(`
      function Identity() {
        const [state, setState] = useState({ value: 0 });
        const label = useMemo(() => "object:" + state.value, [state]);
        useEffect(() => record(label), [state]);
        return <button onClick={() => setState({ value: 0 })}>{label}</button>;
      }
    `);
    const view = mount(exports.Identity);
    expect(seen).toEqual(["object:0"]);
    view.click("button");
    expect(seen).toEqual(["object:0", "object:0"]);
    view.dispose();
  });

  it("compares an explicit dependency expression by its projected value", () => {
    let runs = 0;
    (globalThis as any).record = () => runs++;
    const { exports } = build(`
      function Projection() {
        const [count, setCount] = useState(0);
        useEffect(() => record(), [count % 2]);
        return <>
          <button id="same" onClick={() => setCount(count + 2)}>{count}</button>
          <button id="change" onClick={() => setCount(count + 1)}>change</button>
        </>;
      }
    `);
    const view = mount(exports.Projection);
    expect(runs).toBe(1);
    view.click("#same");
    expect(runs).toBe(1);
    view.click("#change");
    expect(runs).toBe(2);
    view.dispose();
  });

  it("reports and retains an inferred effect source behind a projected dependency", () => {
    const seen: number[] = [];
    (globalThis as any).record = (value: number) => seen.push(value);
    const result = build(`
      function ProjectionBody() {
        const [count, setCount] = useState(0);
        useEffect(() => record(count), [count % 2]);
        return <button onClick={() => setCount(count + 2)}>{count}</button>;
      }
    `);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "deps-inferred", message: expect.stringContaining("omits count") }),
    );
    expect(result.report[0].mode).toBe("native");
    const view = mount(result.exports.ProjectionBody);
    expect(seen).toEqual([0]);
    view.click("button");
    expect(seen).toEqual([0, 2]);
    view.dispose();
  });

  it("reports an omitted prop against a different direct prop dependency", () => {
    const result = build(`
      function PropIdentity(props) {
        useEffect(() => record(props.value), [props.id]);
        return <p>{props.value}</p>;
      }
    `);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "deps-inferred", message: expect.stringContaining("omits props.value") }),
    );
    expect(result.report[0].mode).toBe("native");
  });

  it("reads a written dependency outside the effect body's snapshot prelude", () => {
    const seen: number[] = [];
    (globalThis as any).record = (value: number) => seen.push(value);
    const { exports } = build(`
      function SnapshotDependency() {
        const [count, setCount] = useState(0);
        useEffect(() => record(count), [count]);
        return <button onClick={() => setCount(count + 1)}>{count}</button>;
      }
    `);
    const view = mount(exports.SnapshotDependency);
    expect(seen).toEqual([0]);
    view.click("button");
    expect(seen).toEqual([0, 1]);
    view.dispose();
  });

  it("uses a written useMemo dependency even when its factory has no reactive read", () => {
    let calls = 0;
    (globalThis as any).makeToken = () => ++calls;
    const { exports } = build(`
      function Token() {
        const [state, setState] = useState({ value: 0 });
        const token = useMemo(() => makeToken(), [state]);
        return <button onClick={() => setState({ value: 0 })}>{token}</button>;
      }
    `);
    const view = mount(exports.Token);
    expect(view.text).toBe("1");
    view.click("button");
    expect(view.text).toBe("2");
    expect(calls).toBe(2);
    view.dispose();
  });

  it("refuses a spread dependency instead of silently omitting its entries", () => {
    for (const body of [
      "useEffect(() => record(values), [...values]); return <p>effect</p>;",
      "const result = useMemo(() => record(values), [...values]); return <p>{String(result)}</p>;",
      "const result = useCallback(() => record(values), [...values]); return <p>{String(result)}</p>;",
      "useImperativeHandle(handle, () => ({ values }), [...values]); return <p>handle</p>;",
    ]) {
      const result = build(`
        function Spread({ values, handle }) {
          ${body}
        }
      `);
      expect(result.report[0].mode).toBe("bailout");
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "deps-shape",
          message: expect.stringContaining("cannot compile a dependency array with a spread"),
        }),
      );
    }
  });

  it("runs a `[]` effect once and keeps its mount snapshot", () => {
    const seen: string[] = [];
    (globalThis as any).record = (value: string) => seen.push(value);
    const { exports, diagnostics } = build(`
      function Once() {
        const [count, setCount] = useState(0);
        useEffect(() => {
          record("mount:" + count);
        }, []);
        return <button onClick={() => setCount(count + 1)}>go</button>;
      }
    `);
    const view = mount(exports.Once);
    view.click("button");
    expect(seen).toEqual(["mount:0"]);
    expect(diagnostics.map((d) => d.code)).toContain("mount-snapshot");
    view.dispose();
  });

  it("runs cleanup between re-runs and on unmount", () => {
    const seen: string[] = [];
    (globalThis as any).record = (value: string) => seen.push(value);
    const { exports } = build(`
      function Sub() {
        const [id, setId] = useState(1);
        useEffect(() => {
          record("open:" + id);
          return () => record("close:" + id);
        });
        return <button onClick={() => setId(id + 1)}>go</button>;
      }
    `);
    const view = mount(exports.Sub);
    view.click("button");
    view.dispose();
    expect(seen).toEqual(["open:1", "close:1", "open:2", "close:2"]);
  });
});

describe("snapshot semantics", () => {
  it("keeps a named async handler's local shadow distinct from outer state", async () => {
    const { code, exports, report } = build(`
      function Composer() {
        const [now] = useState(() => "outer");
        const [optimistic, setOptimistic] = useState(null);
        const submitMessage = async (event) => {
          event.preventDefault();
          const now = "2026-08-27T07:56:48.568Z";
          setOptimistic({ text: "hello", at: now });
        };
        return (
          <form id="composer" onSubmit={submitMessage}>
            <output>{optimistic?.at ?? now}</output>
          </form>
        );
      }
    `);
    expect(report).toEqual([{ name: "Composer", kind: "component", mode: "native" }]);
    expect(code).toContain('at: now');
    expect(code).not.toContain('at: readSource(now)');

    const view = mount(exports.Composer);
    view.find("#composer").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flushEventCheckpoint();
    expect(view.text).toBe("2026-08-27T07:56:48.568Z");
    view.dispose();
  });

  it("a deferred read sees the value from when the handler ran, as React does", async () => {
    const seen: number[] = [];
    (globalThis as any).record = (value: number) => seen.push(value);
    const { exports } = build(`
      function Counter() {
        const [count, setCount] = useState(0);
        function handleClick() {
          setTimeout(() => { record(count); }, 0);
          setCount(count + 1);
        }
        return <button onClick={handleClick}>{count}</button>;
      }
    `);
    const view = mount(exports.Counter);
    view.click("button");
    view.click("button");
    await new Promise((resolve) => setTimeout(resolve, 5));
    // React would log the count captured by each render: 0 then 1.
    expect(seen).toEqual([0, 1]);
    view.dispose();
  });

  it("a handler sees frozen state after it writes, as React does", () => {
    const seen: number[] = [];
    (globalThis as any).record = (value: number) => seen.push(value);
    const { exports } = build(`
      function Counter() {
        const [count, setCount] = useState(0);
        const bump = () => {
          setCount(count + 1);
          record(count);
        };
        return <button onClick={bump}>{count}</button>;
      }
    `);
    const view = mount(exports.Counter);
    view.click("button");
    expect(seen).toEqual([0]);
    expect(view.text).toBe("1");
    view.dispose();
  });

  it("functional updates compose within one handler", () => {
    const { exports } = build(`
      function Counter() {
        const [count, setCount] = useState(0);
        const triple = () => { setCount(c => c + 1); setCount(c => c + 1); setCount(c => c + 1); };
        return <button onClick={triple}>{count}</button>;
      }
    `);
    const view = mount(exports.Counter);
    view.click("button");
    expect(view.text).toBe("3");
    view.dispose();
  });
});

describe("custom hooks", () => {
  it("compiles a hook into graph nodes shared by its caller", () => {
    const { exports, report } = build(`
      function useCounter(start) {
        const [count, setCount] = useState(start);
        const increment = () => setCount(count + 1);
        return { count, increment };
      }
      function App() {
        const { count, increment } = useCounter(10);
        const doubled = count * 2;
        return <button onClick={increment}>{count}/{doubled}</button>;
      }
    `);
    expect(report.find((unit) => unit.name === "useCounter")?.mode).toBe("native");
    const view = mount(exports.App);
    expect(view.text).toBe("10/20");
    view.click("button");
    expect(view.text).toBe("11/22");
    view.dispose();
  });

  it("supports the tuple-returning shape", () => {
    const { exports } = build(`
      function useToggle(initial) {
        const [on, setOn] = useState(initial);
        const toggle = () => setOn(!on);
        return [on, toggle];
      }
      function App() {
        const [on, toggle] = useToggle(false);
        return <button onClick={toggle}>{on ? "on" : "off"}</button>;
      }
    `);
    const view = mount(exports.App);
    expect(view.text).toBe("off");
    view.click("button");
    expect(view.text).toBe("on");
    view.dispose();
  });

  it("threads reactive arguments into a hook", () => {
    const { exports } = build(`
      function useDoubled(value) {
        const doubled = value * 2;
        return { doubled };
      }
      function App() {
        const [n, setN] = useState(2);
        const { doubled } = useDoubled(n);
        return <button onClick={() => setN(n + 1)}>{doubled}</button>;
      }
    `);
    const view = mount(exports.App);
    expect(view.text).toBe("4");
    view.click("button");
    expect(view.text).toBe("6");
    view.dispose();
  });
});

describe("useMemo, useCallback and useRef", () => {
  it("honours useMemo and reports when it is unnecessary", () => {
    const { exports, diagnostics } = build(`
      function App() {
        const [items, setItems] = useState([1, 2, 3]);
        const total = useMemo(() => items.reduce((sum, n) => sum + n, 0), [items]);
        return <button onClick={() => setItems([...items, 4])}>{total}</button>;
      }
    `);
    const view = mount(exports.App);
    expect(view.text).toBe("6");
    view.click("button");
    expect(view.text).toBe("10");
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    view.dispose();
  });

  it("reports stable compiled identity for a reactive useCallback dependency", () => {
    const result = build(`
      function App() {
        const [n, setN] = useState(0);
        const bump = useCallback(() => setN(n + 1), [n]);
        return <button onClick={bump}>{n}</button>;
      }
    `);
    expect(result.report[0].mode).toBe("compat");
    expect(result.diagnostics.map((d) => d.code)).not.toContain("useCallback-redundant");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "useCallback-identity",
        message: expect.stringContaining("dependency values (`n`)"),
      }),
    );
  });

  it("warns even when the callback body does not read its reactive identity dependency", () => {
    const result = build(`
      function App() {
        const [n, setN] = useState(0);
        const stableBody = useCallback(() => record(), [n]);
        return <button onClick={() => { stableBody(); setN(n + 1); }}>{n}</button>;
      }
    `);
    expect(result.report[0].mode).toBe("compat");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "useCallback-identity",
        message: expect.stringContaining("dependency values (`n`)"),
      }),
    );
  });

  it("attributes a projected useCallback dependency to its expression value", () => {
    const result = build(`
      function App() {
        const [count] = useState(0);
        const projected = useCallback(() => record(count), [count % 2]);
        return <button onClick={projected}>run</button>;
      }
    `);
    const warning = result.diagnostics.find((diagnostic) => diagnostic.code === "useCallback-identity");
    expect(warning?.message).toContain("a dependency expression");
    expect(warning?.message).not.toContain("`count`");
    expect(result.diagnostics.filter((diagnostic) => diagnostic.severity === "warning").map((diagnostic) => diagnostic.code)).toEqual([
      "useCallback-identity",
      "callback-deps-inferred",
    ]);
  });

  it("reports a callback body read omitted from a non-empty dependency array", () => {
    const result = build(`
      function App() {
        const [a] = useState(0);
        const [b] = useState(0);
        const callback = useCallback(() => record(a, b), [a]);
        return <button onClick={callback}>run</button>;
      }
    `);
    expect(result.report[0].mode).toBe("compat");
    expect(result.diagnostics.filter((diagnostic) => diagnostic.severity === "warning").map((diagnostic) => diagnostic.code)).toEqual([
      "useCallback-identity",
      "callback-deps-inferred",
    ]);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "callback-deps-inferred",
        message: expect.stringContaining("only when a written dependency changes"),
      }),
    );
  });

  it("attributes a direct useCallback prop dependency by name", () => {
    const result = build(`
      function App(props) {
        const callback = useCallback(() => record(), [props.id]);
        return <button onClick={callback}>run</button>;
      }
    `);
    const warning = result.diagnostics.find((diagnostic) => diagnostic.code === "useCallback-identity");
    expect(warning?.message).toContain("`props.id`");
    expect(warning?.message).not.toContain("a dependency expression");
  });

  it("reports callback identity without a dependency array and emits no redundant note", () => {
    const result = build(`
      function App() {
        const callback = useCallback(() => record());
        return <button onClick={callback}>run</button>;
      }
    `);
    expect(result.report[0].mode).toBe("compat");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "useCallback-identity",
        message: expect.stringContaining("no dependency array"),
      }),
    );
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain("useCallback-redundant");
  });

  it("keeps an empty useCallback dependency array out of the identity warning", () => {
    const result = build(`
      function App() {
        const stable = useCallback(() => record(), []);
        return <button onClick={stable}>run</button>;
      }
    `);
    expect(result.report[0].mode).toBe("native");
    expect(result.diagnostics.map((d) => d.code)).toContain("useCallback-redundant");
    expect(result.diagnostics.map((d) => d.code)).not.toContain("useCallback-identity");
  });

  it("does not claim an opaque written useCallback dependency is stable", () => {
    const result = build(`
      let external = 0;
      function App() {
        const callback = useCallback(() => record(), [external]);
        return <button onClick={callback}>run</button>;
      }
    `);
    expect(result.report[0].mode).toBe("compat");
    expect(result.diagnostics.filter((diagnostic) => diagnostic.severity === "warning").map((diagnostic) => diagnostic.code)).toEqual([
      "useCallback-identity",
    ]);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "useCallback-identity", message: expect.stringContaining("`external`") }),
    );
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain("useCallback-redundant");
  });

  it("stays silent instead of claiming redundancy for a non-empty stable literal array", () => {
    const result = build(`
      function App() {
        const callback = useCallback(() => record(), [1]);
        return <button onClick={callback}>run</button>;
      }
    `);
    expect(result.report[0].mode).toBe("native");
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain("useCallback-identity");
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain("useCallback-redundant");
  });

  it("treats dependency-array holes as stable undefined values", () => {
    const result = build(`
      function App() {
        const callback = useCallback(() => record(), [1, , 2]);
        return <button onClick={callback}>run</button>;
      }
    `);
    expect(result.report[0].mode).toBe("native");
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain("useCallback-identity");
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain("useCallback-redundant");
  });

  it("reports a reactive callback read held stale by an empty dependency array", () => {
    const seen: number[] = [];
    (globalThis as any).record = (value: number) => seen.push(value);
    const result = build(`
      function App() {
        const [n, setN] = useState(0);
        const stale = useCallback(() => record(n), []);
        return <>
          <button id="increment" onClick={() => setN(n + 1)}>{n}</button>
          <button id="run" onClick={stale}>run</button>
        </>;
      }
    `);
    expect(result.report[0].mode).toBe("compat");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "callback-deps-inferred", message: expect.stringContaining("reads n live") }),
    );
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain("useCallback-redundant");
    const view = mount(result.exports.App);
    view.click("#increment");
    view.click("#run");
    expect(seen).toEqual([1]);
    view.dispose();
  });

  it("reports a reactive value omitted from a written useMemo dependency array", () => {
    const result = build(`
      function App() {
        const [a] = useState(1);
        const [b] = useState(2);
        const total = useMemo(() => a + b, [a]);
        return <p>{total}</p>;
      }
    `);
    const note = result.diagnostics.find((diagnostic) => diagnostic.code === "memo-deps-inferred");
    expect(note?.message).toContain("tracks b directly");
    expect(note?.message).toContain("can rerun");
    expect(result.report[0].mode).toBe("compat");
  });

  it("reports an empty useMemo dependency array when its factory reads reactive values", () => {
    const result = build(`
      function App() {
        const [value] = useState(1);
        const memo = useMemo(() => value, []);
        return <p>{memo}</p>;
      }
    `);
    expect(result.report[0].mode).toBe("compat");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "memo-deps-inferred", message: expect.stringContaining("tracks value directly") }),
    );
  });

  it("reports a factory source that a projected useMemo dependency does not gate directly", () => {
    const result = build(`
      function App() {
        const [n, setN] = useState(0);
        const label = useMemo(() => "n=" + n, [n > 3]);
        return <button onClick={() => setN(n + 1)}>{label}</button>;
      }
    `);
    expect(result.report[0].mode).toBe("compat");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "memo-deps-inferred", message: expect.stringContaining("tracks n directly") }),
    );
    const view = mount(result.exports.App);
    expect(view.text).toBe("n=0");
    view.click("button");
    expect(view.text).toBe("n=1");
    view.dispose();
  });

  it("reports a prop omitted from a useMemo dependency array", () => {
    const result = build(`
      function App(props) {
        const [b] = useState(1);
        const total = useMemo(() => props.a + b, [b]);
        return <p>{total}</p>;
      }
    `);
    expect(result.report[0].mode).toBe("compat");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "memo-deps-inferred", message: expect.stringContaining("props.a") }),
    );
  });

  it("keeps useRef outside the graph", () => {
    const { exports } = build(`
      function App() {
        const box = useRef(0);
        const [n, setN] = useState(0);
        const bump = () => { box.current = box.current + 1; setN(n + 1); };
        return <button onClick={bump}>{n}:{box.current}</button>;
      }
    `);
    const view = mount(exports.App);
    view.click("button");
    // The ref is not reactive, so the text that read it does not update.
    expect(view.text).toBe("1:0");
    view.dispose();
  });
});

describe("bailout", () => {
  it("bails per component and leaves the rest native", () => {
    const { report, diagnostics } = build(`
      function Fine() {
        const [n, setN] = useState(0);
        return <button onClick={() => setN(n + 1)}>{n}</button>;
      }
      function Legacy(props) {
        if (props.extra) { void 0; }
        return <p>old</p>;
      }
    `);
    expect(report).toEqual([
      { name: "Fine", kind: "component", mode: "native" },
      { name: "Legacy", kind: "component", mode: "bailout" },
    ]);
    expect(diagnostics.find((d) => d.code === "control-flow")?.component).toBe("Legacy");
  });

  it("rejects a rest binding read as a value rather than guessing its shape", () => {
    // The remainder record is reactive, not a plain object; only a JSX spread
    // may consume it. Any other read keeps the narrowed `rest-props` refusal.
    const { diagnostics, report } = build(`
      function App({ label, ...rest }) {
        console.log(rest);
        return <div {...rest}>{label}</div>;
      }
    `);
    expect(diagnostics.map((d) => d.code)).toContain("rest-props");
    expect(report).toEqual([{ name: "App", kind: "component", mode: "bailout" }]);
  });

  it("rejects an unknown hook instead of assuming a shape", () => {
    const { diagnostics } = build(`
      function App() {
        const value = useThirdParty();
        return <p>{value}</p>;
      }
    `);
    expect(diagnostics.map((d) => d.code)).toContain("unknown-hook");
  });
});

describe("performance machinery", () => {
  it("uses scalar template bindings and promotes when a child becomes structural", () => {
    const { code, exports } = build(`
      function App() {
        const [open, setOpen] = useState(false);
        return <div><button onClick={() => setOpen(!open)}>toggle</button><section>{open ? <b>open</b> : "closed"}</section></div>;
      }
    `);

    expect(code).toContain("bindText(");
    const view = mount(exports.App);
    expect(view.find("section").textContent).toBe("closed");
    view.click("button");
    expect(view.find("section b").textContent).toBe("open");
    view.click("button");
    expect(view.find("section").textContent).toBe("closed");
    view.dispose();
  });

  it("fuses scalar child sinks with the same dependency vector", () => {
    const { code, exports } = build(`
      function App() {
        const [item, setItem] = useState({ id: 1, label: "one" });
        return <div>
          <button onClick={() => setItem({ id: 2, label: "two" })}>update</button>
          <p>{item.id}</p><span>{item.label}</span>
        </div>;
      }
    `);

    expect(code).toContain("updateChild(");
    const fusedBody = code.match(/effectOwned\(\(\) => \{[\s\S]*?\}\);/)?.[0] ?? "";
    expect((fusedBody.match(/updateChild\(/g) ?? []).length).toBe(2);

    const view = mount(exports.App);
    expect(view.find("p").textContent).toBe("1");
    expect(view.find("span").textContent).toBe("one");
    view.click("button");
    expect(view.find("p").textContent).toBe("2");
    expect(view.find("span").textContent).toBe("two");
    view.dispose();
  });

  it("resolves static template paths without retaining live child collections", () => {
    const { code, exports } = build(`
      function App() {
        const [count, setCount] = useState(0);
        return (
          <main>
            <span>head</span>
            <section><button onClick={() => setCount(count + 1)}>+</button><strong>{count}</strong></section>
            <i>tail</i>
          </main>
        );
      }
    `);

    expect(code).not.toContain(".childNodes[");
    const view = mount(exports.App);
    view.click("button");
    expect(view.find("strong").textContent).toBe("1");
    expect(view.text).toBe("head+1tail");
    view.dispose();
  });

  it("compiles shared-signal comparisons in lists into a selector", () => {
    const { code } = build(`
      function List() {
        const [selected, setSelected] = useState(0);
        const [items] = useState([{ id: 1 }, { id: 2 }, { id: 3 }]);
        return <ul>{items.map((item) => (
          <Row key={item.id} item={item} active={item.id === selected} onPick={() => setSelected(item.id)} />
        ))}</ul>;
      }
      function Row({ item, active, onPick }) {
        return <li class={active ? "on" : ""} onClick={onPick}>{item.id}</li>;
      }
    `);
    expect(code).toContain("eachSource(");
    expect(code).toContain("selectorSource(selected)");
    expect(code).toContain("_$sel_selected(readSource(item).id)");
    expect(code).toContain("item: item");
    expect(code).toContain("readInput(item).id");
    expect(code.slice(0, code.indexOf('[Symbol.for("react-fgr.prepare")]'))).not.toContain("item: () => readSource(item)");
  });

  it("wakes only the rows whose selection flipped", () => {
    const { exports } = build(`
      function Row({ item, active, onPick }) {
        return <li class={active ? "on" : ""} onClick={onPick}>{item.id}</li>;
      }
      function List() {
        const [selected, setSelected] = useState(0);
        const [items] = useState([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }]);
        return <ul>{items.map((item) => (
          <Row key={item.id} item={item} active={item.id === selected} onPick={() => setSelected(item.id)} />
        ))}</ul>;
      }
    `);
    const view = mount(exports.List);
    const items = () => [...view.container.querySelectorAll("li")];
    items()[1].dispatchEvent(new Event("click", { bubbles: true }));
    flushEventCheckpoint();
    expect(items().map((li) => li.getAttribute("class"))).toEqual(["", "on", "", "", ""]);

    const { effects } = measure(() => {
      items()[3].dispatchEvent(new Event("click", { bubbles: true }));
      flushEventCheckpoint();
    });
    expect(items().map((li) => li.getAttribute("class"))).toEqual(["", "", "", "on", ""]);
    // The selector effect plus the two rows whose flag flipped — not all five.
    expect(effects).toBeLessThanOrEqual(3);
    view.dispose();
  });

  it("performs a keyed swap as two moves with row identity preserved", () => {
    const { exports } = build(`
      function List() {
        const [items, setItems] = useState([1, 2, 3, 4, 5].map((n) => ({ id: n })));
        const swap = () => {
          const copy = items.slice();
          const tmp = copy[1];
          copy[1] = copy[3];
          copy[3] = tmp;
          setItems(copy);
        };
        return <div><button onClick={swap}>swap</button><ul>{items.map((item) => <li key={item.id}>{item.id}</li>)}</ul></div>;
      }
    `);
    const view = mount(exports.List);
    const before = [...view.container.querySelectorAll("li")];
    const observer = new MutationObserver(() => {});
    observer.observe(view.find("ul"), { childList: true });

    view.click("button");
    const records = observer.takeRecords();
    observer.disconnect();

    const after = [...view.container.querySelectorAll("li")];
    expect(after.map((li) => li.textContent)).toEqual(["1", "4", "3", "2", "5"]);
    expect(after[1]).toBe(before[3]);
    expect(after[3]).toBe(before[1]);
    // Two moves: each is one removal+insertion pair, not a cascade.
    expect(records.length).toBeLessThanOrEqual(4);
    view.dispose();
  });

  it("moves and removes multi-node keyed rows as stable ranges", () => {
    const { exports } = build(`
      function Pair({ item }) {
        return <><i data-id={item}>{item}</i><b>{item}</b></>;
      }
      function List() {
        const [items, setItems] = useState([1, 2, 3]);
        return <div>
          <button id="swap" onClick={() => setItems([3, 2, 1])}>swap</button>
          <button id="remove" onClick={() => setItems(items.filter(x => x !== 2))}>remove</button>
          <section>{items.map(item => <Pair key={item} item={item} />)}</section>
        </div>;
      }
    `);
    const view = mount(exports.List);
    const before = [...view.container.querySelectorAll("i")];

    view.click("#swap");
    const swapped = [...view.container.querySelectorAll("i")];
    expect(swapped.map((node) => node.textContent)).toEqual(["3", "2", "1"]);
    expect(swapped[0]).toBe(before[2]);
    expect(swapped[2]).toBe(before[0]);

    view.click("#remove");
    expect([...view.container.querySelectorAll("section > *")].map((node) => node.textContent)).toEqual([
      "3",
      "3",
      "1",
      "1",
    ]);
    view.dispose();
  });

  it("moves a keyed component row when a causal message appears before it", () => {
    const { exports } = build(`
      function LiveTurn({ entry }) {
        return <article data-id={entry.id}>{entry.label}</article>;
      }
      function TimelineItem({ entry }) {
        return <article data-id={entry.id}>{entry.label}</article>;
      }
      function ProjectedTurn({ entry }) {
        if (entry.type === "live") return <LiveTurn entry={entry} />;
        return <TimelineItem entry={entry} />;
      }
      function Messages() {
        const first = { type: "timeline", id: "message-1", label: "First" };
        const causal = { type: "timeline", id: "message-2", label: "Causal" };
        const live = { type: "live", id: "live-1", label: "Working" };
        const [entries, setEntries] = useState([first, live]);
        return <div>
          <button onClick={() => setEntries([first, causal, live])}>observe message</button>
          <section>{entries.map(entry => <ProjectedTurn key={entry.id} entry={entry} />)}</section>
        </div>;
      }
    `);
    const view = mount(exports.Messages);

    const before = [...view.container.querySelectorAll("article")];
    const live = before[1];
    expect(before.map((node) => node.dataset.id))
      .toEqual(["message-1", "live-1"]);
    view.click("button");
    const after = [...view.container.querySelectorAll("article")];
    expect(after.map((node) => node.dataset.id))
      .toEqual(["message-1", "message-2", "live-1"]);
    expect(after[2]).toBe(live);
    view.dispose();
  });

  it("delegates bubbling events through the document", () => {
    const { code, exports } = build(`
      function App() {
        const [n, setN] = useState(0);
        return <div><button onClick={() => setN(n + 1)}>hit</button><b>{n}</b></div>;
      }
    `);
    expect(code).toContain('delegate(');
    const view = mount(exports.App);
    view.click("button");
    view.click("button");
    expect(view.find("b").textContent).toBe("2");
    view.dispose();
  });

  it("respects stopPropagation in delegated handlers", () => {
    const seen: string[] = [];
    (globalThis as any).record = (name: string) => seen.push(name);
    const { exports } = build(`
      function App() {
        return (
          <div onClick={() => record("outer")}>
            <button onClick={(e) => { record("inner"); e.stopPropagation(); }}>hit</button>
          </div>
        );
      }
    `);
    const view = mount(exports.App);
    view.click("button");
    expect(seen).toEqual(["inner"]);
    view.dispose();
  });
});

describe("unkeyed lists", () => {
  it("keys by index and still renders and updates", () => {
    const { exports } = build(`
      function L() {
        const [xs, setXs] = useState([10, 20]);
        return <div><button onClick={() => setXs([...xs, 30])}>+</button><ul>{xs.map(x => <li>{x}</li>)}</ul></div>;
      }
    `);
    const view = mount(exports.L);
    expect([...view.container.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["10", "20"]);
    view.click("button");
    expect([...view.container.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["10", "20", "30"]);
    view.dispose();
  });
});

describe("React API resolution by binding", () => {
  it("recognises an aliased hook import and prunes the dead specifier", () => {
    const source = `
      import { useState as state } from "react";
      export function App() {
        const [n, setN] = state(0);
        return <button onClick={() => setN(n + 1)}>{n}</button>;
      }
    `;
    const { code } = compileModule(source);
    expect(code).not.toContain('from "react"');
    expect(code).not.toContain("state(");
    const { exports, report } = build(source);
    expect(report).toEqual([{ name: "App", kind: "component", mode: "native" }]);
    const view = mount(exports.App);
    view.click("button");
    expect(view.text).toBe("1");
    view.dispose();
  });

  it("resolves namespaced React constructs to the runtime", () => {
    const source = `
      import React from "react";
      const Ctx = React.createContext("light");
      export function App() {
        const theme = React.useContext(Ctx);
        return <p>{theme}</p>;
      }
    `;
    const { code } = compileModule(source);
    expect(code).not.toContain("React");
    expect(code).toContain("const Ctx = createContext(");
    const view = mount(build(source).exports.App);
    expect(view.text).toBe("light");
    view.dispose();
  });

  it("treats <React.Suspense> and an aliased Suspense as the runtime component", () => {
    for (const source of [
      `import React from "react";
       export function App() { return <React.Suspense fallback={<p>..</p>}><p>ok</p></React.Suspense>; }`,
      `import { Suspense as S } from "react";
       export function App() { return <S fallback={<p>..</p>}><p>ok</p></S>; }`,
    ]) {
      const { code, report, diagnostics } = build(source);
      expect(report).toEqual([{ name: "App", kind: "component", mode: "native" }]);
      expect(diagnostics).toEqual([]);
      expect(code).not.toContain("island");
      const view = mount(build(source).exports.App);
      expect(view.text).toBe("ok");
      view.dispose();
    }
  });

  it("does not mistake a local hook named like React's for React's", () => {
    const { exports, report } = build(`
      function useState() { return { a: 7 }; }
      function App() { const { a } = useState(); return <p>{a}</p>; }
    `);
    expect(report.map((u) => u.mode)).toEqual(["native", "native"]);
    const view = mount(exports.App);
    expect(view.text).toBe("7");
    view.dispose();
  });
});

describe("hygiene of generated names", () => {
  it("aliases runtime helpers and temporaries the source already uses", () => {
    const source = `
      const _$tmpl0 = "user";
      function App() {
        const signal = [1, 2, 3];
        const computed = 10;
        const readInput = 5;
        const runEvent = () => 100;
        const [n, setN] = useState(0);
        const big = useMemo(() => signal.filter((x) => x > n), [n]);
        return (
          <button onClick={() => setN(n + runEvent())}>
            <b>{_$tmpl0}</b>{big.length}:{computed + readInput}
          </button>
        );
      }
    `;
    const { code, exports, report } = build(source);
    expect(report).toEqual([{ name: "App", kind: "component", mode: "native" }]);
    expect(code).toContain('const _$tmpl0 = "user"');
    const view = mount(exports.App);
    expect(view.text).toBe("user3:15");
    view.click("button");
    expect(view.text).toBe("user0:15");
    view.dispose();
  });

  it("keeps a runtime helper's spelling when the source only imported it from React", () => {
    const { code } = compileModule(`
      import { useContext, createContext } from "react";
      const Ctx = createContext(1);
      export function App() { const v = useContext(Ctx); return <p>{v}</p>; }
    `);
    expect(code).toContain("useContext(Ctx)");
    expect(code).not.toContain("_$useContext");
    expect(code).not.toContain('from "react"');
  });
});

describe("anonymous default exports", () => {
  it("names, compiles and mounts an anonymous default function", () => {
    const { exports, report } = build(`
      export default function () {
        const [n, setN] = useState(0);
        return <button onClick={() => setN(n + 1)}>{n}</button>;
      }
    `);
    expect(report).toEqual([{ name: "Default", kind: "component", mode: "native" }]);
    const view = mount(exports.Default);
    view.click("button");
    expect(view.text).toBe("1");
    view.dispose();
  });

  it("hoists an anonymous default arrow and memo(arrow) into a named binding", () => {
    for (const source of [`export default () => <p>hi</p>;`, `export default memo(() => <p>hi</p>);`]) {
      const { code, exports, report } = build(source);
      expect(report).toEqual([{ name: "Default", kind: "component", mode: "native" }]);
      expect(compileModule(source).componentModes).toEqual({ default: "native" });
      expect(code).toContain("const Default = ");
      const view = mount(exports.Default);
      expect(view.text).toBe("hi");
      view.dispose();
    }
  });
});

describe("forwardRef", () => {
  it("compiles the wrapped function natively, merging ref into props", () => {
    for (const source of [
      `const Field = forwardRef((props, ref) => <input ref={ref} name={props.name} />);
       export default function App() { return <Field name="who" />; }`,
      `const Field = forwardRef(({ name }, ref) => <input ref={ref} name={name} />);
       export default function App() { return <Field name="who" />; }`,
      `const Field = memo(forwardRef(function Field(props, ref) { return <input ref={ref} name={props.name} />; }));
       export default function App() { return <Field name="who" />; }`,
    ]) {
      const { exports, report, diagnostics } = build(source);
      expect(report.every((unit) => unit.mode === "native")).toBe(true);
      expect(diagnostics.map((d) => d.code)).not.toContain("forwardref-island");
      const view = mount(exports.App);
      expect(view.find("input").getAttribute("name")).toBe("who");
      view.dispose();
    }
  });

  it("reports the compiled unit to importers, so a sibling module calls it directly", () => {
    const source = `export const Field = forwardRef((props, ref) => <input ref={ref} />);`;
    expect(compileModule(source).componentModes).toEqual({ Field: "native" });
  });

  it("keeps a ref parameter that is not an identifier on React", () => {
    const { report, diagnostics } = build(`
      const Field = forwardRef((props, { current }) => <input data-x={current} name={props.name} />);
      export default function App() { return <Field name="who" />; }
    `);
    expect(report.find((unit) => unit.name === "App")?.mode).toBe("native");
    expect(diagnostics.map((d) => d.code)).toContain("forwardref-island");
  });
});

describe("runtime imports written explicitly", () => {
  it("resolves runtime constructs imported from react-fgr/runtime and drops the dead import", () => {
    const source = `import { Suspense, Portal, useReducer } from "react-fgr/runtime";
      export function App() {
        const [n, dispatch] = useReducer((s, a) => s + a, 0);
        return <Suspense fallback={<p>wait</p>}><Portal><button onClick={() => dispatch(1)}>{n}</button></Portal></Suspense>;
      }`;
    const { code, report, diagnostics } = build(source);
    expect(report).toEqual([{ name: "App", kind: "component", mode: "native" }]);
    expect(diagnostics.map((d) => d.code)).not.toContain("foreign-component");
    expect(code).not.toContain("island(");
    // One binding per name: the emitted runtime import replaces the source one.
    expect(compileModule(source).code.match(/from "react-fgr\/runtime"/g)).toHaveLength(1);
  });

  it("leaves runtime exports that are not React constructs alone", () => {
    const source = `import { signal } from "react-fgr/runtime";
      const count = signal(0);
      export function App() { return <p>{count()}</p>; }`;
    expect(compileModule(source).code).toContain('import { signal } from "react-fgr/runtime"');
  });
});

describe("framework directives", () => {
  // A framework decides which module graph a file belongs to by reading its
  // leading directive, and it reads the *compiled* output. Dropping the
  // directive would silently move a client component into the server graph,
  // where it would be rendered once and never hydrate.
  it("keeps a leading directive at the top of the output", () => {
    for (const directive of ['"use client"', '"use server"']) {
      const { code } = compileModule(`${directive};
        import { useState } from "react";
        export function Counter() {
          const [n, setN] = useState(0);
          return <button onClick={() => setN(n + 1)}>{n}</button>;
        }
      `);
      expect(code.startsWith(`${directive};`)).toBe(true);
    }
  });

  it("keeps it above the imports the compiler adds", () => {
    const { code } = compileModule(`"use client";
      export function Leaf() { return <p>x</p>; }
    `);
    expect(code.indexOf('"use client"')).toBeLessThan(code.indexOf("import"));
  });
});
