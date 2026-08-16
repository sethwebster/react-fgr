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
  commitEffects,
  commitRef,
  batch,
  runEvent,
  bindFrame,
  untrack,
  onCleanup,
  createRoot,
  getOwner,
  runWithOwner,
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
  delegate,
  selector,
  selectorSource,
  jsxProp,
  JSX_PROP,
  stableField,
  registerIslandMount,
  bindProp,
  applyProp,
  applyRef,
  hostSlot,
  setNodeHidden,
  type Child,
} from "./dom.js";

export {
  useReducer,
  useSyncExternalStore,
  useTransition,
  useDeferredValue,
  useId,
  createContext,
  provideContext,
  useContext,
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

import { onCleanup, readInput, scope, untrack, type Accessor, type Input } from "./signal.js";

/** Mount-only effect: emitted for `useEffect(fn, [])`. Tracks nothing, runs once. */
export function onMount(fn: () => unknown): void {
  scope(() => {
    const cleanup = untrack(fn);
    if (typeof cleanup === "function") onCleanup(cleanup as () => void);
  });
}

/** Emitted for `useRef` — a plain stable box, no reactivity. */
export function ref<T>(initial: T): { current: T } {
  return { current: initial };
}

/** Emitted for a destructured prop with a default value, matching React's `undefined` check. */
export function prop<T>(accessor: Input<T> | undefined, fallback: () => T): Accessor<T> {
  return () => {
    const value = accessor ? readInput(accessor) : undefined;
    return value === undefined ? fallback() : (value as T);
  };
}
