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
  computed,
  effectOwned,
  getContext,
  isTransitionCommit,
  onCleanup,
  readSource,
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
import { type Child, insert } from "./dom.js";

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
  let active = 0;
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
      throw error;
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
  effectOwned(() => {
    const next = input();
    const staged = stageWrites(() => writeSourceValue(deferred, next));
    queueMicrotask(staged.commit);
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
 * The boundary works because this runtime owns evaluation: a component
 * suspending during setup throws through the boundary's own call; one
 * suspending later inside a nested effect is routed here by the owner chain.
 * Content is re-created when the pending set drains — resolution replaces the
 * subtree rather than resuming it, which is the one divergence from React's
 * sibling-state preservation.
 */
export function Suspense(props: SuspenseProps): Child {
  const pendingCount = source(0);
  const attempt = source(0);
  const seen = new WeakSet<object>();
  let preservedPending = 0;
  let revealed = false;

  const register = (thenable: PromiseLike<unknown>) => {
    if (seen.has(thenable as object)) return;
    seen.add(thenable as object);
    const transition = isTransitionCommit();
    if (revealed && transition) {
      preservedPending++;
      const settlePreserved = () => {
        preservedPending--;
        if (preservedPending === 0) writeSource(attempt, (generation) => generation + 1);
      };
      thenable.then(settlePreserved, settlePreserved);
      trackTransitionThenable(thenable);
      return;
    }
    writeSource(pendingCount, (count) => count + 1);
    const settle = () =>
      writeSource(pendingCount, (count) => {
        if (count === 1) writeSource(attempt, (generation) => generation + 1);
        return count - 1;
      });
    thenable.then(settle, settle);
    if (transition) trackTransitionThenable(thenable);
  };

  const fallback = () => {
    const value = props.fallback;
    return typeof value === "function" ? untrack(value as () => Child) : (value ?? null);
  };

  return () => {
    readSource(attempt);
    if (readSource(pendingCount) > 0) return fallback();
    return untrack(() => {
      try {
        return scope(() => {
          setCatcher((thrown) => {
            if (!isThenable(thrown)) return false;
            register(thrown);
            return true;
          });
          const content = props.children();
          if (readSource(pendingCount) === 0) revealed = true;
          return content;
        });
      } catch (thrown) {
        if (isThenable(thrown)) {
          register(thrown);
          return fallback();
        }
        throw thrown;
      }
    });
  };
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
 * Catches errors thrown during subtree setup (synchronously, through this
 * call) and errors thrown later by effects in the subtree (routed up the
 * owner chain). Thenables pass through to Suspense.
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

  return () => {
    if (readSource(failure)) return fallback();
    return untrack(() => {
      try {
        return scope(() => {
          setCatcher((thrown) => {
            if (isThenable(thrown)) return false;
            caught(thrown);
            return true;
          });
          return props.children();
        });
      } catch (thrown) {
        if (isThenable(thrown)) throw thrown;
        caught(thrown);
        return fallback();
      }
    });
  };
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
