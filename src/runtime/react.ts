/**
 * React compatibility boundary.
 *
 * A component the compiler could not lower stays a React component. This module
 * is the seam between the two execution models, in both directions:
 *
 *   fine-grained parent  --island()-->  React subtree
 *   React parent         --bridge()-->  fine-grained subtree
 *
 * It is a separate entry point so that an application with no bailouts never
 * pulls React into its bundle.
 */

import type { RefreshRuntime } from "./react-refresh.js";
import * as React from "react";
import { ATTRIBUTE_NAMES } from "../shared/dom-tables.js";
import { createPortal, flushSync } from "react-dom";
import { createRoot as createReactRoot, hydrateRoot as hydrateReactRoot, type Root } from "react-dom/client";
import { bridgeServerHtml, type Child, claimHost, claimContainer, claimedElement, FOREIGN_VIEW, insert, hostElement, island, type IslandDescriptor, isIslandDescriptor, islandHtml, jsxProp, JSX_PROP, renderProp, RENDER_PROP, registerIslandMount, spreadProps } from "./dom.js";
import { warnOpaqueSelectors } from "./selector-transparency.js";
import { hotExportRevision, setHotRoot, subscribeHotExport } from "./hmr.js";
import {
  isReactProjecting,
  prepareReactProjection,
  projectedDOMNode,
  projectedReactNode,
  renderReactProjection,
  type ReactProjectionStore,
} from "./react-projection.js";
import {
  type Accessor,
  batch,
  captureTransitionState,
  commitEffects,
  computed,
  createRoot,
  disposeOwner,
  effectOwned,
  getContext,
  getOwner,
  reparentOwner,
  detachOwner,
  hideOwner,
  insertionEffect,
  layoutEffect,
  passiveEffect,
  revealOwner,
  isTransitionCommit,
  onCleanup,
  prepareCommitEffects,
  prepareSourceSnapshot,
  withEffectPreparation,
  trackPreparedSources,
  retryNode,
  setCatcher,
  trackTransitionThenable,
  runTrackedWithOwner,
  runWithOwner,
  readInput,
  readSource,
  scope,
  holdFlush,
  isFlushHeld,
  isServerRendering,
  setBeforeFlush,
  setContext,
  source,
  untrack,
  visibleContexts,
  writeSourceValue,
  type Source,
} from "./signal.js";
import {
  type Context,
  type ContextEntry,
  isContextEntry,
  isThenable,
  adoptReactContext,
  reactContextValues,
  REACT_CONTEXT_SEAM,
  type ReactContextSeam,
} from "./semantics.js";

import { PREPARE_COMPONENT, PREPARED_VIEW, canMountNative, needsPreparation, registerComponentPreparation, registerHookArgumentPreparation, type ComponentPreparation, type PreparedView } from "./prepare.js";

const isHandler = (name: string) => name.length > 2 && name.startsWith("on") && name[2] === name[2].toUpperCase();

/**
 * True while React is rendering on a server — and on the client's hydration
 * render, which is the same question for anything that depends on a commit
 * having happened. `useSyncExternalStore` is the supported way to ask.
 */
const noSubscribe = () => () => {};
const renderingOnClient = () => false;
const renderingOnServer = () => true;
const useRenderingOnServer = (): boolean =>
  React.useSyncExternalStore(noSubscribe, renderingOnClient, renderingOnServer);

/**
 * True while React is inside its own render or commit, where `flushSync` is
 * refused (React warns and proceeds, so a try/catch cannot detect it). The
 * current-dispatcher slot on React's client internals is non-null exactly
 * during that window; when the field is unavailable we fall back to our own
 * commit-hold counter, which covers the cases this runtime creates itself.
 */
function reactIsRendering(): boolean {
  // React's internals are not a reliable probe here: React 19 keeps a
  // non-null dispatcher slot outside render, so reading it reports "always
  // rendering" and would disable the anti-tearing flush entirely. Our own
  // commit-hold counter is exact for the renders this runtime drives, which
  // are the ones that can be mid-commit when we want to flush.
  return isFlushHeld();
}

/**
 * Flushes React synchronously when that is legal; otherwise lets it schedule.
 *
 * Known dev-mode wrinkle: when a *foreign* library render is in flight (a
 * router swapping routes) our hold counter does not know about it, React
 * refuses the flush and logs a warning — it does not throw, and the value
 * simply arrives on React's own schedule, which the optional field reads and
 * stable-field forwarders already handle. The alternative (never flushing)
 * costs every island a commit of latency and leaves value-shaped results
 * undefined for that commit, which is worse than a dev-only log line.
 */
function flushWhenAllowed(work: () => void): void {
  if (reactIsRendering()) work();
  else flushSync(work);
}

/**
 * When fine-grained code runs *inside* a React tree (island children, bridge
 * bodies), any hook island it creates must render as part of that tree — not
 * a fresh root — or React context (Provider, QueryClientProvider, Router)
 * would be severed at the second root. A React host publishes a mount
 * function into the owner scope; useReactHook finds the nearest one.
 */
const REACT_HOST = Symbol("react-host");
const BRIDGE_CONTEXTS = Symbol.for("react-fgr.bridge-contexts");
const BRIDGE_CONTEXT_PROPS = Symbol.for("react-fgr.bridge-context-props");
const OUTER_COMPOSABLE = Symbol.for("react-fgr.outer-composable");
const REACT_OWNED_SLOT = Symbol.for("react-fgr.react-owned-slot");

type Mounted = (() => void) & { update?: (element: React.ReactElement) => void };
type Mount = (element: React.ReactElement) => Mounted;

interface ReactHost {
  /** Mounts an element into this React tree; returns an unmount. */
  mount: Mount;
  /** True only while a hot revision replaces this host's compiled graph. */
  replacing: () => boolean;
}

/* ------------------------------------------------------------------ */
/* Context across the seam                                             */
/* ------------------------------------------------------------------ */

/**
 * The compiled providers standing above `owner`. Collected untracked: which
 * providers are in scope is structural, and a change there rebuilds the island
 * anyway. Their *values* are read later, by whichever computation is building
 * the element, so a context update re-renders the island like a prop update.
 */
function compiledContexts(owner?: unknown): ContextEntry[] {
  const collect = () => visibleContexts(REACT_CONTEXT_SEAM);
  return (owner === undefined ? collect() : (runWithOwner(owner, collect) as unknown[])).filter(isContextEntry);
}

/**
 * Re-provides compiled contexts to React. A context object *is* a React context
 * object, so this is React's own provider — an islanded component below reads it
 * with plain `useContext`, and so does any library the island renders.
 */
function withContexts(
  element: React.ReactNode,
  entries: ContextEntry[],
  values: unknown[] = entries.map((entry) => entry.value()),
): React.ReactNode {
  let node = element;
  entries.forEach((entry, i) => {
    const Provider = reactProvider(entry.context as unknown as React.Context<unknown>);
    node = React.createElement(Provider as any, { value: values[i] }, node);
  });
  return node;
}

interface CompiledContextFrame {
  entries: ContextEntry[];
  subscribe: (listener: () => void) => () => void;
  snapshot: () => number;
  values: () => unknown[];
}

interface BridgeSlotState {
  adopted?: ChildNode[];
  subscribeChildren: (listener: () => void) => () => void;
  childrenSnapshot: () => React.ReactNode;
}

/** A committed external-store view of the compiled providers around one React slot. */
function compiledContextFrame(entries: ContextEntry[]): CompiledContextFrame {
  const listeners = new Set<() => void>();
  let revision = 0;
  let values: unknown[] = [];
  let initialized = false;
  effectOwned(() => {
    const next = entries.map((entry) => entry.value());
    if (!initialized) {
      initialized = true;
      values = next;
      return;
    }
    if (next.length === values.length && next.every((value, index) => Object.is(value, values[index]))) return;
    values = next;
    revision++;
    for (const listener of listeners) listener();
  });
  onCleanup(() => listeners.clear());
  return {
    entries,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => revision,
    values: () => values,
  };
}

/**
 * The other direction: React's providers, made readable by compiled code.
 *
 * Two mechanisms, because they answer two different questions.
 *
 * `capture` is *seeding*, and it is what makes the first read right. React
 * exposes a context's value only while it is rendering, and a compiled subtree
 * sets up in a microtask after the commit — so the seam takes the reading during
 * render and the first read of each context takes it from that recording.
 *
 * `taps` are *liveness* thereafter. React wakes a fiber on a context change only
 * if that fiber consumed the context; the host consumes none, and the children
 * element handed to it may be referentially unchanged, so React would rightly
 * skip it. For each context the compiled subtree asks for, the host therefore
 * renders a real consumer whose only job is to publish the new value. A
 * component per context rather than a hook per context, because the set grows as
 * the subtree mounts and React's hook order may not.
 *
 * Each source has exactly one writer once its tap exists, so the two mechanisms
 * cannot disagree: the seed answers "what is it now", the tap answers "what is
 * it now that it changed".
 */
interface ContextSeam {
  seam: ReactContextSeam;
  /** Records React's view of every context. Call during a React render. */
  capture: () => void;
  /** Seeds a context read publicly by the enclosing bridge before setup. */
  seed: (context: Context<unknown>, value: unknown) => void;
  /** The contexts the compiled subtree has asked for, in request order. */
  taps: () => Context<unknown>[];
  stage: (write: (source: Source<unknown>, value: unknown) => void) => void;
  /** Requested identities that were not publicly seeded by bridge metadata. */
  unseededTaps: () => Context<unknown>[];
  /** Publishes a value and reports whether the seam changed. */
  publish: (context: Context<unknown>, value: unknown) => boolean;
}

function contextSeam(onRequest: () => void): ContextSeam {
  const sources = new Map<symbol, Source<unknown>>();
  const requested: Context<unknown>[] = [];
  const seeded = new Set<symbol>();
  let latest = new Map<symbol, unknown>();
  return {
    seam: {
      read<T>(context: Context<T>): Accessor<T> {
        // Adopted here too: the seam is reachable directly, and an unkeyed
        // object would share one source with every other foreign context.
        const owned = adoptReactContext<T>(context);
        let value = sources.get(owned.id);
        if (!value) {
          value = source<unknown>(latest.has(owned.id) ? latest.get(owned.id) : owned.defaultValue);
          sources.set(owned.id, value);
          requested.push(owned as Context<unknown>);
          onRequest();
        }
        return () => readSource(value) as T;
      },
    },
    capture() {
      latest = reactContextValues();
    },
    seed(context, value) {
      const id = adoptReactContext(context).id;
      seeded.add(id);
      latest.set(id, value);
    },
    taps: () => requested,
    stage(write) {
      for (const [id, source] of sources) if (latest.has(id)) write(source, latest.get(id));
    },
    unseededTaps: () => requested.filter((context) => !seeded.has(adoptReactContext(context).id)),
    publish(context, value) {
      const target = sources.get(adoptReactContext(context).id);
      if (!target || Object.is(untrack(() => readSource(target)), value)) return false;
      writeSourceValue(target, value);
      return true;
    },
  };
}

/** A real React consumer, so React wakes the seam when this context changes. */
function ContextTap({ context, publish }: { context: Context<unknown>; publish: ContextSeam["publish"] }) {
  const value = React.useContext(context as unknown as React.Context<unknown>);
  // The render may be abandoned. Stage the value in this closure and publish
  // only from the layout phase of a commit, while the shared hold still keeps
  // every context tap in that commit atomic to compiled observers.
  useCommitHold(() => publish(context, value));
  return null;
}

/** A layout-transparent host, so the seam does not change how anything renders. */
const host = hostElement;

/* ------------------------------------------------------------------ */
/* fine-grained -> React                                               */
/* ------------------------------------------------------------------ */

/**
 * Mounts a React component inside the reactive graph. Props arrive as accessors
 * and are read inside an effect, so the island re-renders exactly when one of
 * the values it was given changes — which is what a React component expects.
 */
// The descriptor itself lives in the DOM layer so the runtime's `lazy` can
// island a React component it loaded without pulling React in; this module
// is what knows how to render one.
export { island };

/** How the selector-transparency warning names an island (#93). */
function islandLabel(descriptor: IslandDescriptor): string {
  const component = descriptor.Component as any;
  const name = component?.displayName ?? component?.name ?? (typeof component === "string" ? component : "");
  return name ? `the \`${name}\` island` : "a React island";
}

/** Mark the one opaque React child carried through a linear all-foreign descriptor tree. */
function markOuterComposableChildren(value: unknown): void {
  if (Array.isArray(value)) {
    for (const child of value) markOuterComposableChildren(child);
    return;
  }
  if (!isIslandDescriptor(value)) return;
  const children = value.props.children;
  if (typeof children === "function") (children as any)[FOREIGN_VIEW] = true;
  else markOuterComposableChildren(children);
}

function ReactValueHost({ value }: { value: React.ReactNode }) {
  return value;
}

/** A React-renderable value selected into compiled DOM at one explicit edge. */
export function reactValue(value: () => React.ReactNode): unknown {
  return island(ReactValueHost, { value });
}

/**
 * Converts a compiled value (an island descriptor, a DOM node, text, an array,
 * or an accessor of those) into what React can render at that position.
 */
function toReactNode(value: unknown, owner: unknown): React.ReactNode {
  if (value == null || value === false || value === true) return null;
  if (isIslandDescriptor(value)) return toReactElement(value, owner);
  if (Array.isArray(value)) {
    return React.createElement(React.Fragment, null, ...value.map((v, i) => {
      const node = toReactNode(v, owner);
      return React.isValidElement(node) && node.key == null ? React.cloneElement(node, { key: i }) : node;
    }));
  }
  if (typeof value === "string" || typeof value === "number") return value;
  if (typeof value === "function") {
    // Children the compiler proved are foreign all the way down: read here, so
    // the read is tracked by the island's own render effect and a structural
    // change re-renders the island through React rather than swapping DOM
    // underneath it.
    if ((value as any)[FOREIGN_VIEW]) return toReactNode(value(), owner);
    if (isReactProjecting()) return toReactNode(runTrackedWithOwner(owner, value as () => unknown), owner);
    // A thunk: compiled children or a compiled component call. It is never
    // evaluated here — the compiler already emitted all-foreign children as a
    // plain array of descriptors. A thunk means real compiled content, which
    // ReactiveChildren runs inside its own render so hook islands find a host.
    // A changed accessor rebuilds the compiled graph in the same React
    // position. Keeping the host fiber lets React-owned descendants survive a
    // compiled hot revision while the compiled component state still resets.
    return React.createElement(ReactiveChildren, { accessor: value as () => unknown, owner });
  }
  if (typeof value === "object" && (value as Node).nodeType) {
    if (isReactProjecting()) return projectedDOMNode(value);
    return React.createElement(ReactiveChildren, { accessor: () => value, owner });
  }
  return value as React.ReactNode;
}

function toReactElement(descriptor: IslandDescriptor, owner: unknown): React.ReactElement {
  const Component = descriptor.Component as React.ElementType;
  const { props } = descriptor;
  const resolved: Record<string, any> = {};
  for (const key in props) {
    const value = props[key];
    if (key === "children") continue;
    if (isHandler(key)) {
      resolved[key] = value;
      continue;
    }
    // A JSX-valued prop (`element={<Home/>}`) is marked by the compiler and
    // composed as an element. Everything else is data: reactive props are read
    // now (the enclosing island effect tracks them) and passed through as-is —
    // an array prop is an array, not children. `readInput`, not a bare call:
    // a forwarded bridge prop can arrive as a compact source, or as an
    // accessor returning one, and React code must only ever see the value.
    if (typeof value === "function" && (value as any)[JSX_PROP]) {
      resolved[key] = toReactNode(value, owner);
      continue;
    }
    const plain = readInput(value);
    // A compiled render prop returns a view, which React cannot render. React
    // receives a callback returning real elements instead: each invocation
    // wraps the produced view as its own compiled subtree, so the callback's
    // result is composable per commit — island semantics, re-materialized per
    // invocation rather than reconciled.
    resolved[key] =
      typeof plain === "function" && (plain as any)[RENDER_PROP]
        ? (...args: unknown[]) => toReactNode(() => (plain as (...inner: unknown[]) => unknown)(...args), owner)
        : plain;
  }
  // Function-as-children: a compiled render prop in children position arrives
  // as the bare marked function, and React must receive a callback — the
  // component calls it — not a composed node.
  const rawChildren = props.children;
  const children =
    rawChildren === undefined
      ? undefined
      : typeof rawChildren === "function" && (rawChildren as any)[RENDER_PROP]
        ? ((...args: unknown[]) =>
            toReactNode(() => (rawChildren as (...inner: unknown[]) => unknown)(...args), owner)) as unknown as React.ReactNode
        : toReactNode(rawChildren, owner);
  return children === undefined
    ? React.createElement(Component, resolved)
    : React.createElement(Component, resolved, children);
}

/**
 * A tag whose value arrives as data (`function Card({ as: Tag = "div" })`):
 * the compiler cannot pick an execution model, so this dispatches by
 * inspecting the value. A string renders as an element — attributes, events,
 * controlled values and refs all reconcile through `spreadProps`, so a "button
 * or a" dispatch is exactly equivalent to writing the element. Anything else
 * mounts as a React island: a component received as bare data has an unknown
 * calling convention, and React's is the behavior-preserving default (classes,
 * memo/forwardRef exotics, and lazy components all render there too).
 *
 * The returned accessor is keyed on the tag value, so an identity change
 * disposes the subtree and rebuilds it — React's remount-on-type-change.
 * Props are one record in the compiled input convention, shared by both arms.
 */
export function dynamicTag(tag: Accessor<unknown>, props: Record<string, any>, svg = false): Accessor<Child> {
  const current = computed(() => tag());
  return () => {
    const value = current();
    return untrack(() => {
      if (typeof value === "string") {
        const el = claimedElement(value, svg);
        spreadProps(el, [new Proxy(props, {
          get: (target, key) => key === "ref" ? readInput(target.ref) : Reflect.get(target, key),
        })]);
        const children = props.children;
        if (children != null) insert(el, children as Child);
        return el;
      }
      // An island descriptor is a Child to the DOM layer, which mounts it
      // through the registered hook; the Child union does not name it.
      return island(value as React.ElementType, props) as unknown as Child;
    });
  };
}

/**
 * A descriptor that reaches the DOM (a foreign component placed in compiled
 * markup, or returned as a component's whole view) mounts a React root there.
 * The DOM layer calls this through `mountIslandHook`, so the core runtime
 * stays free of React.
 */
export function mountIsland(descriptor: IslandDescriptor): HTMLElement {
  const owner = descriptor.owner;
  const entries = compiledContexts(owner);
  const element = () => withContexts(toReactElement(descriptor, owner), entries);

  if (isServerRendering()) return serverIsland(descriptor, element);

  // Markup for this island is already on the page when the server rendered it;
  // React hydrates that rather than building a second copy over it.
  const claimed = claimHost("fgr-island") as HTMLElement | null;
  const container = claimed ?? host("fgr-island");
  warnOpaqueSelectors(container, islandLabel(descriptor));
  let root: Root | null = null;

  onCleanup(() => {
    // React forbids unmounting while it is rendering; defer past the current turn.
    const current = root;
    root = null;
    if (current) queueMicrotask(() => current.unmount());
  });

  effectOwned(() => {
    // Provider values are read inside this effect, so a compiled context change
    // re-renders the island exactly as a changed prop does.
    const view = element();
    if (!root) {
      root = claimed ? hydrateReactRoot(container, view) : createReactRoot(container);
      if (claimed) return;
    }
    root.render(view);
  });

  return container;
}

/**
 * An island rendered on the server. Its markup comes from `react-dom/server`,
 * which only a server bundle loads — without it the island is refused by name
 * rather than dropped, because a page missing a section is worse than a page
 * that failed to build.
 */
function serverIsland(descriptor: IslandDescriptor, element: () => React.ReactNode): HTMLElement {
  const render = islandHtml();
  if (!render) {
    const name =
      typeof descriptor.Component === "function"
        ? descriptor.Component.name || "a component"
        : String(descriptor.Component);
    throw new Error(
      `react-fgr: \`${name}\` is a React island, and rendering one on the server needs react-dom/server. ` +
        "Import `react-fgr/runtime/react-server` in the server entry, or keep this subtree compiled.",
    );
  }
  const container = host("fgr-island");
  container.appendChild(render(element()));
  return container;
}

// A descriptor landing in compiled markup: if that markup is itself inside a
// React tree (an island's children, a bridge body), the foreign component
// must join *that* tree — a fresh root would sever every provider above it
// (a <Routes> under a native <main> under <MemoryRouter>). It renders as a
// portal into a placeholder node at the exact DOM position, hosted by the
// nearest React host. Only at the true top does it mount its own root.
registerIslandMount((value) => {
  if (!isIslandDescriptor(value)) return null;
  if (isReactProjecting()) {
    const owner = value.owner;
    return projectedReactNode(
      withContexts(toReactElement(value, owner), compiledContexts(owner)),
    ) as HTMLElement;
  }
  const hostApi = getContext(REACT_HOST) as ReactHost | undefined;
  if (!hostApi) return mountIsland(value);
  // During a bridge's hydration this mount happens where the server wrote the
  // island, so its host must be claimed — a fresh placeholder would leave the
  // server's <fgr-island> unconsumed and the next native element's claim would
  // land on it ("expected <div>, found <fgr-island>", the fifth real-app
  // crash). The claimed host's server markup stays visible until the portal's
  // own children commit; a portal appends rather than adopts, so `AdoptedSlot`
  // removes the server copy in that same commit, pre-paint.
  const claimed = claimHost("fgr-island") as HTMLElement | null;
  const placeholder = claimed ?? host("fgr-island");
  warnOpaqueSelectors(placeholder, islandLabel(value));
  const owner = value.owner;
  let unmount = () => {};
  // Reactive props re-render just this portal.
  // A foreign component's DOM has no synchronous readers on our side, so a
  // normal (scheduled) mount is enough — no flushSync needed here.
  const element = React.createElement(PortalIsland, {
    descriptor: value,
    owner,
    target: placeholder,
    adopted: claimed ? { adopted: [...claimed.childNodes] } : undefined,
    // Providers between the host React tree and this position: the portal
    // renders inside the host's tree, so only React's view above the host
    // arrives on its own. Compiled providers below the host are re-provided.
    entries: compiledContexts(owner),
  });
  unmount = hostApi.mount(element);
  onCleanup(() => unmount());
  return placeholder;
});

/** Renders a foreign descriptor into a DOM placeholder, inside the host's React tree. */
function PortalIsland({
  descriptor,
  owner,
  target,
  entries,
  adopted,
}: {
  descriptor: IslandDescriptor;
  owner: unknown;
  target: HTMLElement;
  entries: ContextEntry[];
  adopted?: { adopted?: ChildNode[] };
}) {
  // Re-render on reactive prop change: subscribe through a signal-backed store.
  const [, bump] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    let first = true;
    const dispose = createRoot((d) => {
      effectOwned(() => {
        // Touch every accessor prop so this effect tracks them.
        for (const key in descriptor.props) {
          const v = descriptor.props[key];
          // A render prop is never touched: invoking it would build a view.
          if (typeof v === "function" && !isHandler(key) && key !== "children" && !(v as any)[JSX_PROP] && !(v as any)[RENDER_PROP]) v();
        }
        // And every context value, so a provider change re-renders this too.
        for (const entry of entries) entry.value();
        if (first) first = false;
        // Never re-render the island from inside React's own render: a flush
        // can land there (the commit hold's task-boundary backstop releasing
        // between the slices of a transition render is the known window), and
        // a synchronous bump then is a cross-component setState-in-render.
        // One microtask changes nothing observable — the island's re-render
        // was already asynchronous.
        else if (reactIsRendering()) queueMicrotask(bump);
        else bump();
      });
      return d;
    });
    return dispose;
  }, []);
  const view = withContexts(toReactElement(descriptor, owner), entries);
  return createPortal(
    adopted ? React.createElement(AdoptedSlot, { state: adopted }, view) : view,
    target,
  );
}

/**
 * Before our effects flush, let React commit any pending synchronous work.
 * An external store notifying both a native subscription and a hook island
 * schedules the island's re-render on React's sync lane; without this the
 * native effect would run first and observe a torn frame. `flushSync` with an
 * empty callback drains that lane; it is a no-op when React is idle and is
 * skipped when React is already rendering (where it is not permitted).
 */
let hookIslands = 0;
setBeforeFlush(() => {
  if (hookIslands === 0 || reactIsRendering()) return;
  flushSync(() => {});
});

/** Renders fine-grained children inside a React tree. */
type Nested = { key: number; element: React.ReactElement };

/**
 * Fine-grained content inside a React tree.
 *
 * Setup runs in a microtask after this component commits. React forbids
 * `flushSync` anywhere inside its own render/commit — including passive
 * effects, which React 19 flushes synchronously for sync-lane commits — and
 * flushSync is what lets a hook island mounted here have its first value
 * before the compiled code that reads it continues. So setup waits for the
 * first legal moment. The cost is one microtask (sub-frame, before paint);
 * the gain is single-pass setup with no undefined hook results.
 */
/**
 * Every bridge host that commits in one React commit mounts in one held flush,
 * so sibling compiled subtrees go through insertion → refs/layout → passive
 * together, as one tree would, instead of each committing on its own.
 */
let pendingMounts: Array<() => void> = [];
let afterPendingMounts: Array<() => void> = [];
let mountFlushPending = false;

function scheduleMountFlush(): void {
  if (mountFlushPending) return;
  mountFlushPending = true;
  queueMicrotask(() => {
    mountFlushPending = false;
    const mounts = pendingMounts;
    const after = afterPendingMounts;
    pendingMounts = [];
    afterPendingMounts = [];
    // A batch, not a hold: a hold would read as "React is mid-commit" and
    // stop hook islands from rendering their first value synchronously.
    batch(() => {
      for (const run of mounts) run();
    });
    for (const run of after) run();
  });
}

function scheduleMount(mount: () => void): void {
  pendingMounts.push(mount);
  scheduleMountFlush();
}

function afterScheduledMounts(run: () => void): void {
  afterPendingMounts.push(run);
  scheduleMountFlush();
}

/** The element the compiled subtree's markup lives in, server side and client side alike. */
function serverHost(ref: React.Ref<HTMLElement> | null, html: string): React.ReactElement {
  return React.createElement("fgr-children", {
    ref: ref ?? undefined,
    style: { display: "contents" },
    suppressHydrationWarning: true,
    dangerouslySetInnerHTML: { __html: html },
  });
}

function ReactiveChildren({
  accessor,
  owner,
  contextSeeds = [],
  serverAccessor,
}: {
  accessor: () => unknown;
  owner: unknown;
  contextSeeds?: Array<readonly [Context<unknown>, unknown]>;
  serverAccessor?: () => unknown;
}) {
  const ref = React.useRef<HTMLElement | null>(null);
  const retainedContainer = React.useRef<HTMLElement | null>(null);
  const attachHost = React.useCallback((node: HTMLElement | null) => {
    const retained = retainedContainer.current;
    // A composed-to-native rebuild writes into the detached compiler host for
    // one revision. Move those nodes when React commits the replacement host.
    if (node && retained && retained !== node && retained.childNodes.length) {
      node.replaceChildren(...retained.childNodes);
    }
    ref.current = node;
    if (node) {
      retainedContainer.current = node;
      warnOpaqueSelectors(node, "a bridged compiled subtree");
    }
  }, []);
  const [nested, setNested] = React.useState<Nested[]>([]);
  const [composed, setComposed] = React.useState<React.ReactNode>(undefined);
  // A thenable the compiled subtree threw past every compiled boundary. Held
  // here and re-thrown from this render so React's own Suspense — the only
  // boundary left above a bridge — shows its fallback and retries (#105).
  const [suspended, setSuspended] = React.useState<PromiseLike<unknown> | null>(null);
  const [projectionVersion, bumpProjection] = React.useReducer((version: number) => version + 1, 0);
  const projection = React.useRef<ReactProjectionStore | null>(null);
  const projectionAccessor = React.useRef(serverAccessor);
  const activeProjections = React.useRef(new Set<ReactProjectionStore>());
  const retiredProjections = React.useRef<ReactProjectionStore[]>([]);
  const subscribeProjection = React.useCallback(
    (listener: () => void) => projection.current?.subscribe(listener) ?? (() => {}),
    [projectionVersion],
  );
  const projectionSnapshot = React.useCallback(() => projection.current?.getSnapshot() ?? 0, [projectionVersion]);
  React.useSyncExternalStore(subscribeProjection, projectionSnapshot, projectionSnapshot);
  React.useLayoutEffect(() => {
    const current = projection.current;
    if (projectionAccessor.current !== serverAccessor) return;
    current?.commit();
    if (current && retiredProjections.current.length) {
      const retired = retiredProjections.current;
      retiredProjections.current = [];
      for (const store of retired) if (store !== current) store.dispose();
    }
  }, [projectionVersion, serverAccessor]);
  const nextKey = React.useRef(0);
  // Cleanup needs to know whether this committed host is being replaced. A
  // speculative render can only cause one deferred cleanup; afterScheduledMounts
  // still releases the slot when no replacement commits.
  const latestAccessor = React.useRef(accessor);
  latestAccessor.current = accessor;
  const replacing = React.useRef(false);
  const hostApi = React.useMemo<ReactHost>(() => ({
    mount(element) {
      const key = nextKey.current++;
      let mounted = true;
      setNested((current) => [...current, { key, element }]);
      const unmount = (() => {
        if (!mounted) return;
        mounted = false;
        setNested((current) => current.filter((entry) => entry.key !== key));
      }) as Mounted;
      unmount.update = (next) => {
        if (!mounted) return;
        setNested((current) => current.map((entry) => entry.key === key ? { key, element: next } : entry));
      };
      return unmount;
    },
    replacing: () => replacing.current,
  }), []);
  const [, requested] = React.useReducer((n: number) => n + 1, 0);
  const seam = React.useRef<ContextSeam | null>(null);
  // A context asked for by the compiled subtree needs a tap rendering for it,
  // and the asking happens after this host has committed.
  // This seam belongs to the stable React position. Accessor replacement keeps
  // the bounded union of contexts requested by prior views at that position.
  seam.current ||= contextSeam(() => {
    // Taps are liveness, and a server render is one pass: nothing changes
    // after it, and a state dispatch during it is a render-phase update the
    // server renderer has no use for.
    if (!bridgeServerHtml()) requested();
  });
  for (const [context, value] of contextSeeds) seam.current.seed(context, value);

  /**
   * The host is built once and returned by reference on every later render, so
   * React bails out of reconciling it and never touches the children the
   * compiled runtime put there. `dangerouslySetInnerHTML` is what makes that
   * true: an element React believes owns raw HTML is one it will not diff, and
   * hydration accepts the server's markup inside it rather than regenerating
   * the tree. On the server the markup is the compiled subtree itself; on the
   * client it is empty, because the DOM already holds what the server sent.
   */
  // A server render is one synchronous pass, so a compiled boundary inside this
  // subtree can only emit its fallback. Suspending *here* hands the wait to the
  // application's own React boundary, which has the streaming machinery: it
  // shows its fallback, and streams this subtree in once the thenables settle.
  //
  // Deliberately not a boundary of our own making. React hydration matches the
  // element tree, so a boundary the server emitted and the client did not is a
  // mismatch — and the client cannot know whether this particular subtree
  // waited. Suspending adds no structure, so both sides stay identical.
  // `use` is the one hook that may be called in a loop, which is what resolves
  // a chain of thenables rather than one wave.
  let markup = "";
  let projected: React.ReactNode;
  const render = bridgeServerHtml();
  const projectionView = () => scope(() => {
    setContext(REACT_CONTEXT_SEAM, seam.current!.seam);
    return serverAccessor!();
  });
  if (serverAccessor) {
    if (!render) {
      seam.current.capture();
      for (const [context, value] of contextSeeds) seam.current.seed(context, value);
    }
    if (!render) {
      if (
        projection.current &&
        !projection.current.committed() &&
        projectionAccessor.current !== serverAccessor
      ) {
        // React may restart an uncommitted render with a different hot export.
        // The old graph has no published counters, owner link, source observer,
        // or commit work, so dropping the last reference makes it ordinary GC.
        projection.current = null;
      }
      if (!projection.current) {
        projection.current = runWithOwner(owner, () => prepareReactProjection(projectionView));
        projectionAccessor.current = serverAccessor;
      }
      projected = projection.current.value();
    } else {
      let seen = 0;
      let rendered;
      for (let guard = 0; ; guard++) {
        if (guard > 100) throw new Error("react-fgr: React context discovery did not converge");
        rendered = renderReactProjection(projectionView);
        const contexts = seam.current.unseededTaps();
        let changed = false;
        for (const context of contexts) {
          if (typeof React.use !== "function") {
            throw new Error(
              "react-fgr: composing a dynamically discovered React context requires React 19 `use(Context)`. " +
                "Use a statically named context or pass it directly as a component prop so the compiler can seed the bridge.",
            );
          }
          const value = React.use(context as unknown as React.Context<unknown>);
          changed = seam.current.publish(context, value) || changed;
        }
        if (rendered.pending.length) React.use(Promise.all(rendered.pending) as unknown as Promise<unknown>);
        if (!changed && contexts.length === seen) break;
        seen = contexts.length;
      }
      projected = rendered.value;
    }
  } else if (render) {
    // A compiled server pass discovers context reads while it runs. React 19's
    // public `use(Context)` may be called in a loop, so the outer React render
    // reads each discovered identity and republishes it into the compiled seam.
    // Repeat only while a value changed or another context was discovered: no
    // `_currentValue` renderer slot, detached React render, or guessed default.
    const view = () => scope(() => {
      setContext(REACT_CONTEXT_SEAM, seam.current!.seam);
      return accessor();
    }) as never;
    let seen = 0;
    let rendered;
    for (let guard = 0; ; guard++) {
      if (guard > 100) throw new Error("react-fgr: React context discovery did not converge");
      rendered = render(view);
      const contexts = seam.current.unseededTaps();
      let changed = false;
      for (const context of contexts) {
        if (typeof React.use !== "function") {
          throw new Error(
            "react-fgr: server-rendering a dynamically discovered React context requires React 19 `use(Context)`. " +
              "Use a statically named context or pass it directly as a component prop so the compiler can seed the bridge.",
          );
        }
        const value = React.use(context as unknown as React.Context<unknown>);
        changed = seam.current.publish(context, value) || changed;
      }
      if (rendered.pending.length) React.use(Promise.all(rendered.pending) as unknown as Promise<unknown>);
      if (!changed && contexts.length === seen) break;
      seen = contexts.length;
    }
    markup = rendered.html;
  }
  const host = React.useMemo(() => serverHost(attachHost, markup), [attachHost]);

  // React's context values exist only while React is rendering, and the
  // compiled subtree below sets up after the commit — so take the reading here
  // and hold our own flush until React has committed, exactly as a hook island
  // publishing during render does.
  useCommitHold();
  // Server context values were already read through public `React.use` above.
  // `_currentValue` is the client renderer's slot; reading it on the server
  // would silently capture defaults because React DOM Server uses another slot.
  if (!render && !serverAccessor) {
    seam.current.capture();
    // Capture replaces the fallback map wholesale; reapply public bridge
    // seeds so known identities win while unrelated adopted contexts remain
    // available to nested compiled components on their first read.
    for (const [context, value] of contextSeeds) seam.current.seed(context, value);
  }

  React.useLayoutEffect(() => {
    if (serverAccessor) {
      let mounted = projection.current;
      let cancelled = false;
      if (projectionAccessor.current !== serverAccessor) {
        mounted = null;
        scheduleMount(() => {
          if (cancelled) return;
          const replacement = runWithOwner(owner, () => prepareReactProjection(projectionView));
          if (cancelled) {
            replacement.dispose();
            return;
          }
          mounted = replacement;
          projection.current = replacement;
          projectionAccessor.current = serverAccessor;
          activeProjections.current.add(replacement);
          bumpProjection();
        });
      } else if (mounted) {
        activeProjections.current.add(mounted);
      }
      return () => {
        cancelled = true;
        if (mounted) activeProjections.current.delete(mounted);
        if (!mounted) {
          // An accessor replacement can unmount before its deferred graph is
          // prepared. The prior effect's after-mount check releases the old
          // store when no replacement took ownership.
          return;
        }
        if (!retiredProjections.current.includes(mounted)) retiredProjections.current.push(mounted);
        const current = mounted;
        afterScheduledMounts(() => {
          if (activeProjections.current.has(current)) return;
          // A prepared successor owns `projection.current` before it commits;
          // its layout effect drains every retired predecessor afterward.
          if (projection.current !== current) return;
          for (const store of retiredProjections.current) store.dispose();
          retiredProjections.current = [];
        });
      };
    }
    const container = ref.current ?? retainedContainer.current;
    if (!container) return;
    retainedContainer.current = container;
    replacing.current = false;

    let dispose = () => {};
    let cancelled = false;
    scheduleMount(() => {
      if (cancelled) return;
      runWithOwner(owner, () => {
        dispose = createRoot((d) => {
          // The compiled subtree sets up after React committed this host, so a
          // thenable thrown here — a `lazy` loader, a `use(promise)` — has no
          // React render to suspend and, with no compiled Suspense between it
          // and the seam, no catcher either. This is that catcher: the same
          // register/settle protocol the runtime's Suspense runs, with React's
          // boundary as the thing that shows the fallback and hides the host.
          // React hides by tearing this layout effect down, which disposes
          // the attempt; the gate it holds settles once every sink has, and
          // the effect's replay on reveal rebuilds the subtree with the
          // thenables resolved.
          let contentEffect: unknown = null;
          let revealed = false;
          let pendingCount = 0;
          let gate: PromiseLike<unknown> | null = null;
          let releaseGate: (() => void) | null = null;
          const waiting = new Map<object, Set<unknown>>();
          const register = (thenable: PromiseLike<unknown>, node: unknown) => {
            const key = thenable as object;
            const nodes = waiting.get(key);
            if (nodes) {
              nodes.add(node);
              return;
            }
            const targets = new Set([node]);
            waiting.set(key, targets);
            const transition = isTransitionCommit();
            const priority = captureTransitionState();
            // After reveal, a Transition keeps the content visible and retries
            // in its own priority once settled, as under a compiled boundary.
            const preserve = revealed && transition;
            if (!preserve && pendingCount++ === 0) {
              // One gate per episode: React holds a single thenable, and it
              // must not settle until every sink that suspended has.
              const episode = new Promise<void>((resolve) => (releaseGate = resolve));
              gate = episode;
              setSuspended(episode);
            }
            const settle = () => {
              waiting.delete(key);
              batch(() => {
                // A disposed attempt has nothing to retry, but React is still
                // waiting on the gate and must be released to replay the mount.
                if (!cancelled) {
                  // Before the first reveal, an incomplete render commits
                  // nothing and the retry re-creates the content from scratch.
                  if (revealed) {
                    for (const target of targets) retryNode(target, priority);
                  } else {
                    retryNode(contentEffect, priority);
                  }
                }
                if (!preserve && --pendingCount === 0) {
                  const finished = gate;
                  gate = null;
                  releaseGate?.();
                  releaseGate = null;
                  setSuspended((current) => (current === finished ? null : current));
                }
              });
            };
            thenable.then(settle, settle);
            if (transition) trackTransitionThenable(thenable);
          };
          scope(() => {
            setContext(REACT_HOST, hostApi);
            setContext(REACT_CONTEXT_SEAM, seam.current!.seam);
            setCatcher((thrown, node) => {
              if (!isThenable(thrown)) return false;
              register(thrown, node);
              return true;
            });
            // One tracked evaluation per change: a conditional in island
            // children must re-render when its condition changes, exactly as
            // it would under a compiled parent. Children that resolve to
            // foreign descriptors are composed by React instead — a slot that
            // starts out composed stays composed, since its DOM container is
            // no longer in the React tree.
            let composedChildren = false;
            const build = () =>
              insert(container, () => {
                contentEffect = getOwner();
                return scope(() => {
                  const root = getOwner();
                  const produced = accessor();
                  if (pendingCount === 0) revealed = true;
                  if (!revealed) {
                    // A nested sink suspended while this content was being
                    // built: commit nothing, as React does, and let the retry
                    // rebuild it once the thenable settles.
                    disposeOwner(root);
                    return null;
                  }
                  if (!composedChildren && containsDescriptor(produced)) composedChildren = true;
                  if (!composedChildren) return produced as any;
                  // Compiled providers standing between this seam and here are
                  // re-provided; those above it React already has.
                  setComposed(withContexts(toReactNode(produced, owner), compiledContexts()));
                  return null;
                });
              });
            // Markup already inside the host is what a server render of this
            // same subtree left there, so adopt it rather than build a second
            // copy over the top of it.
            if (container.firstChild) {
              const adopt = claimContainer(container);
              batch(() => adopt(build));
            } else {
              batch(build);
            }
            if (!composedChildren) setComposed(undefined);
            commitEffects();
          });
          return d;
        });
      });
    });
    return () => {
      cancelled = true;
      replacing.current = latestAccessor.current !== accessor;
      // React Strict Mode replays layout effects without removing this host.
      // Disposing tears down the graph; clear its imperative DOM before the
      // replay mounts a fresh compiled subtree into the same container.
      // Layout cleanup runs now, inside React's layout phase; deferred passive
      // cleanup lands after React's own passive cleanup, as in one React tree.
      const release = holdFlush();
      batch(() => {
        dispose();
        container.replaceChildren();
      });
      queueMicrotask(release);
    };
  }, [accessor, hostApi, owner, serverAccessor]);

  // Thrown from render, where React's Suspense can see it. The host below has
  // already committed, so React hides it in place and reveals it on settle;
  // the compiled retry has run by then, because the gate settles after it.
  if (suspended) React.use(suspended);

  return React.createElement(
    React.Fragment,
    null,
    projected ?? composed ?? host,
    ...seam.current.taps().map((context, i) =>
      React.createElement(ContextTap, { key: `ctx${i}`, context, publish: seam.current!.publish }),
    ),
    ...nested.map((entry) => React.createElement(React.Fragment, { key: entry.key }, entry.element)),
  );
}

/** True when a compiled value is (or contains) a foreign island descriptor. */
function containsDescriptor(value: unknown): boolean {
  if (isIslandDescriptor(value)) return true;
  if (Array.isArray(value)) return value.some(containsDescriptor);
  return false;
}


/* ------------------------------------------------------------------ */
/* React -> fine-grained                                               */
/* ------------------------------------------------------------------ */

/**
 * Wraps a compiled component so a React parent can render it. Each prop
 * becomes a signal written on every React render, so the compiled subtree
 * keeps updating fine-grained even though its parent re-renders wholesale.
 * The body renders through ReactiveChildren, so hook islands it creates are
 * hosted in this React tree (context flows) with two-phase setup.
 */
export function bridge<P extends Record<string, any>>(Compiled: (props: any) => unknown): React.FC<P> {
  const Native = nativeBridge<P>(Compiled);
  return function Bridged(props: P) {
    const server = useRenderingOnServer();
    const hydrating = React.useRef(server);
    return !hydrating.current && !!(Compiled as any)[PREPARE_COMPONENT]
      ? React.createElement(preparedChild(Compiled), { inputs: props, embedded: false })
      : React.createElement(Native, props);
  };
}

function PreparedCall({ component, inputs, parentOwner }: { component: (props: any) => unknown; inputs: Record<string, unknown>; parentOwner: unknown }) {
  return React.createElement(preparedChild(component), { inputs, parentOwner });
}
registerComponentPreparation((component, props) => {
  const parentOwner = getOwner();
  return island(PreparedCall, {
    component: () => component,
    parentOwner: () => parentOwner,
    inputs: () => Object.fromEntries(Object.keys(props).map((key) => [key, isHandler(key) || key === "children" ? props[key] : readInput(props[key])])),
  });
});

type RenderSnapshot = ReturnType<typeof prepareSourceSnapshot>;
let preparingHooks: { arguments: Array<() => unknown[]>; calls: Array<(snapshot: RenderSnapshot) => void>; renderHooks: boolean } | null = null;
function prepareHookCall<T>(read: () => T, dependencies: () => unknown[], equals?: false): Accessor<T> {
  const result = source(read(), {equals});
  preparingHooks!.arguments.push(dependencies);
  preparingHooks!.calls.push((snapshot) => snapshot.set(result, snapshot.run(read)));
  return () => readSource(result);
}
registerHookArgumentPreparation((read, dependencies, memoized) => {
  if (!preparingHooks?.renderHooks) return null;
  // React Compiler compares captures with ===; useMemo uses Object.is.
  return prepareHookCall(() => memoized
    ? React.useMemo(read, dependencies().map(value => value !== value ? {} : value === 0 ? 0 : value))
    : read(), dependencies);
});

interface PreparedInstanceState {
  render: () => unknown;
  native?: () => unknown;
  mount?: (host: Element) => unknown;
  tag?: string;
  nativeOwner?: unknown;
  nativeHost?: HTMLElement;
  owner: unknown;
  calls: Array<(snapshot: RenderSnapshot) => void>;
  sources: Map<string, Source<unknown>>;
  keys: Source<number>;
  latest: Record<string, unknown>;
  commit: () => void;
  dispose: () => void;
  publishing: boolean;
  revision: number;
}

let preparingInputs: { state: PreparedInstanceState; inputs: Record<string, unknown>; snapshot: RenderSnapshot } | null = null;
function withPreparedInputs<T>(state: PreparedInstanceState, inputs: Record<string, unknown>, snapshot: RenderSnapshot, read: () => T): T {
  const previous = preparingInputs;
  preparingInputs = { state, inputs, snapshot };
  try { return read(); }
  finally { preparingInputs = previous; }
}

let preparedRefresh: RefreshRuntime | null = null;
/** Installed by the development server, never by a production import. */
export function registerPreparedRefresh(runtime: RefreshRuntime | null): void {
  preparedRefresh = runtime;
}

interface PreparedInputs {
  inputs: Record<string, unknown>;
  parentOwner?: unknown;
  embedded?: boolean;
  reactInputs?: boolean;
}
function preparedSignature(component: Function, visited = new Set<Function>()): string {
  if (visited.has(component)) return "";
  visited.add(component);
  const preparation = (component as any)[PREPARE_COMPONENT] as ComponentPreparation;
  // Native eligibility changes whether argument preparation calls React hooks.
  return JSON.stringify([needsPreparation(component) || !canMountNative(component), preparation.signature, preparation.dependencies()
    .filter((dependency) => (dependency as any)[PREPARE_COMPONENT] && !(dependency as any)[PREPARE_COMPONENT].setup)
    .map((dependency) => preparedSignature(dependency, visited))]);
}

let nextPreparedFamily = 0;
const preparedChildren = new WeakMap<Function, React.FC<PreparedInputs>>();
function preparedChild(component: (props: any) => unknown) {
  let Child = preparedChildren.get(component);
  if (!Child) {
    const family = `react-fgr:prepared:${nextPreparedFamily++}`;
    let revision = hotExportRevision(component);
    const renderer = () => {
      const generation = revision;
      function PreparedRender(props: PreparedInputs) {
        return usePreparedInstance({...props, component, revision: generation});
      }
      if (preparedRefresh) {
        preparedRefresh.register(PreparedRender, family);
        preparedRefresh.setSignature(PreparedRender, preparedSignature(component));
      }
      return PreparedRender;
    };
    let Render = renderer();
    const subscribe = (notify: () => void) => subscribeHotExport(component, () => {
      const next = hotExportRevision(component);
      if (revision !== next) {
        revision = next;
        Render = renderer();
        // Refresh retains the real instance fiber and its React descendants,
        // while replaying hook Effects as on an ordinary React source edit.
        if (preparedRefresh) preparedRefresh.performReactRefresh();
      }
      if (!preparedRefresh) {
        // Remount before releasing graph work queued by insertion effects.
        const release = holdFlush();
        try { flushSync(notify); }
        finally { release(); }
      }
    });
    Child = function PreparedChild(props) {
      React.useSyncExternalStore(subscribe, () => revision, () => revision);
      return React.createElement(Render, props);
    };
    preparedChildren.set(component, Child);
  }
  return Child;
}

class PreparedErrorBoundary extends React.Component<{
  children?: React.ReactNode;
  fallback?: React.ReactNode | (() => React.ReactNode);
  onError?: (error: unknown) => void;
}, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) { this.props.onError?.(error); }
  render() {
    return this.state.failed
      ? typeof this.props.fallback === "function" ? this.props.fallback() : this.props.fallback
      : this.props.children;
  }
}

function usePreparedView(owner: unknown, view: () => React.ReactNode): React.ReactNode {
  const rendered = runWithOwner(owner, () => prepareCommitEffects(() => createRoot((dispose) => ({
    value: view(), dispose, owner: getOwner(),
  }))));
  React.useInsertionEffect(() => () => queueMicrotask(rendered.result.dispose), [rendered]);
  React.useLayoutEffect(() => {
    rendered.commit();
    revealOwner(rendered.result.owner);
    return () => hideOwner(rendered.result.owner);
  });
  return rendered.result.value;
}

function PreparedBoundaryContent({owner, content, pending, onReveal}: {
  owner: unknown; content: unknown[]; pending?: Promise<void> | null; onReveal?: () => void;
}) {
  if (pending) throw pending;
  React.useLayoutEffect(() => { onReveal?.(); }, [onReveal]);
  return usePreparedView(owner, () => React.createElement(React.Fragment, null, ...content.map((child) => preparedReactNode(child, owner))));
}

function useBoundaryOwner(parentOwner: unknown, catchError: (error: unknown, node: unknown) => boolean): unknown {
  const latest = React.useRef(catchError);
  const boundary = React.useMemo(() => runWithOwner(parentOwner, () => prepareCommitEffects(() => createRoot((dispose) => {
    setCatcher((error, node) => latest.current(error, node));
    return {owner: getOwner(), dispose};
  }))), []);
  React.useInsertionEffect(() => { latest.current = catchError; reparentOwner(boundary.result.owner, parentOwner); });
  React.useInsertionEffect(() => () => queueMicrotask(boundary.result.dispose), [boundary]);
  React.useLayoutEffect(() => { boundary.commit(); }, [boundary]);
  return boundary.result.owner;
}

function PreparedBoundary({parentOwner, content, ...props}: {
  parentOwner: unknown;
  content: unknown[];
  fallback?: React.ReactNode | (() => React.ReactNode);
  onError?: (error: unknown) => void;
}) {
  const [failed, setFailed] = React.useState(false);
  const owner = useBoundaryOwner(parentOwner, (error) => {
    if (isThenable(error)) return false;
    props.onError?.(error);
    setFailed(true);
    return true;
  });
  const fallback = () => typeof props.fallback === "function" ? props.fallback() : props.fallback;
  return React.createElement(PreparedErrorBoundary, props, failed ? fallback()
    : React.createElement(PreparedBoundaryContent, {owner, content}));
}

function PreparedSuspense({parentOwner, content, fallback}: {parentOwner: unknown; content: unknown[]; fallback?: React.ReactNode}) {
  const [pending, setPending] = React.useState<Promise<void> | null>(null);
  const revealed = React.useRef(false);
  const onReveal = React.useCallback(() => { revealed.current = true; }, []);
  const register = React.useMemo(() => {
    const waiting = new Map<PromiseLike<unknown>, Set<unknown>>();
    let count = 0;
    let gate: Promise<void> | null = null;
    let release: (() => void) | undefined;
    return (thenable: PromiseLike<unknown>, node: unknown) => {
      const existing = waiting.get(thenable);
      if (existing) { existing.add(node); return; }
      const targets = new Set([node]);
      waiting.set(thenable, targets);
      const priority = captureTransitionState();
      const transition = isTransitionCommit();
      const preserve = revealed.current && transition;
      if (!preserve && count++ === 0) {
        gate = new Promise<void>(resolve => { release = resolve; });
        setPending(gate);
      }
      const settle = () => {
        waiting.delete(thenable);
        batch(() => {
          for (const target of targets) retryNode(target, priority);
          if (!preserve && --count === 0) {
            const finished = gate;
            gate = null;
            release?.();
            setPending(current => current === finished ? null : current);
          }
        });
      };
      thenable.then(settle, settle);
      if (transition) trackTransitionThenable(thenable);
    };
  }, []);
  const owner = useBoundaryOwner(parentOwner, (error, node) => {
    if (!isThenable(error)) return false;
    register(error, node);
    return true;
  });
  return React.createElement(React.Suspense, {fallback}, React.createElement(PreparedBoundaryContent, {owner, content, pending, onReveal}));
}

const nativeChildren = new WeakMap<Function, React.FC<any>>();
const providerTemplate = React.createContext(null);
const providers = new WeakMap<object, React.Provider<unknown>>();
function reactProvider(context: React.Context<unknown>): React.Provider<unknown> {
  if (context.Provider !== context || providerTemplate.Provider === providerTemplate) return context.Provider;
  let provider = providers.get(context);
  if (!provider) {
    // Native contexts use React 19's identity. React 18 needs its distinct
    // provider wrapper, pointing at the same context read by useContext.
    provider = { ...providerTemplate.Provider, _context: context } as unknown as React.Provider<unknown>;
    providers.set(context, provider);
  }
  return provider;
}
const reactPropNames = new Map(Object.entries(ATTRIBUTE_NAMES)
  .filter(([prop]) => prop !== "defaultValue" && prop !== "defaultChecked")
  .map(([prop, attribute]) => [attribute, prop]));
function preparedRenderProp(callback: (...args: unknown[]) => unknown, owner: unknown) {
  const captured = preparingInputs;
  return renderProp((...args: unknown[]) => {
    const render = () => preparedReactNode(callback(...args), owner);
    return captured ? withPreparedInputs(captured.state, captured.inputs, captured.snapshot, () => captured.snapshot.run(render)) : render();
  });
}
function preparedReactNode(value: unknown, owner: unknown): React.ReactNode {
  if (React.isValidElement(value)) return value;
  if (Array.isArray(value)) return React.Children.toArray(value.map((child) => preparedReactNode(child, owner)));
  if (typeof value === "function") {
    if ((value as any)[RENDER_PROP]) return preparedRenderProp(value as (...args: unknown[]) => unknown, owner) as any;
    return preparedReactNode(value(), owner);
  }
  if (!value || typeof value !== "object") return value as React.ReactNode;
  if (!(PREPARED_VIEW in value)) return toReactNode(value, owner);
  const view = value as PreparedView;
  const compiled = view.kind === "component" && !!(view.target as any)[PREPARE_COMPONENT];
  const props: Record<string, any> = { ...view.props };
  let reactInputs = false;
  for (const [key, prop] of Object.entries(props)) {
    if (typeof prop === "function" && (prop as any)[RENDER_PROP]) {
      reactInputs = true;
      props[key] = preparedRenderProp(prop, owner);
    } else if (typeof prop === "function" && (prop as any)[JSX_PROP]) {
      reactInputs = true;
      const node = preparedReactNode(prop(), owner);
      // Keep provenance, including null JSX, across compiled forwarding hops.
      props[key] = compiled ? jsxProp(() => node) : node;
    }
  }
  if (view.kind === "runtime" && view.target === "ErrorBoundary") {
    return React.createElement(PreparedBoundary, {...props, parentOwner: owner, content: view.children ?? []});
  }
  if (view.kind === "runtime" && view.target === "Suspense") {
    return React.createElement(PreparedSuspense, {...props, parentOwner: owner, content: view.children ?? []});
  }
  const children = view.children?.map((child) => preparedReactNode(child, owner));
  if (view.kind === "fragment") return React.createElement(React.Fragment, props, ...children ?? []);
  if (view.kind === "provider") return React.createElement(reactProvider(view.target as React.Context<unknown>), props as { value: unknown }, ...children ?? []);
  if (view.kind === "runtime") {
    if (view.target === "Portal") return createPortal(children, props.target ?? document.body);
  }
  if (view.kind === "component") {
    const component = view.target as (props: any) => unknown;
    if (children?.length) props.children = children.length === 1 ? children[0] : children;
    if ((component as any)[PREPARE_COMPONENT]) return React.createElement(preparedChild(component), { key: props.key, inputs: props, parentOwner: owner, reactInputs });
    let Native = nativeChildren.get(component);
    if (!Native) { Native = nativeBridge(component); nativeChildren.set(component, Native); }
    return React.createElement(Native, props);
  }
  if (view.kind === "element") {
    for (const key of Object.keys(props)) {
      const name = reactPropNames.get(key);
      if (name && name !== key) { props[name] = props[key]; delete props[key]; }
    }
  }
  return React.createElement(view.target as any, props, ...children ?? []);
}

/** One real React fiber for each prepared compiled instance, including keyed children. */
function usePreparedInstance({ component, inputs, parentOwner, embedded = true, reactInputs = false, revision }: {
  component: (props: any) => unknown;
  inputs: Record<string, unknown>;
  parentOwner?: unknown;
  embedded?: boolean;
  reactInputs?: boolean;
  revision: number;
}) {
  const store = React.useMemo(() => {
    let revision = 0;
    const listeners = new Set<() => void>();
    return {
      snapshot: () => revision,
      subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
      notify() { revision++; for (const listener of listeners) listener(); },
    };
  }, []);
  React.useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const cell = React.useRef<PreparedInstanceState | null>(null);
  const seam = React.useRef<ContextSeam | null>(null);
  seam.current ||= contextSeam(() => {});
  seam.current.capture();
  const metadata = component as any;
  const contexts: Context<unknown>[] = [...metadata[BRIDGE_CONTEXTS] ?? [], ...(metadata[BRIDGE_CONTEXT_PROPS] ?? []).map((key: string) => inputs[key])];
  for (const context of contexts) seam.current.seed(context, React.useContext(context as any));
  let current = cell.current?.revision === revision ? cell.current : null;
  const draft = prepareSourceSnapshot();
  seam.current.stage((source, value) => draft.set(source, value));
  // This runs before opaque insertion/layout effects, while publication remains commit-only.
  React.useInsertionEffect(() => {
    if (!current) return;
    reparentOwner(current.owner, parentOwner ?? null);
    current.publishing = true;
    current.latest = inputs;
    try { draft.commit(); }
    finally { current.publishing = false; }
  });
  if (!current) {
    const hookArguments: Array<() => unknown[]> = [];
    const nativeEffects: Array<() => void> = [];
    // Projected descendants share React’s cleanup/setup ordering with their parent.
    const nativeEligible = !reactInputs && canMountNative(component, !!parentOwner);
    const renderHooks = needsPreparation(component) || !nativeEligible;
    const sources = new Map<string, Source<unknown>>();
    const state: PreparedInstanceState = {
      render: () => null, owner: null, calls: [], sources, keys: source(0), latest: inputs,
      commit: () => {}, dispose: () => {}, publishing: false, revision,
    };
    const activeInputs = () => preparingInputs?.state === state ? preparingInputs.inputs : state.latest;
    const keys = () => { readSource(state.keys); return activeInputs(); };
    const props = new Proxy({}, {
      get(_target, key) {
        if (typeof key !== "string") return undefined;
        let value = sources.get(key);
        if (!value) {
          value = source(state.latest[key]);
          sources.set(key, value);
          if (preparingInputs?.state === state) preparingInputs.snapshot.set(value, preparingInputs.inputs[key]);
        }
        return isHandler(key) ? readSource(value) : value;
      },
      ownKeys: () => Reflect.ownKeys(keys()),
      has: (_target, key) => Object.hasOwn(keys(), key),
      getOwnPropertyDescriptor: (_target, key) => Object.hasOwn(keys(), key) ? { enumerable: true, configurable: true } : undefined,
    });
    const previous = preparingHooks;
    preparingHooks = { arguments: hookArguments, calls: state.calls, renderHooks };
    try {
      const graph = runWithOwner(parentOwner ?? null, () => prepareCommitEffects(() => createRoot((dispose) => {
        state.dispose = dispose;
        state.owner = getOwner();
        setHotRoot(component);
        setContext(REACT_CONTEXT_SEAM, seam.current!.seam);
        const setup = withEffectPreparation((fn, phase, tracked, dependencies) => {
          const effect = phase === "insertion" ? React.useInsertionEffect : phase === "layout" ? React.useLayoutEffect : React.useEffect;
          const register = () => effect(() => runWithOwner(state.owner, () => createRoot((dispose) => {
            if (state.native) {
              const nativeEffect = phase === "insertion" ? insertionEffect : phase === "layout" ? layoutEffect : passiveEffect;
              nativeEffect(fn, tracked, dependencies);
              commitEffects();
            } else {
              const cleanup = fn();
              if (typeof cleanup === "function") onCleanup(cleanup as () => void);
              detachOwner(getOwner());
            }
            return dispose;
          })), state.native ? [] : tracked ? dependencies?.map((read) => read()) : []);
          if (renderHooks) register();
          else nativeEffects.push(register);
          state.calls.push((snapshot) => snapshot.run(register));
        }, () => withPreparedInputs(state, inputs, draft, () => (metadata[PREPARE_COMPONENT] as ComponentPreparation).setup(props)));
        state.render = setup.view;
        if (nativeEligible && (!embedded || setup.mount)) {
          state.native = setup.native;
          if (embedded) { state.mount = setup.mount; state.tag = setup.tag; }
        }
        for (const register of nativeEffects) register();
        let first = true;
        if (!state.native) effectOwned(() => {
          trackPreparedSources();
          setup.track();
          for (const value of sources.values()) readSource(value);
          for (const read of hookArguments) read();
          if (first) first = false;
          else if (!state.publishing) store.notify();
        });
      })));
      state.commit = graph.commit;
      current = cell.current = state;
    } finally { preparingHooks = previous; }
  } else {
    for (const [key, value] of current.sources) draft.set(value, inputs[key]);
    const before = Object.keys(current.latest);
    const after = Object.keys(inputs);
    if (before.length !== after.length || before.some((key, index) => key !== after[index])) draft.set(current.keys, untrack(() => readSource(current!.keys)) + 1);
    withPreparedInputs(current, inputs, draft, () => { for (const call of current!.calls) call(draft); });
  }
  const state = current;
  // Refs belong to the host nodes below this fiber; React attaches them before these effects.
  // Suspense disconnects layout effects while retaining the fiber. Insertion
  // cleanup owns final disposal, after React has run its own effect cleanups.
  // Native host refs already disconnect/reconnect their visible graph.
  React.useInsertionEffect(() => () => {
    state.publishing = true;
    queueMicrotask(state.dispose);
  }, [state]);
  React.useLayoutEffect(() => { state.commit(); }, [state]);
  const nativeHost = React.useMemo(() => {
    const attach = (node: HTMLElement | null) => {
      if (!node || !state.native) {
        if (state.nativeOwner) hideOwner(state.nativeOwner);
        return;
      }
      if (!state.nativeHost) {
        state.nativeHost = node;
        runWithOwner(state.owner, () => createRoot(() => {
          state.nativeOwner = getOwner();
          batch(() => state.mount ? state.mount(node) : insert(node, state.native! as () => Child));
        }));
        state.commit();
      } else {
        revealOwner(state.nativeOwner);
        if (node !== state.nativeHost) {
          node.replaceChildren(...state.nativeHost.childNodes);
          state.nativeHost = node;
        }
      }
      commitEffects();
    };
    return state.tag ? React.createElement(state.tag, {ref: attach}) : serverHost(attach, "");
  }, [state]);
  return usePreparedView(state.owner, () => {
    if (state.native) return nativeHost;
    const view = withPreparedInputs(state, inputs, draft, () => draft.run(() => preparedReactNode(state.render(), state.owner)));
    let first = true;
    // Track the actual render's reads, including module sources, without
    // evaluating authored JSX again. The first commit also checks for tearing.
    layoutEffect(() => {
      const changed = draft.track();
      if (first) { first = false; if (!changed) return; }
      if (!state.publishing) store.notify();
    });
    return view;
  });
}

function nativeBridge<P extends Record<string, any>>(Compiled: (props: any) => unknown): React.FC<P> {
  const subscribe = (listener: () => void) => subscribeHotExport(Compiled, listener);
  const getHotRevision = () => hotExportRevision(Compiled);

  return function Bridged(props: P) {
    const hotRevision = React.useSyncExternalStore(subscribe, getHotRevision, getHotRevision);
    const state = React.useRef<BridgeState<P> | null>(null);
    if (!state.current) state.current = createBridgeState<P>(props);
    const current = state.current;
    const metadata = Compiled as typeof Compiled & {
      [BRIDGE_CONTEXTS]?: Context<unknown>[];
      [BRIDGE_CONTEXT_PROPS]?: string[];
    };
    const contexts = [
      ...(metadata[BRIDGE_CONTEXTS] ?? []),
      ...(metadata[BRIDGE_CONTEXT_PROPS] ?? []).map((key) => (props as Record<string, unknown>)[key] as Context<unknown>),
    ];
    // The metadata list is fixed for this compiled function, so ordinary
    // useContext obeys hook ordering and keeps the React 18 peer contract.
    const contextSeeds = contexts.map((context) =>
      [context, React.useContext(context as unknown as React.Context<unknown>)] as const,
    );
    // The latest React props, read by handler forwarders and by any prop the
    // compiled child first touches after mount.
    React.useInsertionEffect(() => {
      current.latest = props;
    });

    // Every prop the child has read so far is a source; the commit writes the
    // new value (or `undefined` for a prop the parent stopped passing). When
    // something enumerated the props (a forwarded rest spread), a changed key
    // set bumps the keys tick so the enumeration re-runs.
    // Publish only from the commit, but before the scheduled compiled setup.
    // An abandoned render cannot seed the slot with children it never committed.
    React.useLayoutEffect(() => {
      current.publishChildren((props as Record<string, unknown>).children as React.ReactNode);
    });
    React.useEffect(() => {
      batch(() => {
        for (const [key, propSource] of current.signals) writeSourceValue(propSource, (props as any)[key]);
        if (current.keys) {
          const next = Object.keys(props);
          const before = current.lastKeys;
          if (!before || before.length !== next.length || next.some((key, index) => key !== before[index])) {
            current.lastKeys = next;
            writeSourceValue(current.keys, untrack(() => readSource(current.keys!)) + 1);
          }
        }
      });
    });

    // Fast Refresh re-runs the module and re-renders this fiber with a *new*
    // `Compiled` in the closure — with no hot registry (Next; webpack and
    // Turbopack both) that identity change is the only signal an edit
    // happened. Memoizing on it, and keying on it, is what makes the edit
    // apply: the accessor stops closing over the old function and the compiled
    // subtree remounts, same semantics as the Vite HMR path.
    const swap = React.useRef({ fn: Compiled, generation: 0 });
    if (swap.current.fn !== Compiled) swap.current = { fn: Compiled, generation: swap.current.generation + 1 };
    const generation = swap.current.generation;

    const owner = React.useMemo(() => getOwner(), []);
    const accessor = React.useMemo(
      () => () => {
        setHotRoot(Compiled);
        return untrack(() => Compiled(current.bridged));
      },
      [generation, hotRevision],
    );
    const serverAccessor = React.useMemo(
      () => () => {
        setHotRoot(Compiled);
        return untrack(() => Compiled(current.projected));
      },
      [generation, hotRevision],
    );

    if ((Compiled as typeof Compiled & { [OUTER_COMPOSABLE]?: boolean })[OUTER_COMPOSABLE]) {
      const composedProps: Record<string, unknown> = {};
      for (const key of Object.keys(props)) {
        if (key === "children") {
          const children = () => props.children;
          (children as any)[FOREIGN_VIEW] = true;
          composedProps.children = children;
        } else if (isHandler(key)) {
          composedProps[key] = (props as any)[key];
        } else {
          composedProps[key] = () => (props as any)[key];
        }
      }
      const descriptor = untrack(() => Compiled(composedProps));
      markOuterComposableChildren(descriptor);
      const descriptorOwner = isIslandDescriptor(descriptor) ? descriptor.owner : owner;
      return withContexts(toReactNode(descriptor, descriptorOwner), compiledContexts(descriptorOwner)) as React.ReactElement;
    }

    // The client portal mounts only after ReactiveChildren commits and compiled
    // placement reads childHost. React's hydration walker has finished by then,
    // so the portal cannot claim the parent's next DOM cursor. On the server no
    // portal mounts; the childHost read still uses the legacy child renderer.
    const projectsReactSlot =
      props.children !== undefined &&
      !!(Compiled as typeof Compiled & { [REACT_OWNED_SLOT]?: boolean })[REACT_OWNED_SLOT];
    const serverRender = bridgeServerHtml();
    current.serverChildren = !projectsReactSlot && props.children !== undefined && serverRender ? props.children : undefined;

    return React.createElement(ReactiveChildren, {
      accessor,
      owner,
      contextSeeds,
      ...(projectsReactSlot ? { serverAccessor } : {}),
    });
  };
}

/**
 * The portal's first commit replaces the slot's server-rendered children with
 * React's own. The server copy was markup only — no handlers, no state — and
 * a portal appends rather than adopts, so leaving it would duplicate the
 * children. The removal runs in a layout effect: after React's mutation,
 * before paint, so the swap is never visible.
 */
function AdoptedSlot({ state, children }: { state: { adopted?: ChildNode[] }; children?: React.ReactNode }) {
  React.useLayoutEffect(() => {
    const nodes = state.adopted;
    state.adopted = undefined;
    if (nodes) for (const node of nodes) node.remove();
  }, [state]);
  return children as React.ReactElement;
}

function ContextualSlot({
  frame,
  state,
  children,
}: {
  frame: CompiledContextFrame;
  state: BridgeSlotState;
  children?: React.ReactNode;
}) {
  React.useSyncExternalStore(frame.subscribe, frame.snapshot, frame.snapshot);
  return withContexts(
    React.createElement(AdoptedSlot, { state }, children),
    frame.entries,
    frame.values(),
  ) as React.ReactElement;
}

function HostedSlot({
  frame,
  state,
  target,
}: {
  frame: CompiledContextFrame;
  state: BridgeSlotState;
  target: HTMLElement;
}) {
  const children = React.useSyncExternalStore(
    state.subscribeChildren,
    state.childrenSnapshot,
    state.childrenSnapshot,
  );
  return createPortal(
    React.createElement(ContextualSlot, { frame, state }, children),
    target,
  );
}

function ProjectedBridgeChildren({ state }: { state: BridgeSlotState }) {
  return React.useSyncExternalStore(
    state.subscribeChildren,
    state.childrenSnapshot,
    state.childrenSnapshot,
  ) as React.ReactElement;
}

interface BridgeState<P> extends BridgeSlotState {
  latest: P;
  /** One source per prop the compiled child has read; created on first read. */
  signals: Map<string, Source<any>>;
  /**
   * Bumped when React's prop key set changes; created on first enumeration.
   * A rest-props record over the bridged props reads it while enumerating, so
   * a key the parent adds or removes wakes the spread that forwards it.
   */
  keys: Source<number> | null;
  /** The key set as of the last commit, to detect a change worth bumping. */
  lastKeys: string[] | null;
  /**
   * Where React's `children` are portalled for the compiled child to place.
   * Created on demand: a bridge that renders on a server has no document to
   * create it in, and a subtree with no React children never needs one.
   */
  readonly childHost: HTMLElement;
  slotUnmount: Mounted | null;
  slotHost: ReactHost | null;
  slotRetained: boolean;
  publishChildren: (children: React.ReactNode) => void;
  subscribeChildren: (listener: () => void) => () => void;
  childrenSnapshot: () => React.ReactNode;
  /** The props object handed to the compiled component. */
  bridged: Record<string, any>;
  /** Props used only by the outer server projection; children stay a React value. */
  projected: Record<string, any>;
  /**
   * Set only during a server render: the React children the compiled child's
   * `childHost` read must render into the slot, since no portal runs there.
   */
  serverChildren?: React.ReactNode;
  /**
   * The slot's server-rendered nodes, recorded when the host claims them at
   * hydration and removed when the portal's own children commit.
   */
  adopted?: ChildNode[];
}

/**
 * The bridged props object populates itself lazily: a compiled child reads a
 * prop through `readInput(props.x)` (or destructures it at setup), and the
 * first read of each key creates its source, so a prop the parent adds after
 * mount is still reactive from the moment the child asks for it. Handlers are
 * stable forwarders to the latest React prop, so a handler the parent removes
 * becomes a no-op and one it replaces calls the new implementation. Children
 * are a portal host the React parent fills.
 */
function createBridgeState<P extends Record<string, any>>(props: P): BridgeState<P> {
  let childHost: HTMLElement | null = null;
  let committedChildren = props.children as React.ReactNode;
  const childListeners = new Set<() => void>();
  const state: BridgeState<P> = {
    latest: props,
    signals: new Map(),
    get childHost() {
      if (!childHost) {
        // During hydration this read happens where the server wrote the slot,
        // so claim it — its server-rendered children stay visible until the
        // portal's own copy commits and `AdoptedSlot` removes them. Anywhere
        // else (client-only mount, a server render, a pre-adoption portal)
        // the host is fresh.
        const claimed = claimHost("fgr-slot") as HTMLElement | null;
        childHost = claimed ?? host("fgr-slot");
        warnOpaqueSelectors(childHost, "a bridge's React children");
        if (claimed) state.adopted = [...claimed.childNodes];
        if (state.serverChildren !== undefined) {
          const render = islandHtml();
          if (!render) {
            throw new Error(
              "react-fgr: server-rendering a bridge's React children needs react-dom/server. " +
                "Import `react-fgr/runtime/react-server` in the server entry.",
            );
          }
          childHost.appendChild(render(state.serverChildren));
        }
      }
      if (!bridgeServerHtml()) {
        const frame = compiledContextFrame(compiledContexts());
        const reactHost = getContext(REACT_HOST) as ReactHost | undefined;
        if (!reactHost) throw new Error("react-fgr: a bridge child slot was placed outside its React host");
        const element = React.createElement(HostedSlot, { frame, state, target: childHost });
        if (state.slotUnmount && state.slotHost === reactHost && state.slotUnmount.update) {
          state.slotUnmount.update(element);
        } else {
          state.slotUnmount?.();
          state.slotUnmount = reactHost.mount(element);
          state.slotHost = reactHost;
        }
        state.slotRetained = true;
        const mounted = state.slotUnmount;
        onCleanup(() => {
          if (state.slotUnmount !== mounted) return;
          if (!reactHost.replacing()) {
            mounted();
            state.slotUnmount = null;
            state.slotHost = null;
            state.slotRetained = false;
            return;
          }
          state.slotRetained = false;
          afterScheduledMounts(() => {
            if (state.slotUnmount !== mounted || state.slotRetained) return;
            mounted();
            state.slotUnmount = null;
            state.slotHost = null;
          });
        });
      }
      return childHost;
    },
    bridged: {},
    projected: {},
    keys: null,
    lastKeys: null,
    slotUnmount: null,
    slotHost: null,
    slotRetained: false,
    publishChildren(children) {
      if (Object.is(committedChildren, children)) return;
      committedChildren = children;
      for (const listener of childListeners) listener();
    },
    subscribeChildren(listener) {
      childListeners.add(listener);
      return () => childListeners.delete(listener);
    },
    childrenSnapshot: () => committedChildren,
  };
  const handlers = new Map<string, (...args: any[]) => any>();
  // Enumeration (a rest-props record spreading the bridged props) subscribes
  // to the keys tick, so a prop the React parent adds or removes reaches the
  // spread that forwards it even though no per-key source changed.
  const touchKeys = () => {
    if (!state.keys) state.keys = source(0);
    readSource(state.keys);
  };
  state.bridged = new Proxy(Object.create(null) as Record<string, any>, {
    get(_target, key) {
      if (typeof key !== "string") return undefined;
      if (key === "children") return () => state.childHost;
      if (isHandler(key)) {
        let forwarder = handlers.get(key);
        if (!forwarder) {
          forwarder = (...args: any[]) => (state.latest as any)[key]?.(...args);
          handlers.set(key, forwarder);
        }
        return forwarder;
      }
      let propSource = state.signals.get(key);
      if (!propSource) {
        propSource = source((state.latest as any)[key]);
        state.signals.set(key, propSource);
      }
      return propSource;
    },
    has(_target, key) {
      if (typeof key !== "string") return false;
      touchKeys();
      return Object.hasOwn(state.latest as object, key);
    },
    ownKeys() {
      touchKeys();
      return Reflect.ownKeys(state.latest as object);
    },
    getOwnPropertyDescriptor(_target, key) {
      if (typeof key !== "string") return undefined;
      touchKeys();
      if (!Object.hasOwn(state.latest as object, key)) return undefined;
      return { configurable: true, enumerable: true, value: undefined };
    },
  });
  const projectedChildren = () => island(ProjectedBridgeChildren, { state });
  state.projected = new Proxy(state.bridged, {
    get(target, key, receiver) {
      if (key === "children") return projectedChildren;
      return Reflect.get(target, key, receiver);
    },
  });
  return state;
}

/* ------------------------------------------------------------------ */
/* Hook island: any React hook, unmodified, as a signal                */
/* ------------------------------------------------------------------ */

/**
 * Runs a foreign React hook inside a hidden React root and publishes its
 * result as a signal in the reactive graph. Reactive arguments are read in an
 * effect; each change re-renders the host, which re-runs the hook — the same
 * cost model React itself pays for that hook. This is the universal fallback
 * for a hook whose reactive shape the compiler cannot know: it turns
 * "unsupported" into "slower".
 *
 * A raw (non-function) argument is passed through as-is; an accessor is read
 * live. Handler-shaped arguments (functions taking parameters) are passed
 * through untouched.
 */
/* ------------------------------------------------------------------ */
/* The opposite seam: a compiled hook called by React code             */
/* ------------------------------------------------------------------ */

/** The reactive roles of a compiled hook's return, from its emitted manifest. */
export interface CompiledHookShape {
  shape: "object" | "array" | "value";
  fields: Record<string, "accessor" | "setter" | "value">;
  rest?: "accessor" | "setter" | "value";
}

function eachAccessorField(value: unknown, signature: CompiledHookShape, read: (accessor: () => unknown) => void): void {
  if (signature.shape === "value") {
    if (signature.fields.value === "accessor" && typeof value === "function") read(value as () => unknown);
    return;
  }
  if (value === null || typeof value !== "object") return;
  for (const key of Object.keys(value)) {
    const role = signature.fields[key] ?? signature.rest ?? "value";
    const field = (value as Record<string, unknown>)[key];
    if (role === "accessor" && typeof field === "function") read(field as () => unknown);
  }
}

function unwrapCompiledHook<T>(value: T, signature: CompiledHookShape): T {
  const unwrap = (field: unknown, role: string) =>
    role === "accessor" && typeof field === "function" ? (field as () => unknown)() : field;
  if (signature.shape === "value") return unwrap(value, signature.fields.value ?? "value") as T;
  if (signature.shape === "array" && Array.isArray(value)) {
    return value.map((item, index) => unwrap(item, signature.fields[String(index)] ?? signature.rest ?? "value")) as T;
  }
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    out[key] = unwrap((value as Record<string, unknown>)[key], signature.fields[key] ?? signature.rest ?? "value");
  }
  return out as T;
}

interface CompiledHookCell<T> {
  value: T;
  sources: Source<unknown>[];
  dispose: () => void;
  retained: boolean;
}

/**
 * Runs a compiled hook under React's lifecycle, for a React unit that calls a
 * sibling the compiler lowered. The convention seam is real: the compiled
 * hook takes and returns accessors, and React code destructuring that shape
 * would read functions where it expects values (the ninth field crash — a
 * truthy `isActive` accessor walked a React component past its `return null`
 * guard into `document` during prerender). This adapter owns the seam: the
 * hook's graph lives in its own root, arguments arrive through per-argument
 * sources refreshed after each commit, reactive outputs re-render the React
 * caller, and the value the caller sees is unwrapped to plain data by the
 * hook's manifest roles.
 */
export function useCompiledHook<T>(hook: (...args: unknown[]) => T, args: unknown[], signature: CompiledHookShape): T {
  // One server pass, values only: run, read, dispose. Effects never start on
  // the server, so the throwaway root holds nothing.
  if (isServerRendering() || typeof document === "undefined") {
    let out!: T;
    createRoot((dispose) => {
      const value = untrack(() => hook(...args.map((argument) => () => argument)));
      out = unwrapCompiledHook(value, signature);
      dispose();
    });
    return out;
  }

  const [, force] = React.useReducer((n: number) => n + 1, 0);
  const cell = React.useRef<CompiledHookCell<T> | null>(null);
  if (!cell.current) {
    const sources = args.map((argument) => source(argument));
    let value!: T;
    let dispose!: () => void;
    createRoot((disposeRoot) => {
      dispose = disposeRoot;
      value = untrack(() => hook(...sources.map((argumentSource) => () => readSource(argumentSource))));
      // One subscription over every reactive output; a change re-renders the
      // React caller, whose next unwrap reads the new values.
      let first = true;
      effectOwned(() => {
        eachAccessorField(value, signature, (accessor) => void accessor());
        if (first) {
          first = false;
          return;
        }
        force();
      });
    });
    cell.current = { value, sources, dispose, retained: false };
  }

  const current = cell.current;
  // Argument sources refresh after commit, never inside React's render — a
  // synchronous downstream flush here would be setState-in-render.
  React.useEffect(() => {
    batch(() => {
      args.forEach((argument, index) => writeSourceValue(current.sources[index], argument));
    });
  });
  // Disposal survives Strict Mode's unmount/remount replay: the cleanup only
  // commits one microtask later, and an immediate remount retains the cell.
  React.useEffect(() => {
    current.retained = true;
    return () => {
      current.retained = false;
      queueMicrotask(() => {
        if (current.retained) return;
        current.dispose();
        if (cell.current === current) cell.current = null;
      });
    };
  }, [current]);

  return unwrapCompiledHook(current.value, signature);
}

export function useReactHook<T>(hook: (...args: any[]) => T, ...args: any[]): Accessor<T> {
  if (isServerRendering()) {
    throw new Error(
      `react-fgr: \`${hook.name || "a foreign hook"}\` runs in a hidden React root, which needs a DOM — hook islands are ` +
        "client-only. Render this subtree on the client, or compile the hook so it has no island.",
    );
  }
  if (preparingHooks) {
    const readArgs = () => args.map((arg) => typeof arg === "function" && arg.length === 0 ? arg() : arg);
    return prepareHookCall(() => hook(...readArgs()), readArgs, false);
  }
  hookIslands++;
  onCleanup(() => hookIslands--);
  // Every React render of the host is a new version, even when the hook hands
  // back the same object identity (react-table's instance, a form-state
  // proxy) — mutable results must still notify readers. `equals: false`.
  const resultSource = source<T>(undefined as T, { equals: false });
  const result = () => readSource(resultSource);
  const host = getContext(REACT_HOST) as ReactHost | undefined;

  // Arguments are read live; the hook itself re-runs inside React on change.
  const resolvedArgs = () => args.map((arg) => (typeof arg === "function" && arg.length === 0 ? arg() : arg));
  const publish = (value: unknown) => writeSourceValue(resultSource, value as T);

  // Compiled providers standing over this call are re-provided around the hook,
  // so a foreign hook that reads one of them sees the value its compiled caller
  // is standing in. They travel with the arguments: one signal, so a context
  // change and an argument change are one re-render, not two.
  const entries = compiledContexts();
  const readFrame = (): HookFrame => ({ args: resolvedArgs(), contexts: entries.map((entry) => entry.value()) });
  const frameSource = source<HookFrame>(untrack(readFrame));
  const frame = () => readSource(frameSource);
  effectOwned(() => writeSourceValue(frameSource, readFrame()));
  const element = React.createElement(HostedHook as React.FC<HostedHookProps>, { hook, frame, entries, publish });

  if (host) {
    // Inside a React tree: render as a child of it, so context flows. The
    // host runs our setup in a passive effect, outside React's render, so the
    // mount can be flushed synchronously and the first value is available
    // before setup continues.
    //
    // Flushed synchronously when React permits, so the hook's first value
    // exists before setup continues. When React is mid-render it schedules
    // instead; optional field reads and stable-field forwarders cover that
    // one-commit gap without any caller-visible hole.
    let unmount = () => {};
    untrack(() => flushWhenAllowed(() => { unmount = host.mount(element); }));
    onCleanup(() => unmount());
    return result;
  }

  // Top-level: all islands share one hidden React root, so hooks woken by
  // the same external notification commit together — as they would in a
  // single React component — and consumers of two of them never see one
  // ahead of the other. The first render is flushed synchronously so the
  // hook's initial result exists by the time setup returns.
  const unmount = sharedRoot().mount(element);
  onCleanup(unmount);
  return result;
}

interface SharedRoot {
  mount: Mount;
}

let shared: SharedRoot | null = null;

/** The one hidden root every top-level hook island renders into. */
function sharedRoot(): SharedRoot {
  if (shared) return shared;
  const container = document.createElement("fgr-hook-islands");
  container.style.display = "none";
  document.body.appendChild(container);
  const root = createReactRoot(container);

  let entries: Nested[] = [];
  let nextKey = 0;
  let revision = 0;
  let setEntries: React.Dispatch<React.SetStateAction<Nested[]>> | null = null;

  function HookRoot() {
    const [list, set] = React.useState<Nested[]>(entries);
    setEntries = set;
    return React.createElement(
      React.Fragment,
      null,
      ...list.map((entry) => React.createElement(React.Fragment, { key: entry.key }, entry.element)),
    );
  }

  const mount: Mount = (element) => {
    revision++;
    const key = nextKey++;
    entries = [...entries, { key, element }];
    // Synchronous so the hook's first result exists before setup continues.
    // Top-level islands own their root, so a synchronous first render is safe
    // and gives compiled setup its value immediately. React only refuses this
    // from inside its own render, which a top-level mount never is.
    untrack(() => flushWhenAllowed(() => (setEntries ? setEntries(entries) : root.render(React.createElement(HookRoot)))));
    let mounted = true;
    return () => {
      if (!mounted) return;
      mounted = false;
      entries = entries.filter((entry) => entry.key !== key);
      const token = ++revision;
      queueMicrotask(() => {
        if (token !== revision) return;
        if (entries.length) {
          setEntries?.(entries);
          return;
        }
        root.unmount();
        container.remove();
        setEntries = null;
        if (shared?.mount === mount) shared = null;
      });
    };
  };

  shared = { mount };
  return shared;
}

/** One render's worth of input to a hook island: its arguments and its contexts. */
interface HookFrame {
  args: any[];
  contexts: unknown[];
}

interface HostedHookProps {
  hook: (...args: any[]) => unknown;
  frame: Accessor<HookFrame>;
  entries: ContextEntry[];
  publish: (value: unknown) => void;
}

/** A hook host living inside a foreign React tree; subscribes to its own frame signal. */
function HostedHook({ hook, frame, entries, publish }: HostedHookProps): React.ReactNode {
  const current = React.useSyncExternalStore(
    (onChange) => {
      // Subscribe by creating a fine-grained effect on the frame signal.
      let first = true;
      const dispose = createRoot((d) => {
        effectOwned(() => {
          frame();
          if (first) first = false;
          else onChange();
        });
        return d;
      });
      return dispose;
    },
    () => frame(),
  );
  // The hook runs one component deeper so the providers stand above it, which
  // is the only position from which React lets it read them.
  return withContexts(
    React.createElement(HookCall, { hook, args: current.args, publish }),
    entries,
    current.contexts,
  );
}

/**
 * The hook itself, one component below the providers. The commit hold belongs
 * here rather than on the host above: a store that wakes the hook re-renders
 * *this* component alone, and it is that render which publishes — a hold taken
 * by an ancestor that did not re-render would not be in force.
 */
function HookCall({ hook, args, publish }: { hook: (...args: any[]) => unknown; args: any[]; publish: (value: unknown) => void }) {
  useCommitHold();
  const value = hook(...args);
  // Published during render, not commit: the fine-grained consumers that read
  // this result run *before* React's commit (they were set up during the
  // parent's render), so waiting for a layout effect would leave the first
  // read undefined. A signal write with no subscribers yet is inert, and
  // React renders this host once per committed update; StrictMode's double
  // render publishes the same value twice, which the equality check absorbs.
  publish(value);
  return null;
}

/**
 * Publishing during render must not let our effects observe a half-committed
 * frame: several hosts in one React commit each publish in turn, and a
 * consumer of two of them would otherwise run between the two. A hold is
 * taken for the render and released in a layout effect after commit.
 */
function useCommitHold(beforeRelease?: () => void) {
  // A hold is released by a layout effect, and layout effects do not run on a
  // server — so taking one there would leak it into every later flush in that
  // process. React renders on the server exactly when it asks for the server
  // snapshot, which is also the client's hydration render; skipping the hold
  // there costs nothing, since React re-renders immediately afterwards.
  const server = useRenderingOnServer();
  const release = React.useRef<(() => void) | null>(null);
  // Hand the hold over rather than releasing before retaking: a render pass
  // that runs twice without a commit in between (Strict Mode's double render,
  // a suspense replay, a transition rebase) stages writes under the first
  // pass's hold, and releasing at the second pass's render start flushed them
  // *mid-render* — a compiled write reaching a React island's re-render state
  // while another component was rendering ("Cannot update PortalIsland while
  // rendering ContextTap"). Acquiring the new hold first keeps the count
  // positive across the seam, and the layout effect still releases per commit.
  const previous = release.current;
  if (server) {
    previous?.();
    release.current = null;
  } else {
    // The hold must not outlive the task. A render Suspense discards never
    // commits, so its layout effect never runs — and a leaked hold freezes
    // every compiled flush in the application, permanently. A synchronous
    // commit's layout effects run in the same task, so the timer only ever
    // fires for a render that was thrown away. (A time-sliced render that
    // commits in a later task loses its hold early, reopening the narrow
    // tearing window the hold exists for — a wrong value for a frame, against
    // a whole app frozen forever. Found when bridges first rendered inside a
    // suspending Next navigation.)
    const hold = holdFlush();
    const timer = setTimeout(hold, 0);
    release.current = () => {
      clearTimeout(timer);
      hold();
    };
    // Only after the new hold is in place.
    previous?.();
  }
  React.useLayoutEffect(() => {
    beforeRelease?.();
    release.current?.();
    release.current = null;
  });
}
