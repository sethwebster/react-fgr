/**
 * React semantics, implemented natively on the reactive graph.
 *
 * Nothing in this file touches React. Each construct here is the *contract* of
 * a React feature, re-expressed on primitives the runtime already has:
 *
 *   useReducer            a signal folded by a transition function
 *   context               dynamic scoping over the owner tree
 *   useSyncExternalStore  a subscription writing a signal
 *   useTransition         deferred low-priority writes + a pending signal
 *   useDeferredValue      a signal trailing its source by a microtask
 *   Suspense / use / lazy a boundary that owns evaluation and catches thenables
 *   ErrorBoundary         try/catch routed up the owner chain
 *   Portal                insertion into a foreign parent, same ownership
 *   memo                  identity — there are no re-renders to skip
 */

import {
  type Accessor,
  afterFlush,
  batch,
  captureTransitionState,
  computed,
  createRoot,
  disposeOwner,
  effectOwned,
  getContext,
  getOwner,
  hideOwner,
  isDisposed,
  isTransitionCommit,
  onCleanup,
  readSource,
  retryNode,
  revealOwner,
  routeError,
  runWithOwner,
  scope,
  setCatcher,
  setContext,
  source,
  stageWrites,
  trackTransitionThenable,
  untrack,
  writeSource,
  writeSourceValue,
} from "./signal.js";
import { type Child, hostSlot, insert, setNodeHidden } from "./dom.js";

/**
 * Projects an accessor-backed object into the calling convention of a compiled
 * hook: each enumerable field becomes an accessor that reads the latest object.
 * Object keys are captured when the hook is set up, matching ordinary typed
 * hook result shapes while keeping every field live thereafter.
 */
export function spreadAccessors<T extends object>(source: Accessor<T>): { [K in keyof T]: Accessor<T[K]> } {
  const projected: Record<PropertyKey, Accessor<unknown>> = {};
  const initial = untrack(source);
  for (const key of Reflect.ownKeys(initial)) {
    if (!Object.prototype.propertyIsEnumerable.call(initial, key)) continue;
    Object.defineProperty(projected, key, {
      configurable: true,
      enumerable: true,
      value: computed(() => source()[key as keyof T]),
    });
  }
  return projected as { [K in keyof T]: Accessor<T[K]> };
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return !!value && typeof (value as any).then === "function";
}

/* ------------------------------------------------------------------ */
/* State semantics                                                     */
/* ------------------------------------------------------------------ */

export function useReducer<S, A>(
  reducer: (state: S, action: A) => S,
  initialArg: S,
  init?: (arg: S) => S,
): [Accessor<S>, (action: A) => void] {
  const state = source(init ? init(initialArg) : initialArg);
  const dispatch = (action: A) => writeSource(state, (previous) => reducer(previous, action));
  return [() => readSource(state), dispatch];
}

export function useSyncExternalStore<T>(
  subscribe: (onChange: () => void) => () => void,
  getSnapshot: () => T,
): Accessor<T> {
  const value = source(getSnapshot());
  scope(() => {
    const unsubscribe = untrack(() => subscribe(() => writeSourceValue(value, getSnapshot())));
    onCleanup(unsubscribe);
  });
  return () => readSource(value);
}

export function useTransition(): [Accessor<boolean>, (fn: () => void | PromiseLike<void>) => void] {
  const pending = source(false);
  const owner = getOwner();
  let active = 0;
  /**
   * React 19 surfaces an Action's failure — a synchronous throw or a rejection
   * after `await` — to the nearest error boundary of the component that called
   * `useTransition`; once that component has unmounted the failure is dropped.
   * Returns false when the caller must surface it itself.
   */
  const deliver = (error: unknown): boolean => isDisposed(owner) || routeError(owner, error);
  const startTransition = (fn: () => void | PromiseLike<void>) => {
    if (active++ === 0) writeSourceValue(pending, true);
    const finish = () => {
      active--;
      if (active === 0) writeSourceValue(pending, false);
    };
    let action: {
      result: void | PromiseLike<void>;
      commit: (trackThenable?: (thenable: PromiseLike<unknown>) => void) => boolean;
    };
    try {
      action = stageWrites(() => batch(fn));
    } catch (error) {
      finish();
      if (!deliver(error)) throw error;
      return;
    }
    queueMicrotask(() => {
      // One hold represents the Action itself; Suspense thenables and a
      // renderer-delayed commit retain the Transition until they settle.
      let waits = 1;
      let complete = false;
      const suspended = new WeakSet<object>();
      const release = () => {
        if (complete || --waits !== 0) return;
        complete = true;
        finish();
      };
      const retain = (thenable: PromiseLike<unknown>) => {
        if (suspended.has(thenable as object)) return;
        suspended.add(thenable as object);
        waits++;
        thenable.then(release, release);
      };
      try {
        if (!action.commit(retain)) {
          waits++;
          afterFlush(release);
        }
      } catch (error) {
        complete = true;
        finish();
        queueMicrotask(() => {
          throw error;
        });
        return;
      }
      const result = action.result;
      if (isThenable(result)) {
        result.then(release, (error) => {
          release();
          if (deliver(error)) return;
          queueMicrotask(() => {
            throw error;
          });
        });
      } else {
        release();
      }
    });
  };
  return [() => readSource(pending), startTransition];
}

export function useDeferredValue<T>(input: Accessor<T>): Accessor<T> {
  const deferred = source(untrack(input));
  let generation = 0;
  effectOwned(() => {
    const next = input();
    const staged = stageWrites(() => writeSourceValue(deferred, next));
    // A newer input restarts the deferred work, as React does: only the
    // latest staged value publishes.
    const own = ++generation;
    queueMicrotask(() => {
      if (own === generation) staged.commit();
    });
  });
  return () => readSource(deferred);
}

let idCounter = 0;

/** Components run once, so a stable id is just a counter at setup. */
export function useId(): string {
  return `:fgr${(idCounter++).toString(36)}:`;
}

/* ------------------------------------------------------------------ */
/* Context: dynamic scoping over the owner tree                        */
/* ------------------------------------------------------------------ */

export interface Context<T> {
  id: symbol;
  defaultValue: T;
  Provider: unknown;
}

export function createContext<T>(defaultValue?: T): Context<T> {
  // Provider carries the context so `<Ctx.Provider>` resolves; the compiler
  // lowers that JSX to provideContext(Ctx, ...) directly.
  const context = { id: Symbol("context"), defaultValue: defaultValue as T, Provider: null as unknown };
  context.Provider = context;
  return context;
}

/**
 * The value is stored as an accessor, so a consumer depends on the value —
 * not on the provider's subtree. A context update reaches exactly the
 * computations that read it.
 */
export function provideContext<T>(context: Context<T>, value: Accessor<T> | T, children: () => Child): Child {
  return scope(() => {
    setContext(context.id, typeof value === "function" ? value : () => value);
    return children();
  });
}

export function useContext<T>(context: Context<T>): Accessor<T> {
  const found = getContext(context.id) as Accessor<T> | undefined;
  return found ?? (() => context.defaultValue);
}

/* ------------------------------------------------------------------ */
/* Refs across the boundary                                            */
/* ------------------------------------------------------------------ */

export function useImperativeHandle<T>(
  ref: { current: T | null } | null | undefined,
  create: () => T,
): void {
  if (!ref) return;
  ref.current = create();
  onCleanup(() => {
    ref.current = null;
  });
}

/* ------------------------------------------------------------------ */
/* Suspense: the boundary owns evaluation                              */
/* ------------------------------------------------------------------ */

interface TrackedThenable extends PromiseLike<unknown> {
  __fgr_status?: "pending" | "fulfilled" | "rejected";
  __fgr_value?: unknown;
  __fgr_reason?: unknown;
}

/**
 * React 19's `use()`. Synchronous when settled; otherwise throws the thenable
 * for the nearest Suspense boundary, which re-evaluates once it resolves.
 */
export function use<T>(thenable: PromiseLike<T>): T {
  const tracked = thenable as TrackedThenable;
  if (tracked.__fgr_status === "fulfilled") return tracked.__fgr_value as T;
  if (tracked.__fgr_status === "rejected") throw tracked.__fgr_reason;
  if (tracked.__fgr_status === undefined) {
    tracked.__fgr_status = "pending";
    tracked.then(
      (value) => {
        tracked.__fgr_status = "fulfilled";
        tracked.__fgr_value = value;
      },
      (reason) => {
        tracked.__fgr_status = "rejected";
        tracked.__fgr_reason = reason;
      },
    );
  }
  throw tracked;
}

interface SuspenseProps {
  fallback?: Child | (() => Child);
  children: () => Child;
}

/**
 * Shows `fallback` while anything in the subtree is waiting on a thenable.
 *
 * The boundary owns its DOM range and evaluation. Content is created once
 * under a retained owner; a component suspending during setup throws through
 * the content slot, one suspending later inside a nested Effect is routed here
 * by the owner chain together with the node that suspended.
 *
 * - Before the first reveal, a settled thenable re-creates the content: React
 *   also discards an incomplete render.
 * - After reveal, an urgent suspension hides the content in place (React's
 *   `display: none` treatment): layout Effects and refs are cleaned up, state,
 *   computeds, and passive Effects stay live, and only the sink that suspended
 *   is retried. Reveal restores the DOM and re-runs layout Effects and refs.
 * - After reveal, a Transition or deferred suspension keeps the content
 *   visible and retries in the Transition's priority once the thenable settles.
 */
export function Suspense(props: SuspenseProps): Child {
  return hostSlot((parent, end) => {
    const contentStart = document.createComment("");
    const contentEnd = document.createComment("");
    const owned = [contentStart, contentEnd];
    if (!end) {
      end = document.createComment("");
      owned.push(end);
      parent.appendChild(end);
    }
    parent.insertBefore(contentStart, end);
    parent.insertBefore(contentEnd, end);
    onCleanup(() => {
      for (const node of owned) if (node.isConnected) node.parentNode?.removeChild(node);
    });
    const slotOwner = getOwner();

    const fallback = () => {
      const value = props.fallback;
      return typeof value === "function" ? untrack(value as () => Child) : (value ?? null);
    };
    const visible = source(true);
    let pendingCount = 0;
    let revealed = false;
    let contentEffect: unknown = null;
    let disposeFallback: (() => void) | null = null;
    const waiting = new Map<object, Set<unknown>>();

    const contentOwner = scope(() => {
      setCatcher((thrown, node) => {
        if (!isThenable(thrown)) return false;
        register(thrown, node);
        return true;
      });
      return getOwner();
    });

    const forEachContentNode = (visit: (node: Node) => void) => {
      for (let node = contentStart.nextSibling; node && node !== contentEnd; node = node.nextSibling) visit(node);
    };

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
      const preserve = revealed && transition;
      if (!preserve && pendingCount++ === 0) writeSourceValue(visible, false);
      const settle = () => {
        waiting.delete(key);
        batch(() => {
          if (revealed) {
            for (const target of targets) retryNode(target, priority);
          } else {
            retryNode(contentEffect, priority);
          }
          if (!preserve && --pendingCount === 0) writeSourceValue(visible, true);
        });
      };
      thenable.then(settle, settle);
      if (transition) trackTransitionThenable(thenable);
    };

    runWithOwner(contentOwner, () => {
      insert(
        parent,
        () => {
          contentEffect = getOwner();
          return scope(() => {
            const root = getOwner();
            // Tracked: a sole conditional child arrives as an accessor and the
            // slot must follow it.
            const content = props.children();
            if (pendingCount === 0) revealed = true;
            if (revealed) return content;
            // An incomplete first render commits nothing, as in React; the
            // settled thenable re-runs this slot from scratch.
            disposeOwner(root);
            return null;
          });
        },
        contentEnd,
      );
    });

    // Runs after the content slot exists, so the first hide sees the nodes it
    // has already inserted; later toggles run in the same flush as the change.
    effectOwned(() => {
      if (readSource(visible)) {
        disposeFallback?.();
        disposeFallback = null;
        forEachContentNode((node) => setNodeHidden(node, false));
        revealOwner(contentOwner);
        return;
      }
      hideOwner(contentOwner);
      forEachContentNode((node) => setNodeHidden(node, true));
      if (!disposeFallback) {
        disposeFallback = runWithOwner(slotOwner, () =>
          createRoot((dispose) => {
            insert(parent, fallback, end);
            return dispose;
          }),
        );
      }
    });
  });
}

type ComponentFn = (props: Record<string, unknown>) => Child;

/** A lazily-loaded compiled component; suspends until the module arrives. */
export function lazy(loader: () => PromiseLike<{ default: ComponentFn } | ComponentFn>): ComponentFn {
  let promise: PromiseLike<{ default: ComponentFn } | ComponentFn> | null = null;
  return (props) => {
    promise ||= loader();
    const loaded = use(promise);
    const component = (loaded as { default?: ComponentFn }).default ?? (loaded as ComponentFn);
    return component(props);
  };
}

/* ------------------------------------------------------------------ */
/* Error boundaries                                                    */
/* ------------------------------------------------------------------ */

interface ErrorBoundaryProps {
  fallback?: Child | (() => Child);
  onError?: (error: unknown) => void;
  children: () => Child;
}

/**
 * Catches errors thrown during subtree setup (synchronously, through the
 * content slot) and errors thrown later by Effects, cleanups, refs, or Actions
 * in the subtree (routed up the owner chain). Thenables pass through to
 * Suspense. The boundary owns its DOM range and a persistent catcher scope, so
 * content can change under it — including its own deletion — and still report
 * here, as React's nearest-mounted-boundary rule requires.
 */
export function ErrorBoundary(props: ErrorBoundaryProps): Child {
  const failure = source<{ error: unknown } | null>(null);

  const caught = (error: unknown) => {
    untrack(() => props.onError?.(error));
    writeSourceValue(failure, { error });
  };

  const fallback = () => {
    const value = props.fallback;
    return typeof value === "function" ? untrack(value as () => Child) : (value ?? null);
  };

  return hostSlot((parent, end) => {
    scope(() => {
      setCatcher((thrown) => {
        if (isThenable(thrown)) return false;
        caught(thrown);
        return true;
      });
      insert(
        parent,
        () => {
          if (readSource(failure)) return fallback();
          // Tracked: a sole conditional child arrives as an accessor.
          return scope(() => props.children());
        },
        end ?? undefined,
      );
    });
  });
}

/* ------------------------------------------------------------------ */
/* Portals and identity wrappers                                       */
/* ------------------------------------------------------------------ */

interface PortalProps {
  target?: Element | Accessor<Element>;
  children: () => Child;
}

/** Renders children into a foreign parent; ownership (and cleanup) stay here. */
export function Portal(props: PortalProps): Child {
  const target = typeof props.target === "function" ? untrack(props.target) : (props.target ?? document.body);
  insert(target, props.children);
  return null;
}

/** No re-renders exist to skip; memo is the identity. */
export function memo<T>(component: T): T {
  return component;
}
