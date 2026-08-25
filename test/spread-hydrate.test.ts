import * as React from "react";
import { describe, expect, it } from "vitest";
import { compile } from "../src/compiler/index.js";
import * as runtime from "../src/runtime/index.js";
import * as reactCompat from "../src/runtime/react.js";
import { renderToString } from "../src/runtime/server.js";
import { hydrate } from "../src/runtime/hydrate.js";
import { flushEventCheckpoint } from "./harness.js";

/**
 * Spread-carrying elements hydrate by adoption (#41): the template keeps the
 * bare tag, the server emits the merged attributes, and the client's first
 * merged application compares before setting so adopted markup is not
 * rewritten. Claim order must survive spreads sitting before and after lazy
 * conditional slots (the discipline pinned by hydrate-claim-order). A value a
 * rest read produced (#55) is the same attribute to the server and the client,
 * so it must adopt without a rewrite too.
 */

const injected = { ...runtime, ...reactCompat, React };

function build(source: string) {
  const result = compile(source, { inject: true, hydratable: true });
  const names = [...result.ir.components.map((c) => c.name), ...result.ir.hooks.map((h) => h.name)];
  return new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`)(injected) as Record<string, any>;
}

function roundTrip(source: string) {
  const exports = build(source);
  const html = renderToString(() => exports.App({}));
  const container = document.createElement("div");
  document.body.appendChild(container);
  container.innerHTML = html;
  const dispose = hydrate(() => exports.App({}), container);
  return { html, container, dispose };
}

describe("spread elements hydrate by adoption", () => {
  const SOURCE = `
    function Field({ label, ...rest }) {
      return <label><b>{label}</b><input {...rest} /></label>;
    }
    function App() {
      const [open, setOpen] = useState(false);
      const [ph, setPh] = useState("start");
      return (
        <div>
          <input id="before" {...{ "data-slot": "before" }} className="edge" />
          {open && <p id="lazy">open</p>}
          <Field label="L" placeholder={ph} maxLength={4} />
          <button id="toggle" onClick={() => setOpen(!open)}>t</button>
          <button id="drive" onClick={() => setPh("end")}>d</button>
        </div>
      );
    }
  `;

  it("server markup carries the merged attributes", () => {
    const exports = build(SOURCE);
    const html = renderToString(() => exports.App({}));
    expect(html).toContain('data-slot="before"');
    expect(html).toContain('class="edge"');
    expect(html).toContain('placeholder="start"');
    expect(html).toContain('maxlength="4"');
  });

  it("adopts the server's nodes around a lazy slot and stays interactive", () => {
    const exports = build(SOURCE);
    const html = renderToString(() => exports.App({}));
    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = html;

    const serverBefore = container.querySelector("#before");
    const serverField = container.querySelector("label input");
    const dispose = hydrate(() => exports.App({}), container);

    // The very same nodes, adopted — not rebuilt copies.
    expect(container.querySelector("#before")).toBe(serverBefore);
    expect(container.querySelector("label input")).toBe(serverField);
    expect(serverField?.getAttribute("placeholder")).toBe("start");

    // The lazy slot still materializes in order after adoption.
    container.querySelector<HTMLElement>("#toggle")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    flushEventCheckpoint();
    expect(container.querySelector("#lazy")?.textContent).toBe("open");

    // And a forwarded prop keeps updating the adopted element fine-grained.
    container.querySelector<HTMLElement>("#drive")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    flushEventCheckpoint();
    expect(container.querySelector("label input")).toBe(serverField);
    expect(serverField?.getAttribute("placeholder")).toBe("end");

    dispose();
  });

  it("does not rewrite adopted attributes whose values are equal", () => {
    const exports = build(SOURCE);
    const html = renderToString(() => exports.App({}));
    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = html;

    const observer = new MutationObserver(() => {});
    observer.observe(container, { attributes: true, subtree: true, attributeOldValue: true });
    const dispose = hydrate(() => exports.App({}), container);
    const rewrites = observer
      .takeRecords()
      .map((record) => `${(record.target as Element).tagName}:${record.attributeName}`);
    expect(rewrites).toEqual([]);
    // Control: the observer does see a genuine write, so the empty record
    // list above is evidence rather than a silent observer.
    container.querySelector("#before")!.setAttribute("data-probe", "1");
    expect(observer.takeRecords().length).toBe(1);
    observer.disconnect();
    dispose();
  });

  it("adopts an attribute whose value came from a rest read, without rewriting it", () => {
    const source = `
      function Field({ name, ...rest }) {
        return <input {...rest} id={rest.id ?? name} name={name} />;
      }
      function App() {
        const [n, setN] = useState(0);
        return (
          <div>
            <button id="drive" onClick={() => setN(n + 1)}>d</button>
            <Field name="body" placeholder={"p" + n} aria-label="notes" />
          </div>
        );
      }
    `;
    const exports = build(source);
    const html = renderToString(() => exports.App({}));
    expect(html).toContain('id="body"');
    expect(html).toContain('aria-label="notes"');

    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = html;
    const serverField = container.querySelector("input");
    const observer = new MutationObserver(() => {});
    observer.observe(container, { attributes: true, subtree: true, attributeOldValue: true });
    const dispose = hydrate(() => exports.App({}), container);
    expect(observer.takeRecords()).toEqual([]);
    observer.disconnect();

    expect(container.querySelector("input")).toBe(serverField);
    expect(serverField?.getAttribute("id")).toBe("body");
    container.querySelector<HTMLElement>("#drive")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    flushEventCheckpoint();
    expect(container.querySelector("input")).toBe(serverField);
    expect(serverField?.getAttribute("placeholder")).toBe("p1");
    expect(serverField?.getAttribute("id")).toBe("body");
    dispose();
  });

  it("hydrates a controlled input whose value and handler arrive through the spread", () => {
    const { container, dispose } = roundTrip(`
      function Field(props) {
        return <input id="f" {...props} />;
      }
      function App() {
        const [text, setText] = useState("seed");
        return <div><Field value={text} onChange={(e) => setText(e.target.value)} /><p id="echo">{text}</p></div>;
      }
    `);
    const input = container.querySelector("#f") as HTMLInputElement;
    expect(input.value).toBe("seed");
    const proto = Object.getPrototypeOf(input);
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, "typed");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushEventCheckpoint();
    expect(container.querySelector("#echo")?.textContent).toBe("typed");
    dispose();
  });

  it("server-renders and adopts children carried only by a whole-props spread", () => {
    const { container, dispose, html } = roundTrip(`
      function Pass(props) {
        return <div id="spread-parent" {...props} />;
      }
      function App() {
        const [count, setCount] = useState(0);
        return <Pass><button id="spread-child" onClick={() => setCount(count + 1)}>{count}</button></Pass>;
      }
    `);
    expect(html).toContain('<button id="spread-child">0</button>');
    const child = container.querySelector("#spread-child");
    expect(child?.textContent).toBe("0");
    child?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    flushEventCheckpoint();
    expect(container.querySelector("#spread-child")).toBe(child);
    expect(child?.textContent).toBe("1");
    dispose();
  });

  it("rejects spread children on a void host before server serialization", () => {
    const exports = build(`
      function Host(props) {
        return <input {...props} />;
      }
      function App() {
        return <Host>child</Host>;
      }
    `);
    expect(() => renderToString(() => exports.App({}))).toThrow(
      /input is a void element tag and must neither have `children`/,
    );
  });
});
