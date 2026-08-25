import * as React from "react";
import { describe, expect, it } from "vitest";
import { compile } from "../src/compiler/index.js";
import * as runtime from "../src/runtime/index.js";
import * as reactCompat from "../src/runtime/react.js";
import { renderToString } from "../src/runtime/server.js";
import { serverDocument } from "../src/runtime/server-dom.js";
import { hydrate } from "../src/runtime/hydrate.js";
import { build, compileModule, flushEventCheckpoint, mount } from "./harness.js";

/**
 * `createPortal(children, container)` — React-DOM's call form of the runtime's
 * Portal (#47). The JSX `<Portal>` path already lowered; these tests pin the
 * call form: the rewrite to the runtime portal, the react-dom import leaving
 * the bundle, react-side units keeping the real implementation, the
 * `portal-events` compat warning that replaces silent absorption of the
 * event-bubbling difference, and live behavior — fine-grained updates in the
 * target, presence toggles, reactive containers, hydration.
 */

const codes = (result: { diagnostics: Array<{ code: string }> }) => result.diagnostics.map((d) => d.code);

describe("createPortal lowers to the runtime portal", () => {
  it("rewrites the call, prunes the react-dom import, and stops the react-import-unknown warning", () => {
    const result = compileModule(`
      import { createPortal } from "react-dom";
      export function Overlay({ open }) {
        return <div>{open && createPortal(<b>hi</b>, document.body)}</div>;
      }
    `);
    expect(result.code).not.toContain("react-dom");
    expect(result.code).not.toContain("createPortal");
    expect(codes(result)).not.toContain("react-import-unknown");
    expect(codes(result)).toContain("portal-events");
    expect(result.report).toEqual([{ name: "Overlay", kind: "component", mode: "compat" }]);
  });

  it("resolves the aliased and namespace forms through the react scope", () => {
    const aliased = compileModule(`
      import { createPortal as teleport } from "react-dom";
      export function A() { return <div>{teleport(<b>a</b>, document.body)}</div>; }
    `);
    expect(aliased.code).not.toContain("react-dom");
    expect(aliased.report[0].mode).toBe("compat");

    const namespaced = compileModule(`
      import ReactDOM from "react-dom";
      export function A() { return <div>{ReactDOM.createPortal(<b>a</b>, document.body)}</div>; }
    `);
    expect(namespaced.code).not.toContain("react-dom");
    expect(namespaced.report[0].mode).toBe("compat");
  });

  it("keeps a genuinely unlowered react-dom export reported while createPortal is silent", () => {
    const result = compileModule(`
      import { createPortal, preload } from "react-dom";
      export function A() {
        preload("/a.png", { as: "image" });
        return <div>{createPortal(<b>a</b>, document.body)}</div>;
      }
    `);
    const unknown = result.diagnostics.filter((d) => d.code === "react-import-unknown");
    expect(unknown).toHaveLength(1);
    expect(unknown[0].message).toContain("preload");
  });

  it("leaves a react-side unit's call on React's real createPortal", () => {
    const result = compileModule(`
      import { createPortal } from "react-dom";
      export function Stuck({ open }) {
        while (open) {}
        return <div>{open && createPortal(<b>hi</b>, document.body)}</div>;
      }
    `);
    // The loop bails the unit (spread/rest compile since #41, so the old
    // trigger stopped bailing); its call must reach react-dom's own export,
    // not be namespaced onto React (react has no createPortal).
    expect(result.report).toEqual([{ name: "Stuck", kind: "component", mode: "bailout" }]);
    expect(result.code).toContain('import { createPortal } from "react-dom"');
    expect(result.code).toContain("createPortal(");
    expect(result.code).not.toContain("React.createPortal");
  });

  it("refuses a call whose result is used as a value, by name", () => {
    const result = compileModule(`
      import { createPortal } from "react-dom";
      export function A({ wrap }) {
        return <div>{wrap(createPortal(<b>a</b>, document.body))}</div>;
      }
    `);
    expect(codes(result)).toContain("portal-position");
    expect(result.report[0].mode).toBe("bailout");
  });

  it("refuses a call missing its container, by name", () => {
    const result = compileModule(`
      import { createPortal } from "react-dom";
      export function A() {
        return <div>{createPortal(<b>a</b>)}</div>;
      }
    `);
    expect(codes(result)).toContain("portal-shape");
    expect(result.report[0].mode).toBe("bailout");
  });
});

describe("createPortal behavior", () => {
  it("renders into the target, updates fine-grained, and cleans up on dispose", () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    (globalThis as any).callPortalTarget = target;
    const { exports } = build(`
      import { createPortal } from "react-dom";
      function App() {
        const [n, setN] = useState(0);
        return (
          <div>
            <button onClick={() => setN(n + 1)}>+</button>
            {createPortal(<b id="out">{n}</b>, callPortalTarget)}
          </div>
        );
      }
    `);
    const view = mount(exports.App);
    expect(view.container.querySelector("#out")).toBeNull();
    expect(target.querySelector("#out")!.textContent).toBe("0");

    view.click("button");
    expect(target.querySelector("#out")!.textContent).toBe("1");

    view.dispose();
    expect(target.querySelector("#out")).toBeNull();
    target.remove();
  });

  it("mounts and unmounts cleanly under a presence toggle", () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    (globalThis as any).callPortalToggleTarget = target;
    const { exports } = build(`
      import { createPortal } from "react-dom";
      function App() {
        const [open, setOpen] = useState(false);
        return (
          <div>
            <button onClick={() => setOpen(!open)}>t</button>
            {open && createPortal(<b id="out">shown</b>, callPortalToggleTarget)}
          </div>
        );
      }
    `);
    const view = mount(exports.App);
    expect(target.querySelector("#out")).toBeNull();
    view.click("button");
    expect(target.querySelector("#out")!.textContent).toBe("shown");
    view.click("button");
    expect(target.querySelector("#out")).toBeNull();
    view.dispose();
    target.remove();
  });

  it("moves the content when a reactive container changes", () => {
    const first = document.createElement("div");
    const second = document.createElement("div");
    document.body.append(first, second);
    (globalThis as any).portalHomes = { first, second };
    const { exports } = build(`
      import { createPortal } from "react-dom";
      function App() {
        const [flipped, setFlipped] = useState(false);
        return (
          <div>
            <button onClick={() => setFlipped(true)}>go</button>
            {createPortal(<b id="mover">x</b>, flipped ? portalHomes.second : portalHomes.first)}
          </div>
        );
      }
    `);
    const view = mount(exports.App);
    expect(first.querySelector("#mover")).not.toBeNull();
    expect(second.querySelector("#mover")).toBeNull();

    view.click("button");
    expect(first.querySelector("#mover")).toBeNull();
    expect(second.querySelector("#mover")).not.toBeNull();

    view.dispose();
    expect(second.querySelector("#mover")).toBeNull();
    first.remove();
    second.remove();
  });
});

describe("createPortal hydration", () => {
  const injected = { ...runtime, ...reactCompat, React };

  function buildHydratable(source: string) {
    const result = compile(source, { inject: true, hydratable: true });
    const names = [...result.ir.components.map((c) => c.name), ...result.ir.hooks.map((h) => h.name)];
    return new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`)(injected) as Record<string, any>;
  }

  it("adopts the host markup and builds the portal content fresh", () => {
    // The portal target is realm-specific: a server element during the server
    // pass, a live element during hydration. The server writes the portal's
    // content into its own target — never into the root markup — so the client
    // must build it fresh instead of claiming host nodes for it.
    const exports = buildHydratable(`
      import { createPortal } from "react-dom";
      function App() {
        const [n, setN] = useState(0);
        return (
          <div>
            <button onClick={() => setN(n + 1)}>+</button>
            <p id="host">{n}</p>
            {createPortal(<b id="out">{n}</b>, hydrationPortalTarget())}
          </div>
        );
      }
    `);

    (globalThis as any).hydrationPortalTarget = () => serverDocument.createElement("div");
    const html = renderToString(() => exports.App({}));
    expect(html).toContain('id="host"');
    expect(html).not.toContain('id="out"');

    const target = document.createElement("div");
    document.body.appendChild(target);
    (globalThis as any).hydrationPortalTarget = () => target;
    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = html;
    const host = container.querySelector("#host");

    const dispose = hydrate(() => exports.App({}), container);
    // The host markup was adopted, not rebuilt, and the portal content exists
    // only in the live target.
    expect(container.querySelector("#host")).toBe(host);
    expect(container.querySelector("#out")).toBeNull();
    expect(target.querySelector("#out")!.textContent).toBe("0");

    // Updates after adoption stay fine-grained on both sides of the portal.
    container.querySelector("button")!.dispatchEvent(new Event("click", { bubbles: true }));
    flushEventCheckpoint();
    expect(container.querySelector("#host")!.textContent).toBe("1");
    expect(target.querySelector("#out")!.textContent).toBe("1");

    dispose();
    expect(target.querySelector("#out")).toBeNull();
    target.remove();
    container.remove();
  });
});
