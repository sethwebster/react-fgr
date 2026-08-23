import * as React from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { compile } from "../src/compiler/index.js";
import * as runtime from "../src/runtime/index.js";
import * as reactCompat from "../src/runtime/react.js";
import { bridge } from "../src/runtime/react.js";
import { renderToString } from "../src/runtime/server.js";
import { hydrate } from "../src/runtime/hydrate.js";
import { build, mount, tick } from "./harness.js";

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
