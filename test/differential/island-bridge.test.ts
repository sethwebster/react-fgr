import * as React from "react";
import { hydrateRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compiler/index.js";
import * as runtime from "../../src/runtime/index.js";
import * as reactCompat from "../../src/runtime/react.js";
import { renderToString } from "../../src/runtime/server.js";
import "../../src/runtime/hydrate.js";
import "../../src/runtime/react-server.js";
import { tick } from "../harness.js";

/**
 * A React island inside a *bridged* compiled component, across server render
 * and hydration — the fifth real-app crash. Inside a bridge the island mounts
 * through the React host as a portal, and that path built a fresh
 * `<fgr-island>` placeholder instead of claiming the server's, leaving the
 * server node unconsumed; the next native element's claim then failed with
 * "expected <div>, found <fgr-island>".
 *
 * The server HTML here is assembled the way Next produces it — the compiled
 * subtree rendered by our server renderer, wrapped in the bridge's
 * `<fgr-children>` host — because nesting react-dom/server's legacy
 * renderToString inside itself corrupts its module state the moment the inner
 * render holds a component (a separate, pre-existing limitation; under Next
 * the outer renderer is Fizz, a different module, so it does not arise).
 */

const injected = { ...runtime, ...reactCompat, React };

// `Legacy` bails out (the `if` whose branch does more than return; spreads
// compile since #41), so it runs as a React island between two native
// elements — the island must claim its server host so the sentinel after it
// still claims a <div>.
const SOURCE = `
  function Legacy({ items }) {
    if (items) { void 0; }
    return <em id="legacy">{items.join(",")}</em>;
  }
  function Sentinel() {
    return <div id="sentinel">after</div>;
  }
  function App({ items }) {
    return (
      <section id="root">
        <Legacy items={items} />
        <Sentinel />
        <div id="status">status</div>
      </section>
    );
  }
`;

describe("an island inside a bridged subtree, server-rendered then hydrated", () => {
  it("claims the island's server host; the native sibling adopts by identity", async () => {
    const result = compile(SOURCE, { inject: true, hydratable: true });
    const exports = new Function("__rt", `${result.code}\nreturn { App };`)(injected) as Record<string, any>;
    expect(result.report.find((unit) => unit.name === "Legacy")?.mode).toBe("bailout");
    const Bridged = reactCompat.bridge(exports.App);

    const inner = renderToString(() => exports.App({ items: ["a", "b"] }));
    expect(inner).toContain("a,b");
    expect(inner).toContain('id="sentinel"');

    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = `<fgr-children style="display:contents">${inner}</fgr-children>`;
    const servedSentinel = container.querySelector("#sentinel");

    // A failed claim throws from the deferred bridge mount, outside React —
    // catch it at the window, where the real app's dev overlay caught it.
    const failures: unknown[] = [];
    const onError = (event: ErrorEvent) => {
      failures.push(event.error?.message ?? event.message);
      event.preventDefault();
    };
    window.addEventListener("error", onError);
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const root = await React.act(async () =>
      hydrateRoot(container, React.createElement(Bridged, { items: ["a", "b"] })),
    );
    await React.act(async () => {
      await tick();
    });
    window.removeEventListener("error", onError);

    expect(failures).toEqual([]);
    // The native sibling was adopted, not rebuilt — the claim walk stayed
    // aligned across the island.
    expect(container.querySelectorAll("#sentinel")).toHaveLength(1);
    expect(container.querySelector("#sentinel")).toBe(servedSentinel);
    // One island copy: the portal's children replaced the server's in the
    // same commit.
    expect(container.querySelectorAll("#legacy")).toHaveLength(1);
    expect(container.querySelector("#legacy")!.textContent).toBe("a,b");
    expect(container.querySelectorAll("fgr-island")).toHaveLength(1);

    await React.act(async () => root.unmount());
    container.remove();
  });
});
