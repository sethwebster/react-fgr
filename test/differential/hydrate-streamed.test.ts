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
 * The one shape a compiled `Suspense` still cannot hydrate: when its markup was
 * delivered by React's *streaming swap*, and the boundary is the root of the
 * bridged component.
 *
 * Skipped rather than `it.fails`: the failure arrives as an unhandled rejection
 * from the runtime's async retry, which fails the run whichever way the
 * assertion is written. Remove the `.skip` to see it.
 *
 * What is known, from instrumenting this exact fixture:
 *
 * - The swap is not the cause. `applyReactSwap` below reproduces what React's
 *   `$RC`/`$RV` do, and the same fixture *passes* when the compiled component
 *   wraps its boundary in an element (`<div><Suspense/></div>`).
 * - The bridge does adopt: at mount its container holds the server's nodes and
 *   `hydrating` is true for the slots underneath.
 * - The content slot's stash comes back **empty**. `marker()` should have
 *   lifted the server's `<p>` under the boundary's end anchor and did not, so
 *   there is nothing to defer and nothing for the retry to claim.
 *
 * That points at how a boundary's three comments claim when the boundary is a
 * host slot with no element around it, not at the deferral machinery.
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
  it.skip("adopts the server's nodes when its content can render", async () => {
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
