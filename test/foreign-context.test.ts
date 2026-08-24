import * as React from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { renderToString as reactRenderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compile } from "../src/compiler/index.js";
import * as runtime from "../src/runtime/index.js";
import * as reactCompat from "../src/runtime/react.js";
import { bridge } from "../src/runtime/react.js";
import { renderBridged, renderToString } from "../src/runtime/server.js";
import { hydrate } from "../src/runtime/hydrate.js";
import { build, buildWithModules, mount, tick } from "./harness.js";

/**
 * A context object created by React's own `createContext` in a module the
 * compiler never saw — the ordinary shared-store shape: a directive-less
 * `FormStore.ts` exporting `createContext({...})`, imported by compiled
 * components on both sides. Found in the field as
 * `Cannot read properties of undefined (reading 'setInitialValue')`: every
 * runtime path keyed on `context.id`, which a foreign object does not have,
 * so provider and consumer agreed on the key `undefined` and the fallback
 * read a `defaultValue` property React contexts do not carry.
 */
describe("a context object React created", () => {
  const SOURCE = `
    function Form({ children }) {
      const [store, setStore] = useState({});
      const setInitialValue = (key, value) => setStore((s) => ({ ...s, [key]: value }));
      return <Ctx.Provider value={{ tag: "provided", setInitialValue }}>{children}</Ctx.Provider>;
    }
    function Field({ name }) {
      const { tag, setInitialValue } = useContext(Ctx);
      useEffect(() => {
        globalThis.__trace.push([typeof setInitialValue, tag]);
      }, [name, setInitialValue]);
      return <p id="tag">{tag}</p>;
    }
    function App() {
      return <Form><Field name="body" /></Form>;
    }
  `;

  it("is provided and consumed across compiled units", async () => {
    const trace: unknown[] = [];
    (globalThis as any).__trace = trace;
    (globalThis as any).Ctx = React.createContext({ tag: "default", setInitialValue: () => {} });
    const view = mount(build(SOURCE).exports.App);
    await tick(3);
    expect(view.find("#tag").textContent).toBe("provided");
    expect(trace).toEqual([["function", "provided"]]);
    view.dispose();
  });

  it("reads React's default when nothing provides it", async () => {
    const trace: unknown[] = [];
    (globalThis as any).__trace = trace;
    (globalThis as any).Ctx = React.createContext({ tag: "default", setInitialValue: () => {} });
    const view = mount(build(SOURCE).exports.Field, { name: "body" });
    await tick(3);
    expect(view.find("#tag").textContent).toBe("default");
    view.dispose();
  });

  it("keeps two foreign contexts apart", async () => {
    (globalThis as any).A = React.createContext("a-default");
    (globalThis as any).B = React.createContext("b-default");
    const { exports } = build(`
      function Two() {
        const a = useContext(A);
        const b = useContext(B);
        return <p id="both">{a}/{b}</p>;
      }
      function App() {
        return <A.Provider value="a-provided"><Two /></A.Provider>;
      }
    `);
    const view = mount(exports.App);
    await tick(3);
    // B has no provider: it must read its own default, not A's value.
    expect(view.find("#both").textContent).toBe("a-provided/b-default");
    view.dispose();
  });

  it("keeps compiled provider scope nearest, Object.is-stable, and cleaned up", async () => {
    const trace: string[] = [];
    (globalThis as any).__compiledContextTrace = trace;
    (globalThis as any).Ctx = React.createContext("default");
    const { exports, report } = build(`
      function Probe({ id }) {
        const value = useContext(Ctx);
        useEffect(() => {
          globalThis.__compiledContextTrace.push(id + ":" + value);
          return () => globalThis.__compiledContextTrace.push("cleanup:" + id + ":" + value);
        }, [value]);
        return <output id={id}>{value}</output>;
      }
      function App() {
        const [outer, setOuter] = useState("outer-1");
        const [inner, setInner] = useState("inner-1");
        const [show, setShow] = useState(true);
        return (
          <Ctx.Provider value={outer}>
            <button id="same" onClick={() => setOuter(outer)}>same</button>
            <button id="outer-next" onClick={() => setOuter("outer-2")}>outer</button>
            <button id="inner-next" onClick={() => setInner("inner-2")}>inner</button>
            <button id="toggle-inner" onClick={() => setShow(!show)}>toggle</button>
            <Probe id="outer" />
            {show && <Ctx.Provider value={inner}><Probe id="inner" /></Ctx.Provider>}
          </Ctx.Provider>
        );
      }
    `);
    expect(report).toEqual([
      { name: "Probe", kind: "component", mode: "native" },
      { name: "App", kind: "component", mode: "native" },
    ]);
    const view = mount(exports.App);
    await tick(3);
    expect(view.find("#outer").textContent).toBe("outer-1");
    expect(view.find("#inner").textContent).toBe("inner-1");
    trace.length = 0;

    view.click("#same");
    await tick(2);
    expect(trace).toEqual([]);

    view.click("#inner-next");
    await tick(2);
    expect(view.find("#outer").textContent).toBe("outer-1");
    expect(view.find("#inner").textContent).toBe("inner-2");
    expect(trace).toEqual(["cleanup:inner:inner-1", "inner:inner-2"]);
    trace.length = 0;

    view.click("#toggle-inner");
    await tick(2);
    expect(view.container.querySelector("#inner")).toBeNull();
    expect(trace).toEqual(["cleanup:inner:inner-2"]);
    trace.length = 0;

    view.click("#outer-next");
    await tick(2);
    expect(view.find("#outer").textContent).toBe("outer-2");
    expect(trace).toEqual(["cleanup:outer:outer-1", "outer:outer-2"]);
    view.dispose();
  });
});

describe("a React-created context across the seams", () => {
  it("reaches a compiled subtree from a React provider above the bridge", async () => {
    const Ctx = React.createContext("react-default");
    (globalThis as any).Ctx = Ctx;
    const { exports } = build(`
      function Leaf() {
        const value = useContext(Ctx);
        return <p id="leaf">{value}</p>;
      }
    `);
    const Bridged = bridge(exports.Leaf);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    root.render(React.createElement(Ctx.Provider, { value: "from-react" }, React.createElement(Bridged, null)));
    await tick(4);
    expect(container.querySelector("#leaf")?.textContent).toBe("from-react");
    root.unmount();
    container.remove();
  });

  it("captures the React provider server snapshot and adopts it before committed updates", async () => {
    const Ctx = React.createContext("default");
    (globalThis as any).Ctx = Ctx;
    const result = compile(`
      function Leaf() {
        const value = useContext(Ctx);
        return <p id="hydrated-context">{value}</p>;
      }
    `, { inject: true, hydratable: true });
    expect(result.code).toContain('Leaf[Symbol.for("react-fgr.bridge-contexts")] = [Ctx]');
    const exports = new Function("__rt", `${result.code}\nreturn { Leaf };`)({
      ...runtime,
      ...reactCompat,
      React,
    }) as Record<string, any>;
    const Bridged = bridge(exports.Leaf);
    let setValue!: React.Dispatch<React.SetStateAction<string>>;
    function App() {
      const [value, update] = React.useState("server-value");
      setValue = update;
      return React.createElement(Ctx.Provider, { value }, React.createElement(Bridged));
    }

    const html = renderBridged(() => reactRenderToString(React.createElement(App)));
    expect(html).toContain("server-value");
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);
    const serverNode = container.querySelector("#hydrated-context");
    const recoverable: unknown[] = [];
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const root = await React.act(async () =>
      hydrateRoot(container, React.createElement(App), {
        onRecoverableError: (error) => recoverable.push(error),
      }),
    );
    await React.act(async () => { await tick(3); });
    expect(recoverable).toEqual([]);
    expect(container.querySelector("#hydrated-context")).toBe(serverNode);

    await React.act(async () => setValue("committed-value"));
    await React.act(async () => { await tick(2); });
    expect(container.querySelector("#hydrated-context")?.textContent).toBe("committed-value");
    expect(container.querySelector("#hydrated-context")).toBe(serverNode);

    await React.act(async () => root.unmount());
    delete (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
    container.remove();
  });

  it("propagates known context identities through an imported compiled hook", async () => {
    const Ctx = React.createContext("default");
    (globalThis as any).Ctx = Ctx;
    const hook = build(`
      export function useTheme() {
        return useContext(Ctx);
      }
    `);
    expect(hook.code).toContain('useTheme[Symbol.for("react-fgr.bridge-contexts")] = [Ctx]');
    const leaf = await buildWithModules(
      `import { useTheme } from "./use-theme";
       export function Leaf() {
         const value = useTheme();
         return <p id="hook-context">{value}</p>;
       }`,
      { "./use-theme": hook.exports },
      { manifests: { "./use-theme": { hooks: hook.manifest } } },
    );
    expect(leaf.code).toContain('typeof useTheme === "undefined"');
    expect(leaf.code).toContain('useTheme[Symbol.for("react-fgr.bridge-contexts")] ?? []');
    const Bridged = bridge(leaf.exports.Leaf);
    const html = renderBridged(() => reactRenderToString(
      React.createElement(Ctx.Provider, { value: "through-hook" }, React.createElement(Bridged)),
    ));
    expect(html).toContain("through-hook");
  });

  it("preserves the accessor role when a custom hook directly returns useContext", async () => {
    (globalThis as any).ProviderCtx = React.createContext({ files: "provider-0" });
    (globalThis as any).LocalCtx = React.createContext<{ files: string } | null>(null);
    const { exports, manifest } = build(`
      function useOptionalProvider() {
        return useContext(ProviderCtx);
      }
      function useAttachments() {
        const provider = useOptionalProvider();
        const local = useContext(LocalCtx);
        return local ?? provider;
      }
      function Consumer() {
        const attachments = useAttachments();
        return <output id="forwarded-context">{attachments.files}</output>;
      }
      function App() {
        const [files, setFiles] = useState("provider-0");
        return (
          <ProviderCtx.Provider value={{ files }}>
            <button id="update-forwarded-context" onClick={() => setFiles("provider-1")}>update</button>
            <Consumer />
          </ProviderCtx.Provider>
        );
      }
    `);
    expect(manifest.useOptionalProvider).toEqual({ shape: "value", fields: { value: "accessor" } });
    const view = mount(exports.App);
    expect(view.find("#forwarded-context").textContent).toBe("provider-0");
    view.click("#update-forwarded-context");
    expect(view.find("#forwarded-context").textContent).toBe("provider-1");
    view.dispose();
  });

  it("reads a context identity supplied through a bridged prop without a default frame", async () => {
    const Ctx = React.createContext("default");
    const { exports, code } = build(`
      export function Leaf({ context }) {
        const value = useContext(context);
        return <p id="prop-context">{value}</p>;
      }
    `);
    expect(code).toContain('Leaf[Symbol.for("react-fgr.bridge-context-props")] = ["context"]');
    const Bridged = bridge(exports.Leaf);
    const html = renderBridged(() => reactRenderToString(
      React.createElement(
        Ctx.Provider,
        { value: "server-prop" },
        React.createElement(Bridged, { context: Ctx }),
      ),
    ));
    expect(html).toContain("server-prop");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    root.render(
      React.createElement(
        Ctx.Provider,
        { value: "from-prop" },
        React.createElement(Bridged, { context: Ctx }),
      ),
    );
    await tick(4);
    expect(container.querySelector("#prop-context")?.textContent).toBe("from-prop");
    root.unmount();
    container.remove();
  });

  it("resolves immutable local context aliases before every bridge mount", async () => {
    const Ctx1 = React.createContext("default-1");
    const Ctx2 = React.createContext("default-2");
    (globalThis as any).Ctx1 = Ctx1;
    (globalThis as any).Ctx2 = Ctx2;
    const trace: string[] = [];
    (globalThis as any).__aliasContextTrace = trace;
    const { exports, code } = build(`
      export function Leaf() {
        const first = useContext(Ctx1);
        const alias = Ctx2;
        const second = useContext(alias);
        useEffect(() => globalThis.__aliasContextTrace.push(first + "/" + second), [first, second]);
        return <p id="aliased-context">{first + "/" + second}</p>;
      }
    `);
    expect(code).toContain('Leaf[Symbol.for("react-fgr.bridge-contexts")] = [Ctx1, Ctx2]');
    const Bridged = bridge(exports.Leaf);
    const tree = () => React.createElement(
      Ctx1.Provider,
      { value: "provided-1" },
      React.createElement(Ctx2.Provider, { value: "provided-2" }, React.createElement(Bridged)),
    );

    for (let mountIndex = 0; mountIndex < 2; mountIndex++) {
      trace.length = 0;
      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);
      root.render(tree());
      await tick(5);
      expect(container.querySelector("#aliased-context")?.textContent).toBe("provided-1/provided-2");
      expect(trace).toEqual(["provided-1/provided-2"]);
      root.unmount();
      container.remove();
    }
  });

  it("does not hoist computed or shadowed context identities into module metadata", () => {
    const computed = compile(`
      function Picker({ index }) {
        const value = useContext(CONTEXTS[index]);
        return <p>{value}</p>;
      }
    `, { inject: true });
    expect(computed.ir.components[0].contextReferences).toEqual([]);
    expect(computed.code).not.toContain("react-fgr.bridge-contexts");

    const shadowed = compile(`
      function Leaf() {
        const alias = Ctx;
        function read(alias) {
          return useContext(alias);
        }
        return <p>{read(OtherCtx)}</p>;
      }
    `, { inject: true });
    expect(shadowed.ir.components[0].contextReferences).toEqual([]);
    expect(shadowed.code).not.toContain("react-fgr.bridge-contexts");
  });

  it("propagates context metadata through an imported compiled component", async () => {
    const Ctx1 = React.createContext("default-1");
    const Ctx2 = React.createContext("default-2");
    (globalThis as any).Ctx1 = Ctx1;
    (globalThis as any).Ctx2 = Ctx2;
    const child = build(`
      export function Child() {
        return <b id="imported-child-context">{useContext(Ctx2)}</b>;
      }
    `);
    const parent = await buildWithModules(
      `import { Child } from "./child";
       export function Parent() {
         return <section><i id="parent-context">{useContext(Ctx1)}</i><Child /></section>;
       }`,
      { "./child": child.exports },
      { manifests: { "./child": { hooks: {}, components: child.componentModes } } },
    );
    expect(parent.code).toContain('Child[Symbol.for("react-fgr.bridge-contexts")] ?? []');
    const Bridged = bridge(parent.exports.Parent);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    root.render(
      React.createElement(
        Ctx1.Provider,
        { value: "provided-1" },
        React.createElement(Ctx2.Provider, { value: "provided-2" }, React.createElement(Bridged)),
      ),
    );
    await tick(5);
    expect(container.querySelector("#parent-context")?.textContent).toBe("provided-1");
    expect(container.querySelector("#imported-child-context")?.textContent).toBe("provided-2");
    root.unmount();
    container.remove();
  });

  it("publishes only committed React provider values to compiled consumers", async () => {
    const Ctx = React.createContext("initial");
    (globalThis as any).Ctx = Ctx;
    const trace: string[] = [];
    (globalThis as any).__contextTrace = trace;
    const { exports } = build(`
      function Leaf() {
        const value = useContext(Ctx);
        useEffect(() => globalThis.__contextTrace.push(value), [value]);
        return <p id="committed-context">{value}</p>;
      }
    `);
    const Bridged = bridge(exports.Leaf);
    let setValue!: React.Dispatch<React.SetStateAction<string>>;
    let setBlocked!: React.Dispatch<React.SetStateAction<boolean>>;
    const pending = new Promise<never>(() => {});
    function Block({ blocked }: { blocked: boolean }) {
      if (blocked) throw pending;
      return null;
    }
    function App() {
      const [value, updateValue] = React.useState("initial");
      const [blocked, updateBlocked] = React.useState(false);
      setValue = updateValue;
      setBlocked = updateBlocked;
      return React.createElement(
        Ctx.Provider,
        { value },
        React.createElement(
          React.Suspense,
          { fallback: React.createElement("i", null, "pending") },
          React.createElement(Bridged),
          React.createElement(Block, { blocked }),
        ),
      );
    }

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    flushSync(() => root.render(React.createElement(App)));
    await tick(5);
    expect(container.querySelector("#committed-context")?.textContent).toBe("initial");
    expect(trace).toEqual(["initial"]);
    trace.length = 0;

    React.startTransition(() => {
      setValue("abandoned");
      setBlocked(true);
    });
    await tick(5);
    expect(container.querySelector("#committed-context")?.textContent).toBe("initial");
    expect(trace).toEqual([]);

    flushSync(() => {
      setValue("committed");
      setBlocked(false);
    });
    await tick(5);
    expect(container.querySelector("#committed-context")?.textContent).toBe("committed");
    expect(trace).toEqual(["committed"]);

    root.unmount();
    container.remove();
  });

  it("survives a server render and hydration", async () => {
    (globalThis as any).Ctx = React.createContext({ tag: "default" });
    const result = compile(`
      function Form({ children }) {
        return <Ctx.Provider value={{ tag: "provided" }}>{children}</Ctx.Provider>;
      }
      function Field() {
        const { tag } = useContext(Ctx);
        return <p id="tag">{tag}</p>;
      }
      function App() {
        return <Form><Field /></Form>;
      }
    `, { inject: true, hydratable: true });
    const names = result.ir.components.map((c) => c.name);
    const exports = new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`)({
      ...runtime,
      ...reactCompat,
      React,
    }) as Record<string, any>;

    const html = renderToString(() => exports.App({}));
    expect(html).toContain("provided");
    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = html;
    const dispose = hydrate(() => exports.App({}), container);
    await tick(3);
    expect(container.querySelector("#tag")?.textContent).toBe("provided");
    dispose();
    container.remove();
  });
});
