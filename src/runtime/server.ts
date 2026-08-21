/**
 * Server rendering.
 *
 * A compiled component is a function that builds nodes; on the server it builds
 * them into the object tree of `server-dom.ts` instead of the DOM, and the
 * result is serialized. Setup runs exactly as it does in the browser — the same
 * signals, the same conditionals and lists — but nothing is committed: Effects,
 * layout Effects and refs never run, which is what React's server renderer
 * guarantees too.
 *
 * Not in this pass: streaming, and React islands (a foreign component needs
 * `react-dom/server`, and is refused rather than silently dropped).
 */

import { type Child, type RootOptions, declareServerEnvironment, insert, registerServerHtml, setBridgingOnServer, setDocument } from "./dom.js";
import { serialize, serverDocument, serverRoot } from "./server-dom.js";
import { batch, collectServerPending, createRoot, setServerRendering, withIdentifierPrefix } from "./signal.js";

/**
 * Renders a compiled component to HTML. `component` is called once, as in the
 * browser, and the graph it built is disposed before returning, so a render
 * leaks no subscriptions into the next one.
 */
export function renderToString(component: () => unknown, options: RootOptions = {}): string {
  return renderToStringPending(component, options).html;
}

/**
 * The same render, plus whatever it never got to finish.
 *
 * A Suspense boundary on the server emits its fallback: there is no later flush
 * to reveal into. `pending` is what it was waiting on, so a caller that *can*
 * render again — a bridge inside React's streaming renderer — knows both that
 * it should and when.
 */
export function renderToStringPending(
  component: () => unknown,
  options: RootOptions = {},
): {
  html: string;
  pending: PromiseLike<unknown>[];
} {
  const previous = (globalThis as { document?: unknown }).document;
  setDocument(serverDocument);
  setServerRendering(true);
  const root = serverRoot();
  try {
    const { result, pending } = collectServerPending(() =>
      // The client hydrating this markup has to pass the same prefix, or every
      // `useId` in it mismatches. That is the whole reason the server renderer
      // takes the option at all.
      withIdentifierPrefix(options.identifierPrefix ?? "", () =>
        createRoot((dispose) => {
          batch(() => insert(root as never, component as never));
          const rendered = serialize(root);
          dispose();
          return rendered;
        }),
      ),
    );
    return { html: result, pending };
  } finally {
    setServerRendering(false);
    setDocument(previous);
  }
}

/**
 * Renders a React tree that contains bridged compiled components.
 *
 * React's own server renderer never runs the layout effect a bridge mounts in,
 * so without this a compiled subtree emits nothing — the gap this closes. Call
 * React's renderer inside the callback:
 *
 * ```ts
 * const html = renderBridged(() => reactRenderToString(<App />));
 * ```
 *
 * Each bridge then renders its subtree's markup inline, and the client adopts
 * it through `hydrate`. Outside this window a bridge behaves as it always has,
 * so a client-only build is unaffected.
 */
export function renderBridged(render: () => string): string {
  setBridgingOnServer(true);
  try {
    return render();
  } finally {
    setBridgingOnServer(false);
  }
}

registerServerHtml((view: () => Child) => renderToStringPending(view as () => unknown));

/**
 * Declares this graph a server one, so a bridge inside React's server render
 * emits its subtree rather than an empty host. The Vite plugin calls it from
 * the registration it injects into server-environment modules; a server entry
 * assembled by hand should call it too. Importing this module is deliberately
 * not enough on its own — a bundle may hold both halves, and `renderBridged`
 * is how that case stays explicit.
 */
export { declareServerEnvironment };
