/**
 * Reactive IR.
 *
 * The compiler's product is not transformed JSX — it is this graph. A component
 * becomes an ordered list of reactive bindings plus a view tree whose leaves name
 * the bindings they depend on. Backends decide how to realise it.
 */

import type * as t from "@babel/types";
import type { ExternalScope, ExternalSourceConfig } from "./external.js";

export type Mode = "native" | "compat" | "bailout";

export type Severity = "error" | "warning" | "info";

export interface Diagnostic {
  severity: Severity;
  code: string;
  message: string;
  component?: string;
  line?: number;
  column?: number;
}

/* ------------------------------------------------------------------ */
/* Bindings                                                            */
/* ------------------------------------------------------------------ */

export type Binding =
  | ExternalBinding
  | SignalBinding
  | DerivedBinding
  | ConstBinding
  | StableBinding
  | FunctionBinding
  | ViewFunctionBinding
  | RefBinding
  | RenderEffectBinding
  | HookBinding
  | RawBinding;

/** A library-owned accessor or a reactive reader accepting a dynamic path. */
export interface ExternalBinding {
  kind: "external";
  name: string;
  root: string;
  config?: ExternalSourceConfig;
  /** null denotes a reader called with the path at the point of consumption. */
  path: string[] | null;
  operation: "value" | "keys";
  /** Source-specific explicit value methods; forwarded calls belong to the adapter. */
  readMethods?: string[];
}

/** `const [x, setX] = useState(init)` */
export interface SignalBinding {
  kind: "signal";
  name: string;
  setter: string | null;
  init: t.Expression | null;
  /**
   * True when `init` is not a literal: React calls a function-valued
   * initializer once, so the runtime resolves the value at setup.
   */
  resolve?: boolean;
}

/**
 * A stable field of a hook-island result (a dispatch, a register function):
 * a forwarder that resolves `access` on first use, since the island publishes
 * one commit after setup.
 */
export interface StableBinding {
  /** A hook returns an original source handle, possibly after setup commits. */
  source?: ExternalSourceConfig;
  kind: "stable";
  name: string;
  access: t.Expression;
}

/** A value computed from reactive inputs. Emitted as a plain thunk or a memo. */
export interface DerivedBinding {
  kind: "derived";
  name: string;
  expr: t.Expression;
  /** Set instead of `expr` when the value comes from a block-bodied `useMemo`. */
  block: t.BlockStatement | null;
  deps: string[];
  /** True when the value is cached in the graph rather than recomputed at each read. */
  memoized: boolean;
  /** Set when the developer wrote an explicit `useMemo`. */
  explicit: boolean;
  /** Written `useMemo` dependencies, compared independently before recomputing the value. */
  dependencies?: t.Expression[] | null;
}

/** A value with no reactive inputs. Computed once at setup. */
export interface ConstBinding {
  kind: "const";
  name: string;
  declaration: t.VariableDeclaration | t.FunctionDeclaration;
}

/** An imperative function: event handler, callback, or local helper. */
export interface FunctionBinding {
  kind: "function";
  name: string;
  fn: t.FunctionExpression | t.ArrowFunctionExpression | t.FunctionDeclaration;
  /** Reactive values it reads, captured at invocation entry (React snapshot semantics). */
  snapshots: string[];
  propSnapshots: string[];
}

/**
 * A local helper that returns markup, claimed as part of the unit: its JSX
 * compiles through the view machinery, so a call from a view position yields a
 * view the runtime materializes at that position. Emitted wrapped in the
 * runtime's `renderProp` marker, so a React island receiving it by name can
 * wrap it into an element-producing callback.
 */
export interface ViewFunctionBinding {
  kind: "view-function";
  name: string;
  /** The source function; `callback` is filled once the whole body has been read. */
  fn: t.FunctionExpression | t.ArrowFunctionExpression | t.FunctionDeclaration;
  callback?: ViewCallback;
}

/**
 * A function whose return is a view: a render prop, or a local JSX-returning
 * helper. Params bind plain values for render props and live values for local
 * helpers. `bindings` are the leading declarations, scoped like a list row's.
 */
export interface ViewCallback {
  params: t.Function["params"];
  /** Local helpers receive live argument tuples at compiler-owned call sites. */
  liveParams?: boolean;
  bindings: BranchBinding[];
  view: View;
}

/** `useRef(init)` — a stable box, deliberately outside the graph. */
export interface RefBinding {
  kind: "ref";
  name: string;
  init: t.Expression | null;
}

/** A call to a compiled custom hook, or a built-in lowered to a runtime helper. */
export interface HookBinding {
  kind: "hook";
  /** Null for a call in statement position: the hook runs, nothing binds it. */
  pattern: t.LVal | null;
  call: t.CallExpression;
  hook: string;
  /** Names bound by the pattern that are reactive accessors. */
  accessors: string[];
  /**
   * Accessor names resolved through the signature's `rest` role rather than an
   * explicit field. A spread-composed result carries no field list, so such a
   * field may be absent at runtime; lowering defaults it to an `undefined`
   * accessor, which is what React's destructuring of a missing field reads.
   */
  restAccessors?: string[];
  /** Setter name -> signal name, for hooks that return `[value, setValue]`. */
  setters: Record<string, string>;
  /** Set for built-ins: the runtime helper and how each argument crosses. */
  builtin?: { helper: string; args: Array<"raw" | "accessor"> };
}

/** A statement carried through untouched (no reactive involvement). */
export interface RawBinding {
  kind: "raw";
  statement: t.Statement;
  /** Analysis proved JSX occurs inside a callback argument to a foreign call. */
  reactValueEscape?: boolean;
}

/**
 * A statement React would re-run on every render, kept as one: eager at setup
 * and re-run whenever what it reads changes. Two shapes need it.
 *
 * `ref.current = <something reactive>` is React's "latest ref" pattern, where
 * the assignment re-runs so the ref always holds the newest value.
 *
 * `if (typeof x !== "boolean") throw new Error(...)` is an argument guard, and
 * React checks it on every render. A compiled body runs once, so a guard whose
 * test reads a reactive value has to re-check; one whose test does not is an
 * ordinary setup statement and never becomes this.
 */
export interface RenderEffectBinding {
  kind: "render-effect";
  statement: t.Statement;
}

/* ------------------------------------------------------------------ */
/* Effects                                                             */
/* ------------------------------------------------------------------ */

export interface EffectIR {
  /** `mount` when the developer wrote `[]`; `tracked` when dependencies are inferred. */
  timing: "mount" | "tracked";
  /** React commit phase in which this Effect runs. */
  phase: "insertion" | "layout" | "passive";
  body: t.BlockStatement | t.Expression;
  /** When set, `body` is a call to this runtime helper; lowering binds the callee. */
  helper?: string;
  params: t.Identifier[];
  async: boolean;
  snapshots: string[];
  propSnapshots: string[];
  /** Dependencies the compiler inferred, for reporting against the written array. */
  inferred: string[];
  declared: string[] | null;
  /** Written dependency expressions, evaluated through equality-preserving computed readers. */
  dependencies: t.Expression[] | null;
}

/* ------------------------------------------------------------------ */
/* View                                                                */
/* ------------------------------------------------------------------ */

export type View =
  | ElementView
  | ComponentView
  | TextView
  | DynamicView
  | WhenView
  | MatchView
  | EachView
  | FragmentView
  | ProviderView
  | CallbackView
  | ScopeView
  | DispatchView;

/**
 * The `const`s an inline IIFE declared ahead of its guards, scoped around the
 * view its body produced. Branch-local `const`s ride on the branch they belong
 * to; these are read by the guard tests themselves, so they have to outlive
 * any one branch.
 */
export interface ScopeView {
  kind: "scope";
  bindings: BranchBinding[];
  body: View;
}

/**
 * A render prop in children position (`<List>{(item) => <Row/>}</List>`).
 * Claimed only directly under a component tag — the component calls it; a
 * host element would render a function child as nothing, which stays refused.
 */
export interface CallbackView {
  kind: "callback";
  callback: ViewCallback;
}

/**
 * A `const` scoped to one branch of a guard, a switch case, or a list row.
 * A reactive one is emitted as a thunk inside the branch's closure, so it
 * recomputes per read exactly as React recomputes it per render.
 */
export interface BranchBinding {
  name: string;
  expr: t.Expression;
  reactive: boolean;
}

export interface PropIR {
  name: string;
  value: t.Expression;
  /** Set when the prop value is itself JSX; emitted as a thunked view. */
  jsxView?: View;
  /**
   * A render prop: a function-valued prop whose return is a view. Emitted as a
   * view-returning function behind the `renderProp` marker; a compiled callee
   * calls it and materializes the result, a React island wraps it into an
   * element-producing callback.
   */
  renderProp?: ViewCallback;
  /** Reactive: emitted as an accessor and bound independently of its siblings. */
  dynamic: boolean;
  /**
   * Comparison-shaped and crossing a component boundary: emitted as a cached
   * node with equality cutoff, so a shared-signal change stops at consumers
   * whose value did not flip instead of fanning out per row.
   */
  cutoff?: boolean;
  /** Event handler: imperative, snapshots its reactive reads at invocation. */
  handler: boolean;
  /**
   * A function literal given to a component under a non-handler name
   * (`format={(x) => ...}`). Imperative like a handler, but it crosses the
   * boundary as a value: the child reads it through the accessor protocol.
   */
  functionValue?: boolean;
  snapshots: string[];
  propSnapshots: string[];
  deps: string[];
  /**
   * A JSX spread attribute (`{...rest}`), merged with its sibling props in
   * source order with later-wins semantics, as React merges them. `record`:
   * the argument is a reactive props record (a rest binding or the props
   * object) forwarded as-is; `expr`: an arbitrary expression whose object is
   * snapshotted at each merged read.
   */
  spread?: "record" | "expr";
}

export interface ElementView {
  kind: "element";
  tag: string;
  namespace: "html" | "svg";
  props: PropIR[];
  children: View[];
}

export interface ComponentView {
  kind: "component";
  target: t.Expression;
  props: PropIR[];
  children: View[];
  /** The runtime-provided component the target resolves to (Suspense, ErrorBoundary, Portal). */
  runtime?: string;
  /** The target is a React component (foreign import or class); mount as an island. */
  island?: boolean;
  /** Why the target is an island; outer slot composition is limited to foreign packages. */
  islandKind?: "foreign" | "local" | "sibling";
  /**
   * The target is a client-boundary sibling's bridged export whose unit
   * compiled: lowering imports the sibling's raw compiled export (under its
   * mangled name) and calls that directly instead of islanding the bridge.
   */
  rawImport?: { source: string; exported: string };
}

/**
 * A tag whose value arrives as data (an `as` prop rendered as `<Tag>`). The
 * execution model is decided at runtime by inspecting the value: a string
 * renders as an element with full element semantics, anything else mounts as a
 * React island — a component received as bare data has an unknown calling
 * convention, and React's is the behavior-preserving default. Tag identity
 * change unmounts and remounts the subtree, as React does on a type change.
 */
export interface DispatchView {
  kind: "dispatch";
  /** The expression yielding the tag value (a destructured prop read). */
  tag: t.Expression;
  deps: string[];
  namespace: "html" | "svg";
  props: PropIR[];
  children: View[];
}

/** `<Ctx.Provider value={...}>` — dynamic scoping over the owner tree. */
export interface ProviderView {
  kind: "provider";
  context: t.Expression;
  value: t.Expression;
  valueDeps: string[];
  children: View[];
}

export interface TextView {
  kind: "text";
  value: string;
}

export interface DynamicView {
  kind: "dynamic";
  expr: t.Expression;
  deps: string[];
  /** False when the expression has no reactive inputs and can be emitted once. */
  reactive: boolean;
  /** This expression calls an ordinary module function that returns React JSX. */
  reactValue?: boolean;
  /** Direct call of a local JSX helper, mounted once with live arguments. */
  localHelper?: boolean;
}

export interface WhenView {
  kind: "when";
  test: t.Expression;
  deps: string[];
  consequent: View;
  alternate: View | null;
  /** `left && right`: the falsy left operand is rendered, as React does. */
  logical?: boolean;
  /** Branch-local `const`s from a guard body, emitted inside the consequent thunk. */
  bindings?: BranchBinding[];
}

/**
 * `switch` over a discriminant where every case returns a view. Lowered to the
 * runtime's `match`, keyed so a string discriminant and a non-string one with
 * the same text stay distinct — `switch` compares strictly.
 */
export interface MatchView {
  kind: "match";
  discriminant: t.Expression;
  deps: string[];
  cases: Array<{ key: string; bindings: BranchBinding[]; body: View }>;
  /** The `default` branch, or the view the body falls through to when absent. */
  fallback: { bindings: BranchBinding[]; body: View } | null;
}

export interface EachView {
  kind: "each";
  list: t.Expression;
  deps: string[];
  item: t.LVal;
  index: t.Identifier | null;
  key: t.Expression | null;
  /**
   * Leading `const` declarations from a block-bodied callback, scoped to the
   * row. A reactive one becomes a row-scoped derived accessor, so
   * `const isActive = pathname === link.href` tracks the route per row.
   */
  bindings: BranchBinding[];
  body: View;
}

export interface FragmentView {
  kind: "fragment";
  children: View[];
}

/* ------------------------------------------------------------------ */
/* Units                                                               */
/* ------------------------------------------------------------------ */

export interface DestructuredProp {
  /** Property name on the incoming props object. */
  key: string;
  /** Binding name inside the component. */
  local: string;
}

export interface ComponentIR {
  name: string;
  /** Destructured props (`{ value: label }` -> key `value`, local `label`), or null for a props object. */
  destructured: DestructuredProp[] | null;
  /**
   * `{ label, ...rest }`: the rest binding's name and the destructured keys it
   * excludes. Lowered to a reactive remainder record over the props input.
   */
  rest?: { local: string; excluded: string[] } | null;
  /** Default expressions keyed by local name. */
  defaults: Record<string, t.Expression>;
  propsName: string;
  /**
   * True when a destructuring unit reads the props record anyway: the analyzer
   * normalized a rest binding's static-key reads onto it. The parameter then
   * carries a synthesised name, so lowering can bind props member reads without
   * capturing a source identifier that happens to be spelled `props`.
   */
  readsProps?: boolean;
  bindings: Binding[];
  effects: EffectIR[];
  view: View | null;
  mode: Mode;
  /** Stateless all-foreign view: its bridge may compose directly in the outer React tree. */
  outerComposable?: boolean;
  /** A bridged opaque child reaches mixed compiled host topology that needs an outer React projection. */
  reactOwnedSlot?: boolean;
  diagnostics: Diagnostic[];
  /** Statically named module context identities consumed by this unit. */
  contextReferences?: t.Expression[];
  /** Imported custom hooks whose own context metadata must propagate. */
  importedContextHooks?: string[];
  /** Imported component values whose compiled context metadata must propagate. */
  importedContextComponents?: string[];
  /** React prop keys that carry a context identity read directly by this component. */
  contextPropKeys?: string[];
  /** Original node, kept so a bailout can re-emit the component verbatim. */
  node: t.Function;
}

/** What a compiled custom hook returns, so call sites know which fields are reactive. */
export interface HookSignature {
  name: string;
  /** Object field or array index -> role. */
  fields: Record<string, "accessor" | "setter" | "value">;
  /** Role inherited by object fields introduced through a supported spread. */
  rest?: "accessor" | "setter" | "value";
  /** For `[value, setValue]` shapes: setter field -> value field. */
  setterOf: Record<string, string>;
  shape: "object" | "array" | "value";
}

export interface HookIR extends Omit<ComponentIR, "view"> {
  returns: t.Expression | null;
  signature: HookSignature;
  /**
   * Names a hook's parameter list binds beyond the positional accessors —
   * a default value, or a field of a destructured options object. Each is
   * emitted as an accessor at the top of the body, so the rest of the unit sees
   * an ordinary reactive name and the whole parameter list stays positional.
   */
  paramBindings?: ParamBinding[];
}

/** One name bound from a hook parameter that is not a plain identifier. */
export interface ParamBinding {
  /** The name the body uses. */
  local: string;
  /** The positional parameter it reads from. */
  from: string;
  /** Property of that parameter, or null for the parameter itself. */
  key: string | null;
  /** Applied when the value is `undefined`, exactly as React applies a default. */
  fallback: t.Expression | null;
}

export interface ModuleIR {
  /** Analyzed source provenance and policy, shared unchanged with lowering. */
  external?: ExternalScope;
  components: ComponentIR[];
  hooks: HookIR[];
  /** Local class components (kept on React, mounted as islands). */
  classComponents: string[];
  /** Ordinary top-level functions whose residual JSX produces React values. */
  reactValueFunctions: string[];
  /**
   * `use*` functions that call no hook. Not units: they are ordinary functions
   * the name convention swept up, and they are reported so a coverage number is
   * measured against hooks rather than against everything named like one.
   */
  plainFunctions: string[];
  /** `lazy(...)` bindings: compiled-convention components the runtime provides. */
  lazyComponents: string[];
  /** Every identifier the source occupies plus the names analysis synthesised; lowering allocates against it. */
  names: Set<string>;
  diagnostics: Diagnostic[];
}
