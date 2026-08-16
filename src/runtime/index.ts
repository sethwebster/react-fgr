export {
  signal,
  computed,
  effect,
  batch,
  untrack,
  onCleanup,
  createRoot,
  getOwner,
  runWithOwner,
  scope,
  setContext,
  getContext,
  setCatcher,
  setBeforeFlush,
  holdFlush,
  isFlushHeld,
  stats,
  type Accessor,
  type Signal,
} from "./signal.js";

export {
  h,
  svg,
  insert,
  when,
  match,
  each,
  render,
  template,
  delegate,
  selector,
  jsxProp,
  JSX_PROP,
  stableField,
  registerIslandMount,
  bindProp,
  applyProp,
  applyRef,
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

import { effect, untrack, type Accessor } from "./signal.js";

/** Mount-only effect: emitted for `useEffect(fn, [])`. Tracks nothing, runs once. */
export function onMount(fn: () => unknown): void {
  effect(() => untrack(fn));
}

/** Emitted for `useRef` — a plain stable box, no reactivity. */
export function ref<T>(initial: T): { current: T } {
  return { current: initial };
}

/** Emitted for a destructured prop with a default value, matching React's `undefined` check. */
export function prop<T>(accessor: Accessor<T> | undefined, fallback: () => T): Accessor<T> {
  return () => {
    const value = accessor ? accessor() : undefined;
    return value === undefined ? fallback() : (value as T);
  };
}
