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
import { insert } from "./dom.js";
import {
  type Accessor,
  createRoot,
  effect,
  getContext,
  getOwner,
  onCleanup,
  runWithOwner,
  scope,
  setContext,
  signal,
  untrack,
} from "./signal.js";

const isHandler = (name: string) => name.length > 2 && name.startsWith("on") && name[2] === name[2].toUpperCase();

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
export function island(Component: React.ElementType, props: Record<string, any>): HTMLElement {
  const container = host("fgr-island");
  let root: Root | null = null;

  onCleanup(() => {
    // React forbids unmounting while it is rendering; defer past the current turn.
    const current = root;
    root = null;
    if (current) queueMicrotask(() => current.unmount());
  });

  effect(() => {
    const resolved: Record<string, any> = {};
    for (const key in props) {
      const value = props[key];
      if (key === "children") continue;
      resolved[key] = typeof value === "function" && !isHandler(key) ? value() : value;
    }

    const children = props.children
      ? React.createElement(ReactiveChildren, { accessor: props.children, owner: getOwner() })
      : undefined;

    root ||= createReactRoot(container);
    root.render(React.createElement(Component, resolved, children));
  });

  return container;
}

/** Renders fine-grained children inside a React tree. */
type Nested = { key: number; element: React.ReactElement };

interface ChildrenState {
  fragment: DocumentFragment;
  dispose: () => void;
  nested: Nested[];
  nextKey: number;
  /** Elements mounted after the initial render go through state instead. */
  setLater: React.Dispatch<React.SetStateAction<Nested[]>> | null;
}

/**
 * Fine-grained content inside a React tree. The fine-grained setup runs
 * *during this component's render* (once, guarded by a ref), so hook islands
 * it creates are collected into `nested` before React finishes rendering us —
 * they commit in the same pass, inherit every provider above, and their first
 * result is published in the same commit. Running setup in an effect instead
 * would put those islands a full render behind their consumers.
 */
function ReactiveChildren({ accessor, owner }: { accessor: () => unknown; owner: unknown }) {
  const state = React.useRef<ChildrenState | null>(null);
  const [later, setLater] = React.useState<Nested[]>([]);
  const ref = React.useRef<HTMLElement | null>(null);

  if (!state.current) {
    const fragment = document.createDocumentFragment();
    const current: ChildrenState = { fragment, dispose: () => {}, nested: [], nextKey: 0, setLater: null };
    const mount: Mount = (element) => {
      const key = current.nextKey++;
      if (current.setLater) {
        current.setLater((n) => [...n, { key, element }]);
        return () => current.setLater!((n) => n.filter((entry) => entry.key !== key));
      }
      current.nested.push({ key, element });
      return () => {
        current.nested = current.nested.filter((entry) => entry.key !== key);
        current.setLater?.((n) => n.filter((entry) => entry.key !== key));
      };
    };
    runWithOwner(owner, () => {
      current.dispose = createRoot((d) => {
        scope(() => {
          setContext(REACT_HOST, { mount } satisfies ReactHost);
          insert(fragment as unknown as Element, accessor as any);
        });
        return d;
      });
    });
    state.current = current;
  }

  React.useLayoutEffect(() => {
    const current = state.current!;
    current.setLater = setLater;
    ref.current?.appendChild(current.fragment);
    return () => {
      current.setLater = null;
      current.dispose();
    };
  }, []);

  const initial = state.current.nested;
  return React.createElement(
    React.Fragment,
    null,
    React.createElement("fgr-children", { ref, style: { display: "contents" } }),
    ...initial.map((entry) => React.createElement(React.Fragment, { key: entry.key }, entry.element)),
    ...later.map((entry) => React.createElement(React.Fragment, { key: entry.key }, entry.element)),
  );
}

/* ------------------------------------------------------------------ */
/* React -> fine-grained                                               */
/* ------------------------------------------------------------------ */

interface BridgeState {
  signals: Map<string, ReturnType<typeof signal<any>>>;
  handlers: Map<string, { current: any; stable: (...args: any[]) => any }>;
  childHost: HTMLElement;
  dispose: (() => void) | null;
  nested: Array<{ key: number; element: React.ReactElement }>;
  nextKey: number;
}

/**
 * Wraps a compiled component so a React parent can render it. Each prop becomes
 * a signal written on every React render, so the compiled subtree keeps updating
 * fine-grained even though its parent re-renders wholesale.
 */
export function bridge<P extends Record<string, any>>(Compiled: (props: any) => unknown): React.FC<P> {
  return function Bridged(props: P) {
    const ref = React.useRef<HTMLElement | null>(null);
    const state = React.useRef<BridgeState | null>(null);

    if (!state.current) {
      state.current = { signals: new Map(), handlers: new Map(), childHost: host("fgr-slot"), dispose: null, nested: [], nextKey: 0 };
    }
    const current = state.current;
    const [, rerender] = React.useReducer((n: number) => n + 1, 0);

    // Hook islands created by the compiled body render as our React children,
    // inheriting every provider above this bridge.
    const mount = React.useCallback<Mount>((element) => {
      const key = current.nextKey++;
      current.nested = [...current.nested, { key, element }];
      rerender();
      return () => {
        current.nested = current.nested.filter((entry) => entry.key !== key);
        rerender();
      };
    }, []);

    // Handlers keep a stable identity across React renders; the compiled child
    // holds one function forever and always calls the latest implementation.
    for (const key in props) {
      if (!isHandler(key)) continue;
      let entry = current.handlers.get(key);
      if (!entry) {
        entry = { current: props[key], stable: (...args: any[]) => entry!.current?.(...args) };
        current.handlers.set(key, entry);
      }
      entry.current = props[key];
    }

    for (const key in props) {
      if (isHandler(key) || key === "children") continue;
      if (!current.signals.has(key)) current.signals.set(key, signal(props[key]));
    }

    React.useEffect(() => {
      for (const [key, source] of current.signals) source.set(() => (props as any)[key]);
    });

    React.useEffect(() => {
      const container = ref.current;
      if (!container) return;

      const bridged: Record<string, any> = {};
      for (const [key, source] of current.signals) bridged[key] = source;
      for (const [key, entry] of current.handlers) bridged[key] = entry.stable;
      if (props.children !== undefined) bridged.children = () => current.childHost;

      current.dispose = createRoot((dispose) => {
        scope(() => {
          setContext(REACT_HOST, { mount } satisfies ReactHost);
          insert(container, () => untrack(() => Compiled(bridged)) as any);
        });
        return dispose;
      });
      return () => {
        current.dispose?.();
        current.dispose = null;
      };
    }, []);

    return React.createElement(
      React.Fragment,
      null,
      React.createElement("fgr-bridge", { ref, style: { display: "contents" } }),
      // The compiled child places `childHost` in the document; React fills it.
      props.children !== undefined ? createPortal(props.children, current.childHost) : null,
      ...current.nested.map((entry) => React.createElement(React.Fragment, { key: entry.key }, entry.element)),
    );
  };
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
  const result = signal<T>(undefined as T);
  const host = getContext(REACT_HOST) as ReactHost | undefined;

  // Arguments are read live; the hook itself re-runs inside React on change.
  const resolvedArgs = () => args.map((arg) => (typeof arg === "function" && arg.length === 0 ? arg() : arg));
  const publish = (value: unknown) => result.set(() => value as T);

  if (host) {
    // Inside a React tree: render as a child of it, so context flows. The
    // element reads its arguments through a signal it owns, so argument
    // changes re-render just this host, not the tree above. Mounting into a
    // parent is a state update React schedules; the first result is needed
    // synchronously, so it is flushed.
    const argsSignal = signal<any[]>(untrack(resolvedArgs));
    effect(() => argsSignal.set(resolvedArgs()));
    const unmount = host.mount(
      React.createElement(HostedHook as React.FC<HostedHookProps>, { hook, args: argsSignal, publish }),
    );
    onCleanup(unmount);
    return result;
  }

  // Top-level: a hidden root of our own. The first render is flushed
  // synchronously so the hook's initial result exists by the time setup
  // returns — every other binding in a component is available at setup, and
  // this one must be too. Later re-renders follow React's own scheduling.
  const container = document.createElement("fgr-hook-island");
  container.style.display = "none";
  let root: Root | null = null;

  onCleanup(() => {
    const current = root;
    root = null;
    if (current) queueMicrotask(() => current.unmount());
  });

  effect(() => {
    const element = React.createElement(HookHost as React.FC<HookHostProps>, { hook, args: resolvedArgs(), publish });
    if (!root) {
      root = createReactRoot(container);
      const first = root;
      untrack(() => flushSync(() => first.render(element)));
    } else {
      root.render(element);
    }
  });

  return result;
}

interface HostedHookProps {
  hook: (...args: any[]) => unknown;
  args: Accessor<any[]>;
  publish: (value: unknown) => void;
}

/** A hook host living inside a foreign React tree; subscribes to its own args signal. */
function HostedHook({ hook, args, publish }: HostedHookProps) {
  const current = React.useSyncExternalStore(
    (onChange) => {
      // Subscribe by creating a fine-grained effect on the args signal.
      let first = true;
      const dispose = createRoot((d) => {
        effect(() => {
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

function HookHost({ hook, args, publish }: HookHostProps) {
  const value = hook(...args);
  // Publish during commit, not render: React may render more than once per
  // update (StrictMode, suspense retries) and only committed values count.
  React.useLayoutEffect(() => publish(value));
  return null;
}
