import { describe, expect, it } from "vitest";
import { bridge } from "../src/runtime/react.js";
import { build, compileModule, mount, tick } from "./harness.js";

/**
 * useImperativeHandle lifecycle and the remaining forwardRef ref-parameter
 * shapes (#45). The handle is an owner-scoped assignment with React's
 * attach/detach ordering — detach the old handle before attaching the new,
 * null on dispose, function refs called (cleanup honored), box refs
 * `.current`-assigned. `forwardRef((props, ref = null) => …)` unwraps like the
 * plain-identifier form; remaining pattern shapes island with a message that
 * names the shape.
 */

const codes = (result: { diagnostics: Array<{ code: string }> }) => result.diagnostics.map((d) => d.code);

describe("forwardRef ref-parameter shapes", () => {
  it("unwraps a nullish-defaulted ref parameter and compiles native", () => {
    const object = compileModule(`
      import { forwardRef, useImperativeHandle, useState } from "react";
      export const Field = forwardRef((props, ref = null) => {
        const [v, setV] = useState("");
        useImperativeHandle(ref, () => ({ fill: () => setV("x") }));
        return <p>{v}</p>;
      });
    `);
    expect(object.report).toEqual([{ name: "Field", kind: "component", mode: "native" }]);
    expect(codes(object)).not.toContain("forwardref-island");

    const destructured = compileModule(`
      import { forwardRef } from "react";
      export const Box = forwardRef(({ label }, ref = null) => <b ref={ref}>{label}</b>);
    `);
    expect(destructured.report).toEqual([{ name: "Box", kind: "component", mode: "native" }]);

    const undefinedDefault = compileModule(`
      import { forwardRef } from "react";
      export const Un = forwardRef((props, ref = undefined) => <b ref={ref}>x</b>);
    `);
    expect(undefinedDefault.report).toEqual([{ name: "Un", kind: "component", mode: "native" }]);
  });

  it("islands a destructured ref parameter and says so", () => {
    const result = compileModule(`
      import { forwardRef } from "react";
      export const Odd = forwardRef((props, { current } = {}) => <b>{props.x}</b>);
    `);
    const island = result.diagnostics.find((d) => d.code === "forwardref-island");
    expect(island?.message).toContain("destructured ref parameter");
  });

  it("islands a non-nullish ref default and names the divergence", () => {
    const result = compileModule(`
      import { forwardRef } from "react";
      export const Odd = forwardRef((props, ref = props.fallbackRef) => <b ref={ref}>x</b>);
    `);
    const island = result.diagnostics.find((d) => d.code === "forwardref-island");
    // React always passes null; unwrapping would make the default observable.
    expect(island?.message).toContain("default is not `null` or `undefined`");
  });
});

describe("useImperativeHandle deps", () => {
  it("reports a written array that omits a factory read, and tracks it", () => {
    const result = compileModule(`
      import { useImperativeHandle, useState } from "react";
      export function Field({ handle }) {
        const [v] = useState("a");
        const [w] = useState("b");
        useImperativeHandle(handle, () => ({ read: () => v + w }), [v]);
        return <p>{v}</p>;
      }
    `);
    const note = result.diagnostics.find((d) => d.code === "deps-inferred");
    expect(note?.message).toContain("omits w");
    expect(result.report[0].mode).toBe("native");
  });

  it("reports an omitted prop against a different direct prop dependency", () => {
    const result = compileModule(`
      import { useImperativeHandle } from "react";
      export function Field(props) {
        useImperativeHandle(props.handle, () => ({ value: props.value }), [props.id]);
        return <p>{props.value}</p>;
      }
    `);
    const note = result.diagnostics.find((d) => d.code === "deps-inferred");
    expect(note?.message).toContain("omits props.value");
    expect(result.report[0].mode).toBe("native");
  });

  it("refuses a dependency argument that is not an array literal", () => {
    const result = compileModule(`
      import { useImperativeHandle } from "react";
      export function Field({ handle, deps }) {
        useImperativeHandle(handle, () => ({}), deps);
        return <p>x</p>;
      }
    `);
    expect(codes(result)).toContain("deps-shape");
    expect(result.report[0].mode).toBe("bailout");
  });

  it("refuses a call missing its factory, by name", () => {
    const result = compileModule(`
      import { useImperativeHandle } from "react";
      export function Field({ handle }) {
        useImperativeHandle(handle);
        return <p>x</p>;
      }
    `);
    expect(codes(result)).toContain("imperative-handle");
  });
});

describe("attach/detach ordering", () => {
  it("calls a function ref with the handle, detaches before reattaching on a dep change, and nulls on dispose", () => {
    const trace: string[] = [];
    const attach = (handle: { value(): string } | null) => {
      trace.push(handle ? `attach:${handle.value()}` : "detach");
    };
    const { exports, report } = build(`
      function Field({ handle }) {
        const [v, setV] = useState("a");
        useImperativeHandle(handle, () => ({ value: () => v }), [v]);
        return <button onClick={() => setV(v + "b")}>go</button>;
      }
    `);
    expect(report[0].mode).toBe("native");
    const view = mount(exports.Field, { handle: () => attach });
    expect(trace).toEqual(["attach:a"]);

    view.click("button");
    // React's ordering: the old handle detaches before the new one attaches.
    expect(trace).toEqual(["attach:a", "detach", "attach:ab"]);

    view.dispose();
    expect(trace).toEqual(["attach:a", "detach", "attach:ab", "detach"]);
  });

  it("assigns a box ref through the same detach-then-attach sequence", () => {
    const writes: Array<string | null> = [];
    let current: { tag: string } | null = null;
    const box = {};
    Object.defineProperty(box, "current", {
      get: () => current,
      set: (value: { tag: string } | null) => {
        current = value;
        writes.push(value ? value.tag : null);
      },
    });
    const { exports } = build(`
      function Field({ handle }) {
        const [v, setV] = useState(1);
        useImperativeHandle(handle, () => ({ tag: "h" + v }), [v]);
        return <button onClick={() => setV(v + 1)}>go</button>;
      }
    `);
    const view = mount(exports.Field, { handle: () => box });
    expect(writes).toEqual(["h1"]);

    view.click("button");
    expect(writes).toEqual(["h1", null, "h2"]);

    view.dispose();
    expect(writes).toEqual(["h1", null, "h2", null]);
  });

  it("honors a function ref's returned cleanup instead of calling it with null", () => {
    const trace: string[] = [];
    const attach = () => {
      trace.push("attach");
      return () => trace.push("cleanup");
    };
    const { exports } = build(`
      function Field({ handle }) {
        const [v, setV] = useState(0);
        useImperativeHandle(handle, () => ({ v }), [v]);
        return <button onClick={() => setV(v + 1)}>go</button>;
      }
    `);
    const view = mount(exports.Field, { handle: () => attach });
    view.click("button");
    view.dispose();
    expect(trace).toEqual(["attach", "cleanup", "attach", "cleanup"]);
  });

  it("re-creates the handle from inferred deps when no array is written", () => {
    const trace: string[] = [];
    const attach = (handle: { value(): string } | null) => {
      trace.push(handle ? `attach:${handle.value()}` : "detach");
    };
    const { exports } = build(`
      function Field({ handle }) {
        const [v, setV] = useState("a");
        useImperativeHandle(handle, () => ({ value: () => v }));
        return <button onClick={() => setV("z")}>go</button>;
      }
    `);
    const view = mount(exports.Field, { handle: () => attach });
    view.click("button");
    expect(trace).toEqual(["attach:a", "detach", "attach:z"]);
    view.dispose();
  });
});

describe("the handle through a defaulted forwardRef", () => {
  it("compiles native end to end and no-ops without a ref", () => {
    const { exports, report } = build(`
      const Field = forwardRef(({ label }, ref = null) => {
        const [v, setV] = useState(0);
        useImperativeHandle(ref, () => ({ bump: () => setV(v + 1), read: () => v }));
        return <output id="out">{label}:{v}</output>;
      });
      function App({ api }) {
        return <div><Field label="n" ref={api} /></div>;
      }
      function Bare() {
        return <div><Field label="solo" /></div>;
      }
    `);
    expect(report.every((unit) => unit.mode === "native")).toBe(true);

    const box: { current: any } = { current: null };
    const view = mount(exports.App, { api: () => box });
    expect(box.current.read()).toBe(0);
    box.current.bump();
    expect(view.find("#out").textContent).toBe("n:1");
    view.dispose();
    expect(box.current).toBeNull();

    // The default makes an absent ref null; the handle helper no-ops on it.
    const bare = mount(exports.Bare);
    expect(bare.find("#out").textContent).toBe("solo:0");
    bare.dispose();
  });
});

describe("the handle across the bridge", () => {
  it("delivers the compiled child's handle to a React parent's ref and nulls it on unmount", async () => {
    const { exports } = build(`
      const Field = forwardRef((props, ref = null) => {
        const [v, setV] = useState(0);
        useImperativeHandle(ref, () => ({ bump: () => setV(v + 1), read: () => v }));
        return <output id="out">{v}</output>;
      });
      export { Field };
    `);
    const { createRoot } = await import("react-dom/client");
    const React = await import("react");
    const Bridged = bridge(exports.Field);
    const box = React.createRef<{ bump(): void; read(): number }>();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    // React 19: ref is an ordinary prop on a function component, so the
    // existing prop path carries it across the seam — no bridge change.
    // Strict Mode replays the mount; the handle must survive the replay.
    root.render(React.createElement(React.StrictMode, null, React.createElement(Bridged, { ref: box } as any)));
    await tick();

    expect(box.current!.read()).toBe(0);
    box.current!.bump();
    await tick();
    expect((container.querySelector("#out") as HTMLElement).textContent).toBe("1");

    root.unmount();
    await tick();
    expect(box.current).toBeNull();
    container.remove();
  });
});
