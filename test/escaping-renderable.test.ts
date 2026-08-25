import * as React from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { compile } from "../src/compiler/index.js";
import * as runtime from "../src/runtime/index.js";
import * as reactCompat from "../src/runtime/react.js";
import { flushEventCheckpoint, tick } from "./harness.js";

const injected = { ...runtime, ...reactCompat, React };

describe("escaping React-renderable callback results (#51)", () => {
  it("keeps the callback React-owned while the returned component stays compiled", async () => {
    const Ctx = React.createContext("default");
    (globalThis as any).Ctx = Ctx;
    let callback: ((id: string) => unknown) | undefined;
    (globalThis as any).sonnerToast = {
      custom(render: (id: string) => unknown) {
        callback = render;
        return "toast-handle";
      },
    };
    (globalThis as any).__toastSetups = 0;
    const lifecycle: string[] = [];
    (globalThis as any).__toastLifecycle = lifecycle;
    const result = compile(`
      function Toast({ id, label }) {
        globalThis.__toastSetups++;
        const theme = useContext(Ctx);
        const element = useRef(null);
        useLayoutEffect(() => { globalThis.__toastLifecycle.push("ref:" + !!element.current); }, []);
        useEffect(() => () => { globalThis.__toastLifecycle.push("cleanup"); }, []);
        return <div ref={element} id="toast" data-theme={theme}>{id}:{label}</div>;
      }
      function Unrelated({ value }) {
        return <output id="toast-unrelated">{value}</output>;
      }
      export function toast(props) {
        return sonnerToast.custom((id) => <Toast key={id} id={id} label={props.label} />);
      }
    `, { inject: true });

    expect(result.report).toEqual([
      { name: "Toast", kind: "component", mode: "native" },
      { name: "Unrelated", kind: "component", mode: "native" },
    ]);
    expect(result.code).not.toContain("<Toast");
    expect(result.code).toContain("React.createElement");
    const exports = new Function("__rt", `${result.code}\nreturn { toast, Unrelated };`)(injected) as Record<string, any>;
    expect(exports.toast({ label: "weather" })).toBe("toast-handle");
    const element = callback?.("toast-7");
    expect(React.isValidElement(element)).toBe(true);
    expect((element as React.ReactElement).key).toBe("toast-7");

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    root.render(React.createElement(Ctx.Provider, { value: "dark" }, element as React.ReactElement));
    await tick(4);
    expect(container.querySelector("#toast")?.textContent).toBe("toast-7:weather");
    expect((container.querySelector("#toast") as HTMLElement).dataset.theme).toBe("dark");
    expect((globalThis as any).__toastSetups).toBe(1);
    expect(lifecycle).toEqual(["ref:true"]);
    const toastNode = container.querySelector("#toast");
    const repeated = callback?.("toast-7") as React.ReactElement;
    root.render(React.createElement(Ctx.Provider, { value: "dark" }, repeated));
    await tick(3);
    expect(container.querySelector("#toast")).toBe(toastNode);
    expect((globalThis as any).__toastSetups).toBe(1);
    root.unmount();
    await tick(2);
    expect(lifecycle).toEqual(["ref:true", "cleanup"]);
    container.remove();
  });

  it("adapts only the foreign callback edge inside a compiled component", async () => {
    let callback: ((id: string) => unknown) | undefined;
    (globalThis as any).sonnerToast = {
      custom(render: (id: string) => unknown) {
        callback = render;
      },
    };
    (globalThis as any).__escapingSetups = {};
    const result = compile(`
      function Toast({ id, label }) {
        return <div id="nested-toast">{id}:{label}</div>;
      }
      function Unrelated({ value }) {
        globalThis.__escapingSetups.Unrelated = (globalThis.__escapingSetups.Unrelated || 0) + 1;
        return <output id="nested-unrelated">{value}</output>;
      }
      function App({ prefix }) {
        globalThis.__escapingSetups.App = (globalThis.__escapingSetups.App || 0) + 1;
        const [count, setCount] = useState(0);
        sonnerToast.custom((id) => <Toast key={id} id={id} label={prefix + count} />);
        return <main><button onClick={() => setCount(count + 1)}>count</button><Unrelated value={count} /></main>;
      }
    `, { inject: true });
    expect(result.report).toEqual([
      { name: "Toast", kind: "component", mode: "native" },
      { name: "Unrelated", kind: "component", mode: "native" },
      { name: "App", kind: "component", mode: "compat" },
    ]);
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "callback-adapter", component: "App" }),
    ]));
    expect(result.code).not.toContain("<Toast");
    expect(result.code).toContain("React.createElement");
    const exports = new Function("__rt", `${result.code}\nreturn { App, Unrelated };`)(injected) as Record<string, any>;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const dispose = runtime.render(() => exports.App({ prefix: () => "p" }), host);
    const unrelated = host.querySelector("#nested-unrelated");
    host.querySelector("button")?.dispatchEvent(new Event("click", { bubbles: true }));
    flushEventCheckpoint();
    expect(host.querySelector("#nested-unrelated")?.textContent).toBe("1");
    expect(host.querySelector("#nested-unrelated")).toBe(unrelated);
    expect((globalThis as any).__escapingSetups).toEqual({ App: 1, Unrelated: 1 });

    const element = callback?.("nested-4");
    expect(React.isValidElement(element)).toBe(true);
    const reactHost = document.createElement("div");
    document.body.appendChild(reactHost);
    const root = createRoot(reactHost);
    root.render(element as React.ReactElement);
    await tick(4);
    expect(reactHost.querySelector("#nested-toast")?.textContent).toBe("nested-4:p1");

    root.unmount();
    dispose();
    reactHost.remove();
    host.remove();
  });

  it("refuses direct JSX at an opaque DOM sink without demoting unrelated units", () => {
    const result = compile(`
      function Toast() { return <b>toast</b>; }
      function Unrelated() { return <output>still compiled</output>; }
      function App({ host }) {
        host.appendChild(<Toast />);
        return <main>app</main>;
      }
    `, { inject: true });
    expect(result.report).toEqual([
      { name: "Toast", kind: "component", mode: "native" },
      { name: "Unrelated", kind: "component", mode: "native" },
      { name: "App", kind: "component", mode: "bailout" },
    ]);
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: "jsx-expression",
        component: "App",
        message: expect.stringMatching(/DOM sink needs an explicit DOM contract/),
      }),
    ]));
  });

  it("refuses a stored callback whose invocation phase has no contract", () => {
    const result = compile(`
      function Toast() { return <b>toast</b>; }
      function Unrelated() { return <output>still compiled</output>; }
      function App() {
        Promise.resolve().then(() => <Toast />);
        return <main>app</main>;
      }
    `, { inject: true });
    expect(result.report).toEqual([
      { name: "Toast", kind: "component", mode: "native" },
      { name: "Unrelated", kind: "component", mode: "native" },
      { name: "App", kind: "component", mode: "bailout" },
    ]);
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: "callback-phase",
        component: "App",
        message: expect.stringMatching(/scheduler, context, cleanup, and error-routing contract/),
      }),
    ]));
  });

  it("applies the same callback adapter inside a compiled hook", async () => {
    let callback: ((id: string) => unknown) | undefined;
    (globalThis as any).sonnerToast = { custom(render: (id: string) => unknown) { callback = render; } };
    const result = compile(`
      function Toast({ id }) { return <b id="hook-toast">{id}</b>; }
      function useToaster() {
        const [count] = useState(1);
        sonnerToast.custom((id) => <Toast key={id} id={id} />);
        return count;
      }
      function App() {
        const count = useToaster();
        return <main id="hook-owner">{count}</main>;
      }
    `, { inject: true });
    expect(result.report).toEqual([
      { name: "useToaster", kind: "hook", mode: "compat" },
      { name: "Toast", kind: "component", mode: "native" },
      { name: "App", kind: "component", mode: "native" },
    ]);
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "callback-adapter", component: "useToaster" }),
    ]));
    expect(result.code).not.toContain("<Toast");
    const exports = new Function("__rt", `${result.code}\nreturn { App };`)(injected) as Record<string, any>;
    const compiledHost = document.createElement("div");
    document.body.appendChild(compiledHost);
    const dispose = runtime.render(() => exports.App({}), compiledHost);
    const element = callback?.("hook-9") as React.ReactElement;
    expect(React.isValidElement(element)).toBe(true);
    const reactHost = document.createElement("div");
    document.body.appendChild(reactHost);
    const root = createRoot(reactHost);
    root.render(element);
    await tick(3);
    expect(reactHost.querySelector("#hook-toast")?.textContent).toBe("hook-9");
    root.unmount();
    dispose();
    reactHost.remove();
    compiledHost.remove();
  });

  it("adapts a React-value helper called from compiled view position", async () => {
    (globalThis as any).__badgeSetups = { Badge: 0, Panel: 0 };
    const result = compile(`
      function Badge({ label }) {
        globalThis.__badgeSetups.Badge++;
        return <span id="react-value-badge">{label}</span>;
      }
      function renderBadge(label) {
        return <Badge label={label} />;
      }
      function Panel() {
        globalThis.__badgeSetups.Panel++;
        const [count, setCount] = useState(0);
        const badge = renderBadge("v" + count);
        return <section><button onClick={() => setCount(count + 1)}>next</button>{badge}</section>;
      }
    `, { inject: true });
    expect(result.report).toEqual([
      { name: "Badge", kind: "component", mode: "native" },
      { name: "Panel", kind: "component", mode: "compat" },
    ]);
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "react-value-adapter", component: "Panel" }),
    ]));
    const exports = new Function("__rt", `${result.code}\nreturn { Panel };`)(injected) as Record<string, any>;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const dispose = runtime.render(() => exports.Panel({}), host);
    await tick(3);
    const badge = host.querySelector("#react-value-badge");
    expect(badge?.textContent).toBe("v0");
    host.querySelector("button")?.dispatchEvent(new Event("click", { bubbles: true }));
    await tick(3);
    expect(host.querySelector("#react-value-badge")?.textContent).toBe("v1");
    expect(host.querySelector("#react-value-badge")).toBe(badge);
    expect((globalThis as any).__badgeSetups).toEqual({ Badge: 1, Panel: 1 });
    dispose();
    host.remove();
  });

  it("refuses a deferred JSX callback nested inside an unknown render callback", () => {
    const result = compile(`
      function Toast() { return <b>toast</b>; }
      function Unrelated() { return <output>still compiled</output>; }
      function App() {
        sonnerToast.custom(() => Promise.resolve().then(() => <Toast />));
        return <main>app</main>;
      }
    `, { inject: true });
    expect(result.report).toEqual([
      { name: "Toast", kind: "component", mode: "native" },
      { name: "Unrelated", kind: "component", mode: "native" },
      { name: "App", kind: "component", mode: "bailout" },
    ]);
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "callback-phase", component: "App" }),
    ]));
  });

  it("refuses a React-value helper outside an adapted child position", () => {
    const result = compile(`
      function Badge() { return <b>badge</b>; }
      function renderBadge() { return <Badge />; }
      function Unrelated() { return <output>still compiled</output>; }
      function Panel() { return <section title={renderBadge()}>panel</section>; }
    `, { inject: true });
    expect(result.report).toEqual([
      { name: "Badge", kind: "component", mode: "native" },
      { name: "Unrelated", kind: "component", mode: "native" },
      { name: "Panel", kind: "component", mode: "bailout" },
    ]);
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "react-value-position", component: "Panel" }),
    ]));
  });

  it("refuses direct and local React-value escapes into opaque positions", () => {
    const result = compile(`
      function Badge() { return <b>badge</b>; }
      function renderBadge() { return <Badge />; }
      function Direct({ sink }) {
        sink(renderBadge());
        return <main>direct</main>;
      }
      function ArrayChild() {
        const badge = renderBadge();
        return <main>{[badge]}</main>;
      }
    `, { inject: true });
    expect(result.report).toEqual([
      { name: "Badge", kind: "component", mode: "native" },
      { name: "Direct", kind: "component", mode: "bailout" },
      { name: "ArrayChild", kind: "component", mode: "bailout" },
    ]);
    expect(result.diagnostics.filter((diagnostic) => diagnostic.code === "react-value-position")).toHaveLength(2);
  });

  it("imports React for a host-only callback escape in ESM output", () => {
    const result = compile(`
      function App() {
        sink((id) => <div id={id}>toast</div>);
        return <main>app</main>;
      }
    `);
    expect(result.report).toEqual([{ name: "App", kind: "component", mode: "compat" }]);
    expect(result.code).toContain('import * as React from "react"');
    expect(result.code).toContain('React.createElement("div"');
  });

  it("refuses a producer call nested inside a component prop", () => {
    const result = compile(`
      function Badge() { return <b>badge</b>; }
      function renderBadge() { return <Badge />; }
      function Child({ content }) { return <i>{content}</i>; }
      function Panel({ condition }) {
        return <Child content={condition ? renderBadge() : null} />;
      }
    `, { inject: true });
    expect(result.report).toEqual([
      { name: "Badge", kind: "component", mode: "native" },
      { name: "Child", kind: "component", mode: "native" },
      { name: "Panel", kind: "component", mode: "bailout" },
    ]);
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "react-value-position", component: "Panel" }),
    ]));
  });

  it("refuses React values hidden in spread props or hook returns", () => {
    const result = compile(`
      function Badge() { return <b>badge</b>; }
      function renderBadge() { return <Badge />; }
      function Child({ content }) { return <i>{content}</i>; }
      function SpreadPanel() { return <Child {...{ content: renderBadge() }} />; }
      function useBadge() {
        const badge = renderBadge();
        return { badge };
      }
      function useDirectBadge() { return renderBadge(); }
      function HookPanel() {
        const { badge } = useBadge();
        return <section>{badge}</section>;
      }
      function DirectHookPanel() {
        const badge = useDirectBadge();
        return <section>{badge}</section>;
      }
    `, { inject: true });
    expect(result.report).toEqual([
      { name: "useBadge", kind: "hook", mode: "bailout" },
      { name: "useDirectBadge", kind: "hook", mode: "bailout" },
      { name: "Badge", kind: "component", mode: "native" },
      { name: "Child", kind: "component", mode: "native" },
      { name: "SpreadPanel", kind: "component", mode: "bailout" },
      { name: "HookPanel", kind: "component", mode: "bailout" },
      { name: "DirectHookPanel", kind: "component", mode: "bailout" },
    ]);
    expect(result.diagnostics.filter((diagnostic) => diagnostic.code === "react-value-position")).toHaveLength(3);
  });
});
