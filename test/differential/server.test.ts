import { transformSync } from "esbuild";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compiler/index.js";
import * as runtime from "../../src/runtime/index.js";
import * as reactCompat from "../../src/runtime/react.js";
import { renderToString } from "../../src/runtime/server.js";

/**
 * React-vs-FGR differential for server rendering: the same source rendered by
 * `react-dom/server` and by the compiled runtime's string renderer must produce
 * the same markup. The compiled output carries its own structural comment
 * markers (which hydration will need), so comments are stripped before
 * comparison — everything else must match exactly.
 */

const injected = { ...runtime, ...reactCompat, React };

const REACT_PREAMBLE = `
const { useState, useMemo, useCallback, useReducer, useContext, createContext, useId, Fragment, memo } = React;
`;

function fgrHtml(source: string, root: string): string {
  const result = compile(source, { inject: true });
  const names = [...result.ir.components.map((c) => c.name), ...result.ir.hooks.map((h) => h.name)];
  const exports = new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`)(injected);
  return renderToString(() => exports[root]({}));
}

function reactHtml(source: string, root: string): string {
  const { code } = transformSync(source, {
    loader: "jsx",
    jsx: "transform",
    jsxFactory: "React.createElement",
    jsxFragment: "React.Fragment",
  });
  const names = compile(source, { inject: true }).ir.components.map((c) => c.name);
  const exports = new Function("React", `${REACT_PREAMBLE}\n${code}\nreturn { ${names.join(", ")} };`)(React);
  return renderToStaticMarkup(React.createElement(exports[root]));
}

/**
 * Comparison normalizer. Three differences are conventions rather than
 * disagreements: the compiled output carries structural comment markers (which
 * hydration needs), React 19 hoists `<link rel="preload">` hints of its own,
 * and the two disagree on attribute order and on the case of camelCased
 * attribute names — react-dom keeps `readOnly`, the runtime writes what
 * `setAttribute` stores in a live document, `readonly`.
 */
const strip = (html: string) =>
  html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<link rel="preload"[^>]*>/g, "")
    .replace(/<([a-z]+)((?:\s+[^\s=>]+(?:="[^"]*")?)*)\s*(\/?)>/g, (_all, tag: string, attributes: string, close: string) => {
      const parts = attributes.match(/[^\s=]+(?:="[^"]*")?/g) ?? [];
      return `<${tag}${parts.map((part) => ` ${part.toLowerCase().split("=")[0]}${part.includes("=") ? `=${part.slice(part.indexOf("=") + 1)}` : ""}`).sort().join("")}${close}>`;
    });

/** Renders under both engines and asserts the markup agrees. */
function differential(source: string, root = "App"): string {
  const react = reactHtml(source, root);
  const fgr = fgrHtml(source, root);
  expect(strip(fgr)).toBe(strip(react));
  return strip(react);
}

describe("differential: server rendering", () => {
  it("renders elements, attributes, text and nesting as React does", () => {
    expect(
      differential(`
        function App() {
          return (
            <div id="root" class="a b" data-count="2" tabIndex="1">
              <h1>hello &amp; welcome</h1>
              <p title="a > b">text with <b>bold</b> and <i>italic</i></p>
              <img src="/x.png" alt="" />
              <br />
            </div>
          );
        }
      `),
    ).toContain("<h1>hello &amp; welcome</h1>");
  });

  it("renders state, conditionals and logical children", () => {
    differential(`
      function App() {
        const [n] = useState(3);
        const [empty] = useState("");
        return (
          <section>
            <span>{n}</span>
            {n > 2 ? <p id="yes">big</p> : <p id="no">small</p>}
            {n > 5 && <p id="never">unreachable</p>}
            {empty}
            {null}
            {false}
          </section>
        );
      }
    `);
  });

  it("renders keyed lists and nested components with props", () => {
    differential(`
      function Row({ label, index }) {
        return <li class={index === 0 ? "first" : "rest"}>{index}: {label}</li>;
      }
      function App() {
        const items = ["alpha", "beta", "gamma"];
        return <ul>{items.map((item, index) => <Row key={item} label={item} index={index} />)}</ul>;
      }
    `);
  });

  it("renders form controls with property-backed values", () => {
    differential(`
      function App() {
        const [value] = useState("typed");
        return (
          <form>
            <input name="who" value={value} readOnly />
            <input type="checkbox" checked readOnly />
            <select value="b" readOnly><option value="a">a</option><option value="b">b</option></select>
            <textarea readOnly value="body" />
          </form>
        );
      }
    `);
  });

  it("renders context through a provider", () => {
    differential(`
      const Theme = createContext("light");
      function Label() {
        const theme = useContext(Theme);
        return <em>{theme}</em>;
      }
      function App() {
        return <Theme.Provider value="dark"><div><Label /></div></Theme.Provider>;
      }
    `);
  });

  it("renders context through a provider that forwards its own children", () => {
    // The children are a slot evaluated after the provider's scope closes, and
    // there is no DOM here to hang them off — the ownership has to survive both.
    differential(`
      const Theme = createContext("light");
      function Provider({ theme, children }) {
        return <Theme.Provider value={theme}>{children}</Theme.Provider>;
      }
      function Label() {
        return <em>{useContext(Theme)}</em>;
      }
      function App() {
        return <Provider theme="dark"><div><Label /></div></Provider>;
      }
    `);
  });

  it("renders style objects and svg", () => {
    differential(`
      function App() {
        const [size] = useState(12);
        return (
          <div style={{ color: "red", fontSize: size + "px" }}>
            <svg viewBox="0 0 10 10" width="10"><circle cx="5" cy="5" r="4" /></svg>
          </div>
        );
      }
    `);
  });

  it("escapes text and attribute values", () => {
    differential(`
      function App() {
        const [text] = useState("<script>alert('x')</script>");
        const [attr] = useState('quote " and & amp');
        return <p title={attr}>{text}</p>;
      }
    `);
  });

  it("renders a Suspense fallback for content that has not settled", () => {
    (globalThis as any).pending = new Promise(() => {});
    const html = fgrHtml(
      `
      function Slow() { const value = use(pending); return <p>{value}</p>; }
      function App() { return <div><Suspense fallback={<span>loading</span>}><Slow /></Suspense></div>; }
      `,
      "App",
    );
    expect(strip(html)).toBe("<div><span>loading</span></div>");
  });

  it("refuses to render a React island instead of emitting a broken tree", () => {
    (globalThis as any).Widget = () => React.createElement("b", null, "react");
    expect(() =>
      fgrHtml(
        `import { Widget } from "ui-lib";
         function App() { return <div><Widget /></div>; }`,
        "App",
      ),
    ).toThrow(/islands do not render on the server yet/);
  });

  it("runs no Effects and attaches no refs while rendering", () => {
    (globalThis as any).sideEffects = [];
    const html = fgrHtml(
      `
      function App() {
        const box = useRef(null);
        useEffect(() => { sideEffects.push("passive"); });
        useLayoutEffect(() => { sideEffects.push("layout"); });
        return <p ref={box}>body</p>;
      }
      `,
      "App",
    );
    expect(html).toBe("<p>body</p>");
    expect((globalThis as any).sideEffects).toEqual([]);
  });
});
