import * as React from "react";
import { describe, expect, it } from "vitest";
import { createRoot } from "react-dom/client";
import { bridge } from "../src/runtime/react.js";
import { stats } from "../src/runtime/signal.js";
import { build, buildWithModules, compileModule, mount, tick } from "./harness.js";

/**
 * The boundary the brief asks for:
 *
 *   fine-grained application
 *          │
 *          ▼
 *   React compatibility island
 *          │
 *          ▼
 *   fine-grained application
 */

// Spread/rest props compile now (#41), so these fixtures bail the honest way
// that remains: an \`if\` whose branch does more than return (control-flow).
describe("fine-grained parent, React island child", () => {
  const source = `
    function Legacy({ label, count }) {
      if (label) { void 0; }
      return <p id="legacy">{label}:{count}</p>;
    }
    function App() {
      const [count, setCount] = useState(0);
      return (
        <div>
          <button id="bump" onClick={() => setCount(count + 1)}>bump</button>
          <Legacy label="hits" count={count} />
        </div>
      );
    }
  `;

  it("compiles the incompatible component as React and the rest natively", () => {
    const { report } = build(source);
    expect(report).toEqual([
      { name: "Legacy", kind: "component", mode: "bailout" },
      { name: "App", kind: "component", mode: "native" },
    ]);
  });

  it("emits valid JavaScript for the bailed-out component", () => {
    const { code } = build(source);
    expect(code).not.toContain("<p");
    expect(code).toContain("React.createElement");
    expect(code).toContain("island(Legacy,");
  });

  it("mounts the island and keeps it updated from the graph", async () => {
    const { exports } = build(source);
    const view = mount(exports.App);
    await tick();
    expect(view.find("#legacy").textContent).toBe("hits:0");

    view.click("#bump");
    await tick();
    expect(view.find("#legacy").textContent).toBe("hits:1");
    view.dispose();
  });

  it("tears the React root down when the branch unmounts", async () => {
    const { exports } = build(`
      function Legacy(props) {
        if (props.legacy) { void 0; }
        return <p id="legacy">on</p>;
      }
      function App() {
        const [show, setShow] = useState(true);
        return <div><button onClick={() => setShow(!show)}>t</button>{show && <Legacy />}</div>;
      }
    `);
    const view = mount(exports.App);
    await tick();
    expect(view.container.querySelector("#legacy")).not.toBeNull();

    view.click("button");
    await tick();
    expect(view.container.querySelector("#legacy")).toBeNull();
    view.dispose();
  });
});

describe("React parent, fine-grained child", () => {
  const source = `
    function Counter({ start, onReport }) {
      const [count, setCount] = useState(start);
      const doubled = count * 2;
      return (
        <button id="counter" onClick={() => { setCount(count + 1); onReport(count + 1); }}>
          {count}/{doubled}
        </button>
      );
    }
    function Legacy(props) {
      const [reported, setReported] = React.useState(0);
      if (props.legacy) { void 0; }
      return (
        <section>
          <span id="reported">{reported}</span>
          <Counter start={props.seed} onReport={setReported} />
        </section>
      );
    }
  `;

  it("bridges the compiled component once, so React never remounts it", () => {
    const { code } = build(source);
    expect(code).toContain("const _$bridge_Counter = bridge(Counter)");
    expect(code).toContain("React.createElement(_$bridge_Counter");
  });

  it("renders the compiled subtree inside React and keeps it fine-grained", async () => {
    const { exports } = build(source);
    // Mount the React component the way a React application would.
    const { createRoot } = await import("react-dom/client");
    const React = await import("react");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    root.render(React.createElement(exports.Legacy, { seed: 5 }));
    await tick();

    const button = container.querySelector("#counter") as HTMLElement;
    expect(button.textContent).toBe("5/10");

    button.dispatchEvent(new Event("click", { bubbles: true }));
    await tick();
    // The compiled child updated its own bindings, and told React about it.
    expect((container.querySelector("#counter") as HTMLElement).textContent).toBe("6/12");
    expect((container.querySelector("#reported") as HTMLElement).textContent).toBe("6");
    // Same DOM node: the bridge is stable across the parent's re-render.
    expect(container.querySelector("#counter")).toBe(button);

    root.unmount();
    container.remove();
  });

  it("commits compiled layout effects inside a React bridge", async () => {
    const seen: boolean[] = [];
    (globalThis as any).record = (value: boolean) => seen.push(value);
    const { exports } = build(`
      function Leaf() {
        const element = useRef(null);
        useLayoutEffect(() => record(!!element.current), []);
        return <span id="effect-leaf" ref={element}>leaf</span>;
      }
    `);
    const { createRoot } = await import("react-dom/client");
    const React = await import("react");
    const BridgedLeaf = bridge(exports.Leaf);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    root.render(React.createElement(BridgedLeaf));
    await tick();

    expect(container.querySelector("#effect-leaf")).not.toBeNull();
    expect(seen).toEqual([true]);
    root.unmount();
    container.remove();
  });

  it("does not leave a speculative mount behind in React Strict Mode", async () => {
    const { exports } = build(`
      function Leaf() {
        return <span id="strict-leaf">leaf</span>;
      }
    `);
    const { createRoot } = await import("react-dom/client");
    const React = await import("react");
    const BridgedLeaf = bridge(exports.Leaf);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    root.render(
      React.createElement(
        React.StrictMode,
        null,
        React.createElement(BridgedLeaf),
      ),
    );
    await tick();

    expect(container.querySelectorAll("#strict-leaf")).toHaveLength(1);

    root.unmount();
    expect(container.querySelectorAll("#strict-leaf")).toHaveLength(0);
    container.remove();
  });

  it("keeps a mixed React-owned host projection live without the server adapter", async () => {
    let setups = 0;
    const captures: string[] = [];
    const layouts: Array<string | null> = [];
    const cleanups: Array<string | null> = [];
    (globalThis as any).recordProjectionSetup = () => { setups++; };
    (globalThis as any).recordProjectionCapture = (id: string) => { captures.push(id); };
    (globalThis as any).recordProjectionLayout = (node: HTMLElement | null) => {
      layouts.push(node?.id ?? null);
      return () => cleanups.push(node?.id ?? null);
    };
    const { exports, report } = build(`
      function Shell({ children }) {
        recordProjectionSetup();
        const [count, setCount] = useState(0);
        const [text, setText] = useState("a");
        const [items, setItems] = useState([{ id: "a" }, { id: "b" }]);
        const shell = useRef(null);
        useLayoutEffect(() => recordProjectionLayout(shell.current), []);
        return (
          <section id="mixed-client-shell" ref={shell} onClickCapture={(event) => recordProjectionCapture(event.currentTarget.id)}>
            <button id="mixed-client-bump" onClick={() => setCount(count + 1)}>{count}</button>
            <input id="mixed-client-input" readOnly tabIndex={0} value={text} onChange={(event) => setText(event.currentTarget.value)} />
            <output id="mixed-client-text">{text}</output>
            <button id="mixed-client-swap" onClick={() => setItems([items[1], items[0]])}>swap</button>
            <ul>{items.map((item) => <li key={item.id} data-row={item.id}>{item.id}</li>)}</ul>
            <div id="mixed-client-slot">{children}</div>
          </section>
        );
      }
    `);
    expect(report).toEqual([{ name: "Shell", kind: "component", mode: "native" }]);
    const Bridged = bridge(exports.Shell);
    function Child() {
      const [label, setLabel] = React.useState("child0");
      return React.createElement(
        "button",
        { id: "mixed-client-child", onClick: () => setLabel("child1") },
        label,
      );
    }

    const { createRoot } = await import("react-dom/client");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    root.render(
      React.createElement(
        React.StrictMode,
        null,
        React.createElement(Bridged, null, React.createElement(Child, { key: "child" })),
      ),
    );
    await tick(5);

    const shell = container.querySelector("#mixed-client-shell");
    const child = container.querySelector("#mixed-client-child");
    const committedSetups = setups;
    expect(container.querySelectorAll("#mixed-client-shell")).toHaveLength(1);
    expect(container.querySelector("fgr-children")).toBeNull();
    expect(layouts).toEqual(["mixed-client-shell", "mixed-client-shell"]);

    await React.act(async () => {
      (container.querySelector("#mixed-client-bump") as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await tick();
    });
    expect(container.querySelector("#mixed-client-bump")?.textContent).toBe("1");
    expect(captures).toEqual(["mixed-client-shell"]);
    expect(container.querySelector("#mixed-client-shell")).toBe(shell);
    expect(container.querySelector("#mixed-client-child")).toBe(child);
    expect(setups).toBe(committedSetups);

    const input = container.querySelector("#mixed-client-input") as HTMLInputElement;
    expect(input.readOnly).toBe(true);
    expect(input.tabIndex).toBe(0);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "next");
    await React.act(async () => {
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await tick();
    });
    expect(input.value).toBe("next");
    expect(container.querySelector("#mixed-client-text")?.textContent).toBe("next");
    expect(container.querySelector("#mixed-client-input")).toBe(input);
    expect(setups).toBe(committedSetups);

    const rowA = container.querySelector('[data-row="a"]');
    await React.act(async () => {
      (container.querySelector("#mixed-client-swap") as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await tick();
    });
    expect([...container.querySelectorAll("[data-row]")].map((row) => row.textContent)).toEqual(["b", "a"]);
    expect(container.querySelector('[data-row="a"]')).toBe(rowA);
    expect(setups).toBe(committedSetups);

    await React.act(async () => {
      (child as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await tick();
    });
    expect(child?.textContent).toBe("child1");
    expect(container.querySelector("#mixed-client-child")).toBe(child);
    expect(setups).toBe(committedSetups);

    await React.act(async () => root.unmount());
    await tick();
    expect(cleanups).toEqual(["mixed-client-shell", "mixed-client-shell"]);
    container.remove();
  });

  it("keeps the mixed shell alive while opaque React children fail and retry", async () => {
    let setups = 0;
    (globalThis as any).recordRetryShellSetup = () => { setups++; };
    const { exports } = build(`
      function Shell({ children }) {
        recordRetryShellSetup();
        const [count, setCount] = useState(0);
        return <section id="retry-shell"><button id="retry-shell-count" onClick={() => setCount(count + 1)}>{count}</button>{children}</section>;
      }
    `);
    const Bridged = bridge(exports.Shell);
    class Boundary extends React.Component<
      { children?: React.ReactNode; retry: () => void },
      { error: boolean }
    > {
      state = { error: false };
      static getDerivedStateFromError() { return { error: true }; }
      render() {
        return this.state.error
          ? React.createElement("button", { id: "retry-opaque", onClick: this.props.retry }, "retry")
          : this.props.children;
      }
    }
    function Flaky({ attempt }: { attempt: number }) {
      if (attempt === 1) throw new Error("opaque-boom");
      return React.createElement("strong", { id: "retry-value" }, attempt === 0 ? "ready" : "recovered");
    }
    function App() {
      const [attempt, setAttempt] = React.useState(0);
      const [boundary, setBoundary] = React.useState(0);
      return React.createElement(
        Bridged,
        null,
        React.createElement("button", { id: "fail-opaque", onClick: () => setAttempt(1) }, "fail"),
        React.createElement(
          Boundary,
          {
            key: boundary,
            retry: () => {
              setAttempt(2);
              setBoundary((value) => value + 1);
            },
          },
          React.createElement(Flaky, { attempt }),
        ),
      );
    }

    const { createRoot } = await import("react-dom/client");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    root.render(React.createElement(App));
    await tick(4);
    const shell = container.querySelector("#retry-shell");
    const committedSetups = setups;
    expect(committedSetups).toBe(1);
    expect(container.querySelector("#retry-value")?.textContent).toBe("ready");

    await React.act(async () => {
      (container.querySelector("#retry-shell-count") as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await tick();
    });
    expect(container.querySelector("#retry-shell-count")?.textContent).toBe("1");

    await React.act(async () => {
      (container.querySelector("#fail-opaque") as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await tick();
    });
    expect(container.querySelector("#retry-opaque")?.textContent).toBe("retry");
    expect(container.querySelector("#retry-shell")).toBe(shell);
    expect(setups).toBe(committedSetups);

    await React.act(async () => {
      (container.querySelector("#retry-opaque") as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await tick();
    });
    expect(container.querySelector("#retry-value")?.textContent).toBe("recovered");
    expect(container.querySelector("#retry-shell")).toBe(shell);
    expect(container.querySelector("#retry-shell-count")?.textContent).toBe("1");
    expect(setups).toBe(committedSetups);

    await React.act(async () => root.unmount());
    container.remove();
  });
});

describe("the full sandwich", () => {
  it("runs fine-grained -> React island -> fine-grained", async () => {
    const { exports, report } = build(`
      function Leaf({ value }) {
        return <em id="leaf">{value}</em>;
      }
      function Island(props) {
        if (props.legacy) { void 0; }
        return (
          <div id="island">
            <span>island</span>
            <Leaf value={props.value} />
          </div>
        );
      }
      function App() {
        const [n, setN] = useState(1);
        return <div><button onClick={() => setN(n + 1)}>go</button><Island value={n} /></div>;
      }
    `);

    expect(report.map((unit) => `${unit.name}:${unit.mode}`)).toEqual([
      "Leaf:native",
      "Island:bailout",
      "App:native",
    ]);

    const view = mount(exports.App);
    await tick();
    expect(view.find("#island span").textContent).toBe("island");
    expect(view.find("#leaf").textContent).toBe("1");

    const leaf = view.find("#leaf");
    view.click("button");
    await tick();
    expect(view.find("#leaf").textContent).toBe("2");
    // The value crossed both seams without the leaf being rebuilt.
    expect(view.find("#leaf")).toBe(leaf);
    view.dispose();
  });

  it("passes children through an island", async () => {
    const { exports } = build(`
      function Frame(props) {
        if (props.legacy) { void 0; }
        return <div id="frame" data-border="solid">{props.children}</div>;
      }
      function App() {
        const [n, setN] = useState(0);
        return <Frame><button onClick={() => setN(n + 1)}>hit</button><b id="n">{n}</b></Frame>;
      }
    `);
    const view = mount(exports.App);
    await tick();
    expect(view.find("#frame").getAttribute("data-border")).toBe("solid");
    expect(view.find("#n").textContent).toBe("0");

    view.click("button");
    await tick();
    expect(view.find("#n").textContent).toBe("1");
    view.dispose();
  });
});

describe("reactive island children", () => {
  it("re-evaluates a conditional passed as island children", async () => {
    const { exports } = build(`
      function Frame(props) {
        if (props.legacy) { void 0; }
        return <section id="frame">{props.children}</section>;
      }
      function App() {
        const [show, setShow] = useState(true);
        const [n, setN] = useState(0);
        return (
          <Frame>
            <button id="toggle" onClick={() => setShow(!show)}>toggle</button>
            <button id="bump" onClick={() => setN(n + 1)}>bump</button>
            {show ? <p id="box">box {n}</p> : null}
          </Frame>
        );
      }
    `);
    const view = mount(exports.App);
    await tick(3);
    expect(view.find("#box").textContent).toBe("box 0");

    view.click("#bump");
    await tick(2);
    expect(view.find("#box").textContent).toBe("box 1");

    // The condition owns structure inside the seam, exactly as under a compiled parent.
    view.click("#toggle");
    await tick(2);
    expect(view.container.querySelector("#box")).toBe(null);

    view.click("#toggle");
    await tick(2);
    expect(view.find("#box").textContent).toBe("box 1");
    view.dispose();
  });

  it("keeps a list in island children keyed to its source", async () => {
    const { exports } = build(`
      function Frame(props) {
        if (props.legacy) { void 0; }
        return <ul id="frame">{props.children}</ul>;
      }
      function App() {
        const [items, setItems] = useState(["a", "b"]);
        return (
          <Frame>
            <li id="add" onClick={() => setItems([...items, "c"])}>add</li>
            {items.map((item) => <li key={item} className="row">{item}</li>)}
          </Frame>
        );
      }
    `);
    const view = mount(exports.App);
    await tick(3);
    expect([...view.container.querySelectorAll(".row")].map((el) => el.textContent)).toEqual(["a", "b"]);

    view.click("#add");
    await tick(2);
    expect([...view.container.querySelectorAll(".row")].map((el) => el.textContent)).toEqual(["a", "b", "c"]);
    view.dispose();
  });
});

describe("boundary hygiene", () => {
  it("does not pull React in when nothing bails out", () => {
    const { code } = build(`
      function App() {
        const [n, setN] = useState(0);
        return <button onClick={() => setN(n + 1)}>{n}</button>;
      }
    `);
    expect(code).not.toContain("React");
    expect(code).not.toContain("island");
    expect(code).not.toContain("bridge");
  });

  it("imports the compatibility entry only where a boundary exists", () => {
    const { code } = build(`
      function Legacy(props) {
        if (props.legacy) { void 0; }
        return <p>old</p>;
      }
      function App() {
        return <div><Legacy /></div>;
      }
    `);
    expect(code).toContain("island");
  });

  it("keeps the module's own React import when a component bails out", () => {
    const { code } = compileModule(`
      import React from "react";
      function Legacy(props) {
        if (props.legacy) { void 0; }
        return <p>old</p>;
      }
      function App() {
        return <div><Legacy /></div>;
      }
    `);
    expect(code).toContain('import React from "react"');
  });
});

describe("a discarded React render must not freeze the flush", () => {
  it("expires the commit hold a thrown-away render leaked", async () => {
    // The bridge takes a global flush hold per render, released by a layout
    // effect after commit. A render Suspense discards never commits, so the
    // effect never runs — and before the task-boundary expiry, that leaked
    // hold froze every compiled write in the application, permanently: the
    // Next store's layout cart died the moment a bridge rendered inside a
    // suspending navigation. Asserted here on an unrelated compiled root,
    // which is what the leak actually breaks.
    let discardedSetups = 0;
    (globalThis as any).recordDiscardedProjectionSetup = () => { discardedSetups++; };
    const { exports } = build(`
      function Counter() {
        const [n, setN] = useState(0);
        return <button id="count" onClick={() => setN(n + 1)}>{n}</button>;
      }
      function Leaf({ children }) {
        recordDiscardedProjectionSetup();
        return <section id="leaf">{children}</section>;
      }
      function PlainLeaf() { return <b id="plain-leaf">bridged</b>; }
    `);
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");
    const Bridged = bridge(exports.Leaf);
    const PlainBridged = bridge(exports.PlainLeaf);

    const view = mount(exports.Counter);
    view.click("#count");
    expect(view.find("#count").textContent).toBe("1");
    const liveBefore = {
      liveOwners: stats.liveOwners,
      liveComputations: stats.liveComputations,
      ownedLinks: stats.ownedLinks,
      edges: stats.edges,
    };

    // A sibling that never resolves: the attempt containing the bridge is
    // rendered, then thrown away, and its commit never happens.
    function Suspender(): null {
      React.use(new Promise<void>(() => {}));
      return null;
    }
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    root.render(
      React.createElement(
        React.Suspense,
        { fallback: null },
        React.createElement(PlainBridged),
        React.createElement(Bridged, null, React.createElement("i", null, "opaque")),
        React.createElement(Suspender),
      ),
    );
    await tick(4);
    expect(discardedSetups).toBeGreaterThan(0);
    expect({
      liveOwners: stats.liveOwners,
      liveComputations: stats.liveComputations,
      ownedLinks: stats.ownedLinks,
      edges: stats.edges,
    }).toEqual(liveBefore);

    // Past the task boundary the leaked hold has expired, and a write to the
    // unrelated root must still reach the DOM.
    view.click("#count");
    await tick(2);
    expect(view.find("#count").textContent).toBe("2");
    root.unmount();
    await tick();
    expect({
      liveOwners: stats.liveOwners,
      liveComputations: stats.liveComputations,
      ownedLinks: stats.ownedLinks,
      edges: stats.edges,
    }).toEqual(liveBefore);
    view.dispose();
  });
});

/**
 * A component package exports a `Provider` member too — radix's
 * `TooltipPrimitive.Provider` is the one this was found on, wrapping a whole
 * application root. Reading `<X.Provider>` as dynamic scoping on the property
 * name alone dropped the real component and every child it was handed, and the
 * page rendered empty with no diagnostic.
 */
describe("a package member named Provider", () => {
  const widget = {
    Provider: (props: any) => React.createElement("section", { id: "provider" }, props.children),
    Root: (props: any) => React.createElement("div", { id: "root" }, props.children),
  };

  const source = (tag: string) => `
    import { Widget } from "widget-ui";
    function Wrap({ delay = 0, ...props }) {
      return <Widget.${tag} delay={delay} {...props} />;
    }
    function App() {
      return <Wrap><p id="kid">hello</p></Wrap>;
    }
  `;

  it("islands like any other member, keeping the children it was given", async () => {
    const app = await buildWithModules(source("Provider"), { "widget-ui": { Widget: widget } });
    const view = mount(app.exports.App);
    await tick(3);
    expect(view.find("#provider")).not.toBeNull();
    expect(view.find("#kid").textContent).toBe("hello");
    view.dispose();
  });

  it("matches how a sibling member of the same package renders", async () => {
    const app = await buildWithModules(source("Root"), { "widget-ui": { Widget: widget } });
    const view = mount(app.exports.App);
    await tick(3);
    expect(view.find("#kid").textContent).toBe("hello");
    view.dispose();
  });

  it("still treats a module-local context as dynamic scoping", () => {
    const { exports, code } = build(`
      const Ctx = createContext("none");
      function Show() {
        return <span id="seen">{useContext(Ctx)}</span>;
      }
      function App() {
        return <Ctx.Provider value="scoped"><Show /></Ctx.Provider>;
      }
    `);
    expect(code).not.toContain("island(");
    const view = mount(exports.App);
    expect(view.find("#seen").textContent).toBe("scoped");
    view.dispose();
  });
});

// #105: a bailed-out parent renders a runtime `lazy` component under React's
// own Suspense. The bridge mounts the compiled subtree after React commits, so
// the thenable the loader throws has no React render to suspend and no
// compiled boundary to catch it.
describe("React Suspense over a bridged compiled subtree", () => {
  const source = `
    const Dialog = lazy(loadDialog);
    function App({ ready }) {
      if (ready) { void 0; }
      const [open, setOpen] = useState(false);
      return (
        <div>
          <button id="open" onClick={() => setOpen(true)}>open</button>
          <section id="conditional">
            {open ? <Suspense fallback={<p id="loading">loading</p>}><Dialog label="lazy" /></Suspense> : null}
          </section>
        </div>
      );
    }
  `;

  it("bails the parent, bridges the lazy child, and leaves Suspense to React", () => {
    (globalThis as any).loadDialog = () => new Promise(() => {});
    const { code, report } = build(source);
    expect(report).toEqual([{ name: "App", kind: "component", mode: "bailout" }]);
    expect(code).toContain("React.createElement(React.Suspense");
    expect(code).toContain("const _$bridge_Dialog = bridge(Dialog)");
  });

  it("shows React's fallback while the loader is pending and mounts the child when it settles", async () => {
    let load!: (mod: any) => void;
    (globalThis as any).loadDialog = () => new Promise((resolve) => (load = resolve));
    const { exports } = build(source);
    const { createRoot } = await import("react-dom/client");
    const React = await import("react");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const uncaught: unknown[] = [];
    const onError = (event: ErrorEvent) => {
      uncaught.push(event.error ?? event.message);
      event.preventDefault();
    };
    window.addEventListener("error", onError);
    const onRejection = (event: PromiseRejectionEvent) => {
      uncaught.push(event.reason);
      event.preventDefault();
    };
    window.addEventListener("unhandledrejection", onRejection);

    root.render(React.createElement(exports.App, { ready: true }));
    await tick();
    (container.querySelector("#open") as HTMLElement).dispatchEvent(new Event("click", { bubbles: true }));
    await tick();
    await tick();

    expect(container.querySelector("#loading")).not.toBeNull();
    expect(container.querySelector(".dialog")).toBeNull();

    // The loaded module is itself compiled, as `dialog.jsx` is in the report.
    const loaded = build(`
      export function Dialog({ label }) {
        return <p className="dialog">the {label} dialog mounted</p>;
      }
    `);
    load({ default: loaded.exports.Dialog });
    // React throttles a fallback-to-content reveal (FALLBACK_THROTTLE_MS).
    await new Promise((resolve) => setTimeout(resolve, 350));
    await tick();

    expect(container.querySelector("#loading")).toBeNull();
    const dialog = container.querySelector(".dialog") as HTMLElement;
    expect(dialog.textContent).toBe("the lazy dialog mounted");
    expect(dialog.checkVisibility?.() ?? true).toBe(true);
    expect((dialog.closest("fgr-children") as HTMLElement).style.display).toBe("contents");
    expect(uncaught).toEqual([]);

    root.unmount();
    container.remove();
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  });

  it("suspends a bridged compiled `use()` through React's boundary, under Strict Mode, once", async () => {
    let resolveData!: (value: string) => void;
    const data = new Promise<string>((resolve) => (resolveData = resolve));
    (globalThis as any).loadData = () => data;
    const { exports, report } = build(`
      function Reader() {
        const value = use(loadData());
        return <b id="value">{value}</b>;
      }
    `);
    expect(report).toEqual([{ name: "Reader", kind: "component", mode: "native" }]);
    const { createRoot } = await import("react-dom/client");
    const React = await import("react");
    const BridgedReader = bridge(exports.Reader);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    root.render(
      React.createElement(
        React.StrictMode,
        null,
        React.createElement(React.Suspense, { fallback: React.createElement("i", { id: "wait" }, "wait") },
          React.createElement(BridgedReader)),
      ),
    );
    await tick();
    expect(container.querySelector("#wait")).not.toBeNull();
    expect(container.querySelector("#value")).toBeNull();

    resolveData("arrived");
    await new Promise((resolve) => setTimeout(resolve, 350));
    await tick();
    expect(container.querySelector("#wait")).toBeNull();
    expect(container.querySelectorAll("#value")).toHaveLength(1);
    expect(container.querySelector("#value")!.textContent).toBe("arrived");

    root.unmount();
    container.remove();
  });
  // #107: the loaded module is itself a bailout. The bridge wraps the lazy
  // wrapper, so the wrapper must island the React target rather than call it —
  // its hooks have to run inside a React render, not a reactive scope.
  it("renders a lazy bailout target through React, hooks included, under a bailed-out parent", async () => {
    let load!: (mod: any) => void;
    (globalThis as any).loadDialog = () => new Promise((resolve) => (load = resolve));
    const { exports } = build(source);
    const { createRoot } = await import("react-dom/client");
    const React = await import("react");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const uncaught: unknown[] = [];
    const onError = (event: ErrorEvent) => {
      uncaught.push(event.error ?? event.message);
      event.preventDefault();
    };
    window.addEventListener("error", onError);

    root.render(React.createElement(exports.App, { ready: true }));
    await tick();
    (container.querySelector("#open") as HTMLElement).dispatchEvent(new Event("click", { bubbles: true }));
    await tick(3);
    expect(container.querySelector("#loading")).not.toBeNull();

    // Bails the honest way: a branch that does more than return.
    const loaded = build(`
      export function Dialog({ label }) {
        const [clicks, setClicks] = useState(0);
        if (label) { void 0; }
        return <p className="dialog" onClick={() => setClicks(clicks + 1)}>the {label} dialog mounted {clicks}</p>;
      }
    `);
    expect(loaded.report).toEqual([{ name: "Dialog", kind: "component", mode: "bailout" }]);
    load({ default: loaded.exports.Dialog });
    await new Promise((resolve) => setTimeout(resolve, 350));
    await tick(3);

    expect(container.querySelector("#loading")).toBeNull();
    const dialog = container.querySelector(".dialog") as HTMLElement;
    expect(dialog.textContent).toBe("the lazy dialog mounted 0");
    dialog.dispatchEvent(new Event("click", { bubbles: true }));
    await tick(3);
    expect((container.querySelector(".dialog") as HTMLElement).textContent).toBe("the lazy dialog mounted 1");
    expect(uncaught).toEqual([]);

    root.unmount();
    container.remove();
    window.removeEventListener("error", onError);
  });
});

describe("speculative React-owned slots", () => {
  it("does not subscribe while a mixed React-owned slot is discarded", async () => {
    let active = 0;
    let subscriptions = 0;
    const subscribe = () => { active++; subscriptions++; return () => { active--; }; };
    const snapshot = () => "ready";
    const { exports } = await buildWithModules(`
      import { subscribe, snapshot } from "store";
      function Row({ children }) {
        const value = useSyncExternalStore(subscribe, snapshot);
        return <button onClick={() => {}}>{value}{children}</button>;
      }
    `, { store: { subscribe, snapshot } });
    const pending = new Promise<never>(() => {});
    function Pending() { React.use(pending); return null; }
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      root.render(React.createElement(React.StrictMode, null,
        React.createElement(React.Suspense, { fallback: "loading" },
          React.createElement(bridge(exports.Row), null, React.createElement("span", null, "child")),
          React.createElement(Pending))));
      await tick(6);
      expect(container.textContent).toBe("loading");
    } finally { root.unmount(); container.remove(); await tick(4); }
    expect(active).toBe(0);
    expect(subscriptions).toBe(0);
  });
});
