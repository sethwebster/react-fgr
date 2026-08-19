import { describe, expect, it } from "vitest";
import { compile } from "../../src/compiler/index.js";
import * as runtime from "../../src/runtime/index.js";
import { hydrate } from "../../src/runtime/hydrate.js";
import * as reactCompat from "../../src/runtime/react.js";
import { renderToString } from "../../src/runtime/server.js";
import * as React from "react";
import { tick } from "../harness.js";

/**
 * Hydrating a compiled `Suspense` whose content is not ready on the client.
 *
 * The server sent settled markup — under RSC that is the normal case, since a
 * bridge suspends outward and React streams the finished subtree in. The client
 * then boots with a promise that has not resolved yet, so the boundary would
 * render its fallback and try to claim it against the server's content.
 *
 * React's rule is that a boundary in this position does not hydrate yet: the
 * server's DOM stays exactly as it is until the content can render. The
 * compiled runtime does not follow that rule yet, and this file is the
 * reproduction — `it.fails`, so it is encoded rather than described, and the
 * suite goes red the day it starts passing.
 *
 * What it takes is more than a patch. Claim state is a synchronous stack of
 * frames consumed during one hydrating pass; deferring a subtree means that
 * state has to survive until an async retry and be re-entered for that slot
 * alone. An attempt that deferred the slot and put the server's nodes back got
 * as far as preserving them and then threw from the retry, because by then the
 * frames were gone — the content never rendered, and the assertions below only
 * looked satisfied because the server's own markup already read `done`.
 */

const injected = { ...runtime, ...reactCompat, React };

function build(source: string) {
  const result = compile(source, { inject: true, hydratable: true });
  const names = result.ir.components.map((component) => component.name);
  return new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`)(injected) as Record<string, any>;
}

const SOURCE = `
  function Slow() { const value = use(pending); return <p id="slow">{value}</p>; }
  function App() {
    return <div id="app"><Suspense fallback={<span id="fallback">loading</span>}><Slow /></Suspense></div>;
  }
`;

describe("a compiled Suspense hydrating against settled markup", () => {
  it.fails("keeps the server's nodes until the content can render", async () => {
    // The server had the value, so it emitted the content. `use` reads a
    // thenable synchronously only once it has tracked one settling, which is
    // what a server that awaited its data would have.
    const ready = Promise.resolve("done");
    try {
      (runtime as any).use(ready);
    } catch {
      // The first read attaches the tracker and suspends; the await settles it.
    }
    await tick();
    (globalThis as any).pending = ready;

    const html = renderToString(() => build(SOURCE).App({}));
    expect(html).toContain('<p id="slow">');

    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);
    const served = container.querySelector("#slow") as HTMLElement;
    expect(served).toBeTruthy();

    // The client boots with the same data still in flight.
    let settle: (value: string) => void = () => {};
    (globalThis as any).pending = new Promise<string>((resolve) => {
      settle = resolve;
    });

    const client = build(SOURCE);
    const dispose = hydrate(() => client.App({}), container);
    await tick();

    // Nothing has been claimed or replaced: the server's paragraph is still the
    // paragraph, and no fallback has been written over it.
    expect(container.querySelector("#slow")).toBe(served);
    expect(container.querySelector("#fallback")).toBeNull();

    settle("done");
    await tick();

    // Once the content can render it adopts those very nodes.
    expect(container.querySelector("#slow")).toBe(served);
    expect(container.querySelector("#slow")?.textContent).toBe("done");
    dispose();
    container.remove();
  });
});
