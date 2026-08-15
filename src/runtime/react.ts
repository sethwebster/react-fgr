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
import { type Accessor, createRoot, effect, getOwner, onCleanup, runWithOwner, signal, untrack } from "./signal.js";

const isHandler = (name: string) => name.length > 2 && name.startsWith("on") && name[2] === name[2].toUpperCase();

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
function ReactiveChildren({ accessor, owner }: { accessor: () => unknown; owner: unknown }) {
  const ref = React.useRef<HTMLElement | null>(null);

  React.useEffect(() => {
    const container = ref.current;
    if (!container) return;
    let dispose = () => {};
    runWithOwner(owner, () => {
      dispose = createRoot((d) => {
        insert(container, accessor as any);
        return d;
      });
    });
    return dispose;
  }, []);

  return React.createElement("fgr-children", { ref, style: { display: "contents" } });
}

/* ------------------------------------------------------------------ */
/* React -> fine-grained                                               */
/* ------------------------------------------------------------------ */

interface BridgeState {
  signals: Map<string, ReturnType<typeof signal<any>>>;
  handlers: Map<string, { current: any; stable: (...args: any[]) => any }>;
  childHost: HTMLElement;
  dispose: (() => void) | null;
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
      state.current = { signals: new Map(), handlers: new Map(), childHost: host("fgr-slot"), dispose: null };
    }
    const current = state.current;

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
        insert(container, () => untrack(() => Compiled(bridged)) as any);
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
  const container = document.createElement("fgr-hook-island");
  container.style.display = "none";
  const result = signal<T>(undefined as T);
  let root: Root | null = null;
  let resolved: any[] = [];

  onCleanup(() => {
    const current = root;
    root = null;
    if (current) queueMicrotask(() => current.unmount());
  });

  // Reads happen synchronously here; the graph edge is on the argument, not
  // the hook. The first render is flushed synchronously so the hook's initial
  // result exists by the time setup returns — every other binding in a
  // component is available at setup, and this one must be too. Later
  // re-renders follow React's own scheduling.
  effect(() => {
    resolved = args.map((arg) => (typeof arg === "function" && arg.length === 0 ? arg() : arg));
    const element = React.createElement(HookHost as React.FC<HookHostProps>, {
      hook,
      args: resolved,
      publish: (value: unknown) => result.set(() => value as T),
    });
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
