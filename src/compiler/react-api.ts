/**
 * The React API surface the compiler understands, in one table.
 *
 * Every other registry — the hooks the analyzer recognises, the components the
 * runtime provides, the names import pruning treats as replaced, the names the
 * bailout path namespaces onto `React` — is derived from here, so supporting a
 * construct means adding one entry, not four.
 */

export type ReactApiKind = "hook" | "component" | "function";

/**
 * Who implements the construct for compiled code.
 * - `runtime`: exported by `react-fgr/runtime` under the same name.
 * - `lowered`: the compiler rewrites it into other runtime calls; no export.
 * - `compat`: exported by the React compatibility entry (`react-fgr/runtime/react`).
 * - `react`: stays on React; only meaningful inside a bailout.
 */
export type ReactApiProvider = "runtime" | "lowered" | "compat" | "react";

export interface ReactApiEntry {
  kind: ReactApiKind;
  provider: ReactApiProvider;
  /** True for react-fgr additions React itself does not export. */
  fgr?: true;
  /**
   * Resolves to React's implementation and has no effect on compiled state,
   * because it acts on React's own tree or scheduler. Listed rather than left
   * unknown so the diagnostic can say "this does nothing" instead of "this is
   * unrecognised" — the two have different fixes.
   */
  inert?: true;
  /**
   * Exported by react-dom, not react. A bailout must keep its own react-dom
   * import binding instead of namespacing the name onto `React`, where it does
   * not exist.
   */
  dom?: true;
}

const hook = (provider: ReactApiProvider, fgr?: true): ReactApiEntry =>
  fgr ? { kind: "hook", provider, fgr } : { kind: "hook", provider };
const component = (provider: ReactApiProvider, fgr?: true): ReactApiEntry =>
  fgr ? { kind: "component", provider, fgr } : { kind: "component", provider };
const fn = (provider: ReactApiProvider): ReactApiEntry => ({ kind: "function", provider });
const inert = (): ReactApiEntry => ({ kind: "function", provider: "react", inert: true });

export const REACT_API: Readonly<Record<string, ReactApiEntry>> = {
  useState: hook("lowered"),
  useEffect: hook("lowered"),
  useLayoutEffect: hook("lowered"),
  useInsertionEffect: hook("lowered"),
  useMemo: hook("lowered"),
  useCallback: hook("lowered"),
  useRef: hook("lowered"),
  useEffectEvent: hook("lowered"),
  useReducer: hook("runtime"),
  useContext: hook("runtime"),
  useImperativeHandle: hook("runtime"),
  useDeferredValue: hook("runtime"),
  useTransition: hook("runtime"),
  useId: hook("runtime"),
  useSyncExternalStore: hook("runtime"),
  useOptimistic: hook("runtime"),
  useActionState: hook("runtime"),
  // Explicit hook island: `useReactHook(useThing, a, b)`.
  useReactHook: hook("compat", true),

  // React's own would compile cleanly and do nothing: it marks an update by
  // setting a flag React's scheduler reads, and a compiled write never reaches
  // that scheduler.
  startTransition: fn("runtime"),

  use: fn("runtime"),
  memo: fn("runtime"),
  lazy: fn("runtime"),
  createContext: fn("runtime"),
  // The call form of the runtime's Portal: the compiler rewrites
  // `createPortal(children, container)` into a Portal view, so react-dom
  // leaves the bundle with the rest of React.
  createPortal: { kind: "function", provider: "lowered", dom: true },
  // Flushes React's own pending work. A compiled commit is already synchronous
  // and never enters React's scheduler, so the call succeeds and changes
  // nothing here.
  flushSync: inert(),
  unstable_batchedUpdates: inert(),

  forwardRef: fn("react"),
  createElement: fn("react"),
  cloneElement: fn("react"),
  createRef: fn("react"),
  isValidElement: fn("react"),
  Children: fn("react"),

  Suspense: component("runtime"),
  ErrorBoundary: component("runtime", true),
  Portal: component("runtime", true),
  Fragment: component("react"),
  StrictMode: component("react"),
  Component: component("react"),
  PureComponent: component("react"),
};

const entries = Object.entries(REACT_API);
const names = (test: (entry: ReactApiEntry) => boolean) => new Set(entries.filter(([, e]) => test(e)).map(([n]) => n));

/** React exports that resolve to React and do nothing for compiled state. */
export const INERT_REACT_EXPORTS = names((e) => e.inert === true);

/** Every React export this compiler knows about, handled or deliberately not. */
export const KNOWN_REACT_EXPORTS = new Set(entries.filter(([, e]) => !e.fgr).map(([n]) => n));

/** React's own hooks. */
export const REACT_HOOKS = names((e) => e.kind === "hook" && !e.fgr);

/** Components the runtime provides natively when written bare or imported from React. */
export const RUNTIME_COMPONENTS = names((e) => e.kind === "component" && e.provider === "runtime");

/**
 * Names the runtime exports under their React spelling. A free reference to
 * one — bare, or bound to React by import — resolves to the runtime.
 */
export const RUNTIME_GLOBALS = names((e) => e.provider === "runtime");

/** React exports whose semantics the runtime replaces; their react-import bindings die after lowering. */
export const REPLACED_REACT_EXPORTS = names((e) => !e.fgr && (e.provider === "runtime" || e.provider === "lowered"));

/** Names a bailout may reference bare that must become `React.*`. */
export const REACT_NAMESPACED = names((e) => !e.fgr && !e.dom);
