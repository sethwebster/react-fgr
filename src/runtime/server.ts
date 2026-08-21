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
 * Not in this pass: React islands (a foreign component needs `react-dom/server`,
 * and is refused rather than silently dropped).
 */

import { FORM_ACTION_SENTINEL, FORM_REPLAY_ATTR, FORM_REPLAY_QUEUE } from "../shared/dom-tables.js";
import { type Child, type RootOptions, currentDocument, declareServerEnvironment, insert, registerServerHtml, setBridgingOnServer, setDocument } from "./dom.js";
import { serialize, serverDocument, serverRoot } from "./server-dom.js";
import { batch, collectServerFormAction, collectServerPending, createRoot, isServerRendering, setServerRendering, withIdentifierPrefix } from "./signal.js";

export interface ServerOptions extends RootOptions {
  /** `nonce` for the inline replay script, for a page under a strict CSP. */
  nonce?: string;
  /**
   * Set false where a framework forbids inline scripts. The markup then carries
   * no script and a submit before hydration is lost unless `FORM_REPLAY_SCRIPT`
   * is placed by hand.
   */
  formReplayScript?: boolean;
}

/**
 * Captures a submit that arrives before its Action is attached.
 *
 * Without it that submit is gone: `FORM_ACTION_SENTINEL` stops the browser
 * navigating away and losing the page, and then throws. This listens at
 * document scope from the moment the tag parses, matches the sentinel exactly
 * so a form with a real URL action falls through untouched, and parks the
 * submission for the runtime to run once the Action arrives.
 *
 * It removes itself once it has run, so nothing downstream — this runtime's own
 * hydration, or React's around a bridged subtree — has to know it was there.
 *
 * Compare React's `injectFormReplayingRuntime`, which does the same thing into
 * a document preamble. We render a subtree inside someone else's document and
 * have no preamble to write to, so this goes in the markup instead, where the
 * parser runs it before any application JavaScript either way.
 */
export const FORM_REPLAY_SCRIPT =
  `(function(d){` +
  `if(d.${FORM_REPLAY_QUEUE})return;` +
  `d.${FORM_REPLAY_QUEUE}=[];` +
  `d.addEventListener("submit",function(e){` +
  `if(e.defaultPrevented)return;` +
  `var f=e.target,s=e.submitter,o=s&&s.getAttribute("formaction"),a=o==null?f.getAttribute("action"):o;` +
  `if(a!==${JSON.stringify(FORM_ACTION_SENTINEL)})return;` +
  `e.preventDefault();` +
  // The submitter's own name and value belong in the entry list, in place —
  // unless the submitter is what named the Action, in which case they chose a
  // handler and are not a field of the form.
  `var n=o==null?s:null,i=null;` +
  `if(n&&n.name){i=d.createElement("input");i.type="hidden";i.name=n.name;i.value=n.value;n.parentNode.insertBefore(i,n);}` +
  `var v=new FormData(f);` +
  `if(i)i.parentNode.removeChild(i);` +
  `d.${FORM_REPLAY_QUEUE}.push({form:f,submitter:s,data:v});` +
  `});` +
  `var c=d.currentScript;if(c&&c.parentNode)c.parentNode.removeChild(c);` +
  `})(document);`;

function replayTag(nonce: string | undefined): string {
  const attribute = nonce === undefined ? "" : ` nonce="${nonce.replace(/"/g, "&quot;")}"`;
  return `<script ${FORM_REPLAY_ATTR}=""${attribute}>${FORM_REPLAY_SCRIPT}</script>`;
}

/** Options every bridged render inside the current `renderBridged` window uses. */
let bridgedOptions: ServerOptions = {};

/**
 * Renders a compiled component to HTML. `component` is called once, as in the
 * browser, and the graph it built is disposed before returning, so a render
 * leaks no subscriptions into the next one.
 */
export function renderToString(component: () => unknown, options: ServerOptions = {}): string {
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
  options: ServerOptions = {},
): {
  html: string;
  pending: PromiseLike<unknown>[];
} {
  // The *current* bindings, not the globals: this render may be nested inside
  // another server render (a bridge inside a React island inside a bridged
  // subtree), and restoring `globalThis.document` — undefined on a browserless
  // server — would unbind the outer pass mid-flight. Found by exactly that
  // nesting under Next.
  const previousDocument = currentDocument();
  const wasServerRendering = isServerRendering();
  setDocument(serverDocument);
  setServerRendering(true);
  const root = serverRoot();
  try {
    const { result, pending } = collectServerPending(() =>
      // The client hydrating this markup has to pass the same prefix, or every
      // `useId` in it mismatches. That is the whole reason the server renderer
      // takes the option at all.
      withIdentifierPrefix(options.identifierPrefix ?? "", () =>
        collectServerFormAction(() =>
          createRoot((dispose) => {
            batch(() => insert(root as never, component as never));
            const rendered = serialize(root);
            dispose();
            return rendered;
          }),
        ),
      ),
    );
    // Only a page that rendered a function Action needs the script, and one
    // that did not pays nothing for it.
    const script = result.sawAction && options.formReplayScript !== false ? replayTag(options.nonce) : "";
    return { html: script + result.result, pending };
  } finally {
    setServerRendering(wasServerRendering);
    setDocument(previousDocument);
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
 * so a client-only build is unaffected. `options` reaches every bridge inside
 * it, which is the only way to give those renders a nonce or turn their inline
 * script off.
 */
export function renderBridged(render: () => string, options: ServerOptions = {}): string {
  const outer = bridgedOptions;
  bridgedOptions = options;
  setBridgingOnServer(true);
  try {
    return render();
  } finally {
    setBridgingOnServer(false);
    bridgedOptions = outer;
  }
}

registerServerHtml((view: () => Child) => renderToStringPending(view as () => unknown, bridgedOptions));

/**
 * Declares this graph a server one, so a bridge inside React's server render
 * emits its subtree rather than an empty host. The Vite plugin calls it from
 * the registration it injects into server-environment modules; a server entry
 * assembled by hand should call it too. Importing this module is deliberately
 * not enough on its own — a bundle may hold both halves, and `renderBridged`
 * is how that case stays explicit.
 */
export { declareServerEnvironment };
