import { describe, expect, it } from "vitest";
import * as React from "react";
import { renderToString as reactServer } from "react-dom/server";
import { compile } from "../../src/compiler/index.js";
import * as runtime from "../../src/runtime/index.js";
import * as reactCompat from "../../src/runtime/react.js";
import { render } from "../../src/runtime/index.js";
import { renderToString } from "../../src/runtime/server.js";
import { hydrate } from "../../src/runtime/hydrate.js";

/**
 * `useId` is a position in the owner tree, and nothing sits above a root to
 * tell two of them apart — so two roots rendering the same component at the
 * same position produced the same id, and a `<label htmlFor>` activated the
 * wrong root's input. Measured before this change: `:fgr0-0:` for both.
 *
 * It cannot be inferred. A counter per `render()` fixes the client and breaks
 * hydration: the server and the client must agree on an id, and nothing makes
 * them mount their roots in the same order. React takes an explicit
 * `identifierPrefix` for the same reason, and this is that.
 */

function build(source: string) {
  const result = compile(source, { inject: true, hydratable: true });
  const names = result.ir.components.map((c) => c.name);
  const factory = new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`);
  return factory({ ...runtime, ...reactCompat, React }) as Record<string, any>;
}

const SOURCE = `
  export function Field() {
    const id = useId();
    return <p><label htmlFor={id}>name</label><input id={id} /></p>;
  }
`;

const idIn = (host: Element) => (host.querySelector("input") as HTMLInputElement).id;
const labelFor = (host: Element) => (host.querySelector("label") as HTMLLabelElement).htmlFor;

describe("identifierPrefix", () => {
  it("defaults to nothing, so today's ids do not move", () => {
    const exports = build(SOURCE);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const dispose = render(() => exports.Field({}), host);
    expect(idIn(host)).toBe(":fgr0-0:");
    dispose();
    host.remove();
  });

  it("tells two roots apart, where without it they collide", () => {
    const exports = build(SOURCE);
    const hosts = [document.createElement("div"), document.createElement("div")];
    for (const h of hosts) document.body.appendChild(h);
    const bare = hosts.map((h) => render(() => exports.Field({}), h));
    expect(idIn(hosts[0])).toBe(idIn(hosts[1]));
    bare.forEach((d) => d());

    const prefixed = hosts.map((h, i) => render(() => exports.Field({}), h, { identifierPrefix: `r${i}` }));
    expect(idIn(hosts[0])).not.toBe(idIn(hosts[1]));
    // Each root's own label still points at its own input, which is the thing
    // the collision broke.
    for (const h of hosts) expect(labelFor(h)).toBe(idIn(h));
    prefixed.forEach((d) => d());
    for (const h of hosts) h.remove();
  });

  it("keeps the prefix out of the path, so no prefix can imitate a deeper root", () => {
    const exports = build(SOURCE);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const dispose = render(() => exports.Field({}), host, { identifierPrefix: "1" });
    // `:1fgr0-0:`, not `:fgr1-0-0:` — the marker separates them.
    expect(idIn(host)).toBe(":1fgr0-0:");
    dispose();
    host.remove();
  });

  it("agrees across the server/client seam when both sides are given it", () => {
    const exports = build(SOURCE);
    const host = document.createElement("div");
    document.body.appendChild(host);
    host.innerHTML = renderToString(() => exports.Field({}), { identifierPrefix: "cart" });
    const fromServer = idIn(host);
    expect(fromServer).toContain("cart");
    // Hydration refuses a mismatch, so this passing *is* the assertion that the
    // two sides produced the same id.
    const dispose = hydrate(() => exports.Field({}), host, { identifierPrefix: "cart" });
    expect(idIn(host)).toBe(fromServer);
    expect(labelFor(host)).toBe(fromServer);
    dispose();
    host.remove();
  });

  it("self-corrects when the client is given a different prefix from the server", () => {
    const exports = build(SOURCE);
    const host = document.createElement("div");
    document.body.appendChild(host);
    host.innerHTML = renderToString(() => exports.Field({}), { identifierPrefix: "server" });
    const dispose = hydrate(() => exports.Field({}), host, { identifierPrefix: "client" });

    // Hydration does not refuse this, and does not need to. It compares tag
    // names and text, never attributes, so the mismatch is invisible to the
    // claim walker — and the client's own bindings then write both the `id` and
    // the `htmlFor`, so the pair stays consistent with each other. The cost of
    // disagreeing is that the ids are not the server's, which matters only to
    // something that captured them from the markup.
    expect(idIn(host)).toContain("client");
    expect(labelFor(host)).toBe(idIn(host));
    dispose();
    host.remove();
  });

  it("matches React's shape: distinct ids, every reference resolving", () => {
    const exports = build(SOURCE);
    const ReactField = () => {
      const id = React.useId();
      return React.createElement("p", null,
        React.createElement("label", { htmlFor: id }, "name"),
        React.createElement("input", { id }));
    };
    const theirs = document.createElement("div");
    theirs.innerHTML = reactServer(
      React.createElement("div", null, React.createElement(ReactField), React.createElement(ReactField)),
    );
    const ours = document.createElement("div");
    ours.innerHTML =
      renderToString(() => exports.Field({}), { identifierPrefix: "a" }) +
      renderToString(() => exports.Field({}), { identifierPrefix: "b" });

    const shape = (host: Element) => {
      const inputs = [...host.querySelectorAll("input")] as HTMLInputElement[];
      const labels = [...host.querySelectorAll("label")] as HTMLLabelElement[];
      return {
        count: inputs.length,
        distinct: new Set(inputs.map((i) => i.id)).size,
        paired: inputs.every((input, n) => labels[n].htmlFor === input.id && input.id.length > 0),
      };
    };
    // The strings differ by design — React's are `_r_0_`, ours are tree paths.
    expect(shape(ours)).toEqual(shape(theirs));
    expect(shape(theirs)).toEqual({ count: 2, distinct: 2, paired: true });
  });
});
