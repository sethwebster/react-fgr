/** A selected reference can mutate in place even when its parent changes. */
export function equalPrimitives(previous: unknown, next: unknown): boolean {
  return (next === null || (typeof next !== "object" && typeof next !== "function")) && Object.is(previous, next);
}

export {
  signal,
  source,
  readSource,
  readInput,
  writeSource,
  writeSourceValue,
  computed,
  effect,
  effectOwned,
  insertionEffect,
  layoutEffect,
  passiveEffect,
  prepareCommitEffects,
  commitEffects,
  commitRef,
  batch,
  runEvent,
  beginEventDispatch,
  bindFrame,
  untrack,
  onCleanup,
  createRoot,
  getOwner,
  runWithOwner,
  runTrackedWithOwner,
  scope,
  setContext,
  getContext,
  setCatcher,
  hideOwner,
  disposeOwner,
  isDisposed,
  routeError,
  revealOwner,
  retryNode,
  captureTransitionState,
  setBeforeFlush,
  holdFlush,
  isFlushHeld,
  stats,
  type Accessor,
  type Signal,
  type Source,
  type Input,
} from "./signal.js";

export {
  h,
  svg,
  insert,
  bindText,
  updateChild,
  when,
  and,
  match,
  each,
  eachSource,
  render,
  template,
  mountTemplate,
  build,
  delegate,
  listen,
  selector,
  selectorSource,
  jsxProp,
  JSX_PROP,
  renderProp,
  RENDER_PROP,
  FOREIGN_VIEW,
  foreignChildren,
  stableField,
  registerIslandMount,
  bindProp,
  applyProp,
  applyRef,
  bindRef,
  hostSlot,
  setNodeHidden,
  restProps,
  mergeProps,
  spreadProps,
  watchChildProps,
  type SpreadSegment,
  type Child,
} from "./dom.js";

export {
  adoptReactContext,
  useReducer,
  useSyncExternalStore,
  startTransition,
  useTransition,
  useOptimistic,
  useActionState,
  useDeferredValue,
  useId,
  createContext,
  provideContext,
  useContext,
  formAction,
  useImperativeHandle,
  use,
  lazy,
  Suspense,
  ErrorBoundary,
  Portal,
  memo,
  spreadAccessors,
  type Context,
} from "./semantics.js";

export { hotExport, hotUpdateHandled } from "./hmr.js";

import { batch, onCleanup, readInput, scope, untrack, type Accessor, type Input } from "./signal.js";

/** Mount-only effect: emitted for `useEffect(fn, [])`. Tracks nothing, runs once. */
export function onMount(fn: () => unknown): void {
  scope(() => {
    const cleanup = untrack(fn);
    if (typeof cleanup === "function") onCleanup(cleanup as () => void);
  });
}

/**
 * Emitted for `useState(expr)` when `expr` is not a literal: React calls a
 * function-valued initializer once and stores anything else as is.
 */
export function initialState<T>(initial: T | (() => T)): T {
  return typeof initial === "function" ? (initial as () => T)() : initial;
}

/**
 * Emitted for `useEffectEvent(fn)`: an Effect Event reads the latest state each
 * time it runs and never re-subscribes the Effect that calls it.
 */
export function effectEvent<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  return (...args) => untrack(() => batch(() => fn(...args)));
}

/** Emitted for `useRef` — a plain stable box, no reactivity. */
export function ref<T>(initial: T): { current: T } {
  return { current: initial };
}

/**
 * Emitted for a default in a destructuring of a reactive value. React reads the
 * property once; a `value === undefined ? d : value` expression would read it
 * twice, and a property can be a getter that counts.
 */
export function defaulted<T>(value: T | undefined, fallback: () => T): T {
  return value === undefined ? fallback() : value;
}

/**
 * Emitted for `let x = init; if (test) { x = value }`. React evaluates `init`
 * whether or not the guard fires, so it is a value here rather than a thunk:
 * folding the guard into a conditional would otherwise skip an initializer that
 * throws, hiding a caller's mistake React would have surfaced.
 */
export function guarded<T>(init: T, test: unknown, value: () => T): T {
  return test ? value() : init;
}

/** Emitted for a destructured prop with a default value, matching React's `undefined` check. */
export function prop<T>(accessor: Input<T> | undefined, fallback: () => T): Accessor<T> {
  return () => {
    const value = accessor ? readInput(accessor) : undefined;
    return value === undefined ? fallback() : (value as T);
  };
}

export { preparedView, preparedEach, prepareComponent, prepareHookArgument, needsPreparation } from "./prepare.js";
