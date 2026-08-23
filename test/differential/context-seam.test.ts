import * as React from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { bridge } from "../../src/runtime/react.js";
import { build, buildWithModules, mount, tick } from "../harness.js";
import { differential } from "./engines.js";

/**
 * WP-D: context across a package boundary.
 *
 * A package cannot ship a mix of compiled and islanded exports unless one
 * context object works on both sides of the seam — the compiled half reading it
 * through the owner tree, the islanded half reading the very same object with
 * React's own `useContext`. These fixtures put a seam between a provider and its
 * consumer in every direction it can occur, and require the compiled result to
 * match what React alone produces from the same source. If compiling a module
 * changed which value a consumer saw, that is the bug.
 *
 * The `islands` option names the units expected to bail out, so a fixture that
 * silently compiled all the way through could not pass by accident.
 */

describe("differential: context across the React seam", () => {
  it("a compiled provider reaches a React island below it, and stays live", async () => {
    const results = await differential(
      `
      const Ctx = createContext("default");
      function Legacy({ legacy }) {
        if (legacy) { void 0; }
        return <p id="legacy">{useContext(Ctx)}</p>;
      }
      function App() {
        const [theme, setTheme] = useState("dark");
        return (
          <Ctx.Provider value={theme}>
            <button id="swap" onClick={() => setTheme("light")}>swap</button>
            <Legacy />
          </Ctx.Provider>
        );
      }
      `,
      async (engine) => {
        const initial = engine.find("#legacy").textContent;
        await engine.click("#swap");
        return { initial, updated: engine.find("#legacy").textContent };
      },
      { islands: ["Legacy"] },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({ initial: "dark", updated: "light" });
  });

  it("a React island's provider reaches the compiled children it wraps, and stays live", async () => {
    const results = await differential(
      `
      const Ctx = createContext("default");
      function Legacy({ children, legacy }) {
        const [theme, setTheme] = useState("dark");
        if (legacy) { void 0; }
        return (
          <div id="legacy">
            <button id="swap" onClick={() => setTheme("light")}>swap</button>
            <Ctx.Provider value={theme}>{children}</Ctx.Provider>
          </div>
        );
      }
      function Leaf() {
        return <p id="leaf">{useContext(Ctx)}</p>;
      }
      function App() {
        return <Legacy><Leaf /></Legacy>;
      }
      `,
      async (engine) => {
        const initial = engine.find("#leaf").textContent;
        await engine.click("#swap");
        return { initial, updated: engine.find("#leaf").textContent };
      },
      { islands: ["Legacy"] },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({ initial: "dark", updated: "light" });
  });

  it("the nearest provider wins, whichever side of the seam it is on", async () => {
    const results = await differential(
      `
      const Ctx = createContext("default");
      function Legacy({ children, legacy }) {
        if (legacy) { void 0; }
        return <div><Ctx.Provider value="react">{children}</Ctx.Provider></div>;
      }
      function Leaf({ id }) {
        return <p id={id}>{useContext(Ctx)}</p>;
      }
      function App() {
        return (
          <Ctx.Provider value="outer">
            <Leaf id="above" />
            <Legacy>
              <Leaf id="under-react" />
              <Ctx.Provider value="inner">
                <Leaf id="under-compiled" />
              </Ctx.Provider>
            </Legacy>
          </Ctx.Provider>
        );
      }
      `,
      async (engine) => ({
        above: engine.find("#above").textContent,
        underReact: engine.find("#under-react").textContent,
        underCompiled: engine.find("#under-compiled").textContent,
      }),
      { islands: ["Legacy"] },
    );
    expect(results.fgr).toEqual(results.react);
    // The React provider inside the island shadows the compiled one outside it;
    // the compiled provider inside the island's children shadows both.
    expect(results.react).toEqual({ above: "outer", underReact: "react", underCompiled: "inner" });
  });

  it("a provider forwarding its own children provides to them", async () => {
    // No seam here at all — but this is the shape a package's Provider export
    // has, and a forwarded child is a slot the DOM layer evaluates after the
    // provider's scope has closed, so it has to be tagged with that scope.
    const results = await differential(
      `
      const Ctx = createContext("none");
      function Provider({ theme, children }) {
        return <Ctx.Provider value={theme}>{children}</Ctx.Provider>;
      }
      function Leaf() {
        return <p id="leaf">{useContext(Ctx)}</p>;
      }
      function App() {
        const [theme, setTheme] = useState("dark");
        return (
          <div>
            <button id="swap" onClick={() => setTheme("light")}>swap</button>
            <Provider theme={theme}><Leaf /></Provider>
          </div>
        );
      }
      `,
      async (engine) => {
        const initial = engine.find("#leaf").textContent;
        await engine.click("#swap");
        return { initial, updated: engine.find("#leaf").textContent };
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({ initial: "dark", updated: "light" });
  });

  it("falls back to the default value on both sides when nobody provides", async () => {
    const results = await differential(
      `
      const Ctx = createContext("default");
      function Legacy({ legacy }) {
        if (legacy) { void 0; }
        return <p id="legacy">{useContext(Ctx)}</p>;
      }
      function Leaf() {
        return <p id="leaf">{useContext(Ctx)}</p>;
      }
      function App() {
        return <div><Legacy /><Leaf /></div>;
      }
      `,
      async (engine) => ({
        island: engine.find("#legacy").textContent,
        compiled: engine.find("#leaf").textContent,
      }),
      { islands: ["Legacy"] },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({ island: "default", compiled: "default" });
  });
});

describe("context between a React application and a compiled package", () => {
  /**
   * The shape WP-D exists for: the application is React and never compiled, the
   * package is compiled and shipped as a `react-fgr` build, and they share one
   * context object exported by the package. The application provides the value
   * with plain React JSX; the compiled component consumes it through the bridge.
   */
  const source = `
    const Ctx = createContext("default");
    globalThis.__packageContext = Ctx;
    function Reader() {
      return <p id="reader">{useContext(Ctx)}</p>;
    }
  `;

  it("a React provider reaches a bridged compiled consumer, and stays live", async () => {
    const { exports } = build(source);
    const Ctx = (globalThis as any).__packageContext as React.Context<string>;
    const Reader = bridge(exports.Reader);

    function App() {
      const [theme, setTheme] = React.useState("dark");
      return React.createElement(
        Ctx.Provider,
        { value: theme },
        React.createElement("button", { id: "swap", onClick: () => setTheme("light") }, "swap"),
        React.createElement(Reader, null),
      );
    }

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await React.act(async () => {
      root.render(React.createElement(App));
    });
    await React.act(async () => {
      await tick();
    });
    expect(container.querySelector("#reader")?.textContent).toBe("dark");

    await React.act(async () => {
      container.querySelector<HTMLElement>("#swap")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await tick();
    });
    expect(container.querySelector("#reader")?.textContent).toBe("light");

    await React.act(() => root.unmount());
    container.remove();
  });

  it("a context object is a React context object", () => {
    build(source);
    const Ctx = (globalThis as any).__packageContext;
    // React identifies a context by these; a compiled package's context has to
    // satisfy React directly, since uncompiled code passes it straight to React.
    expect(Ctx.$$typeof).toBe(Symbol.for("react.context"));
    expect(Ctx.Provider).toBe(Ctx);
    expect(Ctx.Consumer.$$typeof).toBe(Symbol.for("react.consumer"));
    expect(Ctx.Consumer._context).toBe(Ctx);
    expect(React.isValidElement(React.createElement(Ctx, { value: "x" }))).toBe(true);
  });
});

describe("context into a hook island", () => {
  it("a foreign hook reads a compiled provider standing over it", async () => {
    const lib = {
      useThemeLabel: () => `lib:${React.useContext((globalThis as any).__hookContext)}`,
    };
    const app = await buildWithModules(
      `
        import { useThemeLabel } from "theme-lib";
        const Ctx = createContext("default");
        globalThis.__hookContext = Ctx;
        function Reader() {
          const label = useThemeLabel();
          return <p id="reader">{label}</p>;
        }
        function App() {
          const [theme, setTheme] = useState("dark");
          return (
            <Ctx.Provider value={theme}>
              <button id="swap" onClick={() => setTheme("light")}>swap</button>
              <Reader />
            </Ctx.Provider>
          );
        }
      `,
      { "theme-lib": lib },
    );
    // The hook is unknown, so it islands; the component around it still
    // compiles — `compat` is a compiled component holding a hook island.
    expect(app.report.find((unit) => unit.name === "Reader")?.mode).toBe("compat");

    const view = mount(app.exports.App);
    await tick();
    expect(view.find("#reader").textContent).toBe("lib:dark");

    view.click("#swap");
    await tick();
    expect(view.find("#reader").textContent).toBe("lib:light");
    view.dispose();
  });
});

describe("a tapped context updating under Strict Mode's double render", () => {
  it("never flushes a staged publish mid-render into an island's state", async () => {
    // The commit hold used to release at render start before retaking. A pass
    // that renders twice without a commit (Strict Mode, suspense replay,
    // transition rebase) staged the ContextTap's publish under the first
    // pass's hold, and the second pass's entry flushed it mid-render —
    // React's "Cannot update a component (PortalIsland) while rendering a
    // different component (ContextTap)". The hold now hands over instead.
    const source = `
      const Ctx = createContext("default");
      globalThis.__strictSeamContext = Ctx;
      function Spread({ label }) {
        if (label) { void 0; }
        return <em data-island>{label}</em>;
      }
      function Reader() {
        const theme = useContext(Ctx);
        return <div><p id="strict-reader">{theme}</p><Spread label={theme} /></div>;
      }
    `;
    const { exports } = build(source);
    const Ctx = (globalThis as any).__strictSeamContext as React.Context<string>;
    const Reader = bridge(exports.Reader);

    function App() {
      const [theme, setTheme] = React.useState("dark");
      return React.createElement(
        Ctx.Provider,
        { value: theme },
        React.createElement("button", { id: "strict-swap", onClick: () => setTheme("light") }, "swap"),
        React.createElement(Reader, null),
      );
    }

    const complaints: string[] = [];
    const seen = console.error;
    console.error = (...args: unknown[]) => {
      const line = args.map(String).join(" ");
      if (line.includes("Cannot update a component")) complaints.push(line);
      else seen(...(args as []));
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await React.act(async () => {
        root.render(React.createElement(React.StrictMode, null, React.createElement(App)));
      });
      await React.act(async () => {
        await tick();
      });
      expect(container.querySelector("#strict-reader")?.textContent).toBe("dark");

      await React.act(async () => {
        container.querySelector<HTMLElement>("#strict-swap")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await tick();
      });
      await React.act(async () => {
        await tick();
      });
      expect(container.querySelector("#strict-reader")?.textContent).toBe("light");
      expect(container.querySelector("[data-island]")?.textContent).toBe("light");
    } finally {
      console.error = seen;
      await React.act(() => root.unmount());
      container.remove();
    }
    expect(complaints).toEqual([]);
  });
});
