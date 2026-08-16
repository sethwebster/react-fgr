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
}

const hook = (provider: ReactApiProvider, fgr?: true): ReactApiEntry =>
  fgr ? { kind: "hook", provider, fgr } : { kind: "hook", provider };
const component = (provider: ReactApiProvider, fgr?: true): ReactApiEntry =>
  fgr ? { kind: "component", provider, fgr } : { kind: "component", provider };
const fn = (provider: ReactApiProvider): ReactApiEntry => ({ kind: "function", provider });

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

  use: fn("runtime"),
  memo: fn("runtime"),
  lazy: fn("runtime"),
  createContext: fn("runtime"),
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
export const REACT_NAMESPACED = names((e) => !e.fgr);
