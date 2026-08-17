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

import * as React from "react";
import { createPortal, flushSync } from "react-dom";
import { createRoot as createReactRoot, type Root } from "react-dom/client";
import { FOREIGN_VIEW, insert, JSX_PROP, registerIslandMount } from "./dom.js";
import { hotExportRevision, setHotRoot, subscribeHotExport } from "./hmr.js";
import {
  type Accessor,
  batch,
  commitEffects,
  createRoot,
  effectOwned,
  getContext,
  getOwner,
  onCleanup,
  runWithOwner,
  readSource,
  scope,
  holdFlush,
  isFlushHeld,
  isServerRendering,
  setBeforeFlush,
  setContext,
  source,
  untrack,
  writeSourceValue,
  type Source,
} from "./signal.js";

const isHandler = (name: string) => name.length > 2 && name.startsWith("on") && name[2] === name[2].toUpperCase();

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

type Mount = (element: React.ReactElement) => () => void;

interface ReactHost {
  /** Mounts an element into this React tree; returns an unmount. */
  mount: Mount;
}

/** A layout-transparent host, so the seam does not change how anything renders. */
function host(tag: string): HTMLElement {
  const element = document.createElement(tag);
  element.style.display = "contents";
  return element;
}

/* ------------------------------------------------------------------ */
/* fine-grained -> React                                               */
/* ------------------------------------------------------------------ */

/**
 * Mounts a React component inside the reactive graph. Props arrive as accessors
 * and are read inside an effect, so the island re-renders exactly when one of
 * the values it was given changes — which is what a React component expects.
 */
/**
 * A foreign React component reference in compiled output. Rendered as one
 * coherent React element tree: nested foreign components stay React elements
 * (so libraries that introspect children — Routes, Radix, React.Children —
 * see what they expect), and compiled leaves are bridged in. Only the
 * outermost boundary mounts a React root.
 */
const REACT_ISLAND = Symbol("react-island");

interface IslandDescriptor {
  [REACT_ISLAND]: true;
  Component: React.ElementType;
  props: Record<string, any>;
}

function isIslandDescriptor(value: unknown): value is IslandDescriptor {
  return !!value && typeof value === "object" && (value as any)[REACT_ISLAND] === true;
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
    // A thunk: compiled children or a compiled component call. It is never
    // evaluated here — the compiler already emitted all-foreign children as a
    // plain array of descriptors. A thunk means real compiled content, which
    // ReactiveChildren runs inside its own render so hook islands find a host.
    // Keyed by the thunk's identity: two different compiled views rendered at
    // the same React position (Routes swapping <Home/> for <User/>) must be
    // different instances, not one instance whose setup already ran.
    return React.createElement(ReactiveChildren, { key: keyFor(value), accessor: value as () => unknown, owner });
  }
  if (typeof value === "object" && (value as Node).nodeType) {
    return React.createElement(ReactiveChildren, { accessor: () => value, owner });
  }
  return value as React.ReactNode;
}

/** Stable per-function keys, so React distinguishes distinct compiled views. */
const thunkKeys = new WeakMap<object, string>();
let nextThunkKey = 0;
function keyFor(fn: unknown): string {
  let key = thunkKeys.get(fn as object);
  if (!key) {
    key = `fgr${nextThunkKey++}`;
    thunkKeys.set(fn as object, key);
  }
  return key;
}

function toReactElement(descriptor: IslandDescriptor, owner: unknown): React.ReactElement {
  const { Component, props } = descriptor;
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
    // an array prop is an array, not children.
    if (typeof value === "function" && (value as any)[JSX_PROP]) {
      resolved[key] = toReactNode(value, owner);
      continue;
    }
    resolved[key] = typeof value === "function" ? value() : value;
  }
  const children = props.children !== undefined ? toReactNode(props.children, owner) : undefined;
  return children === undefined
    ? React.createElement(Component, resolved)
    : React.createElement(Component, resolved, children);
}

/**
 * The compiler emits `island(Component, props)` for every foreign component
 * reference. Nested inside another island's props/children it is composed
 * into that island's element tree; at the outermost boundary it mounts a
 * React root. Both cases go through the same descriptor.
 */
export function island(Component: React.ElementType, props: Record<string, any>): IslandDescriptor {
  return { [REACT_ISLAND]: true, Component, props };
}

/**
 * A descriptor that reaches the DOM (a foreign component placed in compiled
 * markup, or returned as a component's whole view) mounts a React root there.
 * The DOM layer calls this through `mountIslandHook`, so the core runtime
 * stays free of React.
 */
export function mountIsland(descriptor: IslandDescriptor): HTMLElement {
  if (isServerRendering()) {
    const name = typeof descriptor.Component === "function" ? descriptor.Component.name || "a component" : String(descriptor.Component);
    throw new Error(
      `react-fgr: \`${name}\` is a React island, and islands do not render on the server yet. ` +
        "Keep the server-rendered tree compiled, or render this subtree on the client.",
    );
  }
  const container = host("fgr-island");
  let root: Root | null = null;
  const owner = getOwner();

  onCleanup(() => {
    // React forbids unmounting while it is rendering; defer past the current turn.
    const current = root;
    root = null;
    if (current) queueMicrotask(() => current.unmount());
  });

  effectOwned(() => {
    const element = toReactElement(descriptor, owner);
    root ||= createReactRoot(container);
    root.render(element);
  });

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
  const hostApi = getContext(REACT_HOST) as ReactHost | undefined;
  if (!hostApi) return mountIsland(value);
  const placeholder = host("fgr-island");
  const owner = getOwner();
  let unmount = () => {};
  // Reactive props re-render just this portal.
  // A foreign component's DOM has no synchronous readers on our side, so a
  // normal (scheduled) mount is enough — no flushSync needed here.
  const element = React.createElement(PortalIsland, { descriptor: value, owner, target: placeholder });
  unmount = hostApi.mount(element);
  onCleanup(() => unmount());
  return placeholder;
});

/** Renders a foreign descriptor into a DOM placeholder, inside the host's React tree. */
function PortalIsland({ descriptor, owner, target }: { descriptor: IslandDescriptor; owner: unknown; target: HTMLElement }) {
  // Re-render on reactive prop change: subscribe through a signal-backed store.
  const [, bump] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    let first = true;
    const dispose = createRoot((d) => {
      effectOwned(() => {
        // Touch every accessor prop so this effect tracks them.
        for (const key in descriptor.props) {
          const v = descriptor.props[key];
          if (typeof v === "function" && !isHandler(key) && key !== "children" && !(v as any)[JSX_PROP]) v();
        }
        if (first) first = false;
        else bump();
      });
      return d;
    });
    return dispose;
  }, []);
  return createPortal(toReactElement(descriptor, owner), target);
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
function scheduleMount(mount: () => void): void {
  pendingMounts.push(mount);
  if (pendingMounts.length > 1) return;
  queueMicrotask(() => {
    const mounts = pendingMounts;
    pendingMounts = [];
    // A batch, not a hold: a hold would read as "React is mid-commit" and
    // stop hook islands from rendering their first value synchronously.
    batch(() => {
      for (const run of mounts) run();
    });
  });
}

function ReactiveChildren({ accessor, owner }: { accessor: () => unknown; owner: unknown }) {
  const ref = React.useRef<HTMLElement | null>(null);
  const [nested, setNested] = React.useState<Nested[]>([]);
  const [composed, setComposed] = React.useState<React.ReactNode>(undefined);
  const nextKey = React.useRef(0);

  React.useLayoutEffect(() => {
    const container = ref.current;
    if (!container) return;

    const mount: Mount = (element) => {
      const key = nextKey.current++;
      setNested((current) => [...current, { key, element }]);
      return () => setNested((current) => current.filter((entry) => entry.key !== key));
    };
    const hostApi: ReactHost = { mount };

    let dispose = () => {};
    let cancelled = false;
    scheduleMount(() => {
      if (cancelled) return;
      runWithOwner(owner, () => {
        dispose = createRoot((d) => {
          scope(() => {
            setContext(REACT_HOST, hostApi);
            // One tracked evaluation per change: a conditional in island
            // children must re-render when its condition changes, exactly as
            // it would under a compiled parent. Children that resolve to
            // foreign descriptors are composed by React instead — a slot that
            // starts out composed stays composed, since its DOM container is
            // no longer in the React tree.
            let composedChildren = false;
            batch(() =>
              insert(container, () => {
                const produced = accessor();
                if (!composedChildren && containsDescriptor(produced)) composedChildren = true;
                if (!composedChildren) return produced as any;
                setComposed(toReactNode(produced, owner));
                return null;
              }),
            );
            commitEffects();
          });
          return d;
        });
      });
    });
    return () => {
      cancelled = true;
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
  }, []);

  return React.createElement(
    React.Fragment,
    null,
    composed ?? React.createElement("fgr-children", { ref, style: { display: "contents" } }),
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
  const subscribe = (listener: () => void) => subscribeHotExport(Compiled, listener);
  const getHotRevision = () => hotExportRevision(Compiled);

  return function Bridged(props: P) {
    const hotRevision = React.useSyncExternalStore(subscribe, getHotRevision, getHotRevision);
    const state = React.useRef<BridgeState<P> | null>(null);
    if (!state.current) state.current = createBridgeState<P>(props);
    const current = state.current;
    // The latest React props, read by handler forwarders and by any prop the
    // compiled child first touches after mount.
    current.latest = props;

    // Every prop the child has read so far is a source; the commit writes the
    // new value (or `undefined` for a prop the parent stopped passing).
    React.useEffect(() => {
      for (const [key, propSource] of current.signals) writeSourceValue(propSource, (props as any)[key]);
    });

    const owner = React.useMemo(() => getOwner(), []);
    const accessor = React.useMemo(
      () => () => {
        setHotRoot(Compiled);
        return untrack(() => Compiled(current.bridged));
      },
      [],
    );

    return React.createElement(
      React.Fragment,
      null,
      React.createElement(ReactiveChildren, { key: hotRevision, accessor, owner }),
      // The compiled child places `childHost` in the document; React fills it.
      props.children !== undefined ? createPortal(props.children, current.childHost) : null,
    );
  };
}

interface BridgeState<P> {
  latest: P;
  /** One source per prop the compiled child has read; created on first read. */
  signals: Map<string, Source<any>>;
  childHost: HTMLElement;
  /** The props object handed to the compiled component. */
  bridged: Record<string, any>;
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
  const state: BridgeState<P> = { latest: props, signals: new Map(), childHost: host("fgr-slot"), bridged: {} };
  const handlers = new Map<string, (...args: any[]) => any>();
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
export function useReactHook<T>(hook: (...args: any[]) => T, ...args: any[]): Accessor<T> {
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

  if (host) {
    // Inside a React tree: render as a child of it, so context flows. The
    // host runs our setup in a passive effect, outside React's render, so the
    // mount can be flushed synchronously and the first value is available
    // before setup continues. Argument changes re-render just this host.
    const argsSource = source<any[]>(untrack(resolvedArgs));
    const argsSignal = () => readSource(argsSource);
    effectOwned(() => writeSourceValue(argsSource, resolvedArgs()));
    // Flushed synchronously when React permits, so the hook's first value
    // exists before setup continues. When React is mid-render it schedules
    // instead; optional field reads and stable-field forwarders cover that
    // one-commit gap without any caller-visible hole.
    const element = React.createElement(HostedHook as React.FC<HostedHookProps>, { hook, args: argsSignal, publish });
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
  const argsSource = source<any[]>(untrack(resolvedArgs));
  const argsSignal = () => readSource(argsSource);
  effectOwned(() => writeSourceValue(argsSource, resolvedArgs()));
  const unmount = sharedRoot().mount(
    React.createElement(HostedHook as React.FC<HostedHookProps>, { hook, args: argsSignal, publish }),
  );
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

interface HostedHookProps {
  hook: (...args: any[]) => unknown;
  args: Accessor<any[]>;
  publish: (value: unknown) => void;
}

/** A hook host living inside a foreign React tree; subscribes to its own args signal. */
function HostedHook({ hook, args, publish }: HostedHookProps) {
  useCommitHold();
  const current = React.useSyncExternalStore(
    (onChange) => {
      // Subscribe by creating a fine-grained effect on the args signal.
      let first = true;
      const dispose = createRoot((d) => {
        effectOwned(() => {
          args();
          if (first) first = false;
          else onChange();
        });
        return d;
      });
      return dispose;
    },
    () => args(),
  );
  const value = hook(...current);
  // Published during render, not commit: the fine-grained consumers that read
  // this result run *before* React's commit (they were set up during the
  // parent's render), so waiting for a layout effect would leave the first
  // read undefined. A signal write with no subscribers yet is inert, and
  // React renders this host once per committed update; StrictMode's double
  // render publishes the same value twice, which the equality check absorbs.
  publish(value);
  return null;
}

interface HookHostProps {
  hook: (...args: any[]) => unknown;
  args: any[];
  publish: (value: unknown) => void;
}

/**
 * Publishing during render must not let our effects observe a half-committed
 * frame: several hosts in one React commit each publish in turn, and a
 * consumer of two of them would otherwise run between the two. A hold is
 * taken for the render and released in a layout effect after commit.
 */
function useCommitHold() {
  const release = React.useRef<(() => void) | null>(null);
  release.current?.();
  release.current = holdFlush();
  React.useLayoutEffect(() => {
    release.current?.();
    release.current = null;
  });
}

function HookHost({ hook, args, publish }: HookHostProps) {
  useCommitHold();
  const value = hook(...args);
  // Publish during commit, not render: React may render more than once per
  // update (StrictMode, suspense retries) and only committed values count.
  React.useLayoutEffect(() => publish(value));
  return null;
}
