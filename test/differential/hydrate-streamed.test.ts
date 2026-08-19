import { describe, expect, it } from "vitest";
import { renderToReadableStream } from "react-dom/server.edge";
import { hydrateRoot } from "react-dom/client";
import * as React from "react";
import { compile } from "../../src/compiler/index.js";
import * as runtime from "../../src/runtime/index.js";
import * as reactCompat from "../../src/runtime/react.js";
import "../../src/runtime/hydrate.js";
import { declareServerEnvironment } from "../../src/runtime/server.js";
import { tick } from "../harness.js";

/**
 * A compiled `Suspense` hydrating markup that React's *streaming swap* delivered,
 * with the boundary as the root of the bridged component — no element between
 * it and the bridge.
 *
 * It is the shape `examples/rsc` uses: a promise handed across the `"use client"`
 * seam, with the compiled boundary as the root of the bridged component.
 *
 * The fault was an ordering one. `insert` recognizes a host slot and mounts it
 * directly; `materialize` did not, so a boundary reaching a slot as a *value* —
 * which is what a root-level one does — was given an anchor claimed before the
 * host mounted, while the server writes that anchor last. Everything after it
 * bound one comment early, and the content slot's stash came back empty.
 */

const injected = { ...runtime, ...reactCompat, React };

function build(source: string) {
  const result = compile(source, { inject: true, hydratable: true });
  const names = result.ir.components.map((component) => component.name);
  return new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`)(injected) as Record<string, any>;
}

/** The boundary is the component's root: no element between it and the bridge. */
const SOURCE = `
  function Slow() {
    const value = use(pending);
    const [bumped, setBumped] = useState(0);
    return <p id="slow" onClick={() => setBumped(bumped + 1)}>{value}:{bumped}</p>;
  }
  function App() {
    return <Suspense fallback={<span id="fallback">loading</span>}><Slow /></Suspense>;
  }
`;

/** What React's `$RC`/`$RV` do to the DOM once a streamed boundary completes. */
function applyReactSwap(root: Element): void {
  const comments: Comment[] = [];
  const visit = (node: Node) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 8) comments.push(child as Comment);
      visit(child);
    }
  };
  visit(root);

  for (const open of comments) {
    if (open.data !== "$?") continue;
    const hidden = root.querySelector("div[hidden][id^='S:']");
    if (!hidden) continue;
    const parent = open.parentNode!;
    let depth = 0;
    let node: Node | null = open.nextSibling;
    while (node) {
      if (node.nodeType === 8) {
        const data = (node as Comment).data;
        if (data === "/$") {
          if (depth === 0) break;
          depth--;
        } else if (data === "$" || data === "$?") depth++;
      }
      const next: Node | null = node.nextSibling;
      parent.removeChild(node);
      node = next;
    }
    while (hidden.firstChild) parent.insertBefore(hidden.firstChild, node);
    open.data = "$";
    hidden.remove();
  }
  for (const script of [...root.querySelectorAll("script")]) script.remove();
}

describe("a compiled Suspense whose markup arrived by React's streaming swap", () => {
  it("adopts the server's nodes when its content can render", async () => {
    let settleServer: (value: string) => void = () => {};
    (globalThis as any).pending = new Promise<string>((resolve) => {
      settleServer = resolve;
    });
    declareServerEnvironment();

    const Bridged = reactCompat.bridge(build(SOURCE).App);
    const tree = (Component: React.ComponentType) =>
      React.createElement(
        "main",
        null,
        React.createElement(
          React.Suspense,
          { fallback: React.createElement("span", { id: "outer" }, "outer") },
          React.createElement(Component),
        ),
      );

    setTimeout(() => settleServer("ready"), 10);
    const stream = await renderToReadableStream(tree(Bridged));
    const decoder = new TextDecoder();
    let html = "";
    for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
      html += decoder.decode(chunk, { stream: true });
    }

    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = html;
    applyReactSwap(container);
    const served = container.querySelector("#slow") as HTMLElement;
    expect(served).toBeTruthy();

    // The client boots with the data in flight again.
    let settleClient: (value: string) => void = () => {};
    (globalThis as any).pending = new Promise<string>((resolve) => {
      settleClient = resolve;
    });

    const ClientBridged = reactCompat.bridge(build(SOURCE).App);
    await React.act(async () => {
      hydrateRoot(container, tree(ClientBridged));
    });
    await React.act(async () => {
      await tick();
    });
    await React.act(async () => {
      settleClient("ready");
      await tick();
    });

    expect(container.querySelectorAll("#slow")).toHaveLength(1);
    expect(container.querySelector("#slow")).toBe(served);

    await React.act(async () => {
      served.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await tick();
    });
    expect(served.textContent).toBe("ready:1");
    container.remove();
  }, 15_000);
});
