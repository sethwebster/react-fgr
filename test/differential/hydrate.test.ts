import * as React from "react";
import { renderToString as reactRenderToString } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import { transformSync } from "esbuild";
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compiler/index.js";
import * as runtime from "../../src/runtime/index.js";
import { hydrate } from "../../src/runtime/hydrate.js";
import * as reactCompat from "../../src/runtime/react.js";
import { renderToString } from "../../src/runtime/server.js";
import { tick } from "../harness.js";

/**
 * Stage 3 of reviews/plans/2026-08-16-rsc-ssr-followup.md.
 *
 * Hydration has to leave the page in the state a fresh client render would have
 * produced, while *adopting* the server's nodes rather than rebuilding them.
 * Both halves are asserted: the DOM is compared against the same source rendered
 * fresh on the client, and the identity of the server's nodes is checked to have
 * survived — a renderer that threw the markup away and rebuilt it would pass the
 * first check and fail the second. React is held to the same two checks, so the
 * expectations are React's behaviour rather than ours.
 */

const injected = { ...runtime, ...reactCompat, React };

function build(source: string) {
  const result = compile(source, { inject: true, hydratable: true });
  const names = [...result.ir.components.map((c) => c.name), ...result.ir.hooks.map((h) => h.name)];
  const factory = new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`);
  return { ...result, exports: factory(injected) as Record<string, any> };
}

function reactExports(source: string) {
  const { code } = transformSync(source, {
    loader: "jsx",
    jsx: "transform",
    jsxFactory: "React.createElement",
    jsxFragment: "React.Fragment",
  });
  const preamble = `const { useState, useEffect, useLayoutEffect, useRef, useMemo, useContext, createContext } = React;`;
  const names = [...compile(source, { inject: true }).ir.components.map((c) => c.name)];
  return new Function("React", `${preamble}\n${code}\nreturn { ${names.join(", ")} };`)(React) as Record<string, any>;
}

/** A container holding server HTML, plus the nodes whose identity must survive. */
function serverContainer(html: string) {
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.appendChild(container);
  // Tag every element the server produced; anything rebuilt loses its tag.
  const tagged = [...container.querySelectorAll("*")].map((el, i) => {
    (el as any).__server = `s${i}`;
    return el as HTMLElement;
  });
  return { container, tagged, adopted: () => tagged.filter((el) => el.isConnected).length };
}

const clean = (html: string) => html.replace(/<!--[\s\S]*?-->/g, "");

describe("hydration adopts server markup", () => {
  const cases: Array<{ name: string; source: string; props?: Record<string, unknown> }> = [
    {
      name: "static text and attributes",
      source: `function App() { return <div id="root"><p class="a">hello</p><span>world</span></div>; }`,
    },
    {
      name: "a scalar slot beside static text",
      source: `function App() {
        const [name] = useState("world");
        return <p id="root">Hello {name}!</p>;
      }`,
    },
    {
      name: "several slots in one element",
      source: `function App() {
        const [a] = useState("one");
        const [b] = useState("two");
        return <div id="root"><span>{a}</span> and <span>{b}</span> done</div>;
      }`,
    },
    {
      name: "a nested component in a slot",
      source: `function Row({ label }) { return <li>{label}</li>; }
      function App() {
        const [label] = useState("first");
        return <ul id="root"><Row label={label} /></ul>;
      }`,
    },
    {
      name: "a list of components",
      source: `function Row({ label }) { return <li>{label}</li>; }
      function App() {
        const [items] = useState(["a", "b", "c"]);
        return <ul id="root">{items.map((item) => <Row key={item} label={item} />)}</ul>;
      }`,
    },
    {
      name: "a conditional branch",
      source: `function App() {
        const [on] = useState(true);
        return <div id="root">{on ? <b>yes</b> : <i>no</i>}</div>;
      }`,
    },
    {
      name: "context through a provider",
      source: `const Ctx = createContext("none");
      function Leaf() { return <em>{useContext(Ctx)}</em>; }
      function App() { return <div id="root"><Ctx.Provider value="dark"><Leaf /></Ctx.Provider></div>; }`,
    },
    {
      // Two expressions side by side serialize as adjacent text and come back
      // from the parser as one node; each claim has to split off its own share.
      name: "adjacent expressions the parser merges",
      source: `function App() {
        const [a] = useState("one");
        const [b] = useState("two");
        return <p id="root">{a}{b} tail</p>;
      }`,
    },
    {
      name: "a slot nested inside another slot's content",
      source: `function Inner({ text }) { return <b>{text}</b>; }
      function Outer({ children }) { return <span>{children}</span>; }
      function App() {
        const [text] = useState("deep");
        return <div id="root"><Outer><Inner text={text} /></Outer></div>;
      }`,
    },
    {
      name: "dynamic attributes",
      source: `function App() {
        const [cls] = useState("on");
        const [n] = useState(3);
        return <div id="root" class={cls} data-n={n}><a href={"/x/" + n}>go</a></div>;
      }`,
    },
    {
      name: "text needing escaping",
      source: `function App() {
        const [text] = useState("a < b & c > d");
        return <p id="root">{text}</p>;
      }`,
    },
    {
      name: "an empty slot beside a filled one",
      source: `function App() {
        const [empty] = useState("");
        const [full] = useState("here");
        return <div id="root"><span>{empty}</span><span>{full}</span></div>;
      }`,
    },
    {
      name: "nested elements with slots at several depths",
      source: `function App() {
        const [head] = useState("H");
        const [body] = useState("B");
        return (
          <section id="root">
            <header><h1>{head}</h1></header>
            <main><p>text {body} more</p><footer>end</footer></main>
          </section>
        );
      }`,
    },
  ];

  for (const { name, source } of cases) {
    it(`${name} — same DOM as a fresh render, server nodes kept`, async () => {
      const compiled = build(source);
      const html = renderToString(() => compiled.exports.App({}));

      // React's own behaviour on the same source, as the expectation.
      const reactApp = reactExports(source);
      const reactHtml = reactRenderToString(React.createElement(reactApp.App));
      const reactTarget = serverContainer(reactHtml);
      const reactRoot = await React.act(async () =>
        hydrateRoot(reactTarget.container, React.createElement(reactApp.App)),
      );
      await React.act(async () => {});
      const reactAdopted = reactTarget.adopted();
      const reactDom = clean(reactTarget.container.innerHTML);

      // The same compiled build, rendered fresh on the client with no server
      // markup — the state hydration has to arrive at.
      const fresh = document.createElement("div");
      document.body.appendChild(fresh);
      const disposeFresh = runtime.render(() => compiled.exports.App({}), fresh);
      await tick();

      // Ours, hydrating.
      const target = serverContainer(html);
      const dispose = hydrate(() => compiled.exports.App({}), target.container);
      await tick();

      expect(clean(target.container.innerHTML)).toBe(clean(fresh.innerHTML));
      expect(clean(target.container.innerHTML)).toBe(reactDom);
      disposeFresh();
      fresh.remove();
      // Every element the server rendered is still the element on the page.
      expect(target.adopted()).toBe(target.tagged.length);
      expect(target.adopted()).toBe(reactAdopted);

      dispose();
      target.container.remove();
      await React.act(async () => reactRoot.unmount());
      reactTarget.container.remove();
    });
  }
});

describe("hydration leaves a live application", () => {
  const source = `
    function App() {
      const [count, setCount] = useState(0);
      const [log, setLog] = useState("");
      useEffect(() => { setLog("mounted"); }, []);
      return (
        <div id="root">
          <button id="bump" onClick={() => setCount(count + 1)}>bump</button>
          <span id="count">{count}</span>
          <span id="log">{log}</span>
        </div>
      );
    }
  `;

  it("runs effects, keeps the server's nodes, and updates on interaction", async () => {
    const compiled = build(source);
    const html = renderToString(() => compiled.exports.App({}));
    // The server renders the pre-effect state, as react-dom/server does.
    expect(html).toContain(">0<");

    const target = serverContainer(html);
    const button = target.container.querySelector("#bump") as HTMLElement;
    const dispose = hydrate(() => compiled.exports.App({}), target.container);
    await tick();

    // Effects ran after hydration.
    expect(target.container.querySelector("#log")!.textContent).toBe("mounted");
    // The button is the server's button — so a listener bound to it works, and
    // anything the user had already focused or scrolled survives.
    expect(target.container.querySelector("#bump")).toBe(button);
    expect(target.adopted()).toBe(target.tagged.length);

    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await tick();
    expect(target.container.querySelector("#count")!.textContent).toBe("1");
    expect(target.container.querySelector("#bump")).toBe(button);

    dispose();
    target.container.remove();
  });
});

describe("hydration keeps the graph fine-grained afterwards", () => {
  it("reorders a keyed list by moving the server's own rows", async () => {
    const compiled = build(`
      function App() {
        const [items, setItems] = useState(["a", "b", "c"]);
        return (
          <div id="root">
            <button id="swap" onClick={() => setItems(["c", "b", "a"])}>swap</button>
            <ul>{items.map((item) => <li key={item} id={item}>{item}</li>)}</ul>
          </div>
        );
      }
    `);
    const html = renderToString(() => compiled.exports.App({}));
    const target = serverContainer(html);
    const rows = ["a", "b", "c"].map((id) => target.container.querySelector(`#${id}`));

    const dispose = hydrate(() => compiled.exports.App({}), target.container);
    await tick();
    expect(target.adopted()).toBe(target.tagged.length);

    (target.container.querySelector("#swap") as HTMLElement).dispatchEvent(
      new MouseEvent("click", { bubbles: true }),
    );
    await tick();
    expect([...target.container.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["c", "b", "a"]);
    // Reordering moves the rows the server sent; it does not rebuild them.
    expect(["a", "b", "c"].map((id) => target.container.querySelector(`#${id}`))).toEqual(rows);

    dispose();
    target.container.remove();
  });
});

describe("hydration refuses what it cannot adopt", () => {
  it("throws on a mismatch rather than silently rebuilding", () => {
    const compiled = build(`function App() { return <div id="root"><p>hello</p></div>; }`);
    const target = serverContainer("<div id='root'><section>wrong</section></div>");
    expect(() => hydrate(() => compiled.exports.App({}), target.container)).toThrow(
      /hydration mismatch/,
    );
    target.container.remove();
  });

  it("names the cause when the build was not compiled hydratable", () => {
    // A slot with a sibling needs an anchor — the case an unnumbered build
    // cannot express. (A slot that is its element's only child needs none, and
    // hydrates from any build.)
    const source = `function App() { const [x] = useState("v"); return <div id="root"><span>s</span>{x}</div>; }`;
    // Compiled without `hydratable`, so its slot anchors carry no number.
    const result = compile(source, { inject: true });
    const factory = new Function("__rt", `${result.code}\nreturn { App };`);
    const plain = factory(injected) as Record<string, any>;
    const html = renderToString(() => plain.App({}));
    const target = serverContainer(html);
    expect(() => hydrate(() => plain.App({}), target.container)).toThrow(/hydratable/);
    target.container.remove();
  });
});

describe("a context provider inside hydrated markup", () => {
  it("claims its children in document order — a lazy slot before an eager element", async () => {
    // The seventh wild-family find, from the fuzzer: a provider's children
    // mount as one slot, and an eager element built during array construction
    // used to claim the server's markup ahead of the lazy slot written before
    // it ("expected <button>, found text"). Children are now per-item slots,
    // so evaluation — and claiming — follows document order.
    const compiled = build(`
      const Theme = createContext("d");
      function Child() {
        const theme = useContext(Theme);
        return <i id="theme">{theme}</i>;
      }
      function App() {
        const [v, setV] = useState(true);
        return (
          <section>
            <Theme.Provider value={"t"}>{v ? "on" : "off"}<button id="b" onClick={() => setV((b) => !b)}>m</button><Child /></Theme.Provider>
          </section>
        );
      }
    `);
    const html = renderToString(() => compiled.exports.App({}));
    const target = serverContainer(html);
    const dispose = hydrate(() => compiled.exports.App({}), target.container);
    await tick();

    // Adopted, not rebuilt; the context value crossed the server pass too.
    expect(target.adopted()).toBe(target.tagged.length);
    expect(target.container.querySelector("#theme")!.textContent).toBe("t");
    expect(target.container.textContent).toContain("on");

    // Live after hydration.
    target.container.querySelector("#b")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await tick();
    expect(target.container.textContent).toContain("off");

    dispose();
    target.container.remove();
  });
});
