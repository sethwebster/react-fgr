/**
 * DOM backend for the reactive IR.
 *
 * Convention used by the compiler's emitted code: a prop or child whose value is
 * a function is a reactive accessor (except `on*` handlers and `ref`). The
 * compiler decides statically which values are accessors, so this convention is
 * never ambiguous in generated output.
 */

import {
  Accessor,
  Source,
  batch,
  beginEventDispatch,
  captureControlledEventCheckpoint,
  computed,
  commitEffects,
  commitRef,
  createRoot,
  effectOwned,
  getContext,
  getOwner,
  insertionEffect,
  onCleanup,
  withIdentifierPrefix,
  runWithOwner,
  source,
  isCompactSource,
  readInput,
  readSource,
  runTrackedWithOwner,
  scope,
  setContext,
  writeSourceValue,
  untrack,
  isServerRendering,
} from "./signal.js";
import { BOOLEAN_ATTRIBUTES, DEFAULT_PROPS, DELEGATABLE_EVENTS, ENUMERATED_ATTRIBUTES, PROPERTY_PROPS, RESERVED_PROPS, SUPPRESS_HYDRATION_ATTR, VOID_ELEMENTS, attributeName, cssValue, attributeNamespace, isEventAttributeName, reactEventName, sanitizeUrlAttribute } from "../shared/dom-tables.js";

export type Child = Node | string | number | boolean | null | undefined | Child[] | (() => Child);

/**
 * The document the runtime builds into. A server render swaps in an
 * object-tree implementation, so the same compiled code produces HTML without
 * a DOM (see `server-dom.ts`); nothing else in the runtime knows the
 * difference.
 */
let doc: any = globalThis.document;
const RUNTIME_DOCUMENT = Symbol("runtime-document");

function activeDocument(): any {
  return getContext(RUNTIME_DOCUMENT) ?? doc;
}

export function setDocument(next: unknown): void {
  doc = next;
}

/**
 * What `setDocument` last installed. A nested server render — a bridge inside
 * an island inside a bridge — must restore *this* on exit, not
 * `globalThis.document`: on a browserless server the global is undefined, and
 * restoring it mid-pass unbinds the outer render's document while it is still
 * building.
 */
export function currentDocument(): unknown {
  return activeDocument();
}

/** Binds node creation in this owner subtree to a document-like backend. */
export function withDocument<T>(next: unknown, run: () => T): T {
  return scope(() => {
    setContext(RUNTIME_DOCUMENT, next);
    return run();
  });
}

/**
 * A layout-transparent host, from whichever document is in use. Built here
 * rather than against the global `document` so it works on a server, where
 * there is none and the runtime is building into an object tree instead.
 */
export function hostElement(tag: string): HTMLElement {
  const element = activeDocument().createElement(tag);
  element.style.setProperty("display", "contents");
  return element;
}

/**
 * A structural comment — a boundary's own start/end markers, not a slot anchor.
 *
 * While hydrating it claims the server's comment rather than making a new one.
 * Creating one unconditionally put every later claim out of step with the
 * markup: a boundary's markers are part of what the server wrote, so a client
 * that invents its own is describing a different document.
 */
export function comment(): Comment {
  return claims?.active() ? claims.marker() : activeDocument().createComment("");
}

const UNSET = Symbol("unset");

/* ------------------------------------------------------------------ */
/* Elements                                                            */
/* ------------------------------------------------------------------ */

export function h(tag: string, props?: Record<string, any> | null, children?: Child[], trackChildren = false): Element {
  return build(activeDocument().createElement(tag), props, children, trackChildren);
}

export function svg(tag: string, props?: Record<string, any> | null, children?: Child[], trackChildren = false): Element {
  return build(activeDocument().createElementNS("http://www.w3.org/2000/svg", tag), props, children, trackChildren);
}

/** Bind a native view to a host that its surrounding renderer already committed. */
export function mountTemplate(root: Element, template: Element): Element {
  for (const attribute of root.getAttributeNames()) root.removeAttribute(attribute);
  for (const attribute of template.attributes) root.setAttribute(attribute.name, attribute.value);
  root.replaceChildren(...template.childNodes);
  return root;
}

export function build(el: Element, props?: Record<string, any> | null, children?: Child[], trackChildren = false): Element {
  if (trackChildren) watchChildProps(el);
  if (props) applyProps(el, props);
  if (children) {
    try {
      for (const child of children) {
        for (const node of materialize(child)) el.appendChild(node);
      }
      drain();
    } catch (error) {
      pendingSlots.length = 0;
      throw error;
    }
  }
  return el;
}

function applyProps(el: Element, props: Record<string, any>) {
  for (const key in props) {
    const value = props[key];
    if (key === "children" || key === "key") continue;
    if (key === "ref") {
      applyRef(el, value);
      continue;
    }
    const event = reactEventName(key);
    if (event) {
      if (DELEGATABLE_EVENTS.has(event.type)) delegate(el, event.type, value, key, event.capture);
      else listen(el, event.type, value, event.capture, key);
      continue;
    }
    if (typeof value === "function") bindProp(el, key, value);
    else setProp(el, key, value);
  }
}

/**
 * Reactive prop binding with an identical-write guard: a no-op setAttribute
 * still costs a mutation record and style invalidation, and cutoffs upstream
 * cannot catch every equal-value recomputation.
 */
export function bindProp(el: Element, key: string, value: () => unknown): void {
  if (key === "style") {
    bindStyle(el as HTMLElement, value);
    return;
  }
  let previous: any = UNSET;
  effectOwned(() => {
    const next = value();
    if (next === previous && typeof next !== "object") return;
    previous = next;
    setProp(el, key, next);
  });
}

/**
 * A style object is recreated by common JSX patterns even when its CSS output
 * is unchanged. Keep the last emitted values per property so the binding can
 * preserve mutable-object semantics without repeating identical DOM writes.
 */
function bindStyle(el: HTMLElement, value: () => unknown): void {
  let previousValue: unknown = UNSET;
  let previousProperties: Map<string, string> | null = null;

  effectOwned(() => {
    const next = value();
    if (next && typeof next === "object") {
      const properties = new Map<string, string>();
      for (const name in next) {
        properties.set(hyphenate(name), cssValue(name, (next as Record<string, unknown>)[name]));
      }

      if (previousProperties) {
        for (const name of previousProperties.keys()) {
          if (!properties.has(name)) el.style.removeProperty(name);
        }
      }
      for (const [name, text] of properties) {
        if (previousProperties?.get(name) !== text) el.style.setProperty(name, text);
      }

      previousValue = next;
      previousProperties = properties;
      return;
    }

    previousProperties = null;
    if (Object.is(next, previousValue)) return;
    previousValue = next;
    setProp(el, "style", next);
  });
}

/**
 * Bubbling events are delegated to one document-level listener per type —
 * the same strategy React uses at its root. A 1k-row list costs 0 listener
 * registrations instead of 2k. The synthetic walk honours stopPropagation
 * via cancelBubble, and presents each handler's own element as
 * `currentTarget`, as React's synthetic event does.
 */
// Per document: a process that renders on the server and then hydrates in the
// same realm swaps the document, and the listener installed on the first one
// would otherwise make the second appear already covered.
const DELEGATED = new WeakMap<object, Set<string>>();

/**
 * React's `onChange` is a semantic event, not the DOM one. It fires while the
 * user types, which the DOM `change` event does not do, and React reaches that
 * by listening on three native events and choosing per target:
 *
 *   text input and textarea   `input` or `change`, when the value changed
 *   checkbox and radio        `click`, when the checked state changed
 *   select and input[file]    `change`
 *   custom element            `change`
 *   anything else             never
 *
 * Mapping it to the DOM `change` event instead — which is what lowercasing the
 * handler name produces — leaves every controlled text input updating on blur.
 */
const CHANGE_SOURCES = ["input", "change", "click"];

/** Input types React treats as text, so `onChange` follows keystrokes. */
const TEXT_INPUT_TYPES = new Set([
  "color", "date", "datetime", "datetime-local", "email", "month", "number",
  "password", "range", "search", "tel", "text", "time", "url", "week",
]);

const TRACKED = Symbol("tracked-value");

/** Last committed value of a controlled text field, for event restoration. */
const CONTROLLED_TEXT_VALUES = new WeakMap<Element, string>();
const NO_CONTROLLED_EVENT_CHECKPOINT = () => false;

/**
 * React only dispatches `onChange` when the value really changed, so a click
 * that toggles nothing stays quiet. Following that needs the value *before* the
 * event, and by the time a handler runs the DOM already holds the new one — so
 * writes are intercepted rather than polled, as React's own tracker does.
 */
function trackValue(el: Element): void {
  const node = el as any;
  if (node[TRACKED] !== undefined) return;
  const property = node.nodeName === "INPUT" && (node.type === "checkbox" || node.type === "radio") ? "checked" : "value";
  const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), property);
  if (!descriptor?.get || !descriptor.set) return;
  node[TRACKED] = String(descriptor.get.call(node));
  Object.defineProperty(node, property, {
    configurable: true,
    enumerable: descriptor.enumerable,
    get: descriptor.get,
    set(value: unknown) {
      node[TRACKED] = String(value);
      descriptor.set!.call(node, value);
    },
  });
}

/** Whether this native event should reach the target's `onChange`. */
function firesChange(node: any, type: string): boolean {
  if (!node.$$onChange && !node.$$onChangeCapture) return false;
  const name = node.nodeName;
  if (name === "SELECT" || (name === "INPUT" && node.type === "file")) return type === "change";
  const text = name === "TEXTAREA" || (name === "INPUT" && TEXT_INPUT_TYPES.has(node.type || "text"));
  if (text) return (type === "input" || type === "change") && changed(node, "value");
  if (name === "INPUT" && (node.type === "checkbox" || node.type === "radio")) {
    return type === "click" && changed(node, "checked");
  }
  // A custom element reports its own `change`; nothing else has an `onChange`.
  return name.includes("-") && type === "change";
}

function changed(node: any, property: string): boolean {
  const current = String(node[property]);
  if (node[TRACKED] === current) return false;
  node[TRACKED] = current;
  return true;
}

function controlledTextInput(el: Element): el is HTMLInputElement | HTMLTextAreaElement {
  return el.nodeName === "TEXTAREA" ||
    (el.nodeName === "INPUT" && TEXT_INPUT_TYPES.has((el as HTMLInputElement).type || "text"));
}

function rememberControlledTextValue(el: Element, key: string, value: unknown): void {
  if (key === "value" && controlledTextInput(el) && value != null) {
    CONTROLLED_TEXT_VALUES.set(el, (el as HTMLInputElement | HTMLTextAreaElement).value);
  }
}

/** @internal Exported only for direct exceptional-checkpoint regression coverage. */
export function finishControlledTextEvent(
  e: Event,
  flush: (flushPending?: boolean, flushWrites?: boolean) => boolean,
  semanticChange: boolean,
  requireWrite = false,
): boolean {
  if (e.type !== "input" && e.type !== "change") return false;
  const target = e.target;
  if (!target || (target as Node).nodeType !== 1) return false;
  const element = target as HTMLInputElement | HTMLTextAreaElement;
  const controlled = CONTROLLED_TEXT_VALUES.has(element);
  // `type` can change without re-running the stable `value` sink. A remembered
  // text value must never restore onto the same host while it is non-text.
  if (!controlledTextInput(element) || (!controlled && !semanticChange)) return false;
  // React's controlled restoration closes this otherwise-synchronous exception
  // by committing a queued replacement before native dispatch returns. With no
  // queued write, the last committed DOM value is restored instead.
  let wrote = false;
  let flushReturned = false;
  try {
    wrote = flush(requireWrite ? false : semanticChange, requireWrite);
    flushReturned = true;
    if (requireWrite && !wrote) return false;
  } finally {
    // A throwing capture checkpoint necessarily entered publication. Restore
    // even though it could not return its write classification; the caller's
    // outer finally still retires that capture dispatcher.
    if (!requireWrite || !flushReturned || wrote) {
      // The map changes only when the host `value` sink commits. If publication
      // fails before that sink, restoring its old entry is the controlled-host
      // rollback; if the sink ran first, this observes and preserves the new one.
      const committed = CONTROLLED_TEXT_VALUES.get(element);
      // This intentionally enters trackValue's own property setter so TRACKED is
      // re-armed when the user enters the same text again after restoration.
      if (committed !== undefined && element.value !== committed) element.value = committed;
    }
  }
  return wrote;
}

export function delegate(el: Element, event: string, handler: unknown, reactName?: string, capture = false): void {
  // `onChange` is stored under its own key, never `$$change`: it is reached
  // only through the target rules below, so a DOM `change` event cannot find it
  // directly and fire a text input a second time after `input` already did.
  if (typeof (el as any).setReactEvent === "function") (el as any).setReactEvent(event, capture, handler, reactName);
  else {
    const key = event === "change"
      ? capture ? "$$onChangeCapture" : "$$onChange"
      : capture ? `$$${event}Capture` : `$$${event}`;
    (el as any)[key] = handler;
  }
  if (event === "change") trackValue(el);
  const document = activeDocument();
  let installed = DELEGATED.get(document);
  if (!installed) DELEGATED.set(document, (installed = new Set()));
  // `onChange` is not the DOM `change` event; it listens on three of them and
  // decides per target. Everything else is one listener for one type.
  for (const type of event === "change" ? CHANGE_SOURCES : [event]) {
    if (!installed.has(`${type}:capture`)) {
      installed.add(`${type}:capture`);
      document.addEventListener(type, (e: Event) => captureDispatch(e), true);
    }
    if (!installed.has(`${type}:bubble`)) {
      installed.add(`${type}:bubble`);
      document.addEventListener(type, (e: Event) => bubbleDispatch(e));
    }
  }
}

/** Direct event binding, preserving the source React prop for projected hosts. */
export function listen(el: Element, event: string, handler: unknown, capture = false, reactName?: string): void {
  if (typeof (el as any).setReactEvent === "function") {
    (el as any).setReactEvent(event, capture, handler, reactName);
  } else {
    el.addEventListener(event, (nativeEvent) => {
      exposeNativeEvent(nativeEvent);
      (handler as EventListener).call(el, nativeEvent);
    }, capture);
  }
}

interface HandlerEntry {
  current: EventTarget;
  handler: (event: Event) => unknown;
}

interface DispatchEntry {
  capture: HandlerEntry[];
  bubble: HandlerEntry[];
  path: any[];
  changeNodes: Set<any>;
  interleaved: boolean;
  close: () => void;
  finishControlled: (flushPending?: boolean) => boolean;
}

const DISPATCHES = new WeakMap<Event, DispatchEntry>();

function releaseDispatchEntry(e: Event, entry: DispatchEntry): void {
  if (DISPATCHES.get(e) === entry) DISPATCHES.delete(e);
  entry.path.length = 0;
  entry.changeNodes.clear();
  entry.capture.length = 0;
  entry.bubble.length = 0;
}

function addHandler(queue: HandlerEntry[], current: any, handler: unknown): void {
  if (typeof handler === "function") queue.push({ current, handler: handler as (event: Event) => unknown });
}

function bubbleHandlers(path: any[], changeNodes: Set<any>, type: string): HandlerEntry[] {
  const bubble: HandlerEntry[] = [];
  for (const node of path) {
    addHandler(bubble, node, node[`$$${type}`]);
    if (changeNodes.has(node)) addHandler(bubble, node, node.$$onChange);
  }
  return bubble;
}

function changedNodes(path: any[], type: string): Set<any> {
  const changeNodes = new Set<any>();
  for (const node of path) if (firesChange(node, type)) changeNodes.add(node);
  return changeNodes;
}

function captureHandlers(e: Event): Pick<DispatchEntry, "capture" | "bubble" | "path" | "changeNodes"> {
  const path: any[] = [];
  for (let node = e.target as any; node; node = node.parentNode) path.push(node);
  const capture: HandlerEntry[] = [];
  const changeNodes = changedNodes(path, e.type);
  for (let index = path.length - 1; index >= 0; index--) {
    const node = path[index];
    addHandler(capture, node, node[`$$${e.type}Capture`]);
    if (changeNodes.has(node)) addHandler(capture, node, node.$$onChangeCapture);
  }
  return { capture, bubble: bubbleHandlers(path, changeNodes, e.type), path, changeNodes };
}

function reportEventError(thrown: unknown): void {
  const document = activeDocument();
  const target = document?.defaultView ?? globalThis;
  const reporter = target?.reportError ?? (globalThis as any).reportError;
  if (typeof reporter === "function") reporter.call(target, thrown);
  else queueMicrotask(() => { throw thrown; });
}

/** React handlers expose their underlying browser event as `nativeEvent`. */
function exposeNativeEvent(event: Event): void {
  if (!("nativeEvent" in event)) {
    Object.defineProperty(event, "nativeEvent", { configurable: true, value: event, writable: true });
  }
}

function runHandlers(e: Event, handlers: HandlerEntry[]): void {
  let current: EventTarget | null = null;
  exposeNativeEvent(e);
  Object.defineProperty(e, "currentTarget", { configurable: true, get: () => current });
  try {
    for (const entry of handlers) {
      current = entry.current;
      try {
        entry.handler(e);
      } catch (thrown) {
        reportEventError(thrown);
      }
      if (e.cancelBubble) return;
    }
  } finally {
    delete (e as any).currentTarget;
  }
}

function captureDispatch(e: Event): void {
  const handlers = captureHandlers(e);
  const close = beginEventDispatch();
  const entry: DispatchEntry = {
    ...handlers,
    interleaved: false,
    close,
    finishControlled: e.type === "input" || e.type === "change"
      ? captureControlledEventCheckpoint()
      : NO_CONTROLLED_EVENT_CHECKPOINT,
  };
  DISPATCHES.set(e, entry);
  try {
    runHandlers(e, entry.capture);
  } catch (thrown) {
    const semanticChange = entry.changeNodes.has(e.target);
    releaseDispatchEntry(e, entry);
    try {
      finishControlledTextEvent(e, entry.finishControlled, semanticChange);
    } finally {
      entry.close();
    }
    throw thrown;
  }
  if (e.cancelBubble) {
    DISPATCHES.delete(e);
    try {
      finishControlledTextEvent(e, entry.finishControlled, entry.changeNodes.has(e.target));
    } finally {
      entry.close();
    }
    return;
  }
  // A trusted event reaches a microtask checkpoint before target/bubble. Close
  // capture's urgent batch there, but retain the weakly-keyed native path and
  // change classification for the browser's later bubble callback.
  queueMicrotask(() => {
    // Scripted dispatch already reached document bubble in the same stack.
    // Its restoration is complete; this capture microtask must not reach into
    // later imperative writes made after dispatch returned.
    if (DISPATCHES.get(e) !== entry) return;
    entry.interleaved = true;
    try {
      // A trusted capture update makes React restore a controlled text host at
      // this checkpoint. Reclassify semantic onChange after that restoration;
      // the original user edit may no longer be the live tracked value.
      if (finishControlledTextEvent(
        e,
        entry.finishControlled,
        entry.changeNodes.has(e.target),
        true,
      )) {
        entry.changeNodes = changedNodes(entry.path, e.type);
      }
    } finally {
      entry.close();
      // If a non-compiled listener stops propagation before document bubble,
      // the weak key may be retained by user code. Release its detached-node
      // path on the next task; this timer never controls publication or event
      // ordering.
      if (DISPATCHES.get(e) === entry) {
        setTimeout(() => releaseDispatchEntry(e, entry), 0);
      }
    }
  });
}

function bubbleDispatch(e: Event): void {
  const entry = DISPATCHES.get(e);
  const captured = entry ? undefined : captureHandlers(e);
  const changeNodes = entry?.changeNodes ?? captured!.changeNodes;
  const handlers = entry
    ? entry.interleaved ? bubbleHandlers(entry.path, entry.changeNodes, e.type) : entry.bubble
    : captured!.bubble;
  DISPATCHES.delete(e);
  const close = beginEventDispatch();
  const finishControlled = entry && !entry.interleaved
    ? entry.finishControlled
    : e.type === "input" || e.type === "change"
      ? captureControlledEventCheckpoint()
      : NO_CONTROLLED_EVENT_CHECKPOINT;
  try {
    runHandlers(e, handlers);
  } finally {
    try {
      finishControlledTextEvent(e, finishControlled, changeNodes.has(e.target));
    } finally {
      close();
      entry?.close();
      if (entry) releaseDispatchEntry(e, entry);
    }
  }
}

/**
 * Marks a JSX-valued prop (`element={<Home/>}`, `icon={<Icon/>}`) as a view.
 * Compiled consumers just call it; a React island composes it as an element
 * instead of mistaking it for a data array or object.
 */
export const JSX_PROP = Symbol("jsx-prop");

export function jsxProp(view: () => unknown): () => unknown {
  (view as any)[JSX_PROP] = true;
  return view;
}

/**
 * Marks a render prop — a compiled function whose return is a view. Compiled
 * consumers just call it and materialize the result; a React island receiving
 * one wraps it into a callback returning real React elements, so third-party
 * render-prop APIs compose it per commit.
 */
export const RENDER_PROP = Symbol("render-prop");

export function renderProp(fn: (...args: unknown[]) => unknown): (...args: unknown[]) => unknown {
  (fn as any)[RENDER_PROP] = true;
  return fn;
}

/**
 * Marks children whose every branch is a foreign component, so a React island
 * reads them inside its own render instead of hosting them in a compiled slot.
 * Structural changes then travel through React, which is what a library that
 * animates its children's removal (AnimatePresence) needs to see.
 */
export const FOREIGN_VIEW = Symbol("foreign-view");

export function foreignChildren(view: () => unknown): () => unknown {
  (view as any)[FOREIGN_VIEW] = true;
  return view;
}

/**
 * A hook-island field the manifest calls stable (dispatch, register, an i18n
 * instance). Its identity does not change, but a hosted island publishes one
 * commit after setup, so the value may not exist yet at bind time. This
 * forwards to the live value on first use — callable if it is a function,
 * property-readable if it is an object — so compiled code uses it exactly as
 * written with no timing caveat.
 */
export function stableField<T extends object>(read: () => T | undefined): T {
  const target = function () {} as unknown as T;
  return new Proxy(target, {
    apply: (_t, thisArg, args) => Reflect.apply(read() as any, thisArg, args),
    get: (_t, key, receiver) => {
      const value = read();
      if (value == null) return undefined;
      const property = Reflect.get(value as object, key, receiver);
      return typeof property === "function" ? property.bind(value) : property;
    },
    has: (_t, key) => {
      const value = read();
      return value != null && Reflect.has(value as object, key);
    },
    ownKeys: () => Reflect.ownKeys((read() ?? {}) as object),
    getOwnPropertyDescriptor: (_t, key) => {
      const value = read();
      if (value == null) return undefined;
      const descriptor = Reflect.getOwnPropertyDescriptor(value as object, key);
      return descriptor && { ...descriptor, configurable: true };
    },
  }) as T;
}

/** One-time prop application at template bind time. */
export function applyProp(el: Element, key: string, value: unknown): void {
  setProp(el, key, value);
}

/** Ref attachment: callback refs and box refs both work. */
export function applyRef(el: Element, ref: unknown): void {
  if (typeof (el as any).setReactRef === "function") {
    (el as any).setReactRef(ref);
    return;
  }
  if (typeof ref === "function") {
    commitRef(() => {
      const cleanup = ref(el);
      if (typeof cleanup === "function") onCleanup(cleanup);
      else onCleanup(() => ref(null));
    });
  } else if (ref && typeof ref === "object") {
    commitRef(() => {
      (ref as { current: unknown }).current = el;
      onCleanup(() => {
        (ref as { current: unknown }).current = null;
      });
    });
  }
}

/**
 * Compiled static structure: one parse per shape at first use, one
 * `cloneNode(true)` per instance afterwards. Replaces per-element
 * createElement + per-prop set for everything the compiler proves static.
 */
export function template(html: string): () => Element {
  let proto: Element | undefined;
  // Which document parsed it: a process that renders on the server and then
  // hydrates in the same realm swaps the document between the two, and a proto
  // belonging to the other one would be cloned — or compared — across DOMs.
  let parsedBy: unknown;
  return () => {
    const document = activeDocument();
    if (!proto || parsedBy !== document) {
      const host = document.createElement("template");
      host.innerHTML = html;
      proto = host.content.firstChild as Element;
      parsedBy = document;
      recordSuppressed(proto);
    }
    // Hydrating, the server already built this instance: take its node and
    // empty its slots rather than cloning a second one.
    return claims?.active() ? claims.template(proto) : (proto.cloneNode(true) as Element);
  };
}

/**
 * Elements whose subtree may legitimately differ between server and client.
 * Recorded off the parsed prototype and stripped from it, so the marker itself
 * is never cloned into the DOM or serialized into the server's markup — the
 * prototype is the one copy hydration compares against and nothing else reads.
 */
const SUPPRESSED = new WeakSet<object>();

/** Host content currently owned by a non-null `dangerouslySetInnerHTML.__html`. */
const RAW_HTML = new WeakSet<Element>();

interface ChildPropSlot {
  present: boolean;
}

interface ChildPropHost {
  slots: Map<object, ChildPropSlot>;
  present: boolean;
  revision: number;
  version: Source<number>;
  raw: boolean;
  rawRevision: number;
  rawVersion: Source<number>;
}

/** Explicit JSX child positions watched only on hosts whose props may carry raw HTML. */
const CHILD_PROP_HOSTS = new WeakMap<Element, ChildPropHost>();

/** Idempotently enables bookkeeping; a host's state is never replaced while its slots live. */
export function watchChildProps(el: Element): void {
  if (!CHILD_PROP_HOSTS.has(el)) {
    CHILD_PROP_HOSTS.set(el, {
      slots: new Map(),
      present: false,
      revision: 0,
      version: source(0),
      raw: RAW_HTML.has(el),
      rawRevision: 0,
      rawVersion: source(0),
    });
  }
}

function elementTag(el: Element): string {
  return String((el as any).localName ?? (el as any).tagName ?? (el as any).nodeName ?? "").toLowerCase();
}

function concreteChildValue(value: Child): boolean {
  if (value == null) return false;
  // An ordinary function is an internal accessor; its own slot records the
  // value it resolves. A host slot is already a concrete React child.
  return typeof value !== "function" || (value as { [HOST_SLOT]?: HostMount })[HOST_SLOT] !== undefined;
}

function hasExplicitChild(el: Element): boolean {
  const host = CHILD_PROP_HOSTS.get(el);
  if (!host) return false;
  readSource(host.version);
  return host.present;
}

function publishChildPresence(host: ChildPropHost): void {
  let present = false;
  for (const slot of host.slots.values()) {
    if (slot.present) {
      present = true;
      break;
    }
  }
  if (present === host.present) return;
  host.present = present;
  writeSourceValue(host.version, ++host.revision);
}

function trackExplicitChild(el: Element, token: object, value: Child): void {
  const host = CHILD_PROP_HOSTS.get(el);
  if (!host) return;
  const slot = host.slots.get(token);
  if (!slot) return;
  slot.present = concreteChildValue(value);
  publishChildPresence(host);
}

function registerExplicitChild(el: Element, token: object): void {
  const host = CHILD_PROP_HOSTS.get(el);
  if (!host || host.slots.has(token)) return;
  const slot = { present: false };
  host.slots.set(token, slot);
  onCleanup(() => {
    const current = CHILD_PROP_HOSTS.get(el);
    if (!current || current.slots.get(token) !== slot) return;
    current.slots.delete(token);
    publishChildPresence(current);
  });
}

function rawHtmlActive(el: Element): boolean {
  const host = CHILD_PROP_HOSTS.get(el);
  if (!host) return RAW_HTML.has(el);
  readSource(host.rawVersion);
  return host.raw;
}

function publishRawHtml(el: Element, active: boolean): void {
  if (active) RAW_HTML.add(el);
  else RAW_HTML.delete(el);
  const host = CHILD_PROP_HOSTS.get(el);
  if (!host || host.raw === active) return;
  host.raw = active;
  writeSourceValue(host.rawVersion, ++host.rawRevision);
}

export function isSuppressed(node: object): boolean {
  return SUPPRESSED.has(node);
}

function recordSuppressed(node: Element | null): void {
  // Walked by hand rather than with `querySelectorAll`: the server DOM in
  // `server-dom.ts` implements only the handful of calls the runtime uses, and
  // a selector query is not one of them.
  if (node?.nodeType !== 1) return;
  if (node.getAttribute(SUPPRESS_HYDRATION_ATTR) !== null) {
    SUPPRESSED.add(node);
    node.removeAttribute(SUPPRESS_HYDRATION_ATTR);
  }
  for (let child = node.firstChild; child; child = child.nextSibling) {
    recordSuppressed(child as Element);
  }
}

/**
 * A compact source in a value position means a compiled seam handed out its
 * internal representation instead of reading it. Every past escape surfaced as
 * type confusion frames later (`.map is not a function`, "[object Object]" in
 * text); failing here names the leak at the seam instead.
 */
function guardValue<T>(value: T, where: string): T {
  if (isCompactSource(value)) {
    throw new Error(
      `react-fgr: an internal signal source reached ${where}; a value crossed a compiled seam without being read. This is a react-fgr bug — please report it.`,
    );
  }
  return value;
}

function setProp(el: Element, key: string, value: any) {
  guardValue(value, `the \`${key}\` prop`);
  // A name that looks like a handler but was not routed as one would become an
  // inline script attribute; React drops these and so do we.
  if (isEventAttributeName(key) && !reactEventName(key)) return;
  if (RESERVED_PROPS.has(key)) return;
  if (key === "dangerouslySetInnerHTML") {
    // React writes the HTML verbatim and sanitizes nothing — the name is the
    // warning. The injection protections elsewhere guard markup this compiler
    // generates; this is the developer's explicit escape hatch from them.
    if (value == null) {
      if (RAW_HTML.has(el)) {
        publishRawHtml(el, false);
        if (el.innerHTML !== "") el.innerHTML = "";
      }
      return;
    }
    const tag = elementTag(el);
    if (VOID_ELEMENTS.has(tag)) {
      throw new Error(`${tag} is a void element tag and must neither have \`children\` nor use \`dangerouslySetInnerHTML\`.`);
    }
    if (typeof value !== "object" || !("__html" in value)) {
      throw new Error(
        "`props.dangerouslySetInnerHTML` must be in the form `{__html: ...}`. " +
          "Please visit https://react.dev/link/dangerously-set-inner-html for more information.",
      );
    }
    const html = value.__html;
    if (html == null) {
      if (RAW_HTML.has(el)) {
        publishRawHtml(el, false);
        if (el.innerHTML !== "") el.innerHTML = "";
      }
      return;
    }
    if (hasExplicitChild(el)) {
      throw new Error("Can only set one of `children` or `props.dangerouslySetInnerHTML`.");
    }
    const text = String(html);
    if (el.innerHTML !== text) el.innerHTML = text;
    publishRawHtml(el, true);
    return;
  }
  if (key === "style") {
    if (value && typeof value === "object") {
      const style = (el as HTMLElement).style;
      for (const name in value) style.setProperty(hyphenate(name), cssValue(name, value[name]));
    } else {
      el.setAttribute("style", value == null ? "" : String(value));
    }
    return;
  }
  if (key === "className" || key === "class") {
    el.setAttribute("class", value == null || value === false ? "" : String(value));
    return;
  }
  if ((key === "value" || key === "defaultValue") && el.nodeName === "SELECT") {
    setSelectValue(el as HTMLSelectElement, value);
    return;
  }
  // A default is a property whose reflection the DOM already defines: on an
  // input it is the `value`/`checked` attribute, on a textarea it is the text.
  // Writing `value` instead left `form.reset()` with nothing to restore.
  if (DEFAULT_PROPS.has(key)) {
    (el as any)[key] = value == null ? (key === "defaultChecked" ? false : "") : value;
    return;
  }
  if (PROPERTY_PROPS.has(key)) {
    // Removing `value` releases controlled ownership without rewriting the
    // live value. React leaves that host value in place when an input becomes
    // uncontrolled; the next user edit owns it.
    if (key === "value" && value == null && controlledTextInput(el)) {
      CONTROLLED_TEXT_VALUES.delete(el);
      return;
    }
    if ((el as any)[key] !== value) (el as any)[key] = value;
    rememberControlledTextValue(el, key, value);
    return;
  }
  // An HTML attribute name is case-insensitive, so writing the React spelling
  // happened to work; an SVG one is not, and `strokeWidth` is not an attribute
  // SVG knows.
  const name = attributeName(key);
  const namespace = attributeNamespace(name);
  // `contentEditable={false}` has to say "false": a missing attribute inherits
  // from the parent, so absence and false are different states.
  if (ENUMERATED_ATTRIBUTES.has(key) && (value === true || value === false)) {
    el.setAttribute(name, String(value));
    return;
  }
  // React writes no other boolean-valued prop. `foo={true}` was meant as a
  // flag, and `foo=""` is a string the DOM reports as truthy either way, so
  // writing it says something the author did not.
  if (value === true && !BOOLEAN_ATTRIBUTES.has(key) && !/^(data|aria)-/.test(name)) return;
  if (value == null || (value === false && !/^(data|aria)-/.test(name))) {
    if (namespace) el.removeAttributeNS(namespace, name.slice(name.indexOf(":") + 1));
    else el.removeAttribute(name);
    return;
  }
  const boolean = value === true || value === false;
  const text = boolean
    ? // `data-`/`aria-` carry the word, every other boolean attribute its presence.
      (/^(data|aria)-/.test(name) ? String(value) : "")
    : sanitizeUrlAttribute(key, String(value));
  if (namespace) el.setAttributeNS(namespace, name, text);
  else el.setAttribute(name, text);
}

/**
 * A `<select>`'s value names one of its options, so it cannot be applied before
 * they exist — and at setup they do not. Compiled code fills a parent's props
 * before its children's, so the options have no `value` yet, and options built
 * from a list are inserted later still. Assigning then selects nothing and the
 * select keeps showing its first option.
 *
 * So the assignment is retried in the insertion phase, after the DOM is in
 * place and before paint. React does the same thing for the same reason, in
 * `postMountWrapper`; this is not a workaround for the compiled model.
 */
function setSelectValue(el: HTMLSelectElement, value: unknown): void {
  const apply = () => {
    if (Array.isArray(value)) {
      // A `multiple` select takes a list, and `.value` cannot express it.
      const wanted = new Set(value.map((entry) => String(entry)));
      for (const option of el.options) option.selected = wanted.has(option.value);
      return el.selectedOptions.length === wanted.size;
    }
    const text = value == null ? "" : String(value);
    // Assigning a value that names no option clears the selection to -1, where
    // React leaves the browser's default alone. So the option is found first:
    // no match means nothing to do, not a selection to erase.
    let found = false;
    for (const option of el.options) if (option.value === text) found = true;
    if (found && el.value !== text) el.value = text;
    return found;
  };
  // Retried only when the first attempt found nothing to select, so an update
  // after mount — where the options already exist — costs one assignment.
  if (!apply()) insertionEffect(() => void apply(), false);
}

function hyphenate(name: string) {
  return name.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
}

/* ------------------------------------------------------------------ */
/* Spread props                                                        */
/* ------------------------------------------------------------------ */

/**
 * One segment of a JSX spread merge, in source order. An object is a props
 * record: its values follow the compiled input convention (an accessor, a
 * compact source, or a plain value; handlers, refs and children plain). A
 * function is a snapshot thunk for an arbitrary spread expression: it yields a
 * plain object whose values are used as-is, and calling it inside a reactive
 * context tracks whatever the expression reads — including which keys exist.
 */
export type SpreadSegment = Record<string, unknown> | (() => Record<string, unknown> | null | undefined);

const HANDLER_KEY = /^on[A-Z]/;

/** String own keys of a record or snapshot object. */
function stringKeys(record: object): string[] {
  const keys: string[] = [];
  for (const key of Reflect.ownKeys(record)) if (typeof key === "string") keys.push(key);
  return keys;
}

/**
 * The reactive remainder of a props record: `function Field({ label, ...rest })`
 * binds `rest` to this. It is a passthrough view — each key answers with the
 * underlying input (accessor, compact source, or value), so per-key reads
 * subscribe individually — minus the destructured keys. Key enumeration reads
 * the underlying record's own enumeration, which is itself reactive when the
 * props came through a merge or a bridge, so additions and removals propagate
 * to whichever spread consumes this.
 */
export function restProps(props: Record<string, any>, excluded: readonly string[]): Record<string, unknown> {
  const skip = new Set(excluded);
  const visible = (key: PropertyKey): key is string => typeof key === "string" && !skip.has(key);
  return new Proxy(Object.create(null) as Record<string, unknown>, {
    get: (_target, key) => (visible(key) ? props[key] : undefined),
    has: (_target, key) => visible(key) && Object.hasOwn(props, key),
    ownKeys: () => Reflect.ownKeys(props).filter(visible),
    getOwnPropertyDescriptor: (_target, key) =>
      visible(key) && Object.hasOwn(props, key)
        ? { configurable: true, enumerable: true, value: props[key] }
        : undefined,
  });
}

/**
 * The merged props record for a component call site with spread attributes:
 * `<Inner {...rest} className="x" />` becomes `Inner(mergeProps([rest, {...}]))`.
 * Segments are in source order and later segments win, as React merges JSX
 * spreads. The result speaks the ordinary input convention — each key answers
 * with an accessor resolving the current winner — so the callee cannot tell it
 * from a literal props object, and a key that appears or disappears at runtime
 * changes what the accessor answers rather than which props exist at setup.
 */
export function mergeProps(segments: SpreadSegment[], resolveChildren = false): Record<string, unknown> {
  const cache = new Map<string, unknown>();

  /** The winning entry for a key, later segments first. Presence checks on the
   *  way subscribe to the snapshot thunks that could change the winner. */
  const resolve = (key: string): { value: unknown; record: boolean } | null => {
    for (let index = segments.length - 1; index >= 0; index--) {
      const segment = segments[index];
      if (typeof segment === "function") {
        const snapshot = segment();
        if (snapshot != null && Object.hasOwn(snapshot, key)) return { value: (snapshot as any)[key], record: false };
      } else if (Object.hasOwn(segment, key)) {
        return { value: (segment as any)[key], record: true };
      }
    }
    return null;
  };

  const hasKey = (key: string): boolean => {
    for (let index = segments.length - 1; index >= 0; index--) {
      const segment = segments[index];
      if (typeof segment === "function") {
        const snapshot = segment();
        if (snapshot != null && Object.hasOwn(snapshot, key)) return true;
      } else if (Object.hasOwn(segment, key)) return true;
    }
    return false;
  };

  const keys = (): string[] => {
    const seen = new Set<string>();
    for (const segment of segments) {
      const object = typeof segment === "function" ? segment() : segment;
      if (object == null) continue;
      for (const key of stringKeys(object)) seen.add(key);
    }
    return [...seen];
  };

  return new Proxy(Object.create(null) as Record<string, unknown>, {
    get(_target, key) {
      if (typeof key !== "string") return undefined;
      // Native children and refs retain their input protocol. Prepared views
      // resolve record children once; expression-spread functions stay data.
      if (key === "children" || key === "ref") {
        const hit = resolve(key);
        if (!hit) return undefined;
        if (key === "ref" || !resolveChildren || !hit.record) return hit.value;
        const value = hit.value;
        const marked = typeof value === "function" && ((value as any)[JSX_PROP] || (value as any)[RENDER_PROP]);
        return marked ? value : readInput(value);
      }
      if (HANDLER_KEY.test(key)) {
        let forwarder = cache.get(key);
        if (!forwarder) {
          // Stable identity, latest winner: the callee binds the handler once
          // and a handler replaced through a spread still reaches the new one.
          forwarder = (...args: unknown[]) => {
            const hit = untrack(() => resolve(key));
            const handler = hit?.value;
            return typeof handler === "function" ? (handler as (...a: unknown[]) => unknown)(...args) : undefined;
          };
          cache.set(key, forwarder);
        }
        return forwarder;
      }
      let accessor = cache.get(key);
      if (!accessor) {
        // A JSX-valued prop keeps its marker, so an island composes it as an
        // element rather than reading it as data.
        const probe = untrack(() => resolve(key));
        if (typeof probe?.value === "function" && (probe.value as any)[JSX_PROP]) return probe.value;
        accessor = () => {
          const hit = resolve(key);
          if (!hit) return undefined;
          return hit.record ? readInput(hit.value) : hit.value;
        };
        cache.set(key, accessor);
      }
      return accessor;
    },
    has: (_target, key) => typeof key === "string" && hasKey(key),
    ownKeys: () => keys(),
    getOwnPropertyDescriptor: (_target, key) =>
      typeof key === "string" && hasKey(key) ? { configurable: true, enumerable: true, value: undefined } : undefined,
  });
}

/**
 * Applies a spread-carrying element's merged attribute set and keeps it
 * reconciled: `<input {...rest} className="x" />` routes every prop — static
 * and spread alike — through here, in source order with later-wins merging.
 * Event-name keys bind once to a forwarder that resolves the current winning
 * handler at dispatch; controlled values, class and style go through the same
 * `setProp` paths as statically known props; a key that disappears is removed.
 * DOM writes are gated on change, and the first application compares against
 * the element first, so hydration adopts server attributes instead of
 * rewriting them.
 */
export function spreadProps(
  el: Element,
  segments: SpreadSegment[],
  materializeChildren = false,
  definiteExplicitChildren = false,
): void {
  const handlers = new Map<string, unknown>();
  const boundEvents = new Set<string>();
  let previous: Map<string, unknown> | null = null;
  let previousStyle: Map<string, string> | null = null;
  let childSource: Source<Child> | null = null;
  const spreadOwner = materializeChildren ? getOwner() : null;

  // The ref attaches once, at setup, like the static ref op. It is resolved
  // outside the reconcile effect: `applyRef` registers its cleanup with the
  // owning scope, and a tracked resolution would re-run — and detach — it on
  // every spread change.
  const ref = untrack(() => {
    for (let index = segments.length - 1; index >= 0; index--) {
      const segment = segments[index];
      const object = typeof segment === "function" ? segment() : segment;
      if (object != null && Object.hasOwn(object, "ref")) return (object as any).ref;
    }
    return undefined;
  });
  if (ref != null) applyRef(el, ref);

  effectOwned(() => {
    const merged = new Map<string, unknown>();
    for (const segment of segments) {
      const record = typeof segment !== "function";
      const object = record ? segment : segment();
      if (object == null) continue;
      for (const key of stringKeys(object)) {
        const raw = (object as any)[key];
        // Handlers, refs and marked JSX values are stored plain in a record;
        // everything else in a record is an input to read. A snapshot's
        // values are already plain.
        const plain =
          !record ||
          key === "ref" ||
          key === "children" ||
          isEventAttributeName(key) ||
          (typeof raw === "function" && (raw as any)[JSX_PROP]);
        merged.set(key, plain ? raw : readInput(raw));
      }
    }
    const spreadChildren = merged.get("children") as Child;
    const children =
      materializeChildren && merged.has("children")
        ? guardValue(spreadChildren, "the `children` prop")
        : spreadChildren;
    const innerHtml = merged.get("dangerouslySetInnerHTML");
    if (!materializeChildren && !definiteExplicitChildren && merged.has("children")) watchChildProps(el);
    const tag = elementTag(el);
    const explicitChildren = definiteExplicitChildren || hasExplicitChild(el);
    if (
      VOID_ELEMENTS.has(tag) &&
      ((materializeChildren && children != null) || explicitChildren || innerHtml != null)
    ) {
      throw new Error(`${tag} is a void element tag and must neither have \`children\` nor use \`dangerouslySetInnerHTML\`.`);
    }
    if (innerHtml != null && (typeof innerHtml !== "object" || !("__html" in innerHtml))) {
      throw new Error(
        "`props.dangerouslySetInnerHTML` must be in the form `{__html: ...}`. " +
          "Please visit https://react.dev/link/dangerously-set-inner-html for more information.",
      );
    }
    const html = innerHtml == null ? undefined : (innerHtml as { __html?: unknown }).__html;
    if (((materializeChildren && children != null) || explicitChildren) && html != null) {
      throw new Error("Can only set one of `children` or `props.dangerouslySetInnerHTML`.");
    }
    // React releases the previous raw-HTML ownership before reconciling the
    // next children. Doing this after `insert` would erase the new nodes and
    // leave its slot pointing at detached DOM.
    if (RAW_HTML.has(el) && html == null) {
      setProp(el, "dangerouslySetInnerHTML", null);
    }
    if (materializeChildren && merged.has("children")) {
      if (childSource) {
        writeSourceValue(childSource, children);
      } else {
        childSource = source(children);
        // A child slot created on a later spread reconciliation must outlive
        // that reconciliation effect. Parent it beside the spread effect,
        // exactly where an eagerly-created slot would have lived.
        runWithOwner(spreadOwner, () =>
          insert(
            el,
            () => {
              const child = readSource(childSource!);
              if (typeof child !== "function" || (child as { [HOST_SLOT]?: HostMount })[HOST_SLOT]) return child;
              const owner = (child as { [SLOT_OWNER]?: unknown })[SLOT_OWNER];
              // The wrapper source and its current child can share one tracking
              // effect when they belong to the same scope. Besides avoiding a
              // redundant effect, this keeps the host DOM identical to React's:
              // a text child is a Text node, not Text plus an internal anchor.
              return owner === undefined || owner === spreadOwner ? child() : runTrackedWithOwner(owner, child);
            },
            undefined,
            false,
          ),
        );
      }
    } else if (childSource) {
      writeSourceValue(childSource, undefined);
    }

    const first = previous === null;
    for (const [key, value] of merged) {
      if (key === "children" || key === "key" || key === "ref") continue;
      const event = reactEventName(key);
      if (event) {
        handlers.set(key, value);
        if (!boundEvents.has(key)) {
          boundEvents.add(key);
          const forwarder = (...args: unknown[]) => {
            const handler = handlers.get(key);
            return typeof handler === "function" ? (handler as (...a: unknown[]) => unknown)(...args) : undefined;
          };
          if (DELEGATABLE_EVENTS.has(event.type)) delegate(el, event.type, forwarder, key, event.capture);
          else listen(el, event.type, forwarder, event.capture, key);
        }
        continue;
      }
      if (key === "style") {
        if (value && typeof value === "object") {
          const properties = new Map<string, string>();
          for (const name in value as Record<string, unknown>) {
            properties.set(hyphenate(name), cssValue(name, (value as Record<string, unknown>)[name]));
          }
          if (previousStyle) {
            for (const name of previousStyle.keys()) {
              if (!properties.has(name)) (el as HTMLElement).style.removeProperty(name);
            }
          }
          for (const [name, text] of properties) {
            if (previousStyle?.get(name) !== text) (el as HTMLElement).style.setProperty(name, text);
          }
          previousStyle = properties;
        } else {
          previousStyle = null;
          if (first || !Object.is(previous!.get(key), value)) setProp(el, key, value);
        }
        continue;
      }
      if (!first && Object.is(previous!.get(key), value) && (value === null || typeof value !== "object")) continue;
      if (first && domAgrees(el, key, value)) continue;
      setProp(el, key, value);
    }
    if (previous) {
      for (const key of previous.keys()) {
        if (merged.has(key) || key === "children" || key === "key" || key === "ref") continue;
        if (key === "dangerouslySetInnerHTML") continue; // released before child reconciliation above
        if (reactEventName(key)) {
          handlers.delete(key);
          continue;
        }
        if (key === "style") previousStyle = null;
        setProp(el, key, null);
      }
    }
    previous = merged;
  });
}

/**
 * Whether the element already carries exactly what `setProp` would write —
 * the compare-before-set that keeps a spread's first application from
 * rewriting adopted server markup. Conservative: anything it cannot decide
 * cheaply answers false and takes the ordinary write, which `setProp` already
 * guards for property-backed keys.
 */
function domAgrees(el: Element, key: string, value: unknown): boolean {
  if (typeof (el as any).getAttribute !== "function") return false;
  if (RESERVED_PROPS.has(key)) return true;
  if (isEventAttributeName(key) && !reactEventName(key)) return true; // dropped either way
  if (key === "style" || key === "dangerouslySetInnerHTML" || DEFAULT_PROPS.has(key) || PROPERTY_PROPS.has(key)) {
    return false;
  }
  if (key === "className" || key === "class") {
    return el.getAttribute("class") === (value == null || value === false ? "" : String(value));
  }
  const name = attributeName(key);
  if (attributeNamespace(name)) return false;
  if (ENUMERATED_ATTRIBUTES.has(key) && (value === true || value === false)) {
    return el.getAttribute(name) === String(value);
  }
  if (typeof value === "string" || typeof value === "number") {
    return el.getAttribute(name) === sanitizeUrlAttribute(key, String(value));
  }
  if (value == null) return el.getAttribute(name) === null;
  if (value === true || value === false) {
    if (/^(data|aria)-/.test(name)) return el.getAttribute(name) === String(value);
    if (value === true) return BOOLEAN_ATTRIBUTES.has(key) ? el.getAttribute(name) === "" : true;
    return el.getAttribute(name) === null;
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* Insertion                                                           */
/* ------------------------------------------------------------------ */

/**
 * Nested accessors reached during materialization. Each becomes its own slot
 * with its own effect, so a conditional inside a conditional does not drag its
 * parent's subtree along when it flips. Drained once the markers are in the
 * document and a parent is therefore known.
 */
let pendingSlots: Array<{ marker: Comment; fn: () => Child; owner: unknown; hostAnchor?: boolean }> = [];

/**
 * The React compatibility layer registers a mounter here; a foreign island
 * descriptor that lands in compiled markup becomes a mounted React root. The
 * core stays React-free — without the compat entry, no descriptor ever exists.
 */
let islandMount: ((value: unknown) => Node | null) | null = null;

export function registerIslandMount(mount: (value: unknown) => Node | null): void {
  islandMount = mount;
}

/** True once the React compatibility runtime has registered how to mount an island. */
export function islandsMountable(): boolean {
  return islandMount !== null;
}

/**
 * Marks a function the compiler lowered to the compiled calling convention
 * (accessor props in, a view out). Anything without it that arrives where a
 * component is expected at runtime — a `lazy` target, a component passed as
 * data — is a React component and must be rendered by React, never called.
 */
export const COMPILED = Symbol.for("react-fgr.compiled");

export function isCompiled(value: unknown): boolean {
  return typeof value === "function" && (value as any)[COMPILED] === true;
}

/**
 * A foreign React component reference in compiled output. Rendered as one
 * coherent React element tree: nested foreign components stay React elements
 * (so libraries that introspect children — Routes, Radix, React.Children —
 * see what they expect), and compiled leaves are bridged in. Only the
 * outermost boundary mounts a React root. The descriptor is plain data, so it
 * can be created here without React; the compatibility runtime mounts it.
 */
export const REACT_ISLAND = Symbol("react-island");

export interface IslandDescriptor {
  [REACT_ISLAND]: true;
  Component: unknown;
  props: Record<string, any>;
  /**
   * Where in the owner tree the descriptor was created — which is where its
   * compiled context providers are. A provider's scope is open only while its
   * children are being *produced*; by the time the descriptor is mounted it has
   * closed, so the owner has to travel with the descriptor rather than be read
   * at the mount point.
   */
  owner: unknown;
}

export function isIslandDescriptor(value: unknown): value is IslandDescriptor {
  return !!value && typeof value === "object" && (value as any)[REACT_ISLAND] === true;
}

/**
 * The compiler emits `island(Component, props)` for every foreign component
 * reference. Nested inside another island's props/children it is composed
 * into that island's element tree; at the outermost boundary it mounts a
 * React root. Both cases go through the same descriptor.
 */
export function island(Component: unknown, props: Record<string, any>): IslandDescriptor {
  return { [REACT_ISLAND]: true, Component, props, owner: getOwner() };
}

/**
 * A slot's owner, when it is not the owner materializing it. A reactive child
 * is evaluated later — once its marker is in the document and a parent is
 * therefore known — by which time the scope that produced it has closed. A
 * scope that means something to its children (a context provider) tags them, so
 * the slot runs owned by that scope rather than by wherever it happened to land.
 */
const SLOT_OWNER = Symbol("slot-owner");

/** Tags every slot in `value` with `owner`, unless it already carries one. */
export function ownSlots(value: Child, owner: unknown): Child {
  if (typeof value === "function") {
    const slot = value as { [SLOT_OWNER]?: unknown };
    slot[SLOT_OWNER] ??= owner;
  } else if (Array.isArray(value)) {
    for (const item of value) ownSlots(item, owner);
  }
  return value;
}

/* ------------------------------------------------------------------ */
/* Hydration hooks                                                     */
/* ------------------------------------------------------------------ */

/**
 * Adopting server-rendered markup needs to intercept exactly the points where
 * this module would otherwise create a node. `react-fgr/runtime/hydrate`
 * registers those interceptions; a client-only build never imports it, so it
 * carries none of the claiming machinery — only these null checks.
 */
export interface Claims {
  /** True while a slot is adopting rather than building. */
  active(): boolean;
  template(proto: Element): Element;
  text(text: string): Text;
  marker(): Comment;
  /** Runs a slot's setup against the server content that belongs to it. */
  slot(marker: Comment | undefined, run: () => void): void;
  /** Wraps a slot's effect so that only its first run adopts. */
  firstRun(run: () => void): () => void;
  /**
   * Claims the server's element for a host the runtime owns outright — an
   * island container, whose contents belong to React. Nothing descends into
   * it: React hydrates what is inside.
   */
  host(tagName: string): Element;
  /** Runs `run` adopting the markup already inside `container`. */
  container(container: Element, run: () => void): void;
  /**
   * Snapshots how much has been claimed, returning a function that puts it
   * back. A boundary whose first content render is discarded has already moved
   * the cursor over nodes it did not keep; the retry has to claim the same ones.
   */
  checkpoint(): () => void;
  /**
   * Says the run in progress could not render and adopted nothing, so its slot
   * keeps the one adopting run for the attempt that follows. React leaves such
   * a boundary's server DOM untouched until its content can render; without
   * this the retry would count as an ordinary update and build a second copy
   * over the server's nodes.
   */
  deferFirstRun(until: Node | undefined): void;
  /** Puts a deferred boundary's server nodes back on the page. Null if it did not defer. */
  deferredNodes(marker: Comment | undefined): Node[] | null;
  /**
   * Runs `run` building fresh nodes even mid-adoption. A portal's content is
   * never part of the markup being hydrated — the server wrote it into a
   * foreign target, not into the root — so claiming for it would consume the
   * host tree's nodes.
   */
  fresh<T>(run: () => T): T;
}

let claims: Claims | null = null;

export function registerClaims(hooks: Claims): void {
  claims = hooks;
}

/**
 * How a bridged subtree adopts server markup already sitting in its host.
 * Called only when there *is* such markup, so a build that never loaded the
 * hydration module is a real misconfiguration rather than a case to fall back
 * from: rebuilding over the server's DOM would work by accident and hide it.
 */
export function claimContainer(container: Element): (run: () => void) => void {
  if (!claims) {
    throw new Error(
      "react-fgr: a bridged component was given server-rendered markup to adopt, but hydration is not loaded. " +
        "Import `react-fgr/runtime/hydrate` in the client entry so the markup can be adopted rather than rebuilt.",
    );
  }
  return (run: () => void) => claims!.container(container, run);
}

/**
 * How a compiled subtree emits HTML when *React* is the one rendering on the
 * server. React's server renderer never runs the layout effect a bridge mounts
 * in, so the bridge asks for the subtree's markup directly and hands it to
 * React as raw HTML. `react-fgr/server` registers the renderer; a client bundle
 * imports it nowhere and so carries none of this.
 *
 * A framework that owns the call to `react-dom/server` — which is every real
 * one — cannot wrap it in `renderBridged`, so the window has to open by itself.
 * Which realm this is, is a fact about the *build*, and the build says so:
 * `declareServerEnvironment` is called by the registration the Vite plugin
 * injects into server-environment modules only. A bundle holding both halves
 * still has `renderBridged` to be explicit with.
 */
/** A server render of a bridged subtree: its markup, and what it is still waiting on. */
export interface ServerRender {
  html: string;
  pending: PromiseLike<unknown>[];
}

let serverHtml: ((view: () => Child) => ServerRender) | null = null;
let bridgingOnServer = false;
let serverEnvironment = false;

export function registerServerHtml(render: (view: () => Child) => ServerRender): void {
  serverHtml = render;
}

export function setBridgingOnServer(on: boolean): void {
  bridgingOnServer = on;
}

/**
 * Declares that this module graph was built for a server. Stated by the build
 * rather than inferred, because the absence of `document` is only *sufficient*
 * evidence of a server and not necessary: a realm that renders on a server with
 * a DOM implementation loaded — a test environment, a framework that polyfills
 * one — has a document and is still a server. Inferring it there produced an
 * empty `<fgr-children>` host and no error at all.
 */
export function declareServerEnvironment(): void {
  serverEnvironment = true;
}

/**
 * How a React island becomes HTML on the server. `react-fgr/runtime/react-server`
 * registers it; a client bundle imports that nowhere, so `react-dom/server`
 * never reaches the browser. Without it an island is refused rather than
 * silently dropped from the page.
 */
let islandHtmlRenderer: ((view: unknown) => Node) | null = null;

/** Renders a React element into a node the server document can hold. */
export function registerIslandHtml(render: (view: unknown) => Node): void {
  islandHtmlRenderer = render;
}

export function islandHtml(): ((view: unknown) => Node) | null {
  return islandHtmlRenderer;
}

/**
 * Marks the claim position so a discarded render can be undone. A no-op when
 * nothing is hydrating, which is every client-only build.
 */
export function claimCheckpoint(): () => void {
  return claims?.active() ? claims.checkpoint() : () => {};
}

/** True while a slot is adopting server markup rather than building it. */
export function claimsActive(): boolean {
  return claims?.active() ?? false;
}

/** Builds fresh nodes even while hydrating: content the server never put in the root's markup. */
export function buildFresh<T>(run: () => T): T {
  return claims?.active() ? claims.fresh(run) : run();
}

/**
 * Hands this slot's one adopting run to the next attempt, along with the server
 * nodes up to `until` — the boundary's own end anchor. The extent has to come
 * from the boundary: what is left in the frame runs past it to whatever the
 * server wrote next, and claiming that later would be claiming a sibling's
 * markup. No-op off hydration.
 */
export function claimDeferFirstRun(until: Node | undefined): void {
  if (claims?.active()) claims.deferFirstRun(until);
}

/** Claims an island's server-rendered container, or null when not hydrating. */
export function claimHost(tagName: string): Element | null {
  return claims?.active() ? claims.host(tagName) : null;
}

/**
 * An element whose tag is only known at runtime (a dispatched `as` prop):
 * created fresh, or — while hydrating — claimed from the server's markup. The
 * bare element stands in as the template prototype, so the claim adopts the
 * server node and stages its children as one unanchored slot for the `insert`
 * that follows, exactly as a spread element's bare-tag template does.
 */
export function claimedElement(tag: string, svg = false): Element {
  const document = activeDocument();
  const el =
    svg || tag === "svg" ? document.createElementNS("http://www.w3.org/2000/svg", tag) : document.createElement(tag);
  return claims?.active() ? claims.template(el) : el;
}

/** The renderer to use for a bridged subtree, or null when not server-rendering. */
export function bridgeServerHtml(): ((view: () => Child) => ServerRender) | null {
  if (!serverHtml) return null;
  // Four sufficient conditions, none of which can be true in a browser. The
  // first is the most direct: this renderer is already running, which is the
  // case when React is serializing an island that contains compiled children.
  // Then an explicit `renderBridged` window; then a build that declared itself
  // a server; and finally a realm with no `document` at all, which is a server
  // whether or not anything declared it.
  return isServerRendering() || bridgingOnServer || serverEnvironment || typeof document === "undefined"
    ? serverHtml
    : null;
}

function materialize(value: Child, out: Node[] = []): Node[] {
  if (value == null || value === false || value === true || value === "") return out;
  if (islandMount && typeof value === "object" && !(value as Node).nodeType && !Array.isArray(value)) {
    // Mounting an island can re-enter this renderer (a server island whose
    // component is itself a bridged compiled unit renders through createRoot),
    // and that nested render drains `pendingSlots`. Slots queued by *this*
    // materialize pass have markers that are not in any parent yet — the
    // caller inserts them after — so they must be invisible to the nested
    // drain and restored, in order, once the mount returns.
    const stashed = pendingSlots;
    pendingSlots = [];
    let mounted: Node | null;
    try {
      mounted = islandMount(value);
    } finally {
      pendingSlots = [...stashed, ...pendingSlots];
    }
    if (mounted) {
      out.push(mounted);
      return out;
    }
  }
  if (Array.isArray(value)) {
    for (const item of value) materialize(item, out);
    return out;
  }
  if (typeof value === "function") {
    // A host slot manages its own range, and on the server it writes its own
    // markers *before* the end marker this anchor becomes — content goes before
    // the end. But `materialize` runs before the host mounts, so claiming here
    // would bind this anchor to the first of the server's comments and shift
    // every one after it by one. Position with a fresh comment instead and
    // consume the server's after the mount, in the order the server wrote them.
    const hostAnchor = (claims?.active() ?? false) && (value as { [HOST_SLOT]?: HostMount })[HOST_SLOT] !== undefined;
    const marker = claims?.active() && !hostAnchor ? claims.marker() : activeDocument().createComment("");
    out.push(marker);
    const tagged = (value as { [SLOT_OWNER]?: unknown })[SLOT_OWNER];
    pendingSlots.push({
      marker,
      fn: value as () => Child,
      owner: tagged === undefined ? getOwner() : tagged,
      hostAnchor,
    });
    return out;
  }
  if (typeof value === "object" && (value as Node).nodeType) {
    out.push(value as Node);
    return out;
  }
  out.push(claims?.active() ? claims.text(textOf(value)) : activeDocument().createTextNode(textOf(value)));
  return out;
}

function drain() {
  try {
    let guard = 0;
    while (pendingSlots.length) {
      if (++guard > 1e4) throw new Error("react-fgr: nested slot resolution did not converge");
      const queue = pendingSlots;
      pendingSlots = [];
      for (const slot of queue) {
        const parent = slot.marker.parentNode as Element | null;
        if (!parent) throw new Error("react-fgr: a reactive slot was materialized outside any parent");
        runWithOwner(slot.owner, () => insert(parent, slot.fn, slot.marker));
        // The host has claimed its own markers now, so the server's anchor is
        // next in the frame. Taking it keeps the claim aligned for whatever the
        // server wrote after this slot.
        if (slot.hostAnchor && claims?.active()) claims.marker();
      }
    }
  } catch (error) {
    pendingSlots.length = 0;
    throw error;
  }
}

function textOf(value: any) {
  guardValue(value, "a text position");
  return value == null || value === false || value === true ? "" : String(value);
}

const HOST_SLOT = Symbol("host-slot");
type HostMount = (parent: Element, marker: Comment | null) => void;

/**
 * A child that manages its own DOM range. `insert` hands it the parent and the
 * end marker instead of materializing it, so a boundary can hide, reveal, and
 * replace nodes in place. Runs under the owner of the slot it lands in.
 */
export function hostSlot(mount: HostMount): Child {
  const child = (() => null) as (() => Child) & { [HOST_SLOT]?: HostMount };
  child[HOST_SLOT] = mount;
  return child;
}

const hiddenNodes = new WeakMap<Node, { count: number; saved: string; priority: string }>();

/**
 * React's hidden-instance treatment: elements get `display: none !important`,
 * text is blanked. Ref-counted so nested boundaries hiding the same node both
 * have to reveal it. A value changed while hidden is kept on reveal.
 */
export function setNodeHidden(node: Node, hidden: boolean): void {
  const type = node.nodeType;
  if (type !== 1 && type !== 3) return;
  let entry = hiddenNodes.get(node);
  if (hidden) {
    if (!entry) {
      if (type === 1) {
        const style = (node as HTMLElement).style;
        entry = { count: 0, saved: style.getPropertyValue("display"), priority: style.getPropertyPriority("display") };
        style.setProperty("display", "none", "important");
      } else {
        entry = { count: 0, saved: (node as Text).data, priority: "" };
        (node as Text).data = "";
      }
      hiddenNodes.set(node, entry);
    }
    entry.count++;
    return;
  }
  if (!entry || --entry.count > 0) return;
  hiddenNodes.delete(node);
  if (type === 1) {
    const style = (node as HTMLElement).style;
    if (style.getPropertyValue("display") === "none") {
      if (entry.saved) style.setProperty("display", entry.saved, entry.priority);
      else style.removeProperty("display");
    }
  } else if ((node as Text).data === "") {
    (node as Text).data = entry.saved;
  }
}

export function insert(parent: Element, value: Child, marker?: Comment, trackChildProp = true): void {
  const host = typeof value === "function" ? (value as { [HOST_SLOT]?: HostMount })[HOST_SLOT] : undefined;
  if (host) {
    if (trackChildProp) {
      const token = {};
      registerExplicitChild(parent, token);
      trackExplicitChild(parent, token, value);
      if (concreteChildValue(value) && rawHtmlActive(parent)) return;
    }
    host(parent, marker ?? null);
    return;
  }
  if (typeof value !== "function") {
    const token = {};
    const place = () => {
      if (trackChildProp) {
        registerExplicitChild(parent, token);
        trackExplicitChild(parent, token, value);
        if (concreteChildValue(value) && rawHtmlActive(parent)) return;
      }
      for (const node of materialize(value)) parent.insertBefore(node, marker ?? null);
      drain();
    };
    if (claims) claims.slot(marker, place);
    else place();
    return;
  }

  // A tagged slot belongs to the scope that produced it, not to the one placing
  // it: a compiled component's whole view can be a provider's children, and the
  // effect below has to be owned by that provider for the children to see it.
  const tagged = (value as { [SLOT_OWNER]?: unknown })[SLOT_OWNER];
  const place = () => insertSlot(parent, value as () => Child, marker, trackChildProp);
  const run = tagged === undefined ? place : () => runWithOwner(tagged, place);
  if (claims) claims.slot(marker, run);
  else run();
}


function insertSlot(parent: Element, value: () => Child, marker?: Comment, trackChildProp = true): void {
  let current: Node[] = [];
  const childToken = {};
  if (trackChildProp) registerExplicitChild(parent, childToken);
  // Registered on the enclosing owner, not on our own effect: it must fire when
  // the surrounding branch is torn down, not on every re-run of this slot.
  // Nodes already detached with their subtree (a disposed list row, a cleared
  // container) are skipped — removing them one by one from a discarded tree
  // tripled teardown mutations.
  onCleanup(() => {
    for (const node of current) {
      if (node.isConnected) node.parentNode?.removeChild(node);
    }
    current = [];
  });

  const update = () => {
      const next = (value as () => Child)();
      if (trackChildProp) {
        trackExplicitChild(parent, childToken, next);
        if (concreteChildValue(next) && rawHtmlActive(parent)) return;
      }
      if ((typeof next === "string" || typeof next === "number") && current.length === 1 && current[0].nodeType === 3) {
        const text = textOf(next);
        if ((current[0] as Text).data !== text) (current[0] as Text).data = text;
        return;
      }
      current = reconcile(parent, current, materialize(next), marker);
      drain();
  };
  // Setup that suspends leaves by throwing, and that is exactly the path where
  // the server's nodes must go back on the page — hence the `finally`. The slot
  // does not take ownership of them: its retry claims those same nodes, and
  // `current` staying empty is what stops the reconcile from removing what it
  // is about to adopt.
  try {
    effectOwned(claims ? claims.firstRun(update) : update);
  } finally {
    claims?.deferredNodes(marker);
  }
}

/**
 * Compiler-owned dynamic child slot. The surrounding static template owns
 * structural teardown, so the common scalar case retains one Text reference
 * and no node array or removal cleanup. If the value becomes structural, the
 * slot promotes to the general reconciler without changing semantics.
 */
export function bindText(parent: Element, value: () => Child, marker?: Comment): void;
export function bindText<T>(
  parent: Element,
  value: () => T,
  marker: Comment | undefined,
  readCallee: () => (value: T) => Child,
): void;
export function bindText<T>(
  parent: Element,
  value: () => T,
  marker?: Comment,
  readCallee?: () => (value: T) => Child,
): void {
  let current: Node | Node[] | null = null;
  const childToken = {};
  registerExplicitChild(parent, childToken);

  const update = () => {
    const next = readCallee ? readCallee()(value()) : (value() as Child);
    trackExplicitChild(parent, childToken, next);
    if (concreteChildValue(next) && rawHtmlActive(parent)) return;
    current = updateChild(parent, current, next, marker);
  };
  const bind = () => effectOwned(claims ? claims.firstRun(update) : update);
  if (claims) claims.slot(marker, bind);
  else bind();
}

/** Shared scalar-first slot update used by compiler-fused sink effects. */
export function updateChild(
  parent: Element,
  current: Node | Node[] | null,
  next: Child,
  marker?: Comment,
): Node | Node[] | null {
  if ((typeof next === "string" || typeof next === "number") && next !== "") {
    const text = textOf(next);
    if (current && !Array.isArray(current) && current.nodeType === 3) {
      if ((current as Text).data !== text) (current as Text).data = text;
      return current;
    }
    const textNode = claims?.active() ? claims.text(text) : activeDocument().createTextNode(text);
    reconcile(parent, current ? (Array.isArray(current) ? current : [current]) : [], [textNode], marker);
    return textNode;
  }

  const nextNodes = materialize(next);
  reconcile(parent, current ? (Array.isArray(current) ? current : [current]) : [], nextNodes, marker);
  drain();
  return nextNodes.length === 0 ? null : nextNodes.length === 1 ? nextNodes[0] : nextNodes;
}

function reconcile(parent: Element, current: Node[], next: Node[], marker?: Comment): Node[] {
  const endRef: Node | null = marker ?? null;

  // First fill of a slot: one fragment insertion instead of n insertBefore calls.
  if (!current.length && next.length > 1) {
    const fragment = activeDocument().createDocumentFragment();
    for (const node of next) fragment.appendChild(node);
    parent.insertBefore(fragment, endRef);
    return next;
  }

  if (current.length) {
    // Trim the stable prefix and suffix, then recognise the exchange of the
    // window's endpoints — a keyed-list swap is two moves, not a cascade of
    // insertBefore calls down the whole list.
    let aStart = 0;
    let aEnd = current.length;
    let bEnd = next.length;
    while (aStart < aEnd && aStart < bEnd && current[aStart] === next[aStart]) aStart++;
    while (aEnd > aStart && bEnd > aStart && current[aEnd - 1] === next[bEnd - 1]) {
      aEnd--;
      bEnd--;
    }
    if (aEnd - aStart === bEnd - aStart && aEnd - aStart >= 2) {
      const width = aEnd - aStart;
      let interiorEqual = current[aStart] === next[bEnd - 1] && current[aEnd - 1] === next[aStart];
      for (let i = 1; interiorEqual && i < width - 1; i++) {
        if (current[aStart + i] !== next[aStart + i]) interiorEqual = false;
      }
      if (interiorEqual) {
        const first = current[aStart];
        const last = current[aEnd - 1];
        const after = aEnd < current.length ? current[aEnd] : endRef;
        parent.insertBefore(last, first);
        parent.insertBefore(first, after);
        return next;
      }
    }

    const keep = new Set(next);
    for (const node of current) {
      if (!keep.has(node) && node.parentNode === parent) parent.removeChild(node);
    }
  }

  let ref: Node | null = endRef;
  for (let i = next.length - 1; i >= 0; i--) {
    const node = next[i];
    if (node.nextSibling !== ref || node.parentNode !== parent) parent.insertBefore(node, ref);
    ref = node;
  }
  return next;
}

/**
 * O(changed) membership over a shared signal. `selector(selected)` returns a
 * per-key accessor: when `selected` moves from key A to key B, exactly the
 * subscribers of A and B wake — not every row that ever asked. The compiler
 * emits this for `rowKey === sharedSignal` props in keyed lists.
 */
function createSelector<T>(readSelected: Accessor<T>): (key: T) => boolean {
  interface Entry {
    flag: Source<boolean>;
    uses: number;
  }
  const entries = new Map<T, Entry>();
  let currentKey = untrack(readSelected);

  effectOwned(() => {
    const nextKey = readSelected();
    if (nextKey === currentKey) return;
    batch(() => {
      const previous = entries.get(currentKey);
      const next = entries.get(nextKey);
      if (previous) writeSourceValue(previous.flag, false);
      if (next) writeSourceValue(next.flag, true);
      currentKey = nextKey;
    });
  });

  return (key: T) => {
    let entry = entries.get(key);
    if (!entry) {
      entry = { flag: source(key === currentKey), uses: 0 };
      entries.set(key, entry);
    }
    entry.uses++;
    const owned = entry;
    onCleanup(() => {
      if (--owned.uses === 0) entries.delete(key);
    });
    return readSource(entry.flag);
  };
}

export function selector<T>(selected: Accessor<T>): (key: T) => boolean {
  return createSelector(selected);
}

/** Selector variant for the compiler's compact state-source ABI. */
export function selectorSource<T>(selected: Source<T>): (key: T) => boolean {
  return createSelector(() => readSource(selected));
}

/* ------------------------------------------------------------------ */
/* Control flow                                                        */
/* ------------------------------------------------------------------ */

/** Reactive branch. Re-creates content only when the condition's truthiness flips. */
export function when(cond: Accessor<any>, whenTrue: () => Child, whenFalse?: () => Child): Accessor<Child> {
  const test = computed(() => !!cond());
  return () => (test() ? untrack(whenTrue) : whenFalse ? untrack(whenFalse) : null);
}

/**
 * `left && <Right />`: React renders the left operand itself when it is
 * falsy, so `0 && <ul />` shows "0" and `"" && <ul />` shows nothing. The
 * branch is keyed on truthiness; a renderable falsy value passes through.
 */
export function and(cond: Accessor<any>, whenTrue: () => Child): Accessor<Child> {
  const test = computed(() => {
    const value = cond();
    return value ? true : typeof value === "number" ? value : null;
  });
  return () => {
    const value = test();
    return value === true ? untrack(whenTrue) : value;
  };
}

/** Reactive multi-way branch keyed by a discriminant. */
export function match(key: Accessor<any>, cases: Record<string, () => Child>, fallback?: () => Child): Accessor<Child> {
  const selected = computed(() => String(key()));
  return () => {
    const branch = cases[selected()];
    return branch ? untrack(branch) : fallback ? untrack(fallback) : null;
  };
}

interface RowRange {
  first: Node;
  last: Node;
}

type RowNodes = Node | RowRange | null;

interface SourceRow<T> {
  item: Source<T>;
  index: Source<number> | null;
  nodes: RowNodes;
  dispose: () => void;
}

function forEachRowNode(nodes: RowNodes, visit: (node: Node) => void): void {
  if (!nodes) return;
  if ((nodes as Node).nodeType) {
    visit(nodes as Node);
    return;
  }
  const range = nodes as RowRange;
  let node: Node | null = range.first;
  while (node) {
    const next: Node | null = node === range.last ? null : node.nextSibling;
    visit(node);
    if (node === range.last) return;
    if (!next) throw new Error("react-fgr: keyed row range became discontinuous");
    node = next;
  }
}

function packRowNodes(nodes: Node[]): RowNodes {
  if (nodes.length === 0) return null;
  if (nodes.length === 1 && nodes[0].nodeType !== 8) return nodes[0];
  const fragment = activeDocument().createDocumentFragment();
  const first = activeDocument().createComment("");
  const last = nodes.length === 1 ? nodes[0] : activeDocument().createComment("");
  fragment.appendChild(first);
  for (const node of nodes) fragment.appendChild(node);
  if (nodes.length > 1) fragment.appendChild(last);
  return { first, last };
}

/**
 * Keyed collection. A row that keeps its key keeps its DOM nodes and its
 * reactive scope: only its item and index signals are written, so an unchanged
 * row does no work and a reorder moves nodes rather than re-rendering them.
 */
export function each<T>(
  list: Accessor<T[] | null | undefined>,
  keyOf: (item: T, index: number) => unknown,
  render: (item: Accessor<T>, index: Accessor<number>) => Child,
): Accessor<Child> {
  if (render.length >= 2) {
    return eachSource(list, keyOf, (item, index) => render(() => readSource(item), () => readSource(index)));
  }
  return eachSource(list, keyOf, (item) => render(() => readSource(item), () => 0));
}

/** Keyed collection using compact source records for compiler-owned row state. */
export function eachSource<T>(
  list: Accessor<T[] | null | undefined>,
  keyOf: (item: T, index: number) => unknown,
  render: (item: Source<T>, index: Source<number>) => Child,
): Accessor<Child> {
  let rows = new Map<unknown, SourceRow<T>>();
  // Rows outlive the effect that reads the list, so they are owned by the scope
  // that created the collection. Otherwise re-reading the list would dispose
  // every surviving row's bindings before it got a chance to update.
  const owner = getOwner();
  onCleanup(() => {
    for (const row of rows.values()) {
      forEachRowNode(row.nodes, (node) => {
        if (node.isConnected) (node as ChildNode).parentNode?.removeChild(node as ChildNode);
      });
      row.dispose();
    }
    rows.clear();
  });

  return () =>
    batch(() => {
      const items = list() || [];
      const nextRows = new Map<unknown, SourceRow<T>>();
      const out: Node[] = [];

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const key = keyOf(item, i);
        if (nextRows.has(key)) throw new Error(`react-fgr: duplicate key ${String(key)} in keyed list`);
        let row = rows.get(key);
        if (row) {
          rows.delete(key);
          writeSourceValue(row.item, item);
          if (row.index) writeSourceValue(row.index, i);
        } else {
          row = runWithOwner(owner, () => createSourceRow(item, i, render));
        }
        nextRows.set(key, row);
        forEachRowNode(row.nodes, (node) => out.push(node));
      }

      for (const row of rows.values()) {
        forEachRowNode(row.nodes, (node) => (node as ChildNode).parentNode?.removeChild(node as ChildNode));
        row.dispose();
      }
      rows = nextRows;
      return out;
    });
}

function createSourceRow<T>(
  item: T,
  index: number,
  render: (item: Source<T>, index: Source<number>) => Child,
): SourceRow<T> {
  return createRoot((dispose) => {
    const itemSource = source(item);
    const indexSource = render.length >= 2 ? source(index) : null;
    const nodes = packRowNodes(materialize(render(itemSource, indexSource as Source<number>)));
    return { item: itemSource, index: indexSource, nodes, dispose };
  });
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

/** Options every root accepts. */
export interface RootOptions {
  /**
   * Distinguishes this root's `useId` values from another's. Two roots
   * rendering the same component at the same position otherwise generate the
   * same ids, and a `<label htmlFor>` then activates the wrong input. Give each
   * root its own, and give the matching server render the same one.
   */
  identifierPrefix?: string;
}

export function render(component: () => Child, container: Element, options: RootOptions = {}): () => void {
  // The prefix is in force only while the root sets up, which is when every
  // `useId` in it runs. Nothing later needs it.
  return withIdentifierPrefix(options.identifierPrefix ?? "", () =>
    createRoot((dispose) => {
      // Setup is one batch: nothing queued may run before the DOM is attached.
      batch(() => insert(container, component));
      commitEffects();
      return () => {
        // Passive deletion cleanup runs after the DOM is gone, as in React.
        batch(() => {
          dispose();
          container.textContent = "";
        });
        commitEffects();
      };
    }),
  );
}
