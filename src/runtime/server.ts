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
 * Not in this pass: streaming, hydration, and React islands (a foreign
 * component needs `react-dom/server`, and is refused rather than silently
 * dropped).
 */

import { insert, setDocument } from "./dom.js";
import { serialize, serverDocument, serverRoot } from "./server-dom.js";
import { batch, createRoot, setServerRendering } from "./signal.js";

/**
 * Renders a compiled component to HTML. `component` is called once, as in the
 * browser, and the graph it built is disposed before returning, so a render
 * leaks no subscriptions into the next one.
 */
export function renderToString(component: () => unknown): string {
  const previous = (globalThis as { document?: unknown }).document;
  setDocument(serverDocument);
  setServerRendering(true);
  const root = serverRoot();
  try {
    const html = createRoot((dispose) => {
      batch(() => insert(root as never, component as never));
      const rendered = serialize(root);
      dispose();
      return rendered;
    });
    return html;
  } finally {
    setServerRendering(false);
    setDocument(previous);
  }
}
