import * as React from "react";
import { renderToString as reactRenderToString } from "react-dom/server";
import { createRoot, hydrateRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compiler/index.js";
import * as runtime from "../../src/runtime/index.js";
import * as reactCompat from "../../src/runtime/react.js";
import { renderBridged } from "../../src/runtime/server.js";
import "../../src/runtime/hydrate.js";
// Bridged children server-render through the island renderer.
import "../../src/runtime/react-server.js";
import { tick } from "../harness.js";

/**
 * Stage 4 of reviews/plans/2026-08-16-rsc-ssr-followup.md: the bridge seam on
 * the server.
 *
 * The gap this closes: React's own server renderer never runs the layout effect
 * a bridge mounts in, so a compiled subtree inside a React tree emitted *no*
 * HTML — the page arrived with a hole where the compiled part should be, and
 * the client filled it in after boot. That is the shape RSC's SSR pass has, so
 * it is the thing standing between this runtime and the Next.js world.
 *
 * Both halves are asserted: the server's HTML must contain the compiled
 * subtree's markup, and hydrating it must adopt those nodes rather than replace
 * them — including across later React re-renders, which is where a host React
 * believes it owns would wipe the runtime's DOM.
 */

const injected = { ...runtime, ...reactCompat, React };

function build(source: string) {
  const result = compile(source, { inject: true, hydratable: true });
  const names = [...result.ir.components.map((c) => c.name), ...result.ir.hooks.map((h) => h.name)];
  return new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`)(injected) as Record<string, any>;
}

async function withActRoot(root: ReturnType<typeof createRoot>, run: () => Promise<void>) {
  const previous = (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await run();
  } finally {
    try {
      await React.act(async () => root.unmount());
    } finally {
      (globalThis as any).IS_REACT_ACT_ENVIRONMENT = previous;
    }
  }
}

const COMPILED = `
  function Counter({ label }) {
    const [count, setCount] = useState(0);
    return (
      <p id="compiled">
        <button id="bump" onClick={() => setCount(count + 1)}>bump</button>
        <span id="label">{label}</span>
        <span id="count">{count}</span>
      </p>
    );
  }
`;

describe("a compiled subtree inside a React server render", () => {
  it("emits its markup instead of a hole, then is adopted on the client", async () => {
    const compiled = build(COMPILED);
    const Bridged = reactCompat.bridge(compiled.Counter);

    function App() {
      const [n, setN] = React.useState(0);
      return React.createElement(
        "main",
        { id: "app" },
        React.createElement("button", { id: "react-bump", onClick: () => setN(n + 1) }, `react=${n}`),
        React.createElement(Bridged, { label: "hello" }),
      );
    }

    // The server render must contain the compiled markup, not an empty host.
    const html = renderBridged(() => reactRenderToString(React.createElement(App)));
    expect(html).toContain('id="compiled"');
    expect(html).toContain("hello");
    expect(html).toMatch(/<span id="count"[^>]*>0<\/span>/);

    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = html;
    const served = container.querySelector("#compiled") as HTMLElement;
    const servedCount = container.querySelector("#count") as HTMLElement;

    const root = await React.act(async () => hydrateRoot(container, React.createElement(App)));
    await React.act(async () => {
      await tick();
    });

    // Adopted, not rebuilt — and not built a second time on top of it, which
    // is what "adopted" would otherwise be indistinguishable from.
    expect(container.querySelectorAll("#compiled")).toHaveLength(1);
    expect(container.querySelector("#compiled")).toBe(served);
    expect(container.querySelector("#count")).toBe(servedCount);

    // The compiled subtree is live, and updates its own node fine-grained.
    await React.act(async () => {
      (container.querySelector("#bump") as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await tick();
    });
    expect(container.querySelector("#count")!.textContent).toBe("1");
    expect(container.querySelector("#count")).toBe(servedCount);

    // A React re-render above the seam must not disturb the DOM below it —
    // this is where a host React thinks it owns would wipe the subtree.
    await React.act(async () => {
      (container.querySelector("#react-bump") as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await tick();
    });
    expect(container.querySelector("#react-bump")!.textContent).toBe("react=1");
    expect(container.querySelector("#compiled")).toBe(served);
    expect(container.querySelector("#count")!.textContent).toBe("1");

    await React.act(async () => root.unmount());
    container.remove();
  });

  it("keeps two bridges independent through server render and hydration", async () => {
    const compiled = build(COMPILED);
    const Bridged = reactCompat.bridge(compiled.Counter);
    const App = () =>
      React.createElement(
        "main",
        null,
        React.createElement("section", { id: "a" }, React.createElement(Bridged, { label: "first" })),
        React.createElement("section", { id: "b" }, React.createElement(Bridged, { label: "second" })),
      );

    const html = renderBridged(() => reactRenderToString(React.createElement(App)));
    expect(html).toContain("first");
    expect(html).toContain("second");

    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = html;
    const firstCount = container.querySelector("#a #count") as HTMLElement;
    const secondCount = container.querySelector("#b #count") as HTMLElement;

    const root = await React.act(async () => hydrateRoot(container, React.createElement(App)));
    await React.act(async () => {
      await tick();
    });
    expect(container.querySelector("#a #count")).toBe(firstCount);
    expect(container.querySelector("#b #count")).toBe(secondCount);

    // Bumping one leaves the other alone.
    await React.act(async () => {
      (container.querySelector("#a #bump") as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await tick();
    });
    expect(firstCount.textContent).toBe("1");
    expect(secondCount.textContent).toBe("0");

    await React.act(async () => root.unmount());
    container.remove();
  });

  it("passes React props through to the server-rendered subtree", () => {
    const compiled = build(COMPILED);
    const Bridged = reactCompat.bridge(compiled.Counter);
    const html = renderBridged(() =>
      reactRenderToString(React.createElement(Bridged, { label: "from-react" })),
    );
    expect(html).toContain("from-react");
  });

  it("leaves the bridge alone outside a server render", () => {
    const compiled = build(COMPILED);
    const Bridged = reactCompat.bridge(compiled.Counter);
    // No renderBridged window: the host is emitted empty, as before, because
    // there is no server to render for.
    const html = reactRenderToString(React.createElement(Bridged, { label: "x" }));
    expect(html).not.toContain('id="compiled"');
  });
});

describe("a bridge given React children, on the server", () => {
  const buildShell = () => {
    const result = compile(
      `function Shell({ title, children }) { return <section><h2>{title}</h2><div id="kids">{children}</div></section>; }`,
      { inject: true, hydratable: true },
    );
    const factory = new Function("__rt", `${result.code}\nreturn { Shell };`);
    return (factory(injected) as Record<string, any>).Shell;
  };

  it("renders mixed children in the outer tree, matching what mainline React would emit", () => {
    const Bridged = reactCompat.bridge(buildShell());
    // The shape that crashed the first real Next app, then hydration-mismatched
    // the second time around: a Server Component passing children into a
    // compiled client component. The contract now is full parity — the
    // children's markup is in the server HTML, inside the slot.
    const html = renderBridged(() =>
      reactRenderToString(
        React.createElement(Bridged, { title: "t" }, React.createElement("em", { id: "kid" }, "kid")),
      ),
    );
    expect(html).toContain("<h2>t</h2>");
    expect(html).toContain('<div id="kids"><em id="kid">kid</em></div>');
    expect(html).not.toContain("fgr-slot");
  });

  it("composes a stateful mixed host closure in the outer render and hydrates it by identity", async () => {
    const Ambient = React.createContext("missing");
    const compiled = build(`
      function Shell({ children }) {
        const [count, setCount] = useState(0);
        const [raw, setRaw] = useState('<b id="mixed-raw-value">raw0</b>');
        return (
          <section id="mixed-outer-shell">
            <button id="mixed-outer-bump" onClick={() => setCount(count + 1)}>{count}</button>
            <button id="mixed-raw-bump" onClick={() => setRaw('<b id="mixed-raw-value">raw1</b>')}>raw</button>
            <div id="mixed-raw-host" dangerouslySetInnerHTML={{ __html: raw }} />
            <div id="mixed-outer-slot">{children}</div>
          </section>
        );
      }
    `);
    const ShellBridge = reactCompat.bridge(compiled.Shell);
    const childRef = React.createRef<HTMLElement>();
    function OpaqueChild() {
      const value = React.useContext(Ambient);
      const [state] = React.useState("retained");
      return React.createElement("strong", { id: "mixed-outer-child", ref: childRef }, `${value}:${state}`);
    }
    const tree = React.createElement(
      Ambient.Provider,
      { value: "ambient" },
      React.createElement(ShellBridge, null, React.createElement(OpaqueChild, { key: "opaque" })),
    );

    const html = renderBridged(() => reactRenderToString(tree));
    expect(html).toContain('<section id="mixed-outer-shell"><button id="mixed-outer-bump">0</button>');
    expect(html).toContain('<div id="mixed-raw-host"><b id="mixed-raw-value">raw0</b></div>');
    expect(html).toContain('<div id="mixed-outer-slot"><strong id="mixed-outer-child">ambient:retained</strong></div>');
    expect(html).not.toContain("<fgr-slot");

    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);
    const serverShell = container.querySelector("#mixed-outer-shell");
    const serverChild = container.querySelector("#mixed-outer-child");
    const complaints: string[] = [];
    const root = await React.act(async () =>
      hydrateRoot(container, tree, {
        onRecoverableError: (error) => complaints.push(String(error)),
      }),
    );
    await React.act(async () => {
      await tick(3);
    });

    expect(complaints).toEqual([]);
    expect(container.querySelector("#mixed-outer-shell")).toBe(serverShell);
    expect(container.querySelector("#mixed-outer-child")).toBe(serverChild);
    expect(childRef.current).toBe(serverChild);

    await React.act(async () => {
      (container.querySelector("#mixed-outer-bump") as HTMLElement).dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
      await tick();
    });
    expect(container.querySelector("#mixed-outer-bump")?.textContent).toBe("1");
    expect(container.querySelector("#mixed-outer-child")).toBe(serverChild);

    await React.act(async () => {
      (container.querySelector("#mixed-raw-bump") as HTMLElement).dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
      await tick();
    });
    expect(container.querySelector("#mixed-raw-value")?.textContent).toBe("raw1");
    expect(container.querySelector("#mixed-outer-child")).toBe(serverChild);

    await React.act(async () => root.unmount());
    container.remove();
  });

  it("composes a stateless foreign provider wrapper in the outer render and hydrates its child by identity", async () => {
    const Ambient = React.createContext("missing");
    function Provider({ children, value }: { children: React.ReactNode; value: string }) {
      return React.createElement(Ambient.Provider, { value }, children);
    }
    const result = compile(
      `import { Provider } from "provider-kit";
       function Wrapper({ value, ...props }) { return <Provider value={value} {...props} />; }`,
      { inject: true, hydratable: true, manifests: { "provider-kit": { hooks: {}, components: { Provider: "bailout" } } } },
    );
    expect(result.report).toEqual([{ name: "Wrapper", kind: "component", mode: "compat" }]);
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "react-owned-slot", component: "Wrapper" }),
    ]));
    expect(result.code).toContain('Wrapper[Symbol.for("react-fgr.outer-composable")] = true');
    const Wrapper = new Function("__rt", "Provider", `${result.code}\nreturn Wrapper;`)(injected, Provider);
    const Bridged = reactCompat.bridge(Wrapper);
    function OpaqueChild() {
      const value = React.useContext(Ambient);
      const [label, setLabel] = React.useState("child");
      return React.createElement("em", { id: "outer-slot-child", onClick: () => setLabel("grown") }, `${value}:${label}`);
    }
    const tree = React.createElement(Bridged, { value: "provided-by-wrapper" }, React.createElement(OpaqueChild));
    const html = reactRenderToString(tree);
    expect(html).toContain('<em id="outer-slot-child">provided-by-wrapper:child</em>');
    expect(html).not.toContain("fgr-slot");
    expect(html).not.toContain("fgr-children");

    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);
    const serverChild = container.querySelector("#outer-slot-child");
    const recoverable: unknown[] = [];
    const root = await React.act(async () =>
      hydrateRoot(container, tree, { onRecoverableError: (error) => recoverable.push(error) }),
    );
    await React.act(async () => { await tick(); });
    expect(recoverable).toEqual([]);
    expect(container.querySelector("#outer-slot-child")).toBe(serverChild);
    await React.act(async () => {
      (serverChild as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await tick();
    });
    expect(container.querySelector("#outer-slot-child")).toBe(serverChild);
    expect(serverChild?.textContent).toBe("provided-by-wrapper:grown");
    await React.act(async () => root.unmount());
    container.remove();
  });

  it("composes a nested all-foreign wrapper chain without severing compound context", async () => {
    const RootContext = React.createContext<string | null>(null);
    const ContentContext = React.createContext<string | null>(null);
    function Root({ children }: { children?: React.ReactNode }) {
      return React.createElement(RootContext.Provider, { value: "root" }, children);
    }
    function Portal({ children }: { children?: React.ReactNode }) {
      return React.createElement(React.Fragment, null, children);
    }
    function Content({ children, side }: { children?: React.ReactNode; side?: string }) {
      const root = React.useContext(RootContext);
      if (!root) throw new Error("Content must be used within Root");
      return React.createElement(ContentContext.Provider, { value: `${root}:${side}` }, children);
    }
    function Item({ children, onClick }: { children?: React.ReactNode; onClick?: () => void }) {
      const content = React.useContext(ContentContext);
      if (!content) throw new Error("Item must be used within Content");
      return React.createElement("button", { id: "compound-item", onClick }, `${content}:${children}`);
    }
    const result = compile(
      `import { Root, Portal, Content, Item } from "menu-kit";
       function RootWrapper({ children, ...props }) { return <Root {...props}>{children}</Root>; }
       function ContentWrapper({ side = "bottom", ...props }) {
         return <Portal><Content side={side} {...props} /></Portal>;
       }
       function ItemWrapper(props) { return <Item {...props}>{props.children}</Item>; }`,
      {
        inject: true,
        hydratable: true,
        manifests: {
          "menu-kit": {
            hooks: {},
            components: { Root: "bailout", Portal: "bailout", Content: "bailout", Item: "bailout" },
          },
        },
      },
    );
    expect(result.code).toContain('RootWrapper[Symbol.for("react-fgr.outer-composable")] = true');
    expect(result.code).toContain('ContentWrapper[Symbol.for("react-fgr.outer-composable")] = true');
    const wrappers = new Function(
      "__rt",
      "Root",
      "Portal",
      "Content",
      "Item",
      `${result.code}\nreturn { RootWrapper, ContentWrapper, ItemWrapper };`,
    )(injected, Root, Portal, Content, Item) as Record<string, any>;
    const RootBridge = reactCompat.bridge(wrappers.RootWrapper);
    const ContentBridge = reactCompat.bridge(wrappers.ContentWrapper);
    const ItemBridge = reactCompat.bridge(wrappers.ItemWrapper);
    function App() {
      const [clicks, setClicks] = React.useState(0);
      return React.createElement(
        RootBridge,
        null,
        React.createElement(
          ContentBridge,
          { side: "end" },
          React.createElement(ItemBridge, { onClick: () => setClicks((value) => value + 1) }, `clicks=${clicks}`),
        ),
      );
    }
    const tree = React.createElement(App);
    const html = reactRenderToString(tree);
    expect(html).toContain('<button id="compound-item">root:end:clicks=0</button>');
    expect(html).not.toContain("fgr-slot");
    expect(html).not.toContain("fgr-island");

    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);
    const item = container.querySelector("#compound-item");
    const recoverable: unknown[] = [];
    const root = await React.act(async () =>
      hydrateRoot(container, tree, { onRecoverableError: (error) => recoverable.push(error) }),
    );
    await React.act(async () => { await tick(); });
    expect(recoverable).toEqual([]);
    expect(container.querySelector("#compound-item")).toBe(item);
    await React.act(async () => {
      (item as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await tick();
    });
    expect(container.querySelector("#compound-item")).toBe(item);
    expect(item?.textContent).toBe("root:end:clicks=1");
    await React.act(async () => root.unmount());
    container.remove();
  });

  it("distinguishes no-child wrappers, linear outer composition, and mixed host projections", async () => {
    function Provider({ children }: { children?: React.ReactNode }) {
      return React.createElement(React.Fragment, null, children);
    }
    const buildWrapper = (body: string) => {
      const result = compile(
        `import { Provider } from "provider-kit"; ${body}`,
        { inject: true, manifests: { "provider-kit": { hooks: {}, components: { Provider: "bailout" } } } },
      );
      const Wrapper = new Function("__rt", "Provider", `${result.code}\nreturn Wrapper;`)(injected, Provider);
      return { result, Wrapper };
    };
    const noChild = buildWrapper(`function Wrapper(props) { return <Provider value={props.value} />; }`);
    expect(noChild.result.code).not.toContain("react-fgr.outer-composable");
    expect(noChild.result.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain("react-owned-slot");

    const explicitChildren = buildWrapper(`
      function Wrapper(props) { return <Provider {...props} children={props.children} />; }
    `);
    expect(explicitChildren.result.code).not.toContain("react-fgr.outer-composable");
    expect(explicitChildren.result.code).toContain("react-fgr.react-owned-slot");
    expect(explicitChildren.result.diagnostics.map((diagnostic) => diagnostic.code)).toContain("react-owned-slot");

    const defaultChildren = buildWrapper(`
      function Wrapper({ children = "fallback", ...props }) { return <Provider {...props}>{children}</Provider>; }
    `);
    expect(defaultChildren.result.code).not.toContain("react-fgr.outer-composable");
    expect(defaultChildren.result.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain("react-owned-slot");

    const overriddenSpread = buildWrapper(`
      function Wrapper(props) { return <Provider {...props}><Provider /></Provider>; }
    `);
    expect(overriddenSpread.result.code).not.toContain("react-fgr.outer-composable");
    expect(overriddenSpread.result.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain("react-owned-slot");

    const siblingChild = buildWrapper(`
      function Wrapper({ children, ...props }) {
        return <Provider {...props}><Provider />{children}</Provider>;
      }
    `);
    expect(siblingChild.result.code).not.toContain("react-fgr.outer-composable");
    expect(siblingChild.result.code).toContain("react-fgr.react-owned-slot");
    expect(siblingChild.result.diagnostics.map((diagnostic) => diagnostic.code)).toContain("react-owned-slot");

    const fragmentChild = buildWrapper(`
      function Wrapper({ children, ...props }) { return <>{children}</>; }
    `);
    expect(fragmentChild.result.code).not.toContain("react-fgr.outer-composable");
    expect(fragmentChild.result.code).toContain("react-fgr.react-owned-slot");
    expect(fragmentChild.result.diagnostics.map((diagnostic) => diagnostic.code)).toContain("react-owned-slot");

    const unknownOverride = buildWrapper(`
      function Wrapper({ override, ...props }) { return <Provider {...props} {...override} />; }
    `);
    expect(unknownOverride.result.code).not.toContain("react-fgr.outer-composable");
    expect(unknownOverride.result.code).toContain("react-fgr.react-owned-slot");
    expect(unknownOverride.result.diagnostics.map((diagnostic) => diagnostic.code)).toContain("react-owned-slot");

    const conditional = buildWrapper(`
      function Wrapper({ flag, ...props }) {
        return flag ? <Provider {...props} /> : <Provider {...props} />;
      }
    `);
    expect(conditional.result.code).not.toContain("react-fgr.outer-composable");
    expect(conditional.result.code).toContain("react-fgr.react-owned-slot");
    expect(conditional.result.diagnostics.map((diagnostic) => diagnostic.code)).toContain("react-owned-slot");

    const sibling = compile(
      `import { Provider } from "./provider";
       function Wrapper(props) { return <Provider {...props} />; }`,
      { inject: true, resolveLocalComponent: () => "bailout" },
    );
    expect(sibling.code).not.toContain("react-fgr.outer-composable");
    expect(sibling.code).toContain("react-fgr.react-owned-slot");
    expect(sibling.diagnostics.map((diagnostic) => diagnostic.code)).toContain("react-owned-slot");

    const localClass = compile(`
      class Legacy extends React.Component {
        render() { return <section>{this.props.children}</section>; }
      }
      function Wrapper(props) { return <Legacy {...props} />; }
    `, { inject: true });
    expect(localClass.code).not.toContain("react-fgr.outer-composable");
    expect(localClass.code).toContain("react-fgr.react-owned-slot");
    expect(localClass.diagnostics.map((diagnostic) => diagnostic.code)).toContain("react-owned-slot");

    const mixed = buildWrapper(`
      function Wrapper({ value, ...props }) {
        return <Provider value={value}><div className="chrome">{props.children}</div></Provider>;
      }
    `);
    expect(mixed.result.code).not.toContain("react-fgr.outer-composable");
    expect(mixed.result.code).toContain("react-fgr.react-owned-slot");
    expect(mixed.result.diagnostics.map((diagnostic) => diagnostic.code)).toContain("react-owned-slot");
    const Bridged = reactCompat.bridge(mixed.Wrapper);
    let childClicks = 0;
    function App() {
      const [label, setLabel] = React.useState("kid0");
      return React.createElement(
        Bridged,
        { value: "v" },
        React.createElement("em", {
          id: "mixed-slot-child",
          onClick: () => {
            childClicks++;
            setLabel("kid1");
          },
        }, label),
      );
    }
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    root.render(React.createElement(App));
    await tick(4);
    const child = container.querySelector("#mixed-slot-child");
    expect(container.querySelector(".chrome #mixed-slot-child")?.textContent).toBe("kid0");
    expect(container.querySelector("fgr-slot")).toBeNull();
    await React.act(async () => {
      (child as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await tick(3);
    });
    expect(childClicks).toBe(1);
    expect(container.querySelector("#mixed-slot-child")).toBe(child);
    expect(child?.textContent).toBe("kid1");
    root.unmount();
    container.remove();
  });

  it("keeps a separately bridged child inside a mixed compiled provider", async () => {
    const compiled = build(`
      const Ctx = createContext("missing");
      function Shell({ children }) {
        const [value, setValue] = useState("dark");
        return (
          <Ctx.Provider value={value}>
            <section id="mixed-provider-shell">
              <button id="mixed-provider-swap" onClick={() => setValue("light")}>swap</button>
              <div id="mixed-provider-slot">{children}</div>
            </section>
          </Ctx.Provider>
        );
      }
      function Leaf({ label }) {
        return <output id="mixed-provider-child">{useContext(Ctx)}:{label}</output>;
      }
    `);
    const ShellBridge = reactCompat.bridge(compiled.Shell);
    const LeafBridge = reactCompat.bridge(compiled.Leaf);
    function App() {
      const [label, setLabel] = React.useState("one");
      return React.createElement(
        React.Fragment,
        null,
        React.createElement("button", { id: "mixed-provider-parent", onClick: () => setLabel("two") }, "parent"),
        React.createElement(ShellBridge, null, React.createElement(LeafBridge, { label })),
      );
    }
    const tree = React.createElement(React.StrictMode, null, React.createElement(App));
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await withActRoot(root, async () => {
      await React.act(async () => {
        root.render(tree);
        await tick();
      });

      const child = container.querySelector("#mixed-provider-child");
      expect(container.querySelectorAll("#mixed-provider-child")).toHaveLength(1);
      expect(child?.textContent).toBe("dark:one");

      await React.act(async () => {
        (container.querySelector("#mixed-provider-swap") as HTMLElement).dispatchEvent(
          new MouseEvent("click", { bubbles: true }),
        );
        await tick();
      });
      expect(container.querySelector("#mixed-provider-child")).toBe(child);
      expect(child?.textContent).toBe("light:one");

      await React.act(async () => {
        (container.querySelector("#mixed-provider-parent") as HTMLElement).dispatchEvent(
          new MouseEvent("click", { bubbles: true }),
        );
        await tick();
      });
      expect(container.querySelector("#mixed-provider-child")).toBe(child);
      expect(child?.textContent).toBe("light:two");
    });
    container.remove();
  });

  it("keeps a separately bridged child inside a mixed package provider", async () => {
    const RootContext = React.createContext<string | null>(null);
    const ContentContext = React.createContext<string | null>(null);
    function Root({ children }: { children?: React.ReactNode }) {
      return React.createElement(RootContext.Provider, { value: "root" }, children);
    }
    function Portal({ children }: { children?: React.ReactNode }) {
      return React.createElement(React.Fragment, null, children);
    }
    function Content({ children }: { children?: React.ReactNode }) {
      const root = React.useContext(RootContext);
      return React.createElement(ContentContext.Provider, { value: `${root}:content` }, children);
    }
    function Item() {
      return React.createElement("button", { id: "mixed-package-child" }, React.useContext(ContentContext) ?? "missing");
    }
    const result = compile(
      `import { Root, Portal, Content, Item } from "menu-kit";
       function RootWrapper(props) { return <Root {...props} />; }
       function ContentWrapper({ children }) {
         return <Portal><span id="mixed-package-overlay" /><Content>{children}</Content></Portal>;
       }
       function ItemWrapper(props) { return <Item {...props} />; }`,
      {
        inject: true,
        hydratable: true,
        manifests: {
          "menu-kit": {
            hooks: {},
            components: { Root: "bailout", Portal: "bailout", Content: "bailout", Item: "bailout" },
          },
        },
      },
    );
    const wrappers = new Function(
      "__rt",
      "Root",
      "Portal",
      "Content",
      "Item",
      `${result.code}\nreturn { RootWrapper, ContentWrapper, ItemWrapper };`,
    )(injected, Root, Portal, Content, Item) as Record<string, any>;
    const RootBridge = reactCompat.bridge(wrappers.RootWrapper);
    const ContentBridge = reactCompat.bridge(wrappers.ContentWrapper);
    const ItemBridge = reactCompat.bridge(wrappers.ItemWrapper);
    const tree = React.createElement(
      React.StrictMode,
      null,
      React.createElement(
        RootBridge,
        null,
        React.createElement(ContentBridge, null, React.createElement(ItemBridge)),
      ),
    );

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await withActRoot(root, async () => {
      await React.act(async () => {
        root.render(tree);
        await tick();
      });

      expect(container.querySelector("#mixed-package-overlay")).not.toBeNull();
      expect(container.querySelector("#mixed-package-child")?.textContent).toBe("root:content");
    });
    container.remove();
  });

  it("unmounts a hosted child when an ordinary compiled branch deletes its slot", async () => {
    const compiled = build(`
      function Shell({ children }) {
        const [show, setShow] = useState(true);
        return (
          <section>
            <button id="hosted-slot-toggle" onClick={() => setShow(!show)}>toggle</button>
            {show ? <div id="hosted-slot-position">{children}</div> : null}
          </section>
        );
      }
    `);
    const ShellBridge = reactCompat.bridge(compiled.Shell);
    function StatefulChild() {
      const [count, setCount] = React.useState(0);
      return React.createElement(
        "button",
        { id: "hosted-slot-state", onClick: () => setCount((value) => value + 1) },
        String(count),
      );
    }
    const tree = React.createElement(ShellBridge, null, React.createElement(StatefulChild));
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    root.render(tree);
    await tick(4);

    const first = container.querySelector("#hosted-slot-state");
    (first as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await tick(2);
    expect(first?.textContent).toBe("1");

    (container.querySelector("#hosted-slot-toggle") as HTMLElement).dispatchEvent(
      new MouseEvent("click", { bubbles: true }),
    );
    await tick(3);
    expect(container.querySelector("#hosted-slot-state")).toBeNull();

    (container.querySelector("#hosted-slot-toggle") as HTMLElement).dispatchEvent(
      new MouseEvent("click", { bubbles: true }),
    );
    await tick(3);
    expect(container.querySelector("#hosted-slot-state")).not.toBe(first);
    expect(container.querySelector("#hosted-slot-state")?.textContent).toBe("0");

    root.unmount();
    container.remove();
  });

  it("hydrates without a mismatch, without duplicating the children, and keeps them live", async () => {
    const Bridged = reactCompat.bridge(buildShell());
    function App() {
      const [label, setLabel] = React.useState("kid");
      return React.createElement(
        Bridged,
        { title: "t" },
        React.createElement("em", { id: "kid", onClick: () => setLabel("grown") }, label),
      );
    }
    const html = renderBridged(() => reactRenderToString(React.createElement(App)));

    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = html;

    // React reports a hydration mismatch through console.error (dev) and
    // onRecoverableError; both must stay silent. Compiled placement runs after
    // the hydration commit, so the hosted portal cannot consume the parent's
    // still-active hydration cursor.
    const complaints: string[] = [];
    const seen = console.error;
    console.error = (...args: unknown[]) => complaints.push(args.map(String).join(" "));
    const actEnvironment = (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    let root: ReturnType<typeof hydrateRoot>;
    try {
      root = await React.act(async () =>
        hydrateRoot(container, React.createElement(App), {
          onRecoverableError: (error) => complaints.push(String(error)),
        }),
      );
      await React.act(async () => {
        await tick();
      });
    } finally {
      console.error = seen;
      (globalThis as any).IS_REACT_ACT_ENVIRONMENT = actEnvironment;
    }
    expect(complaints).toEqual([]);

    // One copy: the portal's own children replaced the server-rendered ones
    // in the same commit.
    expect(container.querySelectorAll("#kid")).toHaveLength(1);
    expect(container.querySelector("#kids #kid")!.textContent).toBe("kid");

    // The children are React's, live in the React tree above the bridge.
    await React.act(async () => {
      (container.querySelector("#kid") as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await tick();
    });
    expect(container.querySelectorAll("#kid")).toHaveLength(1);
    expect(container.querySelector("#kid")!.textContent).toBe("grown");

    await React.act(async () => root.unmount());
    container.remove();
  });
});
