import * as React from "react";
import { describe, expect, it } from "vitest";
import { compile } from "../src/compiler/index.js";
import * as runtime from "../src/runtime/index.js";
import * as reactCompat from "../src/runtime/react.js";
import { renderToString } from "../src/runtime/server.js";
import { hydrate } from "../src/runtime/hydrate.js";
import "../src/runtime/react-server.js";
import { build, flushEventCheckpoint, mount, tick } from "./harness.js";

/**
 * Dynamic component tags (#44). Two shapes:
 *
 *   - a computed tag whose value set is statically enumerable
 *     (`const Tag = cond ? A : "button"`) lowers to a branch of the ordinary
 *     per-value lowerings — element, direct call, island — with no runtime
 *     dispatch cost;
 *   - a tag arriving as data (`{ as: Tag = "div" }`) lowers to a runtime
 *     dispatch: string values render as elements with full element semantics,
 *     anything else mounts as a React island (a bare-data component's calling
 *     convention is unknown, and React's is the behavior-preserving default).
 *
 * Tag identity change unmounts and remounts the subtree, as React does.
 */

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
  return { container, dispose, html };
}

describe("computed tags lower at the branch level", () => {
  it("a conditional over string literals compiles native as a branch of elements", () => {
    const { report, diagnostics, code } = build(`
      function App({ fancy }) {
        const Tag = fancy ? "a" : "button";
        return <Tag className="x">hit</Tag>;
      }
    `);
    expect(report).toEqual([{ name: "App", kind: "component", mode: "native" }]);
    expect(diagnostics).toEqual([]);
    expect(code).toContain("when(");
    expect(code).not.toContain("dynamicTag");
  });

  it("a conditional over two compiled components compiles as a branch of direct calls", () => {
    const { report, code } = build(`
      function Link({ label }) { return <a>{label}</a>; }
      function PlainButton({ label }) { return <button>{label}</button>; }
      function App({ href }) {
        const Tag = href ? Link : PlainButton;
        return <Tag label="go" />;
      }
    `);
    expect(report.map((unit) => unit.mode)).toEqual(["native", "native", "native"]);
    expect(code).toContain("Link(");
    expect(code).toContain("PlainButton(");
    expect(code).not.toContain("island(");
    expect(code).not.toContain("dynamicTag");
  });

  it("a mixed set lowers each arm by its own execution model: element and island", () => {
    const { report, diagnostics, code } = build(`
      import { FancyButton } from "some-react-library";
      function App({ fancy }) {
        const Tag = fancy ? FancyButton : "button";
        return <Tag label="go" />;
      }
    `);
    expect(report[0].mode).toBe("compat");
    expect(diagnostics.map((d) => d.code)).toContain("foreign-component");
    expect(code).toContain("island(FancyButton");
    expect(code).toContain("when(");
  });

  it("a nested conditional chain lowers every arm", () => {
    const { exports, report } = build(`
      function App({ level }) {
        const Tag = level > 1 ? "h1" : level > 0 ? "h2" : "p";
        return <Tag id="t">text</Tag>;
      }
    `);
    expect(report[0].mode).toBe("native");
    const view = mount(exports.App, { level: 2 });
    expect(view.find("#t").tagName).toBe("H1");
    view.dispose();
    const low = mount(exports.App, { level: 0 });
    expect(low.find("#t").tagName).toBe("P");
    low.dispose();
  });

  it("a chained tag alias inlines the aliased binding's value set", () => {
    const { exports, report } = build(`
      function App({ big, fancy }) {
        const Base = big ? "h1" : "p";
        const Tag = fancy ? "a" : Base;
        return <Tag id="t">x</Tag>;
      }
    `);
    expect(report[0].mode).toBe("native");
    const view = mount(exports.App, { big: true, fancy: false });
    expect(view.find("#t").tagName).toBe("H1");
    view.dispose();
  });

  it("the guarded-let idiom folds into the same branch", () => {
    const { exports, report, diagnostics } = build(`
      function App({ fancy }) {
        let Tag = "button";
        if (fancy) Tag = "a";
        return <Tag id="t">x</Tag>;
      }
    `);
    expect(report[0].mode).toBe("native");
    expect(diagnostics).toEqual([]);
    const view = mount(exports.App, { fancy: true });
    expect(view.find("#t").tagName).toBe("A");
    view.dispose();
  });

  it("string arms keep full element semantics: attributes and events", () => {
    const { exports } = build(`
      function App({ fancy }) {
        const [n, setN] = useState(0);
        const Tag = fancy ? "a" : "button";
        return <Tag id="t" className={"c" + n} onClick={() => setN(n + 1)}>{n}</Tag>;
      }
    `);
    const view = mount(exports.App, { fancy: false });
    expect(view.find("#t").tagName).toBe("BUTTON");
    expect(view.find("#t").getAttribute("class")).toBe("c0");
    view.click("#t");
    expect(view.find("#t").textContent).toBe("1");
    expect(view.find("#t").getAttribute("class")).toBe("c1");
    view.dispose();
  });

  it("a tag flip replaces the DOM node; a prop change alone does not", () => {
    const { exports } = build(`
      function App() {
        const [fancy, setFancy] = useState(false);
        const [n, setN] = useState(0);
        const Tag = fancy ? "a" : "button";
        return (
          <div>
            <button id="flip" onClick={() => setFancy(!fancy)}>flip</button>
            <button id="bump" onClick={() => setN(n + 1)}>bump</button>
            <Tag id="t" data-n={n}>x</Tag>
          </div>
        );
      }
    `);
    const view = mount(exports.App);
    const first = view.find("#t");
    expect(first.tagName).toBe("BUTTON");
    view.click("#bump");
    expect(view.find("#t")).toBe(first);
    expect(view.find("#t").getAttribute("data-n")).toBe("1");
    view.click("#flip");
    const second = view.find("#t");
    expect(second.tagName).toBe("A");
    expect(second).not.toBe(first);
    view.dispose();
  });

  it("a flip between compiled arms cleans up the leaving component and mounts the entering one", () => {
    const seen: string[] = [];
    (globalThis as any).record = (value: string) => seen.push(value);
    const { exports } = build(`
      function Red({ label }) {
        useEffect(() => {
          record("setup:red");
          return () => record("cleanup:red");
        }, []);
        return <p id="p">{label}</p>;
      }
      function Blue({ label }) {
        useEffect(() => {
          record("setup:blue");
          return () => record("cleanup:blue");
        }, []);
        return <em id="p">{label}</em>;
      }
      function App() {
        const [hot, setHot] = useState(true);
        const Tag = hot ? Red : Blue;
        return (
          <div>
            <button id="flip" onClick={() => setHot(!hot)}>flip</button>
            <Tag label="x" />
          </div>
        );
      }
    `);
    const view = mount(exports.App);
    expect(seen).toEqual(["setup:red"]);
    expect(view.find("#p").tagName).toBe("P");
    view.click("#flip");
    expect(seen).toEqual(["setup:red", "cleanup:red", "setup:blue"]);
    expect(view.find("#p").tagName).toBe("EM");
    view.dispose();
    expect(seen).toEqual(["setup:red", "cleanup:red", "setup:blue", "cleanup:blue"]);
  });
});

describe("the as prop dispatches at runtime", () => {
  it("lowers to the runtime dispatch with the island assumption named", () => {
    const { report, diagnostics, code } = build(`
      function Card({ as: Tag = "div", children }) {
        return <Tag className="card">{children}</Tag>;
      }
    `);
    expect(report).toEqual([{ name: "Card", kind: "component", mode: "compat" }]);
    expect(diagnostics.map((d) => d.code)).toEqual(["dynamic-tag-island", "react-owned-slot"]);
    expect(code).toContain("dynamicTag(");
    expect(code).toContain("react-fgr.react-owned-slot");
  });

  it("renders a string value as the element, applying the default when absent", () => {
    const { exports } = build(`
      function Card({ as: Tag = "div", title }) {
        return <Tag id="c" data-title={title}>body</Tag>;
      }
      function App({ as }) {
        return <Card as={as} title="t" />;
      }
    `);
    const defaulted = mount(exports.App, {});
    expect(defaulted.find("#c").tagName).toBe("DIV");
    expect(defaulted.find("#c").getAttribute("data-title")).toBe("t");
    expect(defaulted.find("#c").textContent).toBe("body");
    defaulted.dispose();

    const section = mount(exports.App, { as: "section" });
    expect(section.find("#c").tagName).toBe("SECTION");
    section.dispose();
  });

  it("string values keep element semantics through the dispatch: events and controlled updates", () => {
    const { exports } = build(`
      function Clicker({ as: Tag = "button" }) {
        const [n, setN] = useState(0);
        return <Tag id="t" className={"c" + n} onClick={() => setN(n + 1)}>{n}</Tag>;
      }
      function App() {
        return <Clicker as="a" />;
      }
    `);
    const view = mount(exports.App);
    const el = view.find("#t");
    expect(el.tagName).toBe("A");
    view.click("#t");
    expect(view.find("#t")).toBe(el);
    expect(el.textContent).toBe("1");
    expect(el.getAttribute("class")).toBe("c1");
    view.dispose();
  });

  it("a component received as bare data mounts as a React island", async () => {
    const { exports, report } = build(`
      function Legacy({ label }) {
        if (label) { void 0; }
        return <p id="legacy">{label}</p>;
      }
      function Card({ as: Tag = "div" }) {
        return <Tag label="from-react" />;
      }
      function App() {
        return <Card as={Legacy} />;
      }
    `);
    // Legacy bails (control-flow) and stays a React component; the dispatch
    // hands it to React rather than calling it by the compiled convention.
    expect(report.find((unit) => unit.name === "Legacy")!.mode).toBe("bailout");
    const view = mount(exports.App);
    await tick();
    expect(view.find("#legacy").textContent).toBe("from-react");
    view.dispose();
  });

  it("a tag identity change through the dispatch remounts the subtree", () => {
    const seen: string[] = [];
    (globalThis as any).record = (value: string) => seen.push(value);
    const { exports } = build(`
      function Card({ as: Tag = "div" }) {
        useEffect(() => {
          record("setup");
          return () => record("cleanup");
        }, []);
        return <Tag id="t">x</Tag>;
      }
      function App() {
        const [as, setAs] = useState("div");
        return (
          <div>
            <button id="flip" onClick={() => setAs("span")}>flip</button>
            <Card as={as} />
          </div>
        );
      }
    `);
    const view = mount(exports.App);
    const first = view.find("#t");
    expect(first.tagName).toBe("DIV");
    view.click("#flip");
    const second = view.find("#t");
    expect(second.tagName).toBe("SPAN");
    expect(second).not.toBe(first);
    // Card itself did not remount — only the dispatched subtree did.
    expect(seen).toEqual(["setup"]);
    view.dispose();
    expect(seen).toEqual(["setup", "cleanup"]);
  });

  it("a prop leaf inside a computed conditional takes the dispatch arm", () => {
    const { exports, diagnostics, report } = build(`
      function Card({ as, fallback }) {
        const Tag = as ? as : "div";
        return <Tag id="t">{fallback}</Tag>;
      }
      function App({ as }) {
        return <Card as={as} fallback="x" />;
      }
    `);
    expect(report.find((unit) => unit.name === "Card")!.mode).toBe("compat");
    expect(diagnostics.map((d) => d.code)).toContain("dynamic-tag-island");
    const view = mount(exports.App, { as: "em" });
    expect(view.find("#t").tagName).toBe("EM");
    view.dispose();
    const fallback = mount(exports.App, {});
    expect(fallback.find("#t").tagName).toBe("DIV");
    fallback.dispose();
  });

  it("keeps the svg namespace through both shapes", () => {
    const branch = build(`
      function App({ round }) {
        const Tag = round ? "circle" : "rect";
        return <svg><Tag id="s" /></svg>;
      }
    `);
    const branchView = mount(branch.exports.App, { round: true });
    expect(branchView.find("#s").namespaceURI).toBe("http://www.w3.org/2000/svg");
    branchView.dispose();

    const dispatch = build(`
      function Shape({ as: Tag = "circle" }) {
        return <svg><Tag id="s" /></svg>;
      }
      function App() {
        return <Shape as="rect" />;
      }
    `);
    const dispatchView = mount(dispatch.exports.App);
    const el = dispatchView.find("#s");
    expect(el.tagName).toBe("rect");
    expect(el.namespaceURI).toBe("http://www.w3.org/2000/svg");
    dispatchView.dispose();
  });

  it("composes with rest props: as + spread is the full polymorphic idiom", () => {
    const { exports } = build(`
      function Poly({ as: Tag = "div", ...rest }) {
        return <Tag {...rest} data-poly="y" />;
      }
      function App() {
        const [n, setN] = useState(0);
        return <Poly as="button" id="t" className={"c" + n} onClick={() => setN(n + 1)} />;
      }
    `);
    const view = mount(exports.App);
    expect(view.find("#t").tagName).toBe("BUTTON");
    expect(view.find("#t").getAttribute("data-poly")).toBe("y");
    view.click("#t");
    expect(view.find("#t").getAttribute("class")).toBe("c1");
    view.dispose();
  });
});

describe("unresolvable tags refuse naming the accepted evidence", () => {
  it("an opaque call result refuses", () => {
    const { report, diagnostics } = build(`
      function App({ kind }) {
        const Tag = getComponent(kind);
        return <Tag />;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    const refusal = diagnostics.find((d) => d.code === "unknown-component")!;
    expect(refusal.message).toContain("value set cannot be established");
    expect(refusal.message).toContain("conditional");
    expect(refusal.message).toContain('{ as: Tag = "div" }');
  });

  it("a reassignable binding refuses by name", () => {
    const { report, diagnostics } = build(`
      function App({ a, b }) {
        let Tag = "div";
        Tag = "span";
        if (a) { void b; }
        return <Tag />;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    const refusal = diagnostics.find((d) => d.code === "unknown-component");
    expect(refusal).toBeDefined();
    expect(refusal!.message).toContain("reassignable");
  });

  it("a member-expression initializer refuses", () => {
    const { diagnostics } = build(`
      const components = {};
      function App({ kind }) {
        const Tag = components[kind];
        return <Tag />;
      }
    `);
    const refusal = diagnostics.find((d) => d.code === "unknown-component")!;
    expect(refusal.message).toContain("value set cannot be established");
  });

  it("an undefined tag keeps the refusal, extended with the evidence", () => {
    const { diagnostics } = build(`
      function App() {
        return <SomethingUndeclared />;
      }
    `);
    const refusal = diagnostics.find((d) => d.code === "unknown-component")!;
    expect(refusal.message).toContain("is not defined in this module or its imports");
    expect(refusal.message).toContain("A computed tag lowers when its value set is statically known");
  });
});

describe("dispatched tags hydrate per arm", () => {
  it("a computed string branch claims the server's element", () => {
    const { container, dispose } = roundTrip(`
      function App() {
        const [fancy] = useState(true);
        const Tag = fancy ? "em" : "p";
        return <div><span>head</span><Tag id="t">body</Tag><span>tail</span></div>;
      }
    `);
    expect(container.textContent).toBe("headbodytail");
    expect(container.querySelector("#t")!.tagName).toBe("EM");
    dispose();
  });

  it("the as-prop string arm adopts the server element and its children", () => {
    const { container, dispose, html } = roundTrip(`
      function Card({ as: Tag = "div", label }) {
        return <Tag id="c" className="card"><b>{label}</b></Tag>;
      }
      function App() {
        const [label] = useState("ready");
        return <section><Card as="article" label={label} /></section>;
      }
    `);
    expect(html).toContain("<article");
    const el = container.querySelector("#c")!;
    expect(el.tagName).toBe("ARTICLE");
    expect(el.getAttribute("class")).toBe("card");
    expect(container.textContent).toBe("ready");
    dispose();
  });

  it("the as-prop string arm stays interactive after adoption", () => {
    const { container, dispose } = roundTrip(`
      function Card({ as: Tag = "div" }) {
        const [n, setN] = useState(0);
        return <Tag id="c" onClick={() => setN(n + 1)}>{n}</Tag>;
      }
      function App() {
        return <Card as="button" />;
      }
    `);
    const el = container.querySelector("#c") as HTMLElement;
    expect(el.textContent).toBe("0");
    el.dispatchEvent(new Event("click", { bubbles: true }));
    flushEventCheckpoint();
    expect(container.querySelector("#c")!.textContent).toBe("1");
    // Adoption, not replacement: the clicked node is still the document's.
    expect(container.querySelector("#c")).toBe(el);
    dispose();
  });

  it("the island arm hydrates through the island host", async () => {
    const { container, dispose } = roundTrip(`
      function Legacy({ label }) {
        if (label) { void 0; }
        return <p id="legacy">{label}</p>;
      }
      function Card({ as: Tag = "div" }) {
        return <Tag label="srv" />;
      }
      function App() {
        return <div><Card as={Legacy} /><span>after</span></div>;
      }
    `);
    expect(container.textContent).toBe("srvafter");
    await tick();
    expect(container.querySelector("#legacy")!.textContent).toBe("srv");
    dispose();
  });
});
