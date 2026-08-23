import * as React from "react";
import { hydrateRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compiler/index.js";
import * as runtime from "../../src/runtime/index.js";
import * as reactCompat from "../../src/runtime/react.js";
import { renderToString } from "../../src/runtime/server.js";
import { hydrate } from "../../src/runtime/hydrate.js";
import "../../src/runtime/react-server.js";
import { tick } from "../harness.js";

/**
 * React islands on the server.
 *
 * Until now a compiled tree containing an island was refused on the server, and
 * most real applications island something — so the SSR story met a wall at the
 * first bailout. The island's markup now comes from `react-dom/server`, and the
 * client hands the container to `hydrateRoot` so React adopts what it wrote
 * instead of replacing it.
 */

const injected = { ...runtime, ...reactCompat, React };

function build(source: string) {
  const result = compile(source, { inject: true, hydratable: true });
  const names = [...result.ir.components.map((c) => c.name), ...result.ir.hooks.map((h) => h.name)];
  return {
    exports: new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`)(injected) as Record<string, any>,
    report: result.report,
  };
}

/** A bailout: the `if` branch is what the compiler declines (spreads compile since #41), so `Legacy` stays React. */
const SOURCE = `
  function Legacy({ label }) {
    if (label) { void 0; }
    return <em id="legacy">{label}</em>;
  }
  function App() {
    const [name] = useState("world");
    return (
      <section id="root">
        <h1>hello {name}</h1>
        <Legacy label="from react" />
      </section>
    );
  }
`;

describe("a React island inside a server-rendered compiled tree", () => {
  it("renders the island's markup rather than refusing", () => {
    const { exports, report } = build(SOURCE);
    // The fixture really does contain an island.
    expect(report.find((unit) => unit.name === "Legacy")?.mode).toBe("bailout");

    const html = renderToString(() => exports.App({}));
    expect(html).toContain("hello world");
    expect(html).toContain('id="legacy"');
    expect(html).toContain("from react");
  });

  it("is adopted on the client, not rebuilt, and stays interactive", async () => {
    const { exports } = build(`
      function Legacy({ label }) {
        const [clicks, setClicks] = React.useState(0);
        if (label) { void 0; }
        return <button id="legacy" onClick={() => setClicks(clicks + 1)}>{label}:{clicks}</button>;
      }
      function App() {
        const [name, setName] = useState("world");
        return (
          <section id="root">
            <button id="rename" onClick={() => setName("compiled")}>rename</button>
            <h1>hello {name}</h1>
            <Legacy label="hits" />
          </section>
        );
      }
    `);
    const html = renderToString(() => exports.App({}));
    // React separates adjacent text with `<!-- -->` so it can hydrate it, so
    // the island's text is only contiguous once the comments are stripped.
    expect(html.replace(/<!--[\s\S]*?-->/g, "")).toContain("hits:0");

    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = html;
    const served = container.querySelector("#legacy") as HTMLElement;
    const servedRoot = container.querySelector("#root") as HTMLElement;

    const dispose = hydrate(() => exports.App({}), container);
    await tick(4);

    // Both halves adopted: the compiled tree and React's own island.
    expect(container.querySelector("#root")).toBe(servedRoot);
    expect(container.querySelector("#legacy")).toBe(served);
    expect(container.querySelectorAll("#legacy")).toHaveLength(1);

    // The island is live — its own React state updates.
    await React.act(async () => {
      served.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(container.querySelector("#legacy")!.textContent).toBe("hits:1");
    expect(container.querySelector("#legacy")).toBe(served);

    // And the compiled half around it is live too, without disturbing the island.
    (container.querySelector("#rename") as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await tick(2);
    expect(container.querySelector("h1")!.textContent).toBe("hello compiled");
    expect(container.querySelector("#legacy")).toBe(served);

    dispose();
    container.remove();
  });

  it("renders compiled children nested inside the island, and adopts them", async () => {
    // The composition most likely to have a gap: compiled -> island -> compiled.
    // The inner half reaches markup through the bridge seam, the outer through
    // the island renderer, and hydration has to claim both in the right order.
    const { exports, report } = build(`
      function Inner({ text }) {
        return <b id="inner">{text}</b>;
      }
      function Shell({ children }) {
        if (children) { void 0; }
        return <div id="shell">{children}</div>;
      }
      function App() {
        const [text] = useState("deep");
        return <section id="root"><Shell><Inner text={text} /></Shell></section>;
      }
    `);
    expect(report.find((unit) => unit.name === "Shell")?.mode).toBe("bailout");

    const html = renderToString(() => exports.App({}));
    expect(html).toContain('id="shell"');
    expect(html).toContain('id="inner"');
    expect(html).toContain("deep");

    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = html;
    const shell = container.querySelector("#shell") as HTMLElement;
    const inner = container.querySelector("#inner") as HTMLElement;

    const dispose = hydrate(() => exports.App({}), container);
    await tick(4);

    expect(container.querySelector("#shell")).toBe(shell);
    expect(container.querySelector("#inner")).toBe(inner);
    expect(container.querySelectorAll("#inner")).toHaveLength(1);
    expect(container.querySelector("#inner")!.textContent).toBe("deep");

    dispose();
    container.remove();
  });

  it("carries a compiled provider's context into the island's markup", () => {
    const { exports } = build(`
      const Ctx = createContext("none");
      function Legacy({ ...rest }) {
        return <em id="legacy" {...rest}>{useContext(Ctx)}</em>;
      }
      function App() {
        return <div id="root"><Ctx.Provider value="dark"><Legacy /></Ctx.Provider></div>;
      }
    `);
    // The provider is compiled and the consumer is React: the value has to
    // cross the seam during the server render, not only in the browser.
    expect(renderToString(() => exports.App({}))).toContain("dark");
  });
});
