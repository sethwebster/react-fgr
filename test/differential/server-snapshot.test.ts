import { describe, expect, it } from "vitest";
import * as React from "react";
import { renderToString as reactServer } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import { compile } from "../../src/compiler/index.js";
import * as runtime from "../../src/runtime/index.js";
import * as reactCompat from "../../src/runtime/react.js";
import { renderToString } from "../../src/runtime/server.js";
import { hydrate } from "../../src/runtime/hydrate.js";

/**
 * `useSyncExternalStore`'s third reader.
 *
 * A store that reads `window` or `localStorage` has nothing to return on a
 * server, which is what `getServerSnapshot` is for. The compiler already
 * declared three arguments for this hook, so a call written with one compiled
 * and the two-parameter runtime dropped it on the floor — `examples/rsc`'s own
 * cart passes three.
 *
 * The half that is easy to miss is hydration: the client's *first* read has to
 * be the server's value, or the markup it is adopting will not match. React
 * switches to the live snapshot in the commit that follows, and so does this.
 */

function build(source: string) {
  const result = compile(source, { inject: true, hydratable: true });
  const names = result.ir.components.map((c) => c.name);
  const factory = new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`);
  return factory({ ...runtime, ...reactCompat, React }) as Record<string, any>;
}

/** Two snapshots that deliberately disagree, so which one is read is visible. */
const makeStore = () => {
  let value = "client";
  const listeners = new Set<() => void>();
  return {
    subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
    getSnapshot: () => value,
    getServerSnapshot: () => "server",
    set: (next: string) => { value = next; for (const fn of listeners) fn(); },
  };
};

const SOURCE = `
  export function C() {
    const v = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
    return <p id="v">{v}</p>;
  }
`;

const reactApp = (store: ReturnType<typeof makeStore>) => () =>
  React.createElement(
    "p",
    { id: "v" },
    React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot),
  );

describe("getServerSnapshot", () => {
  it("renders the server's value in server markup, as React does", () => {
    const store = makeStore();
    (globalThis as any).store = store;
    const ours = renderToString(() => build(SOURCE).C({}));
    const theirs = reactServer(React.createElement(reactApp(store)));
    expect(ours).toBe(theirs);
    expect(theirs).toBe('<p id="v">server</p>');
  });

  it("never calls the client snapshot during a server render", () => {
    let clientReads = 0;
    const store = makeStore();
    (globalThis as any).store = { ...store, getSnapshot: () => { clientReads++; return store.getSnapshot(); } };
    renderToString(() => build(SOURCE).C({}));
    // The point of the third reader: a client-only store would have thrown here.
    expect(clientReads).toBe(0);
  });

  it("refuses by name when a server render finds no server snapshot", () => {
    (globalThis as any).store = makeStore();
    const NO_SERVER = `
      export function C() {
        const v = useSyncExternalStore(store.subscribe, store.getSnapshot);
        return <p>{v}</p>;
      }
    `;
    // React throws here too, with "Missing getServerSnapshot, which is required
    // for server-rendered content" — so refusing matches rather than diverges.
    expect(() => renderToString(() => build(NO_SERVER).C({}))).toThrow(/getServerSnapshot/);
  });

  it("adopts the server's value, then switches to the client's, as React does", async () => {
    const ourStore = makeStore();
    (globalThis as any).store = ourStore;
    const exports = build(SOURCE);
    const host = document.createElement("div");
    document.body.appendChild(host);
    host.innerHTML = renderToString(() => exports.C({}));
    expect(host.innerHTML).toContain("server");
    const dispose = hydrate(() => exports.C({}), host);
    const ours = host.innerHTML;

    const theirStore = makeStore();
    const App = reactApp(theirStore);
    const theirHost = document.createElement("div");
    document.body.appendChild(theirHost);
    theirHost.innerHTML = reactServer(React.createElement(App));
    await React.act(async () => { hydrateRoot(theirHost, React.createElement(App)); });

    // Both end on the live value, having started from the server's.
    expect(ours).toBe(theirHost.innerHTML);
    expect(ours).toContain("client");

    // And the subscription survives the switch.
    ourStore.set("later");
    await React.act(async () => { theirStore.set("later"); });
    expect(host.innerHTML).toBe(theirHost.innerHTML);
    expect(host.innerHTML).toContain("later");

    dispose();
    host.remove();
    theirHost.remove();
  });

  it("leaves a client-only render alone: no server snapshot is read", () => {
    let serverReads = 0;
    const store = makeStore();
    (globalThis as any).store = { ...store, getServerSnapshot: () => { serverReads++; return "server"; } };
    const view = build(SOURCE).C({});
    const host = document.createElement("div");
    host.appendChild(view as Node);
    expect(host.textContent).toBe("client");
    expect(serverReads).toBe(0);
  });
});
