import * as React from "react";
import { renderToString as reactRenderToString } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compiler/index.js";
import * as runtime from "../../src/runtime/index.js";
import * as reactCompat from "../../src/runtime/react.js";
import { renderBridged } from "../../src/runtime/server.js";
import "../../src/runtime/hydrate.js";
// Bridged children server-render through the island renderer.
import "../../src/runtime/react-server.js";
import { tick } from "../harness.js";

/**
 * Stage 4 of reviews/plans/2026-08-16-rsc-ssr-followup.md: the bridge seam on
 * the server.
 *
 * The gap this closes: React's own server renderer never runs the layout effect
 * a bridge mounts in, so a compiled subtree inside a React tree emitted *no*
 * HTML — the page arrived with a hole where the compiled part should be, and
 * the client filled it in after boot. That is the shape RSC's SSR pass has, so
 * it is the thing standing between this runtime and the Next.js world.
 *
 * Both halves are asserted: the server's HTML must contain the compiled
 * subtree's markup, and hydrating it must adopt those nodes rather than replace
 * them — including across later React re-renders, which is where a host React
 * believes it owns would wipe the runtime's DOM.
 */

const injected = { ...runtime, ...reactCompat, React };

function build(source: string) {
  const result = compile(source, { inject: true, hydratable: true });
  const names = [...result.ir.components.map((c) => c.name), ...result.ir.hooks.map((h) => h.name)];
  return new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`)(injected) as Record<string, any>;
}

const COMPILED = `
  function Counter({ label }) {
    const [count, setCount] = useState(0);
    return (
      <p id="compiled">
        <button id="bump" onClick={() => setCount(count + 1)}>bump</button>
        <span id="label">{label}</span>
        <span id="count">{count}</span>
      </p>
    );
  }
`;

describe("a compiled subtree inside a React server render", () => {
  it("emits its markup instead of a hole, then is adopted on the client", async () => {
    const compiled = build(COMPILED);
    const Bridged = reactCompat.bridge(compiled.Counter);

    function App() {
      const [n, setN] = React.useState(0);
      return React.createElement(
        "main",
        { id: "app" },
        React.createElement("button", { id: "react-bump", onClick: () => setN(n + 1) }, `react=${n}`),
        React.createElement(Bridged, { label: "hello" }),
      );
    }

    // The server render must contain the compiled markup, not an empty host.
    const html = renderBridged(() => reactRenderToString(React.createElement(App)));
    expect(html).toContain('id="compiled"');
    expect(html).toContain("hello");
    expect(html).toMatch(/<span id="count"[^>]*>0<\/span>/);

    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = html;
    const served = container.querySelector("#compiled") as HTMLElement;
    const servedCount = container.querySelector("#count") as HTMLElement;

    const root = await React.act(async () => hydrateRoot(container, React.createElement(App)));
    await React.act(async () => {
      await tick();
    });

    // Adopted, not rebuilt — and not built a second time on top of it, which
    // is what "adopted" would otherwise be indistinguishable from.
    expect(container.querySelectorAll("#compiled")).toHaveLength(1);
    expect(container.querySelector("#compiled")).toBe(served);
    expect(container.querySelector("#count")).toBe(servedCount);

    // The compiled subtree is live, and updates its own node fine-grained.
    await React.act(async () => {
      (container.querySelector("#bump") as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await tick();
    });
    expect(container.querySelector("#count")!.textContent).toBe("1");
    expect(container.querySelector("#count")).toBe(servedCount);

    // A React re-render above the seam must not disturb the DOM below it —
    // this is where a host React thinks it owns would wipe the subtree.
    await React.act(async () => {
      (container.querySelector("#react-bump") as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await tick();
    });
    expect(container.querySelector("#react-bump")!.textContent).toBe("react=1");
    expect(container.querySelector("#compiled")).toBe(served);
    expect(container.querySelector("#count")!.textContent).toBe("1");

    await React.act(async () => root.unmount());
    container.remove();
  });

  it("keeps two bridges independent through server render and hydration", async () => {
    const compiled = build(COMPILED);
    const Bridged = reactCompat.bridge(compiled.Counter);
    const App = () =>
      React.createElement(
        "main",
        null,
        React.createElement("section", { id: "a" }, React.createElement(Bridged, { label: "first" })),
        React.createElement("section", { id: "b" }, React.createElement(Bridged, { label: "second" })),
      );

    const html = renderBridged(() => reactRenderToString(React.createElement(App)));
    expect(html).toContain("first");
    expect(html).toContain("second");

    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = html;
    const firstCount = container.querySelector("#a #count") as HTMLElement;
    const secondCount = container.querySelector("#b #count") as HTMLElement;

    const root = await React.act(async () => hydrateRoot(container, React.createElement(App)));
    await React.act(async () => {
      await tick();
    });
    expect(container.querySelector("#a #count")).toBe(firstCount);
    expect(container.querySelector("#b #count")).toBe(secondCount);

    // Bumping one leaves the other alone.
    await React.act(async () => {
      (container.querySelector("#a #bump") as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await tick();
    });
    expect(firstCount.textContent).toBe("1");
    expect(secondCount.textContent).toBe("0");

    await React.act(async () => root.unmount());
    container.remove();
  });

  it("passes React props through to the server-rendered subtree", () => {
    const compiled = build(COMPILED);
    const Bridged = reactCompat.bridge(compiled.Counter);
    const html = renderBridged(() =>
      reactRenderToString(React.createElement(Bridged, { label: "from-react" })),
    );
    expect(html).toContain("from-react");
  });

  it("leaves the bridge alone outside a server render", () => {
    const compiled = build(COMPILED);
    const Bridged = reactCompat.bridge(compiled.Counter);
    // No renderBridged window: the host is emitted empty, as before, because
    // there is no server to render for.
    const html = reactRenderToString(React.createElement(Bridged, { label: "x" }));
    expect(html).not.toContain('id="compiled"');
  });
});

describe("a bridge given React children, on the server", () => {
  const buildShell = () => {
    const result = compile(
      `function Shell({ title, children }) { return <section><h2>{title}</h2><div id="kids">{children}</div></section>; }`,
      { inject: true, hydratable: true },
    );
    const factory = new Function("__rt", `${result.code}\nreturn { Shell };`);
    return (factory(injected) as Record<string, any>).Shell;
  };

  it("renders the children into the slot, matching what mainline React would emit", () => {
    const Bridged = reactCompat.bridge(buildShell());
    // The shape that crashed the first real Next app, then hydration-mismatched
    // the second time around: a Server Component passing children into a
    // compiled client component. The contract now is full parity — the
    // children's markup is in the server HTML, inside the slot.
    const html = renderBridged(() =>
      reactRenderToString(
        React.createElement(Bridged, { title: "t" }, React.createElement("em", { id: "kid" }, "kid")),
      ),
    );
    expect(html).toContain("<h2>t</h2>");
    expect(html).toMatch(/<fgr-slot[^>]*><em id="kid">kid<\/em><\/fgr-slot>/);
  });

  it("hydrates without a mismatch, without duplicating the children, and keeps them live", async () => {
    const Bridged = reactCompat.bridge(buildShell());
    function App() {
      const [label, setLabel] = React.useState("kid");
      return React.createElement(
        Bridged,
        { title: "t" },
        React.createElement("em", { id: "kid", onClick: () => setLabel("grown") }, label),
      );
    }
    const html = renderBridged(() => reactRenderToString(React.createElement(App)));

    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = html;

    // React reports a hydration mismatch through console.error (dev) and
    // onRecoverableError; both must stay silent. The portal defers past the
    // hydration pass exactly to keep React's still-active hydration walker
    // away from the parent's DOM cursor.
    const complaints: string[] = [];
    const seen = console.error;
    console.error = (...args: unknown[]) => complaints.push(args.map(String).join(" "));
    const actEnvironment = (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    let root: ReturnType<typeof hydrateRoot>;
    try {
      root = await React.act(async () =>
        hydrateRoot(container, React.createElement(App), {
          onRecoverableError: (error) => complaints.push(String(error)),
        }),
      );
      await React.act(async () => {
        await tick();
      });
    } finally {
      console.error = seen;
      (globalThis as any).IS_REACT_ACT_ENVIRONMENT = actEnvironment;
    }
    expect(complaints).toEqual([]);

    // One copy: the portal's own children replaced the server-rendered ones
    // in the same commit.
    expect(container.querySelectorAll("#kid")).toHaveLength(1);
    expect(container.querySelector("#kids #kid")!.textContent).toBe("kid");

    // The children are React's, live in the React tree above the bridge.
    await React.act(async () => {
      (container.querySelector("#kid") as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await tick();
    });
    expect(container.querySelectorAll("#kid")).toHaveLength(1);
    expect(container.querySelector("#kid")!.textContent).toBe("grown");

    await React.act(async () => root.unmount());
    container.remove();
  });
});
