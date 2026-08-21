import { transformSync } from "esbuild";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compiler/index.js";
import * as runtime from "../../src/runtime/index.js";
import * as reactCompat from "../../src/runtime/react.js";
import { FORM_REPLAY_SCRIPT, renderToString } from "../../src/runtime/server.js";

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

  it("renders uncontrolled fields the way React spells them", () => {
    // `defaultValue`/`defaultChecked` are React's names for the *attribute* an
    // uncontrolled field reads as its initial value. Serialized literally they
    // become attributes no browser knows, which only shows up on the server.
    differential(`
      function App() {
        return (
          <form>
            <input name="a" defaultValue="start" />
            <input name="b" type="checkbox" defaultChecked />
            <textarea name="c" defaultValue="body" />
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

  it("blocks a form submitted before its Action is attached", () => {
    // Progressive enhancement, the part that is ours to get right: server
    // markup reaches a browser before any JavaScript does, so a `<form
    // action={fn}>` with no `action` attribute submits to the current URL and
    // loses the page. React writes an inert sentinel for exactly this; so do
    // we. Asserted directly rather than differentially: React writes its own
    // sentinel string, and injects its replay script into a document preamble
    // where this one goes into the markup.
    const html = fgrHtml(
      `
      function App() {
        const save = async (data) => data.get("name");
        return (
          <form id="f" action={save}>
            <input name="name" />
            <button formAction={save}>go</button>
          </form>
        );
      }
    `,
      "App",
    );
    // Both the form and the submitter that overrides it are covered.
    expect(html.match(/action="javascript:throw new Error/g)).toHaveLength(2);
    expect(html).toContain('action="javascript:throw new Error');
    expect(html).toContain('formaction="javascript:throw new Error');
    // And the sentinel is paired with the script that makes a submit against it
    // recoverable, exactly once, ahead of the form it protects.
    expect(html.match(/<script data-fgr-form-replay/g)).toHaveLength(1);
    expect(html.indexOf("<script")).toBeLessThan(html.indexOf("<form"));
    // A literal URL is left alone: that form genuinely does submit somewhere.
    const url = fgrHtml(`function App() { return <form id="f" action="/save"><button>go</button></form>; }`, "App");
    expect(url).toContain('action="/save"');
    // And a page with no function Action pays nothing for the machinery.
    expect(url).not.toContain("<script");
  });

  it("puts the replay script under a caller's control", () => {
    const source = `
      function App() {
        const save = async (data) => data.get("name");
        return <form id="f" action={save}><input name="name" /></form>;
      }
    `;
    const result = compile(source, { inject: true });
    const exports = new Function("__rt", `${result.code}\nreturn { App };`)(injected);

    // A strict CSP needs the nonce; a framework that forbids inline scripts
    // needs the whole thing gone, and places `FORM_REPLAY_SCRIPT` itself.
    expect(renderToString(() => exports.App({}), { nonce: "r4nd0m" })).toContain('nonce="r4nd0m"');
    expect(renderToString(() => exports.App({}), { formReplayScript: false })).not.toContain("<script");

    // Two bridged subtrees in one document each carry a copy. The first one to
    // run claims the queue and the rest return immediately, so the cost of the
    // duplicate is bytes rather than a second listener.
    expect(FORM_REPLAY_SCRIPT).toContain("if(d.$$fgrFormReplay)return;");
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

  it("names the entry to import when an island has no server renderer", () => {
    // This file never imports `react-fgr/runtime/react-server`, which is the
    // case under test: without react-dom/server an island cannot be rendered,
    // and a page silently missing a section is worse than a build that stopped.
    (globalThis as any).Widget = () => React.createElement("b", null, "react");
    expect(() =>
      fgrHtml(
        `import { Widget } from "ui-lib";
         function App() { return <div><Widget /></div>; }`,
        "App",
      ),
    ).toThrow(/react-fgr\/runtime\/react-server/);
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
