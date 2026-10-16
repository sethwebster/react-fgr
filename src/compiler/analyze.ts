/**
 * React semantic analysis.
 *
 * Reads a module as React — components, hooks, props, JSX — and produces the
 * Reactive IR. Nothing here knows about the DOM or about any particular runtime.
 */

import * as t from "@babel/types";
import { defersWork, freeIdentifiers, identifierNames, isReferencePosition, patternNames, propsKeyOf, uniqueName, walk } from "./ast.js";
import { abiMismatch, resolveExternalHook, type ManifestSet } from "./manifest.js";
import { INERT_REACT_EXPORTS, KNOWN_REACT_EXPORTS, REACT_API, REPLACED_REACT_EXPORTS } from "./react-api.js";
import { isEventAttributeName, reactEventName } from "../shared/dom-tables.js";
import type {
  Binding,
  BranchBinding,
  ComponentIR,
  DestructuredProp,
  Diagnostic,
  EffectIR,
  HookIR,
  HookSignature,
  Mode,
  ModuleIR,
  PropIR,
  View,
  ViewCallback,
  ParamBinding,
} from "./ir.js";

/**
 * React built-ins with a native lowering. Each maps to a runtime helper that
 * implements the hook's contract on the reactive graph; `fields` describes the
 * reactivity of what it returns, `args` how each argument crosses the boundary.
 */
interface BuiltinHook {
  helper: string;
  shape: "object" | "array" | "value";
  fields: Record<string, "accessor" | "setter" | "value">;
  args: Array<"raw" | "accessor" | "callback">;
}

const BUILTIN_HOOKS: Record<string, BuiltinHook> = {
  useReducer: { helper: "useReducer", shape: "array", fields: { "0": "accessor", "1": "value" }, args: ["callback", "raw", "callback"] },
  useTransition: { helper: "useTransition", shape: "array", fields: { "0": "accessor", "1": "value" }, args: [] },
  useDeferredValue: { helper: "useDeferredValue", shape: "value", fields: { value: "accessor" }, args: ["accessor"] },
  useSyncExternalStore: { helper: "useSyncExternalStore", shape: "value", fields: { value: "accessor" }, args: ["callback", "callback", "callback"] },
  useContext: { helper: "useContext", shape: "value", fields: { value: "accessor" }, args: ["raw"] },
  useId: { helper: "useId", shape: "value", fields: { value: "value" }, args: [] },
  useOptimistic: { helper: "useOptimistic", shape: "array", fields: { "0": "accessor", "1": "value" }, args: ["accessor", "callback"] },
  useActionState: { helper: "useActionState", shape: "array", fields: { "0": "accessor", "1": "value", "2": "accessor" }, args: ["callback", "raw", "raw"] },
  // The event function reads live state untracked; the Effect calling it does
  // not depend on it, so it is a plain value binding.
  useEffectEvent: { helper: "effectEvent", shape: "value", fields: { value: "value" }, args: ["callback"] },
  // Explicit hook island: `const r = useReactHook(useThing, a, b)`. The hook
  // itself is passed raw; every argument crosses as an accessor.
  useReactHook: { helper: "useReactHook", shape: "value", fields: { value: "accessor" }, args: ["raw", "accessor"] },
};

for (const name of Object.keys(BUILTIN_HOOKS)) {
  if (REACT_API[name]?.kind !== "hook") throw new Error(`react-fgr: built-in hook ${name} is missing from REACT_API`);
}

/* ------------------------------------------------------------------ */
/* React bindings                                                      */
/* ------------------------------------------------------------------ */

/**
 * What the module binds React's API to. Constructs are recognised through
 * these bindings, never by spelling: `import { useState as state }` makes
 * `state(0)` state, and a local `function useState` is a custom hook.
 */
export interface ReactScope {
  /** Local name of a react/react-dom named import -> the export it binds. */
  reactBindings: Map<string, string>;
  /**
   * Locals holding a React namespace (default and namespace imports). A bare
   * `React` the module never binds is included, so harness code that receives
   * React by injection resolves `React.useState` the same way.
   */
  reactNamespaces: Set<string>;
  /** Every module-level binding: imports from any source and top-level declarations. */
  bound: Set<string>;
  /** Local imported name -> module specifier. */
  imports: Map<string, string>;
  /** Local imported name -> the export it was imported as ("default" for default imports). */
  importedAs: Map<string, string>;
  /**
   * Module-level aliases of a React effect hook — `const useIsomorphicLayoutEffect
   * = typeof window !== "undefined" ? useLayoutEffect : useEffect` is the idiom,
   * and it is how most hook libraries call an effect. `ambiguous` records that
   * the branches named different hooks, so the call site can say which timing it
   * took.
   */
  effectAliases: Map<string, { api: string; ambiguous: boolean }>;
}

/**
 * Effect hooks in commit order, earliest first. An alias whose branches
 * disagree binds to the earliest of them: that is the branch a browser takes
 * for the `typeof window` idiom, and running earlier is what code measuring
 * layout before paint depends on.
 */
const EFFECT_HOOKS = ["useInsertionEffect", "useLayoutEffect", "useEffect"];

const REACT_SOURCES = new Set(["react", "react-dom", "react-dom/client"]);

/**
 * The runtime's own entries. An import from one of them names the construct
 * the runtime already provides (`Suspense`, `Portal`, `useReducer`), so it
 * resolves exactly as the React spelling does instead of looking foreign.
 */
export const RUNTIME_SOURCES = new Set(["react-fgr/runtime", "react-fgr/runtime/react"]);

export function reactScopeOf(program: t.Program): ReactScope {
  const reactBindings = new Map<string, string>();
  const reactNamespaces = new Set<string>();
  const bound = new Set<string>();
  const imports = new Map<string, string>();
  const importedAs = new Map<string, string>();

  for (const statement of program.body) {
    if (statement.type === "ImportDeclaration") {
      const source = statement.source.value;
      for (const specifier of statement.specifiers) {
        const local = specifier.local.name;
        const exported =
          specifier.type === "ImportDefaultSpecifier"
            ? "default"
            : specifier.type === "ImportSpecifier"
              ? specifier.imported.type === "Identifier"
                ? specifier.imported.name
                : specifier.imported.value
              : local;
        bound.add(local);
        imports.set(local, source);
        importedAs.set(local, exported);
        const runtime = RUNTIME_SOURCES.has(source) && exported in REACT_API;
        if (!REACT_SOURCES.has(source) && !runtime) continue;
        if (specifier.type === "ImportSpecifier") reactBindings.set(local, exported);
        else if (!runtime) reactNamespaces.add(local);
      }
      continue;
    }
    const node =
      statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
        ? (statement.declaration as t.Statement | null)
        : statement;
    if (!node) continue;
    if ((node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") && node.id) bound.add(node.id.name);
    else if (node.type === "VariableDeclaration") {
      for (const declarator of node.declarations) for (const name of patternNames(declarator.id)) bound.add(name);
    }
  }
  if (!bound.has("React")) reactNamespaces.add("React");
  const scope: ReactScope = { reactBindings, reactNamespaces, bound, imports, importedAs, effectAliases: new Map() };

  // A second pass, because resolving an alias needs every binding in place:
  // `reactExportOf` treats a name the module binds as not React's.
  for (const statement of program.body) {
    const node =
      statement.type === "ExportNamedDeclaration" ? (statement.declaration as t.Statement | null) : statement;
    if (node?.type !== "VariableDeclaration") continue;
    for (const declarator of node.declarations) {
      if (declarator.id.type !== "Identifier" || !declarator.init) continue;
      const alias = effectAliasOf(declarator.init, scope);
      if (alias) scope.effectAliases.set(declarator.id.name, alias);
    }
  }
  return scope;
}

/** A hook-shaped call whose binding comes from an import declaration. */
export interface LocalHookReference {
  /** Exported hook name (before any local import alias). */
  name: string;
  /** Source spelling from the import declaration. */
  specifier: string;
  /** Stable lexical discriminator for parallel calls. */
  index: number;
}

/**
 * Collect imported hook calls from the parsed program with lexical shadowing
 * respected. Walking each non-import statement separately deliberately leaves
 * module imports free while the shared walker still tracks function params and
 * block bindings. This is the same parsed binding truth for named aliases and
 * namespace members; build integrations must not reconstruct it with regexes.
 */
export function localHookReferencesOf(program: t.Program): LocalHookReference[] {
  const named = new Map<string, { name: string; specifier: string }>();
  const namespaces = new Map<string, string>();
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration") continue;
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportNamespaceSpecifier") {
        namespaces.set(specifier.local.name, statement.source.value);
      } else if (specifier.type === "ImportSpecifier") {
        const name = specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value;
        if (/^use[A-Z]/.test(name)) named.set(specifier.local.name, { name, specifier: statement.source.value });
      } else if (/^use[A-Z]/.test(specifier.local.name)) {
        named.set(specifier.local.name, { name: "default", specifier: statement.source.value });
      }
    }
  }

  const references = new Map<string, LocalHookReference>();
  const record = (name: string, specifier: string, index: number) => {
    const reference = { name, specifier, index };
    references.set(`${specifier}\0${name}\0${index}`, reference);
  };
  for (const statement of program.body) {
    if (statement.type === "ImportDeclaration") continue;
    walk(statement, {
      enter(node, _parent, _key, _replace, scope) {
        if (node.type !== "CallExpression") return;
        if (node.callee.type === "Identifier") {
          const imported = named.get(node.callee.name);
          if (imported && !scope.has(node.callee.name)) record(imported.name, imported.specifier, node.start ?? 0);
          return;
        }
        if (
          node.callee.type === "MemberExpression" &&
          !node.callee.computed &&
          node.callee.object.type === "Identifier" &&
          node.callee.property.type === "Identifier" &&
          /^use[A-Z]/.test(node.callee.property.name) &&
          !scope.has(node.callee.object.name)
        ) {
          const specifier = namespaces.get(node.callee.object.name);
          if (specifier) record(node.callee.property.name, specifier, node.start ?? 0);
        }
      },
    });
  }
  return [...references.values()].sort((left, right) =>
    left.index - right.index ||
    (left.specifier < right.specifier ? -1 : left.specifier > right.specifier ? 1 : left.name < right.name ? -1 : left.name > right.name ? 1 : 0),
  );
}

/**
 * The effect hook a module-level initializer names, following the conditional
 * and logical forms libraries pick between hooks with. Returns null unless
 * *every* branch is an effect hook, so an alias of something else — or of
 * something unresolvable — stays unknown rather than being guessed at.
 */
function effectAliasOf(init: t.Expression, scope: ReactScope): { api: string; ambiguous: boolean } | null {
  const found: string[] = [];
  const visit = (node: t.Expression): boolean => {
    if (node.type === "ConditionalExpression") return visit(node.consequent) && visit(node.alternate);
    if (node.type === "LogicalExpression") return visit(node.left as t.Expression) && visit(node.right);
    const api = reactExportOfExpression(node, scope);
    if (!api || !EFFECT_HOOKS.includes(api)) return false;
    found.push(api);
    return true;
  };
  if (!visit(init) || !found.length) return null;
  const earliest = found.reduce((a, b) => (EFFECT_HOOKS.indexOf(a) <= EFFECT_HOOKS.indexOf(b) ? a : b));
  return { api: earliest, ambiguous: found.some((api) => api !== found[0]) };
}

/**
 * The React export a free identifier resolves to: through its react import,
 * or by name when the module never binds it (React supplied by the harness).
 */
export function reactExportOf(name: string, scope: ReactScope): string | null {
  const bound = scope.reactBindings.get(name);
  if (bound) return bound;
  if (scope.bound.has(name)) return null;
  return name in REACT_API ? name : null;
}

/** The React export an identifier or `Namespace.member` expression resolves to. */
export function reactExportOfExpression(node: t.Node, scope: ReactScope): string | null {
  if (node.type === "Identifier") return reactExportOf(node.name, scope);
  if (
    node.type === "MemberExpression" &&
    !node.computed &&
    node.property.type === "Identifier" &&
    node.object.type === "Identifier" &&
    scope.reactNamespaces.has(node.object.name)
  ) {
    return node.property.name;
  }
  return null;
}

/** The React export a JSX tag (`Suspense`, `S`, `React.Suspense`) resolves to. */
function reactExportOfTag(tag: string, scope: ReactScope): string | null {
  const parts = tag.split(".");
  if (parts.length === 1) return reactExportOf(parts[0], scope);
  if (parts.length === 2 && scope.reactNamespaces.has(parts[0])) return parts[1];
  return null;
}

/** A hook call's target, resolved through the module's bindings. */
interface HookRef {
  /** The React export when `react`; otherwise the local (custom) hook name. */
  name: string;
  react: boolean;
  /** Written as `object.useX(...)`. */
  namespaced: boolean;
  /** Resolved through a module-level alias whose branches named different hooks. */
  aliased?: { local: string; ambiguous: boolean };
}

function hookNameOf(callee: t.Expression | t.V8IntrinsicIdentifier, scope: ReactScope): HookRef | null {
  if (callee.type === "Identifier") {
    const api = reactExportOf(callee.name, scope);
    if (api && REACT_API[api]?.kind === "hook") return { name: api, react: true, namespaced: false };
    // A module-level alias of an effect hook is still that effect hook. Without
    // this the call is an unrecognized bare statement, and every library that
    // wraps `useLayoutEffect`/`useEffect` behind one name bails out.
    const alias = scope.effectAliases.get(callee.name);
    if (alias) {
      return { name: alias.api, react: true, namespaced: false, aliased: { local: callee.name, ambiguous: alias.ambiguous } };
    }
    return /^use[A-Z]/.test(callee.name) ? { name: callee.name, react: false, namespaced: false } : null;
  }
  if (callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier") {
    const name = callee.property.name;
    if (!/^use[A-Z]/.test(name)) return null;
    const react = reactExportOfExpression(callee, scope) === name && REACT_API[name]?.kind === "hook";
    return { name, react, namespaced: true };
  }
  return null;
}

/** Handler props are imperative callbacks, passed and received as plain functions. */
export function isHandlerProp(name: string): boolean {
  return /^on[A-Z]/.test(name);
}

/**
 * A `const` holding JSX, resolvable from view positions. The expression is
 * re-analyzed (cloned) per use, so each position gets its own materialization —
 * matching React, which re-evaluates the element per render position rather
 * than sharing DOM. `env` is the declaration-time environment: React evaluates
 * the JSX at the declaration, so its reads bind there.
 */
interface ViewLocalRecord {
  expr: t.Expression;
  env: Env;
  /** View-position resolutions, checked against source reads so an opaque escape refuses. */
  uses: number;
}

/** A local function whose return is markup, claimed as a view function. */
interface ViewFunctionRecord {
  fn: t.FunctionExpression | t.ArrowFunctionExpression | t.FunctionDeclaration;
  uses: number;
  /** True while its own body is being analyzed; a recursive `.map(self)` must not inline. */
  analyzing?: boolean;
}

/** Bookkeeping for one function body being analyzed. */
class Env {
  accessors = new Set<string>();
  handlerProps = new Set<string>();
  /** Setter name -> the signal it writes. */
  setters = new Map<string, string>();
  /** Local functions whose bodies read reactive values (so calling them is reactive), with the reads each performs. */
  reactiveFunctions = new Map<string, SnapshotTargets>();
  refs = new Set<string>();
  /** `const` bindings holding JSX; resolved at view-position uses. Records are shared across forks so use counts aggregate. */
  viewLocals = new Map<string, ViewLocalRecord>();
  /** Local JSX-returning helpers claimed as view functions. */
  viewFunctions = new Map<string, ViewFunctionRecord>();
  /** Locals whose value is a React element from an ordinary module producer. */
  reactValues = new Map<string, { uses: number }>();
  propsName = "props";
  /** Prop names bound by destructuring; null when the unit uses a props object. */
  destructured: Set<string> | null = null;
  usesPropsObject = false;
  /** Number of JSX spreads that forward the whole props object. */
  propsObjectSpreads = 0;
  /** Every identifier declared in the body, so a module-level lookup knows when it is shadowed. */
  localNames = new Set<string>();
  /** Body-level bindings initialized with an array literal, resolvable as a named dependency array. */
  localArrays = new Map<string, { node: t.ArrayExpression; kind: "const" | "let" | "var" }>();

  constructor(init?: Partial<Env>) {
    if (init) Object.assign(this, init);
  }

  fork(extraAccessors: string[]): Env {
    const next = new Env();
    next.accessors = new Set([...this.accessors, ...extraAccessors]);
    next.handlerProps = new Set(this.handlerProps);
    next.setters = new Map(this.setters);
    next.reactiveFunctions = new Map(this.reactiveFunctions);
    next.refs = new Set(this.refs);
    next.viewLocals = new Map(this.viewLocals);
    next.viewFunctions = new Map(this.viewFunctions);
    next.reactValues = new Map(this.reactValues);
    next.propsName = this.propsName;
    next.destructured = this.destructured;
    next.usesPropsObject = this.usesPropsObject;
    next.propsObjectSpreads = this.propsObjectSpreads;
    next.localNames = new Set(this.localNames);
    next.localArrays = new Map(this.localArrays);
    return next;
  }

  /** Removes every trace of `name`: a callback parameter shadows outer bindings. */
  unbind(name: string): void {
    this.accessors.delete(name);
    this.handlerProps.delete(name);
    this.setters.delete(name);
    this.reactiveFunctions.delete(name);
    this.refs.delete(name);
    this.viewLocals.delete(name);
    this.viewFunctions.delete(name);
    this.reactValues.delete(name);
  }

  isAccessor = (name: string) => this.accessors.has(name);
  isSetter = (name: string) => this.setters.has(name);
}

/** Module-level resolution info: what a capitalized JSX tag can legally be. */
export interface ModuleScope extends ReactScope {
  /** Function components compiled in this module. */
  locals: Set<string>;
  /** Local class components — React code, mounted as islands. */
  reactUnits: Set<string>;
  /** Ordinary module functions whose return value is React-renderable JSX. */
  reactValueFunctions: Set<string>;
  /** Every identifier the source occupies plus every name analysis synthesises; `fresh` allocates against it. */
  names: Set<string>;
  /** A name no source identifier and no earlier synthesised binding uses. */
  fresh(prefix: string): string;
  /** Application-supplied hook manifests, keyed by package specifier. */
  manifests?: ManifestSet;
  /**
   * Resolves a hook exported by a relative import — supplied by a build
   * integration that has already compiled the sibling module. Returns null
   * when the module has not been seen (or does not export the hook).
   */
  resolveLocalHook?: (name: string, specifier: string) => HookSignature | null;
  /**
   * Resolves a component exported by a relative import: the mode it compiled
   * to, or null when the module cannot be seen (or does not export it).
   */
  resolveLocalComponent?: (name: string, specifier: string) => Mode | null;
  /**
   * The true compiled mode behind a client-boundary export, when its unit
   * compiled. `resolveLocalComponent` answers `bailout` for every export of a
   * `"use client"` module because its public value is the bridge; this answers
   * what the compiler actually reached, so a compiled importer can bind the
   * raw compiled export instead of islanding the bridge.
   */
  resolveLocalBoundary?: (name: string, specifier: string) => Mode | null;
  /**
   * Module-level bindings initialized with an array literal, so an effect's
   * dependency argument written as an identifier can resolve to its elements.
   * The declaration kind is kept: only a `const` array has fixed elements.
   */
  moduleArrays?: Map<string, { node: t.ArrayExpression; kind: "const" | "let" | "var" }>;
}

interface Ctx {
  env: Env;
  /** Namespace of the element currently being analyzed; SVG's `foreignObject` reverts to HTML. */
  namespace: "html" | "svg";
  diagnostics: Diagnostic[];
  hooks: Map<string, HookSignature>;
  module: ModuleScope;
  unit: string;
  /** What kind of unit the body belongs to; a hook has no view to branch between. */
  kind: "component" | "hook";
  /**
   * True once the body has passed a guard (an early return or a returning
   * switch). Everything after runs only when every guard failed, which is where
   * React's rules of hooks draw their line: a hook call here is conditional.
   */
  guarded: boolean;
  /**
   * The unit's rest-props binding, when it has one. `uses` counts JSX spread
   * positions consuming it; any other reference is a value read the remainder
   * record cannot honor, so the unit refuses (checked after the body).
   */
  rest: { local: string; uses: number } | null;
  /**
   * Unit-local `const` bindings with a capitalized name, recorded so a JSX tag
   * naming one resolves through its initializer's value set (a conditional over
   * known components and string literals) instead of refusing.
   */
  tagBindings: Map<string, t.Expression>;
  /** Capitalized `let`/`var` bindings: a tag over one refuses by name. */
  mutableTags: Set<string>;
  /** Equality cutoffs recovered from member paths used directly by the view. */
  projections: Binding[];
  bail: (code: string, message: string, node?: t.Node) => void;
  warn: (code: string, message: string, node?: t.Node) => void;
  note: (code: string, message: string, node?: t.Node) => void;
}

function makeCtx(
  unit: string,
  kind: Ctx["kind"],
  env: Env,
  hooks: Map<string, HookSignature>,
  module: ModuleScope,
  diagnostics: Diagnostic[],
): Ctx {
  const emit = (severity: Diagnostic["severity"]) => (code: string, message: string, node?: t.Node) => {
    diagnostics.push({
      severity,
      code,
      message,
      component: unit,
      line: node?.loc?.start.line,
      column: node?.loc?.start.column,
    });
  };
  return {
    env,
    namespace: "html",
    diagnostics,
    hooks,
    module,
    unit,
    kind,
    guarded: false,
    rest: null,
    tagBindings: new Map(),
    mutableTags: new Set(),
    projections: [],
    bail: emit("error"),
    warn: emit("warning"),
    note: emit("info"),
  };
}

/* ------------------------------------------------------------------ */
/* Reactivity queries                                                  */
/* ------------------------------------------------------------------ */

function reactiveDeps(node: t.Node, env: Env): string[] {
  const free = freeIdentifiers(node, env.usesPropsObject ? env.propsName : undefined);
  const deps: string[] = [];
  for (const name of free.names) {
    if (env.accessors.has(name) || env.reactiveFunctions.has(name)) deps.push(name);
  }
  for (const name of free.props) deps.push(`${env.propsName}.${name}`);
  return deps;
}

/** Handler identity is captured as a value, not added to inferred effect inputs. */
function inferredDeps(node: t.Node, env: Env): string[] {
  return reactiveDeps(node, env).filter(name => {
    if (env.handlerProps.has(name) || (name.startsWith(`${env.propsName}.`) && isHandlerProp(name.slice(env.propsName.length + 1)))) return false;
    const fn = env.reactiveFunctions.get(name);
    return !fn || fn.snapshots.some(value => !env.handlerProps.has(value)) || fn.propSnapshots.some(value => !isHandlerProp(value));
  });
}

function isReactive(node: t.Node, env: Env): boolean {
  return reactiveDeps(node, env).length > 0;
}

interface SnapshotTargets {
  snapshots: string[];
  propSnapshots: string[];
}

/**
 * Reactive reads a function body performs, snapshotted at invocation entry,
 * including those of the local reactive functions it calls: a handler's entry
 * snapshot then covers everything its callees read within the frame.
 */
function snapshotTargets(node: t.Node, env: Env): SnapshotTargets {
  const free = freeIdentifiers(node, env.usesPropsObject ? env.propsName : undefined);
  const snapshots = new Set<string>();
  const propSnapshots = new Set<string>();
  for (const name of free.names) {
    if (env.accessors.has(name)) snapshots.add(name);
    const callee = env.reactiveFunctions.get(name);
    if (!callee) continue;
    for (const snapshot of callee.snapshots) snapshots.add(snapshot);
    for (const snapshot of callee.propSnapshots) propSnapshots.add(snapshot);
  }
  for (const name of free.props) propSnapshots.add(name);
  return { snapshots: [...snapshots], propSnapshots: [...propSnapshots] };
}

/* ------------------------------------------------------------------ */
/* Memoization policy                                                  */
/* ------------------------------------------------------------------ */

/**
 * Whether a derived value earns a cache node.
 *
 * Cheap scalar expressions are better fused into their consumers: a memo node
 * costs a graph edge and an allocation to save an addition. A value is cached
 * when it allocates (identity matters downstream), when it calls anything (cost
 * is unknown), or when more than one consumer would otherwise repeat the work.
 */
function shouldMemoize(expr: t.Node, useCount: number): boolean {
  if (useCount > 1) return true;
  let expensive = false;
  const visit = (node: t.Node | null | undefined) => {
    if (!node || expensive) return;
    if (
      node.type === "ObjectExpression" ||
      node.type === "ArrayExpression" ||
      node.type === "NewExpression" ||
      node.type === "CallExpression" ||
      node.type === "OptionalCallExpression"
    ) {
      expensive = true;
      return;
    }
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[node.type] || []) {
      const child = (node as any)[key];
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  };
  visit(expr);
  return expensive;
}

/* ------------------------------------------------------------------ */
/* Inline projection recovery                                         */
/* ------------------------------------------------------------------ */

/** The reactive root of a static member chain, or null for a dynamic path. */
function staticMemberRoot(node: t.MemberExpression | t.OptionalMemberExpression): string | null {
  let current: t.Expression | t.Super = node;
  while (current.type === "MemberExpression" || current.type === "OptionalMemberExpression") {
    const property = current.property;
    if (
      (current.computed && property.type !== "StringLiteral" && property.type !== "NumericLiteral") ||
      (!current.computed && property.type !== "Identifier")
    ) {
      return null;
    }
    current = current.object;
  }
  return current.type === "Identifier" ? current.name : null;
}

function isProjectionRoot(root: string, ctx: Ctx): boolean {
  return ctx.env.accessors.has(root) || (ctx.env.usesPropsObject && root === ctx.env.propsName);
}

/**
 * Turns static member paths at reactive view sinks into ordinary computed
 * bindings. Event bodies keep snapshot semantics, and row-local paths stay in
 * the row graph rather than being hoisted into component scope.
 */
function recoverInlineProjections(
  expression: t.Expression,
  ctx: Ctx,
  env: Env,
  includeWholeExpression = false,
): t.Expression {
  if (env !== ctx.env || (!includeWholeExpression && !shouldMemoize(expression, 1))) return expression;
  let result = t.cloneNode(expression, true);
  walk(
    result,
    {
      enter(current, parent, key, replace, scope) {
        if (t.isFunction(current)) return false;
        if (current.type !== "MemberExpression" && current.type !== "OptionalMemberExpression") return;
        // A whole member at a component boundary needs a cutoff. A whole
        // member at an equality-aware DOM sink does not.
        if (!includeWholeExpression && !parent) return;
        if (
          ((parent?.type === "CallExpression" || parent?.type === "OptionalCallExpression" || parent?.type === "NewExpression") &&
            key === "callee") ||
          (parent?.type === "TaggedTemplateExpression" && key === "tag") ||
          (parent?.type === "AssignmentExpression" && key === "left") ||
          parent?.type === "UpdateExpression" ||
          (parent?.type === "UnaryExpression" && parent.operator === "delete")
        ) {
          return;
        }

        const root = staticMemberRoot(current);
        if (!root || scope.has(root) || !isProjectionRoot(root, ctx)) return;
        const deps = reactiveDeps(current, env);
        if (!deps.length) return;

        const name = ctx.module.fresh("_$path");
        ctx.projections.push({
          kind: "derived",
          name,
          expr: t.cloneNode(current, true),
          block: null,
          deps,
          memoized: true,
          explicit: false,
          projection: true,
        });
        ctx.env.accessors.add(name);
        replace(t.identifier(name));
        return false;
      },
    },
    (next) => {
      result = next as t.Expression;
    },
  );
  return result;
}

/* ------------------------------------------------------------------ */
/* JSX                                                                 */
/* ------------------------------------------------------------------ */

function jsxName(node: t.JSXIdentifier | t.JSXMemberExpression | t.JSXNamespacedName): string {
  if (node.type === "JSXIdentifier") return node.name;
  if (node.type === "JSXNamespacedName") return `${node.namespace.name}:${node.name.name}`;
  return `${jsxName(node.object)}.${node.property.name}`;
}

function jsxNameToExpression(node: t.JSXIdentifier | t.JSXMemberExpression | t.JSXNamespacedName): t.Expression {
  if (node.type === "JSXIdentifier") return t.identifier(node.name);
  if (node.type === "JSXNamespacedName") return t.identifier(node.name.name);
  return t.memberExpression(jsxNameToExpression(node.object), t.identifier(node.property.name));
}

function isComponentTag(name: string): boolean {
  return /^[A-Z]/.test(name) || name.includes(".");
}

/** JSX text semantics: interior whitespace collapses, lines that are only whitespace vanish. */
function normalizeJSXText(raw: string): string {
  const lines = raw.split(/\r\n|\n|\r/);
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    if (i > 0) line = line.replace(/^[ \t]+/, "");
    if (i < lines.length - 1) line = line.replace(/[ \t]+$/, "");
    if (line) kept.push(line);
  }
  return kept.join(" ");
}

function analyzeProps(
  attributes: Array<t.JSXAttribute | t.JSXSpreadAttribute>,
  ctx: Ctx,
  env: Env,
  isComponent: boolean,
): { props: PropIR[]; key: t.Expression | null } {
  const props: PropIR[] = [];
  let key: t.Expression | null = null;

  for (const attribute of attributes) {
    if (attribute.type === "JSXSpreadAttribute") {
      const argument = attribute.argument;
      if (containsJSX(argument)) {
        ctx.bail("spread-props", "A JSX spread whose argument contains JSX cannot be lowered.", attribute);
        continue;
      }
      if (containsReactValueProducerCall(argument, ctx.module) || containsReactValueLocal(argument, env)) {
        ctx.bail(
          "react-value-position",
          "A JSX spread contains a React-renderable helper result. Render that value directly in child position instead of forwarding it through props.",
          attribute,
        );
        continue;
      }
      // A rest binding or the whole props object is a reactive record and is
      // forwarded as-is; per-key reads subscribe individually and key
      // additions/removals propagate. Any other expression is snapshotted at
      // each merged read, tracking whatever the expression itself reads.
      const record =
        argument.type === "Identifier" &&
        !env.accessors.has(argument.name) &&
        ((ctx.rest && argument.name === ctx.rest.local) ||
          (env.usesPropsObject && argument.name === env.propsName));
      if (record && ctx.rest && (argument as t.Identifier).name === ctx.rest.local) ctx.rest.uses++;
      if (record && argument.type === "Identifier" && argument.name === env.propsName) env.propsObjectSpreads++;
      const deps = record ? [] : reactiveDeps(argument, env);
      if (!record) warnRefReads(argument, ctx);
      props.push({
        name: "...",
        value: argument,
        spread: record ? "record" : "expr",
        dynamic: deps.length > 0,
        handler: false,
        deps,
        snapshots: [],
        propSnapshots: [],
      });
      continue;
    }
    const name = jsxName(attribute.name);
    if (!isComponent && isEventAttributeName(name) && !reactEventName(name)) {
      // React refuses to write these, because a string value would become an
      // inline script attribute. Say so rather than dropping it in silence.
      ctx.warn(
        "miscased-handler",
        `\`${name}\` is not a React event handler. React events use the camelCase naming convention, for example \`onClick\`; React drops anything else that starts with "on", and so does this compiler, because a string value would become an inline script attribute.`,
        attribute,
      );
      continue;
    }
    let value: t.Expression;
    if (attribute.value == null) {
      value = t.booleanLiteral(true);
    } else if (attribute.value.type === "StringLiteral") {
      value = attribute.value;
    } else if (attribute.value.type === "JSXExpressionContainer") {
      if (attribute.value.expression.type === "JSXEmptyExpression") continue;
      value = attribute.value.expression as t.Expression;
    } else {
      value = attribute.value as t.Expression;
    }

    if (name === "key") {
      key = value;
      continue;
    }

    if (value.type === "JSXElement" || value.type === "JSXFragment") {
      props.push({
        name,
        value: t.nullLiteral(),
        jsxView: analyzeJSX(value, ctx, env),
        dynamic: false,
        handler: false,
        deps: [],
        snapshots: [],
        propSnapshots: [],
      });
      continue;
    }

    // A `const` holding JSX passed by name is the JSX itself, one position of
    // its shared evaluation: `header={header}` composes exactly as the inline
    // element would.
    if (value.type === "Identifier") {
      const local = env.viewLocals.get(value.name);
      if (local) {
        local.uses++;
        props.push({
          name,
          value: t.nullLiteral(),
          jsxView: analyzeChildExpression(t.cloneNode(local.expr, true), ctx, local.env),
          dynamic: false,
          handler: false,
          deps: [],
          snapshots: [],
          propSnapshots: [],
        });
        continue;
      }
      // A view function passed by name crosses as the marked view-returning
      // function its binding already is; the reference is a claimed use.
      const viewFn = env.viewFunctions.get(value.name);
      if (viewFn) viewFn.uses++;
    }

    if (containsReactValueProducerCall(value, ctx.module) || containsReactValueLocal(value, env)) {
      ctx.bail(
        "react-value-position",
        `\`${name}\` receives a React-renderable value outside an adapted child position. Render it as children or keep the receiving sink on React.`,
        attribute,
      );
      continue;
    }

    const handler = isHandlerProp(name);
    const isFunctionValue =
      value.type === "ArrowFunctionExpression" || value.type === "FunctionExpression";
    if (!handler && !isFunctionValue) value = recoverInlineProjections(value, ctx, env, isComponent);
    const deps = reactiveDeps(value, env);
    // Components take every non-handler prop as an accessor so the child can
    // depend on it without the parent re-running. A function literal under a
    // non-handler name is imperative code the child calls itself (`format`);
    // it crosses the boundary as a value behind that same accessor protocol.
    // Host elements only need an accessor when the value actually varies.
    const functionValue = isComponent && !handler && isFunctionValue;
    const dynamic = !handler && (isComponent ? !isFunctionValue : deps.length > 0);
    const cutoff = isComponent && dynamic && deps.length > 0 && isCutoffShaped(value);
    const imperative = handler || isFunctionValue;
    if (imperative && containsJSX(value)) {
      // A function-valued prop on a component whose return is a view is a
      // render prop: it compiles as a view-returning function. The callee
      // calls it and materializes the result through the normal child-view
      // machinery; a React island wraps it into an element-producing callback.
      if (functionValue && ctx.kind === "component") {
        const callback = analyzeViewCallback(
          value as t.ArrowFunctionExpression | t.FunctionExpression,
          ctx,
          env,
          "render prop",
        );
        if (callback) {
          props.push({
            name,
            value: t.nullLiteral(),
            renderProp: callback,
            dynamic: false,
            handler: false,
            deps: [],
            snapshots: [],
            propSnapshots: [],
          });
        }
        continue;
      }
      ctx.bail(
        "jsx-in-function",
        handler
          ? `\`${name}\` is a handler that builds markup, which hands JSX to code the compiler cannot see (state, an imperative API). Render the markup in the view behind state, or keep this unit on React.`
          : "A function-valued attribute on a host element cannot return markup; pass the render prop to a component, or move the JSX into the view.",
        attribute,
      );
      continue;
    }
    if (dynamic) warnRefReads(value, ctx);
    const snap = imperative ? snapshotTargets(value, env) : { snapshots: [], propSnapshots: [] };

    props.push({
      name,
      value,
      dynamic,
      cutoff,
      handler: imperative,
      ...(functionValue ? { functionValue } : {}),
      deps,
      snapshots: snap.snapshots,
      propSnapshots: snap.propSnapshots,
    });
  }

  return { props, key };
}

const COMPARISON_OPS = new Set(["===", "!==", "==", "!=", "<", ">", "<=", ">=", "instanceof", "in"]);

/**
 * Expressions whose result benefits from an equality cutoff: cheap to
 * recompute, likely unchanged when a shared input changes (`id === selected`).
 */
function isCutoffShaped(node: t.Expression): boolean {
  switch (node.type) {
    case "BinaryExpression":
      return COMPARISON_OPS.has(node.operator);
    case "UnaryExpression":
      return node.operator === "!" && isCutoffShaped(node.argument as t.Expression);
    case "LogicalExpression":
      return isCutoffShaped(node.left as t.Expression) && isCutoffShaped(node.right);
    case "BooleanLiteral":
      return true;
    default:
      return false;
  }
}

function analyzeChildren(children: t.Node[], ctx: Ctx, env: Env, componentParent = false): View[] {
  const views: View[] = [];
  for (const child of children) {
    switch (child.type) {
      case "JSXText": {
        const text = normalizeJSXText(child.value);
        if (text) views.push({ kind: "text", value: text });
        break;
      }
      case "JSXElement":
      case "JSXFragment":
        views.push(analyzeJSX(child, ctx, env));
        break;
      case "JSXExpressionContainer": {
        const expression = (child as t.JSXExpressionContainer).expression;
        if (expression.type === "JSXEmptyExpression") break;
        // Function-as-children directly under a component tag is a render prop
        // (`<List>{(item) => <Row/>}</List>`): the component calls it. Under a
        // host element React renders a function child as nothing, so the shape
        // stays refused there.
        if (
          componentParent &&
          ctx.kind === "component" &&
          (expression.type === "ArrowFunctionExpression" || expression.type === "FunctionExpression") &&
          containsJSX(expression)
        ) {
          const callback = analyzeViewCallback(expression, ctx, env, "render prop");
          if (callback) views.push({ kind: "callback", callback });
          break;
        }
        views.push(analyzeChildExpression(expression as t.Expression, ctx, env));
        break;
      }
      case "JSXSpreadChild":
        // React renders an array child identically, so the spread form buys
        // nothing; refusing by name keeps the rewrite obvious.
        ctx.bail(
          "spread-child",
          "JSX spread children (`{...expr}`) are not supported; React renders an array child the same way, so write `{expr}` instead.",
          child,
        );
        break;
    }
  }
  return views;
}

function analyzeChildExpression(expression: t.Expression, ctx: Ctx, env: Env): View {
  if (expression.type === "ConditionalExpression") {
    const test = recoverInlineProjections(expression.test, ctx, env);
    return {
      kind: "when",
      test,
      deps: reactiveDeps(test, env),
      consequent: analyzeChildExpression(expression.consequent, ctx, env),
      alternate: analyzeChildExpression(expression.alternate, ctx, env),
    };
  }

  if (expression.type === "LogicalExpression" && expression.operator === "&&") {
    const test = recoverInlineProjections(expression.left, ctx, env);
    // React renders the left operand when it is falsy: `0 && <ul />` shows "0".
    return {
      kind: "when",
      test,
      deps: reactiveDeps(test, env),
      consequent: analyzeChildExpression(expression.right, ctx, env),
      alternate: null,
      logical: true,
    };
  }

  // A `const` holding JSX, referenced from a view position: the JSX inlines
  // here, analyzed against its declaration-time environment (React evaluates
  // it at the declaration) but materialized at this position. A clone per use,
  // because React re-evaluates per render position — positions never share DOM.
  if (expression.type === "Identifier") {
    const local = env.viewLocals.get(expression.name);
    if (local) {
      local.uses++;
      return analyzeChildExpression(t.cloneNode(local.expr, true), ctx, local.env);
    }
  }

  // `guarded(init, test, () => value)` is the analyzer's own folding of
  // `let x = init; if (test) x = value;`. When a branch carries JSX the value
  // is a view, not data, so it lowers as the conditional it always was.
  if (
    expression.type === "CallExpression" &&
    expression.callee.type === "Identifier" &&
    expression.callee.name === "guarded" &&
    !ctx.module.bound.has("guarded") &&
    expression.arguments.length === 3 &&
    containsJSX(expression)
  ) {
    const [base, test, alt] = expression.arguments as t.Expression[];
    if (alt.type === "ArrowFunctionExpression" && alt.body.type !== "BlockStatement") {
      return {
        kind: "when",
        test,
        deps: reactiveDeps(test, env),
        consequent: analyzeChildExpression(alt.body as t.Expression, ctx, env),
        alternate: analyzeChildExpression(base, ctx, env),
      };
    }
  }

  const each = analyzeMap(expression, ctx, env);
  if (each) return each;

  if (expression.type === "JSXElement" || expression.type === "JSXFragment") {
    return analyzeJSX(expression, ctx, env);
  }

  const portal = analyzePortalCall(expression, ctx, env);
  if (portal) return portal;

  // Direct local-helper calls mount once with live arguments. Keep validating
  // the expression below so JSX or portals in arguments still get refused.
  let localHelper = false;
  if (expression.type === "CallExpression" && expression.callee.type === "Identifier") {
    const viewFn = env.viewFunctions.get(expression.callee.name);
    if (viewFn) {
      viewFn.uses++;
      localHelper = true;
    }
  }

  const directReactValue =
    (expression.type === "CallExpression" &&
      expression.callee.type === "Identifier" &&
      ctx.module.reactValueFunctions.has(expression.callee.name)) ||
    (expression.type === "Identifier" && env.reactValues.has(expression.name));
  if (
    !directReactValue &&
    (containsReactValueProducerCall(expression, ctx.module) || containsReactValueLocal(expression, env))
  ) {
    ctx.bail(
      "react-value-position",
      "A React-renderable helper result is nested in an unadapted child expression. Render it directly or bind one result and render that binding directly.",
      expression,
    );
  }

  if (containsPortalCall(expression, ctx.module)) {
    ctx.bail(
      "portal-position",
      "`createPortal` produces a view, not a value; it must be a returned expression or a JSX child, not an argument or operand.",
      expression,
    );
  } else if (containsJSX(expression)) {
    // An inline IIFE is a local JSX-returning helper without the name: the
    // callee is a literal invoked on the spot, so its body is visible and
    // lowers as a guard tree rather than escaping into an opaque call.
    const iife = analyzeInlineIIFE(expression, ctx, env);
    if (iife) return iife;
    ctx.bail(
      "jsx-expression",
      "JSX here flows into a position the module cannot see (an argument to an opaque call, a mutated collection). " +
        "Supported positions: a returned view, a conditional, a keyed `.map()`, a `const` holding JSX, a render prop, " +
        "or a local helper returning JSX. Move the JSX into one of those, or into its own component.",
      expression,
    );
  }
  warnRefReads(expression, ctx);
  const projected = recoverInlineProjections(expression, ctx, env);
  const deps = reactiveDeps(projected, env);
  const localReactValue = expression.type === "Identifier" ? env.reactValues.get(expression.name) : undefined;
  const reactValue = directReactValue;
  if (reactValue) {
    if (localReactValue) localReactValue.uses++;
    ctx.warn(
      "react-value-adapter",
      "A React-value helper is rendered inside compiled DOM; only this value crosses through a React island.",
      expression,
    );
  }
  return {
    kind: "dynamic", expr: projected, deps, reactive: !localHelper && deps.length > 0,
    ...(reactValue ? { reactValue: true } : {}),
    ...(localHelper ? { localHelper: true } : {}),
  };
}

/**
 * `createPortal(children, container)` in view position — React-DOM's call form
 * of the runtime's Portal. Lowered through the same ComponentView the JSX
 * `<Portal>` takes: children become the Portal's view thunk, the container its
 * `target` prop, an accessor when reactive. React's optional third argument is
 * a reconciliation key; nothing here reconciles portals by key, so it is
 * accepted and unused.
 */
function analyzePortalCall(expression: t.Expression, ctx: Ctx, env: Env): View | null {
  if (expression.type !== "CallExpression") return null;
  if (reactExportOfExpression(expression.callee, ctx.module) !== "createPortal") return null;
  const [children, container] = expression.arguments;
  if (
    !children ||
    !container ||
    children.type === "SpreadElement" ||
    children.type === "ArgumentPlaceholder" ||
    container.type === "SpreadElement" ||
    container.type === "ArgumentPlaceholder"
  ) {
    ctx.bail("portal-shape", "`createPortal` needs children and a container, as plain arguments.", expression);
    return { kind: "dynamic", expr: expression, deps: [], reactive: false };
  }
  // A real semantic difference from React, documented rather than emulated:
  // the runtime's portal children live in the target's DOM tree, so events
  // bubble to the target's DOM ancestors. React's synthetic events bubble
  // through the component tree, portal boundary included.
  ctx.warn(
    "portal-events",
    "Portal children attach under the container in the real DOM, so their events bubble to the container's DOM ancestors — " +
      "not through this component tree, as React's synthetic events do. Handlers on the portal's JSX ancestors will not fire.",
    expression,
  );
  const deps = reactiveDeps(container, env);
  const target: PropIR = {
    name: "target",
    value: container,
    dynamic: deps.length > 0,
    handler: false,
    snapshots: [],
    propSnapshots: [],
    deps,
  };
  return {
    kind: "component",
    target: t.identifier("Portal"),
    runtime: "Portal",
    props: [target],
    children: [analyzeChildExpression(children, ctx, env)],
  };
}

/** A `createPortal` call anywhere under `node`, resolved through the module's react scope. */
function containsPortalCall(node: t.Node, scope: ReactScope): boolean {
  let found = false;
  const visit = (current: t.Node | null | undefined) => {
    if (!current || found) return;
    if (current.type === "CallExpression" && reactExportOfExpression(current.callee, scope) === "createPortal") {
      found = true;
      return;
    }
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[current.type] || []) {
      const child = (current as any)[key];
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  };
  visit(node);
  return found;
}

/**
 * `someRef.current = <expression reading reactive values>`, where `someRef` came
 * from `useRef`. Only a plain `=` to `.current` on a known ref counts: an
 * update assignment (`+=`) or a write to any other property is left alone,
 * since neither is the pattern and neither is safe to re-run on every change.
 */
function isLatestRefWrite(expression: t.Expression, env: Env): boolean {
  if (expression.type !== "AssignmentExpression" || expression.operator !== "=") return false;
  const target = expression.left;
  return (
    target.type === "MemberExpression" &&
    !target.computed &&
    target.object.type === "Identifier" &&
    env.refs.has(target.object.name) &&
    target.property.type === "Identifier" &&
    target.property.name === "current" &&
    isReactive(expression.right, env)
  );
}

/** A `ref.current` read in a reactive position never updates: there is no next render to refresh it. */
function warnRefReads(node: t.Node, ctx: Ctx) {
  const refs = ctx.env.refs;
  if (!refs.size) return;
  let found: string | null = null;
  const visit = (current: t.Node | null | undefined) => {
    if (!current || found) return;
    if (
      current.type === "MemberExpression" &&
      !current.computed &&
      current.object.type === "Identifier" &&
      refs.has(current.object.name) &&
      current.property.type === "Identifier" &&
      current.property.name === "current"
    ) {
      found = current.object.name;
      return;
    }
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[current.type] || []) {
      const child = (current as any)[key];
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  };
  visit(node);
  if (found) {
    ctx.warn(
      "ref-in-view",
      `\`${found}.current\` is read in the view, but a ref is not reactive: this text will keep its setup-time value. React would show the fresh value on its next render. Use state if the view should update.`,
      node,
    );
  }
}

function analyzeMap(expression: t.Expression, ctx: Ctx, env: Env): View | null {
  if (expression.type !== "CallExpression") return null;
  const callee = expression.callee;
  if (callee.type !== "MemberExpression" || callee.computed) return null;
  if (callee.property.type !== "Identifier" || callee.property.name !== "map") return null;
  let [callback] = expression.arguments;
  // `.map(renderRow)` naming a claimed view function inlines the function, so
  // a by-reference callback lowers to the same keyed list an inline arrow does.
  if (callback && callback.type === "Identifier") {
    const viewFn = env.viewFunctions.get(callback.name);
    if (viewFn) {
      viewFn.uses++;
      // A recursive `.map(self)` keeps the by-reference call: the function
      // lowers once as a view function and the list re-materializes through it.
      if (viewFn.analyzing) return null;
      const fn = t.cloneNode(viewFn.fn, true);
      callback =
        fn.type === "FunctionDeclaration"
          ? t.functionExpression(null, fn.params, fn.body, fn.generator, fn.async)
          : fn;
    }
  }
  if (!callback || (callback.type !== "ArrowFunctionExpression" && callback.type !== "FunctionExpression")) return null;

  const callbackBody = returnedJSX(callback);
  if (!callbackBody) return null;
  const { returned, leading } = callbackBody;

  const itemParam = callback.params[0];
  const indexParam = callback.params[1];
  if (!itemParam) {
    ctx.bail("map-no-param", "`.map()` used as a list needs a parameter for the item.", expression);
    return null;
  }
  if (indexParam && indexParam.type !== "Identifier") {
    ctx.bail("map-index-pattern", "The index parameter of a list `.map()` must be a plain identifier.", expression);
    return null;
  }

  const rowNames = patternNames(itemParam);
  const rowEnv = env.fork(indexParam ? [...rowNames, (indexParam as t.Identifier).name] : rowNames);
  // A destructured item (`({ id, title }) => ...`) would need each field to be its
  // own accessor; require the plain form so row identity stays a single signal.
  if (itemParam.type !== "Identifier") {
    ctx.bail(
      "map-destructured-item",
      "Destructuring the item parameter of a list `.map()` is not supported; take the item and read its fields.",
      expression,
    );
    return null;
  }

  // Leading `const name = expr` declarations become row-scoped bindings —
  // `navLinks.map((link) => { const isActive = pathname === link.href; return … })`
  // is the everyday idiom, and `isActive` must stay reactive so the active row
  // moves when the route changes. Anything beyond simple declarations bails
  // with a diagnostic naming the rewrite.
  const rowBindings: Array<{ name: string; expr: t.Expression; reactive: boolean }> = [];
  const scoped: ScopedView[] = [];
  for (const statement of leading) {
    if (statement.type !== "VariableDeclaration" || statement.kind === "var") {
      ctx.bail(
        "map-body-statement",
        "Only `const`/`let` declarations may precede the return in a list `.map()` callback; move other logic above the map or into the item expression.",
        statement,
      );
      return null;
    }
    for (const declarator of statement.declarations) {
      if (declarator.id.type !== "Identifier" || !declarator.init) {
        ctx.bail(
          "map-body-statement",
          "A declaration before the return in a list `.map()` callback must bind a plain identifier with an initializer.",
          declarator,
        );
        return null;
      }
      // A row `const` holding JSX is a view local scoped to the row: it
      // inlines where the returned JSX renders it, never lowering as a value.
      if (containsJSX(declarator.init)) {
        if (statement.kind !== "const") {
          ctx.bail(
            "jsx-expression",
            "JSX in a reassignable binding cannot be tracked; use `const`, or a conditional expression.",
            declarator,
          );
          return null;
        }
        scoped.push(scopeViewLocal(declarator.id.name, declarator.init, rowEnv));
        continue;
      }
      const reactive = isReactive(declarator.init, rowEnv);
      if (statement.kind === "let" && reactive) {
        ctx.bail(
          "mutable-reactive",
          "A reassignable binding cannot hold a reactive value; use a derived const.",
          declarator,
        );
        return null;
      }
      rowBindings.push({ name: declarator.id.name, expr: declarator.init, reactive });
      // Later bindings and the returned JSX read this one reactively.
      if (reactive) rowEnv.accessors.add(declarator.id.name);
    }
  }

  const body = analyzeJSX(returned, ctx, rowEnv);
  const key = extractKey(returned, ctx, rowEnv);
  verifyScopedViews(scoped, [returned, ...rowBindings.map((binding) => binding.expr)], ctx);
  return {
    kind: "each",
    list: callee.object as t.Expression,
    deps: reactiveDeps(callee.object, env),
    item: itemParam,
    index: (indexParam as t.Identifier) ?? null,
    key,
    bindings: rowBindings,
    body,
  };
}

interface ScopedView {
  name: string;
  record: ViewLocalRecord;
}

/** Registers a branch/row-scoped `const` holding JSX as a view local on `env`. */
function scopeViewLocal(name: string, expr: t.Expression, env: Env): ScopedView {
  env.unbind(name);
  const record: ViewLocalRecord = { expr, env: env.fork([]), uses: 0 };
  env.viewLocals.set(name, record);
  return { name, record };
}

/**
 * After the consuming view has been analyzed: every source read of a scoped
 * JSX local should have resolved from a view position. One that did not means
 * the JSX escaped into a value expression the module cannot see, and lowering
 * would leave an unbound name — refuse by name instead.
 */
function verifyScopedViews(scoped: ScopedView[], consumers: t.Node[], ctx: Ctx): void {
  for (const { name, record } of scoped) {
    const siblings = scoped.filter((entry) => entry.record !== record).map((entry) => entry.record.expr);
    const expected = [...consumers, ...siblings].reduce(
      (count, node) => count + identifierReads(node, name).length,
      0,
    );
    if (record.uses < expected) {
      ctx.bail(
        "jsx-expression",
        `\`${name}\` holds JSX but also flows into a value position the module cannot see; a JSX \`const\` may only be rendered in view positions or passed as a component prop.`,
        record.expr,
      );
    }
  }
}

/**
 * A function whose return is a view: a render prop, or a local JSX-returning
 * helper. Render props bind plain per-invocation values. Local helpers bind
 * live parameters so their existing views can update without re-invocation.
 * Both read the unit's reactive bindings live. The body is a list-row shape:
 * leading declarations, then one trailing return of a view.
 */
function analyzeViewCallback(
  fn: t.ArrowFunctionExpression | t.FunctionExpression | t.FunctionDeclaration,
  ctx: Ctx,
  env: Env,
  what: string,
  liveParams = false,
): ViewCallback | null {
  const inner = env.fork([]);
  for (const param of fn.params) {
    for (const name of patternNames(param)) {
      inner.unbind(name);
      if (liveParams) inner.accessors.add(name);
    }
  }

  let leading: t.Statement[] = [];
  let returned: t.Expression;
  if (fn.body.type !== "BlockStatement") {
    returned = fn.body;
  } else {
    const statements = foldGuardedLets(fn.body.body);
    const last = statements[statements.length - 1];
    if (!last || last.type !== "ReturnStatement" || !last.argument) {
      ctx.bail(
        "jsx-in-function",
        `A ${what} lowers as \`const\` declarations followed by one trailing \`return\` of a view; move other statements out, or extract a module-level component.`,
        fn,
      );
      return null;
    }
    leading = statements.slice(0, -1);
    returned = last.argument;
  }

  const bindings: BranchBinding[] = [];
  const scoped: ScopedView[] = [];
  for (const statement of leading) {
    if (statement.type !== "VariableDeclaration" || statement.kind === "var") {
      ctx.bail(
        "jsx-in-function",
        `Only \`const\`/\`let\` declarations may precede the return in a ${what}; move other logic out, or extract a module-level component.`,
        statement,
      );
      return null;
    }
    for (const declarator of statement.declarations) {
      if (declarator.id.type !== "Identifier" || !declarator.init) {
        ctx.bail(
          "jsx-in-function",
          `A declaration before the return in a ${what} must bind a plain identifier with an initializer.`,
          declarator,
        );
        return null;
      }
      if (containsJSX(declarator.init)) {
        if (statement.kind !== "const") {
          ctx.bail(
            "jsx-expression",
            "JSX in a reassignable binding cannot be tracked; use `const`, or a conditional expression.",
            declarator,
          );
          return null;
        }
        scoped.push(scopeViewLocal(declarator.id.name, declarator.init, inner));
        continue;
      }
      const reactive = isReactive(declarator.init, inner);
      if (statement.kind === "let" && reactive) {
        ctx.bail(
          "mutable-reactive",
          "A reassignable binding cannot hold a reactive value; use a derived const.",
          declarator,
        );
        return null;
      }
      bindings.push({ name: declarator.id.name, expr: declarator.init, reactive });
      if (reactive) inner.accessors.add(declarator.id.name);
      else inner.unbind(declarator.id.name);
    }
  }

  const view = viewFromExpression(returned, ctx, inner);
  verifyScopedViews(scoped, [returned, ...bindings.map((binding) => binding.expr)], ctx);
  return { params: fn.params, bindings, view, ...(liveParams ? { liveParams: true } : {}) };
}

/**
 * `{(() => { ...; if (c) return <a/>; return null; })()}` — an arrow (or
 * function) literal invoked on the spot in a view position. Nothing here is
 * opaque: the callee is written at the call site and called exactly once, so
 * the body is the same guard tree a named local helper's body is, and it
 * lowers as the conditional it describes. The frame does not survive lowering
 * — no closure is re-invoked per update; only `const`s the guard tests read
 * become a scope around the produced view.
 *
 * Returns null when the expression is not this shape, leaving the caller's
 * `jsx-expression` refusal to fire. Returns a placeholder view when it *is*
 * the shape but carries something a branch cannot hold, so the refusal names
 * the rewrite once instead of twice.
 */
function analyzeInlineIIFE(expression: t.Expression, ctx: Ctx, env: Env): View | null {
  if (expression.type !== "CallExpression") return null;
  const callee = expression.callee;
  if (callee.type !== "ArrowFunctionExpression" && callee.type !== "FunctionExpression") return null;
  // A hook cannot own markup at all; its own refusal is the right one.
  if (ctx.kind !== "component") return null;

  const empty: View = { kind: "dynamic", expr: t.nullLiteral(), deps: [], reactive: false };
  const refuse = (code: string, message: string, node: t.Node): View => {
    ctx.bail(code, message, node);
    return empty;
  };

  if (expression.arguments.length || callee.params.length) {
    return refuse(
      "jsx-expression",
      "An immediately-invoked function in a view position lowers as a conditional, which has no call frame to pass arguments through. " +
        "Read the values directly in the body, or extract a component that takes them as props.",
      expression,
    );
  }
  if (callee.async || callee.generator) {
    return refuse(
      "jsx-expression",
      `An ${callee.async ? "`async`" : "generator"} function in a view position returns a ${callee.async ? "promise" : "generator"}, not markup. ` +
        "Move the work into an effect that writes state, and render that state.",
      expression,
    );
  }
  if (usesOwnFrame(callee.body)) {
    return refuse(
      "jsx-expression",
      "An immediately-invoked function in a view position reads `this` or `arguments`; the frame does not survive lowering. " +
        "Read the values by name, or extract a module-level component.",
      expression,
    );
  }
  if (callsAHook(callee.body)) return refuse("conditional-hook", CONDITIONAL_HOOK_MESSAGE, expression);

  // `(() => <div/>)()` — an expression body is the view itself.
  if (callee.body.type !== "BlockStatement") return viewFromExpression(callee.body, ctx, env);

  const inner = env.fork([]);
  const bindings: BranchBinding[] = [];
  const tail: BodyResult["tail"] = [];
  const scoped: ScopedView[] = [];
  /** Everything a scoped JSX `const` could be read from, for the escape check. */
  const consumers: t.Node[] = [];
  const collect = (test: t.Expression | null, branch: GuardBranch) => {
    if (test) consumers.push(test);
    consumers.push(branch.value, ...branch.bindings.map((binding) => binding.expr));
  };
  let returned: t.Expression | null = null;
  let terminated = false;

  const queue = foldStaticLoops(foldGuardedLets(callee.body.body));
  for (let index = 0; index < queue.length; index++) {
    const statement = queue[index];
    const splice = (node: t.Statement) => {
      queue.splice(index + 1, 0, ...foldGuardedLets(node.type === "BlockStatement" ? node.body : [node]));
    };
    if (returned || terminated) {
      return refuse(
        "unreachable",
        "Statements after the return of an inline function in a view position are not supported.",
        statement,
      );
    }
    switch (statement.type) {
      case "VariableDeclaration": {
        if (statement.kind === "var") {
          return refuse("control-flow", "`var` inside an inline function in a view position is not supported; use `const`.", statement);
        }
        for (const declarator of statement.declarations) {
          if (declarator.id.type !== "Identifier" || !declarator.init) {
            return refuse(
              "control-flow",
              "A declaration inside an inline function in a view position must bind a plain identifier with an initializer.",
              declarator,
            );
          }
          if (containsJSX(declarator.init)) {
            if (statement.kind !== "const") {
              return refuse(
                "jsx-expression",
                "JSX in a reassignable binding cannot be tracked; use `const`, or a conditional expression.",
                declarator,
              );
            }
            scoped.push(scopeViewLocal(declarator.id.name, declarator.init, inner));
            consumers.push(declarator.init);
            continue;
          }
          const reactive = isReactive(declarator.init, inner);
          if (statement.kind === "let" && reactive) {
            return refuse("mutable-reactive", "A reassignable binding cannot hold a reactive value; use a derived const.", declarator);
          }
          bindings.push({ name: declarator.id.name, expr: declarator.init, reactive });
          consumers.push(declarator.init);
          if (reactive) inner.accessors.add(declarator.id.name);
          else inner.unbind(declarator.id.name);
        }
        break;
      }

      case "IfStatement": {
        const consequent = guardBranch(statement.consequent, inner);
        if (consequent && "branch" in consequent) {
          tail.push({ kind: "if", test: statement.test, branch: consequent.branch });
          collect(statement.test, consequent.branch);
          if (statement.alternate) splice(statement.alternate);
          break;
        }
        if (statement.alternate && !consequent) {
          const alternate = guardBranch(statement.alternate, inner);
          if (alternate && "branch" in alternate) {
            tail.push({ kind: "if", test: t.unaryExpression("!", statement.test), branch: alternate.branch });
            collect(statement.test, alternate.branch);
            splice(statement.consequent);
            break;
          }
        }
        const blocked = consequent ?? (statement.alternate ? guardBranch(statement.alternate, inner) : null);
        if (blocked && "blocked" in blocked) {
          return refuse(
            blocked.hook ? "conditional-hook" : "control-flow",
            blocked.hook ? CONDITIONAL_HOOK_MESSAGE : branchStatementMessage(blocked.blocked),
            blocked.blocked,
          );
        }
        return refuse(
          "control-flow",
          "An `if` inside an inline function in a view position must return from the branch it takes; one that falls through " +
            "has no branch value to lower. Return from the branch, or use a conditional expression.",
          statement,
        );
      }

      case "SwitchStatement": {
        const outcome = analyzeSwitchTail(statement, inner, ctx);
        if (!outcome) return empty;
        tail.push(outcome);
        consumers.push(statement.discriminant);
        for (const entry of outcome.cases) collect(null, entry.branch);
        if (outcome.fallback) {
          collect(null, outcome.fallback);
          terminated = true;
        }
        break;
      }

      case "ReturnStatement":
        returned = (statement.argument as t.Expression) ?? t.nullLiteral();
        consumers.push(returned);
        break;

      default:
        return refuse(
          "control-flow",
          `\`${statement.type}\` cannot be lowered inside an inline function in a view position; only \`const\` declarations, ` +
            "returning `if`s, a returning `switch`, and a final `return` have a branch to lower to.",
          statement,
        );
    }
  }

  if (!returned && !terminated) {
    return refuse(
      "control-flow",
      "An inline function in a view position must end in a `return` (`return null` renders nothing); one that falls off the end has no view.",
      callee,
    );
  }

  const view = buildView({ bindings: [], effects: [], returned, tail, statements: queue }, ctx, inner);
  if (!view) return empty;
  verifyScopedViews(scoped, consumers, ctx);
  return bindings.length ? { kind: "scope", bindings, body: view } : view;
}

/** `this` or `arguments` anywhere under a node — neither survives the frame's removal. */
function usesOwnFrame(node: t.Node): boolean {
  let found = false;
  const visit = (current: t.Node | null | undefined) => {
    if (!current || found) return;
    if (current.type === "ThisExpression" || (current.type === "Identifier" && current.name === "arguments")) {
      found = true;
      return;
    }
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[current.type] || []) {
      const child = (current as any)[key];
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  };
  visit(node);
  return found;
}

interface CallbackBody {
  returned: t.JSXElement | t.JSXFragment;
  /** Leading statements before the return — validated by the caller. */
  leading: t.Statement[];
}

function returnedJSX(fn: t.ArrowFunctionExpression | t.FunctionExpression): CallbackBody | null {
  if (fn.body.type === "JSXElement" || fn.body.type === "JSXFragment") return { returned: fn.body, leading: [] };
  if (fn.body.type !== "BlockStatement") return null;
  const statements = fn.body.body;
  const last = statements[statements.length - 1];
  if (!last || last.type !== "ReturnStatement" || !last.argument) return null;
  if (last.argument.type !== "JSXElement" && last.argument.type !== "JSXFragment") return null;
  return { returned: last.argument, leading: statements.slice(0, -1) };
}

function extractKey(node: t.JSXElement | t.JSXFragment, ctx: Ctx, env: Env): t.Expression | null {
  if (node.type !== "JSXElement") return null;
  for (const attribute of node.openingElement.attributes) {
    if (attribute.type !== "JSXAttribute") continue;
    if (jsxName(attribute.name) !== "key") continue;
    if (attribute.value?.type === "JSXExpressionContainer") return attribute.value.expression as t.Expression;
    if (attribute.value?.type === "StringLiteral") return attribute.value;
  }
  ctx.warn(
    "missing-key",
    "List item has no `key`; rows will be keyed by index and lose identity when the list reorders.",
    node,
  );
  return null;
}

/**
 * Whether `<X.Provider>` names a context rather than a component's `Provider`
 * member. The property name alone does not say: a component package exports
 * one too — radix's `TooltipPrimitive.Provider`, and every `*.Provider` in that
 * shape — and reading those as dynamic scoping drops the real component along
 * with every child it was handed, silently. A `<TooltipProvider>` wrapping an
 * application root then renders an empty page.
 *
 * A binding imported from a bare package is therefore a component member.
 * Anything else — a module-local `createContext`, a context from a relative
 * sibling — keeps the provider path, which is where every context this compiler
 * can actually see comes from. A context that genuinely arrives from a package
 * loses nothing but the optimization: it islands, and React scopes it itself.
 */
function isContextObject(object: t.JSXMemberExpression["object"], module: ModuleScope): boolean {
  let root: t.JSXMemberExpression["object"] = object;
  while (root.type === "JSXMemberExpression") root = root.object;
  if (root.type !== "JSXIdentifier") return true;
  const source = module.imports.get(root.name);
  return source === undefined || source.startsWith(".") || source.startsWith("/");
}

function analyzeJSX(node: t.JSXElement | t.JSXFragment, ctx: Ctx, env: Env): View {
  if (node.type === "JSXFragment") {
    return { kind: "fragment", children: analyzeChildren(node.children, ctx, env) };
  }

  const tag = jsxName(node.openingElement.name);
  const component = isComponentTag(tag);
  const namespace = tag === "svg" ? "svg" : ctx.namespace;
  const outer = ctx.namespace;
  ctx.namespace = tag === "foreignObject" ? "html" : namespace;
  const { props } = analyzeProps(node.openingElement.attributes, ctx, env, component);
  const children = analyzeChildren(node.children, ctx, env, component);
  ctx.namespace = outer;

  if (component) {
    const nameNode = node.openingElement.name;

    // <Ctx.Provider value={...}> — dynamic scoping, not a component call.
    if (nameNode.type === "JSXMemberExpression" && nameNode.property.name === "Provider" && isContextObject(nameNode.object, ctx.module)) {
      const valueProp = props.find((prop) => prop.name === "value");
      return {
        kind: "provider",
        context: jsxNameToExpression(nameNode.object),
        value: valueProp?.value ?? t.identifier("undefined"),
        valueDeps: valueProp?.deps ?? [],
        children,
      };
    }

    // <Fragment> / <React.Fragment>: grouping only.
    if (reactExportOfTag(tag, ctx.module) === "Fragment") return { kind: "fragment", children };

    // A tag naming a unit-local binding shadows module scope: a computed tag
    // (`const Tag = cond ? A : "button"`) lowers by its value set, and a tag
    // that is a destructured prop (`{ as: Tag }`) dispatches at runtime.
    if (nameNode.type === "JSXIdentifier") {
      const dynamic = analyzeDynamicTag(tag, props, children, ctx, env, node);
      if (dynamic) return dynamic;
    }

    const view: View = { kind: "component", target: jsxNameToExpression(nameNode), props, children };
    resolveComponentTarget(tag, view, ctx, node);
    return view;
  }
  return {
    kind: "element",
    tag,
    namespace,
    props,
    children,
  };
}

/**
 * Decides what a capitalized tag is. The compiler refuses to guess: a name it
 * cannot resolve to compiled code, a runtime component, or a declared React
 * unit is an error, not a silent native call that breaks at runtime.
 */
function resolveComponentTarget(tag: string, view: View & { kind: "component" }, ctx: Ctx, node: t.Node) {
  const root = tag.split(".")[0];
  const module = ctx.module;

  if (module.locals.has(root)) return;

  if (module.reactUnits.has(root)) {
    view.island = true;
    view.islandKind = "local";
    return;
  }

  // A runtime-provided component, however it is bound: `Suspense`,
  // `Suspense as S`, `React.Suspense`, or bare and unbound.
  const api = reactExportOfTag(tag, module);
  if (api && REACT_API[api]?.kind === "component" && REACT_API[api].provider === "runtime") {
    view.runtime = api;
    return;
  }

  const source = module.imports.get(root);
  if (source) {
    // A sibling whose manifest says `bailout` may still hold a compiled unit:
    // a `"use client"` module publishes bridges, so its public exports read as
    // React's whatever the compiler reached. When the boundary resolver knows
    // the unit compiled, the call binds the sibling's raw compiled export
    // instead of paying a bridge round trip through React; islanding because
    // of the seam alone is reported, since it is otherwise invisible.
    const islandSibling = (exported: string) => {
      const behind = module.resolveLocalBoundary?.(exported, source);
      if (behind && behind !== "bailout" && view.target.type === "Identifier") {
        view.rawImport = { source, exported };
        ctx.note(
          "client-boundary-direct",
          `\`${tag}\` from "${source}" is bridged at its "use client" seam; this compiled call binds its raw compiled export directly.`,
          node,
        );
        return;
      }
      view.island = true;
      view.islandKind = "sibling";
      if (behind && behind !== "bailout") {
        ctx.warn(
          "client-boundary-island",
          `\`${tag}\` compiled ${behind} in "${source}", but that module's "use client" seam publishes a bridge, so this call mounts it as a React island.`,
          node,
        );
      }
    };
    // Relative imports come from this application and are compiled by the same
    // pipeline. A build integration can claim the dependency automatically;
    // without one, preserve the compiler API's historical same-pipeline
    // assumption. Bare package specifiers are foreign React code: island them.
    if (source.startsWith(".") || source.startsWith("/")) {
      if (!module.resolveLocalComponent) return;
      const exported = module.importedAs.get(root) ?? root;
      const mode = module.resolveLocalComponent(exported, source);
      if (mode === null) {
        ctx.bail(
          "cross-module-component",
          `\`${tag}\` is imported from "${source}", but that module could not be claimed by the compiler pipeline.`,
          node,
        );
        return;
      }
      // A sibling that stayed on React is called through the boundary, not as
      // a compiled function; its hooks need React's dispatcher.
      if (mode === "bailout") islandSibling(exported);
      return;
    }
    // An application alias (tsconfig `paths`) looks exactly like a bare
    // package. The integration's resolver knows which is which: a specifier
    // it resolves is application code and follows the sibling rules above; a
    // specifier it disowns is a real package and takes the manifest/island
    // path below.
    if (module.resolveLocalComponent) {
      const exported = module.importedAs.get(root) ?? root;
      const mode = module.resolveLocalComponent(exported, source);
      if (mode === "bailout") {
        islandSibling(exported);
        return;
      }
      if (mode !== null) return;
    }
    // A package that ships a react-fgr manifest declares the mode of each
    // export: `native` means it was built by this compiler and is called
    // directly. Anything else is React code and islands.
    const exportName = ctx.module.importedAs.get(root) ?? root;
    if (ctx.module.manifests?.[source]?.components?.[exportName] === "native") {
      const mismatch = abiMismatch(source, ctx.module.manifests[source]);
      if (mismatch) ctx.bail("manifest-abi", mismatch, node);
      return;
    }
    view.island = true;
    view.islandKind = "foreign";
    ctx.warn(
      "foreign-component",
      `\`${tag}\` comes from "${source}", which is not compiled; it will run as a React island.`,
      node,
    );
    return;
  }

  ctx.bail(
    "unknown-component",
    `\`${tag}\` is not defined in this module or its imports; its execution model is unknown. ${TAG_EVIDENCE}`,
    node,
  );
}

/** What resolves a computed tag — named in every refusal so the rewrite is mechanical. */
const TAG_EVIDENCE =
  "A computed tag lowers when its value set is statically known: a `const` conditional (or a guarded `let`) " +
  "over string literals and known components, or a destructured prop rendered as a tag " +
  '(`{ as: Tag = "div" }`), which dispatches by value at runtime.';

/**
 * The value set of a computed tag: a tree of conditionals over leaves that are
 * string literals or identifiers. Null when the set cannot be established (an
 * opaque call, a member expression, a template string).
 */
type TagTree =
  | { kind: "leaf"; value: t.StringLiteral | t.Identifier }
  | { kind: "branch"; test: t.Expression; consequent: TagTree; alternate: TagTree };

function tagTreeOf(init: t.Expression, ctx: Ctx, seen: Set<string>): TagTree | null {
  if (init.type === "StringLiteral") return { kind: "leaf", value: init };
  if (init.type === "Identifier") {
    // A leaf naming another tag binding inlines its tree (`const Base = c ?
    // "a" : "b"; const Tag = d ? Base : Card`). `seen` breaks self-reference.
    const nested = seen.has(init.name) ? undefined : ctx.tagBindings.get(init.name);
    if (nested) return tagTreeOf(nested, ctx, new Set([...seen, init.name]));
    return { kind: "leaf", value: init };
  }
  if (init.type === "ConditionalExpression") {
    const consequent = tagTreeOf(init.consequent, ctx, seen);
    const alternate = tagTreeOf(init.alternate, ctx, seen);
    return consequent && alternate ? { kind: "branch", test: init.test, consequent, alternate } : null;
  }
  // The guarded-let folder's marker: `guarded(init, test, () => value)` is
  // "test ? value : init" for the effect-free leaves accepted here.
  if (
    init.type === "CallExpression" &&
    init.callee.type === "Identifier" &&
    init.callee.name === "guarded" &&
    init.arguments.length === 3 &&
    init.arguments[2].type === "ArrowFunctionExpression" &&
    t.isExpression(init.arguments[2].body)
  ) {
    const base = tagTreeOf(init.arguments[0] as t.Expression, ctx, seen);
    const taken = tagTreeOf(init.arguments[2].body, ctx, seen);
    return base && taken
      ? { kind: "branch", test: init.arguments[1] as t.Expression, consequent: taken, alternate: base }
      : null;
  }
  return null;
}

/** True when `name` is a destructured prop whose value crosses as data. */
function isDataTag(name: string, env: Env): boolean {
  return (env.destructured?.has(name) ?? false) && env.accessors.has(name);
}

function dispatchOf(name: string, props: PropIR[], children: View[], ctx: Ctx, node: t.Node): View {
  ctx.warn(
    "dynamic-tag-island",
    `\`${name}\` is a prop rendered as a tag, so a component value's calling convention is unknown at compile time: ` +
      "a string renders as an element with full element semantics; any other value mounts as a React island. " +
      "Pass ordinary React components (or tag strings) through this prop.",
    node,
  );
  return { kind: "dispatch", tag: t.identifier(name), deps: [name], namespace: ctx.namespace, props, children };
}

/**
 * Lowers a computed tag's value tree to a branch of ordinary lowerings: a
 * string leaf is the element, an identifier leaf resolves through the same
 * component-target rules a written tag takes, a prop leaf dispatches at
 * runtime. The branch is keyed on the condition, so a flip unmounts and
 * remounts the subtree exactly as React does when a tag's type changes.
 */
function lowerTagTree(tree: TagTree, props: PropIR[], children: View[], ctx: Ctx, env: Env, node: t.Node): View {
  if (tree.kind === "branch") {
    return {
      kind: "when",
      test: tree.test,
      deps: reactiveDeps(tree.test, env),
      consequent: lowerTagTree(tree.consequent, props, children, ctx, env, node),
      alternate: lowerTagTree(tree.alternate, props, children, ctx, env, node),
    };
  }
  if (tree.value.type === "StringLiteral") {
    const tag = tree.value.value;
    return { kind: "element", tag, namespace: tag === "svg" ? "svg" : ctx.namespace, props, children };
  }
  const name = tree.value.name;
  if (isDataTag(name, env)) return dispatchOf(name, props, children, ctx, node);
  const view: View & { kind: "component" } = { kind: "component", target: t.identifier(name), props, children };
  resolveComponentTarget(name, view, ctx, node);
  return view;
}

/**
 * A capitalized tag that names a unit-local binding rather than a module-level
 * unit: a `const` whose initializer enumerates its values lowers as a branch,
 * a destructured prop dispatches at runtime, and anything else refuses naming
 * the accepted evidence. Null when the tag is not unit-local at all.
 */
function analyzeDynamicTag(
  tag: string,
  props: PropIR[],
  children: View[],
  ctx: Ctx,
  env: Env,
  node: t.Node,
): View | null {
  if (isDataTag(tag, env)) return dispatchOf(tag, props, children, ctx, node);

  const init = ctx.tagBindings.get(tag);
  if (init) {
    const tree = tagTreeOf(init, ctx, new Set([tag]));
    if (tree) return lowerTagTree(tree, props, children, ctx, env, node);
    ctx.bail(
      "unknown-component",
      `\`${tag}\` is computed by an expression whose value set cannot be established. ${TAG_EVIDENCE}`,
      node,
    );
    return { kind: "component", target: t.identifier(tag), props, children };
  }

  if (ctx.mutableTags.has(tag)) {
    ctx.bail(
      "unknown-component",
      `\`${tag}\` is a reassignable binding, so its value set cannot be established; ` +
        `make it a \`const\` (or a guarded \`let\`, whose reassignments all sit in \`if\` guards). ${TAG_EVIDENCE}`,
      node,
    );
    return { kind: "component", target: t.identifier(tag), props, children };
  }

  return null;
}

/* ------------------------------------------------------------------ */
/* Function bodies                                                     */
/* ------------------------------------------------------------------ */

interface BodyResult {
  bindings: Binding[];
  effects: EffectIR[];
  returned: t.Expression | null;
  tail: TailEntry[];
  /** The statements actually analyzed, after guarded-let and loop folding; use counts read these. */
  statements: t.Statement[];
}

/** One terminating branch of a guard: `const`s scoped to it, then the returned expression. */
interface GuardBranch {
  bindings: BranchBinding[];
  value: t.Expression;
}

/**
 * The body as a guard tree: a sequence of (condition, branch) pairs — early
 * returns and returning switches — terminating in the final body. Hook calls
 * are legal only before the first entry; each branch's `const`s scope to it.
 */
type TailEntry =
  | { kind: "if"; test: t.Expression; branch: GuardBranch }
  | {
      kind: "switch";
      discriminant: t.Expression;
      cases: Array<{ key: string; literal: t.Expression; branch: GuardBranch }>;
      fallback: GuardBranch | null;
    };

/** A branch that ends in a return but carries something a branch cannot hold. */
interface BlockedBranch {
  blocked: t.Statement;
  /** The blocking statement calls a hook — React's conditional-hook rule names it. */
  hook: boolean;
}

type BranchResult = { branch: GuardBranch } | BlockedBranch | null;

/**
 * Reads a statement as a terminating guard branch: simple `const` declarations
 * followed by a returning tail — a `return`, or nested `if`s whose every path
 * ends in one, folded into a single conditional expression (#95). Null when
 * control can fall out of the statement (it is not a guard); a blocked record
 * when it terminates but a statement in it cannot scope to the branch — the
 * caller names the refusal.
 */
function guardBranch(node: t.Statement, env: Env): BranchResult {
  if (node.type === "ReturnStatement") {
    if (callsAHook(node)) return { blocked: node, hook: true };
    return { branch: { bindings: [], value: (node.argument as t.Expression) ?? t.nullLiteral() } };
  }
  if (node.type !== "BlockStatement" || !node.body.length) return null;
  const statements = foldGuardedLets(node.body);
  if (!branchTerminates(statements[statements.length - 1])) return null;

  const branchEnv = env.fork([]);
  const bindings: BranchBinding[] = [];
  let index = 0;
  for (; index < statements.length; index++) {
    const statement = statements[index];
    if (statement.type !== "VariableDeclaration") break;
    if (callsAHook(statement)) return { blocked: statement, hook: true };
    if (statement.kind === "var") return { blocked: statement, hook: false };
    for (const declarator of statement.declarations) {
      if (declarator.id.type !== "Identifier" || !declarator.init) return { blocked: statement, hook: false };
      const reactive = isReactive(declarator.init, branchEnv);
      if (statement.kind === "let" && reactive) return { blocked: statement, hook: false };
      bindings.push({ name: declarator.id.name, expr: declarator.init, reactive });
      if (reactive) branchEnv.accessors.add(declarator.id.name);
      else branchEnv.accessors.delete(declarator.id.name);
    }
  }
  const folded = foldReturnTail(statements.slice(index));
  if (!folded) return null;
  if ("blocked" in folded) return folded;
  return { branch: { bindings, value: folded.expr } };
}

/**
 * Whether every path through this statement ends in a `return` — the gate that
 * keeps guardBranch answering null (not a guard) for a branch control can fall
 * out of, so callers still try the else-side or the narrowing reading.
 */
function branchTerminates(statement: t.Statement): boolean {
  if (statement.type === "ReturnStatement") return true;
  if (statement.type === "BlockStatement")
    return statement.body.length > 0 && branchTerminates(statement.body[statement.body.length - 1]);
  if (statement.type === "IfStatement")
    return statement.alternate != null && branchTerminates(statement.consequent) && branchTerminates(statement.alternate);
  return false;
}

/**
 * A guard branch's returning tail folded into one expression: a `return`, or
 * an `if` whose taken arm folds and whose other side is its `else` or the rest
 * of the tail. Nested arms may hold only further `return`s and `if`s — a
 * declaration there would need its own scope, which an expression cannot hold.
 */
function foldReturnTail(statements: t.Statement[]): { expr: t.Expression } | BlockedBranch | null {
  const [head, ...rest] = statements;
  if (!head) return null;
  if (head.type === "ReturnStatement") {
    if (callsAHook(head)) return { blocked: head, hook: true };
    return { expr: (head.argument as t.Expression) ?? t.nullLiteral() };
  }
  if (head.type !== "IfStatement") return { blocked: head, hook: callsAHook(head) };
  if (callsAHook(head.test)) return { blocked: head, hook: true };
  const consequent = foldReturnArm(head.consequent);
  if (!consequent) return { blocked: head, hook: false };
  if ("blocked" in consequent) return consequent;
  const alternate = head.alternate ? foldReturnArm(head.alternate) : foldReturnTail(rest);
  if (!alternate) return { blocked: head, hook: false };
  if ("blocked" in alternate) return alternate;
  return { expr: t.conditionalExpression(head.test, consequent.expr, alternate.expr) };
}

/** One arm of a nested guard `if`, unwrapped from its block if it has one. */
function foldReturnArm(node: t.Statement): { expr: t.Expression } | BlockedBranch | null {
  return foldReturnTail(node.type === "BlockStatement" ? node.body : [node]);
}

/** The message for a hook call in a position React's rules of hooks forbid. */
const CONDITIONAL_HOOK_MESSAGE =
  "A hook is called conditionally here: it runs only when a branch is taken (or after an earlier " +
  "guard has returned). React's rules of hooks require every hook call in the unconditional prefix " +
  "of the body, before any branching return. Move the hook call above the first early return.";

/** Refusal message for a branch statement that cannot scope to the branch. */
function branchStatementMessage(statement: t.Statement): string {
  if (statement.type === "IfStatement") {
    return (
      "A nested `if` inside a branch that returns must itself return on every path, holding only `return`s and " +
      "further such `if`s; this one has an arm that declares, does something else, or falls through. " +
      "Make every arm return, or move the logic into a child component."
    );
  }
  const shape =
    statement.type === "VariableDeclaration"
      ? "a declaration that is not a plain `const name = value`"
      : statement.type === "ExpressionStatement"
        ? "a side-effecting statement"
        : `a \`${statement.type}\``;
  return (
    `A branch that returns may only derive \`const\` values before its \`return\`; this branch contains ${shape}. ` +
    "Move the statement above the branching, into an effect, or into a child component."
  );
}


/**
 * Whether this subtree writes state or a ref belonging to the unit — a setter
 * call, or an assignment to `<ref>.current`. Inside an `if` in a hook or
 * component body, that is React's adjust-state-during-render idiom: compare a
 * value to state, write, and rely on React discarding the in-flight render and
 * starting over. There is no in-flight render here.
 */
function writesUnitState(node: t.Node, env: Env): boolean {
  let found = false;
  const isRefCurrent = (target: t.Node): boolean =>
    target.type === "MemberExpression" &&
    !target.computed &&
    target.object.type === "Identifier" &&
    env.refs.has(target.object.name) &&
    target.property.type === "Identifier" &&
    target.property.name === "current";
  const visit = (current: t.Node | null | undefined) => {
    if (!current || found) return;
    if (current.type === "CallExpression" && current.callee.type === "Identifier" && env.setters.has(current.callee.name)) {
      found = true;
      return;
    }
    if (current.type === "AssignmentExpression" && isRefCurrent(current.left)) {
      found = true;
      return;
    }
    if (current.type === "UpdateExpression" && isRefCurrent(current.argument)) {
      found = true;
      return;
    }
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[current.type] || []) {
      const child = (current as any)[key];
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  };
  visit(node);
  return found;
}

/** `if (test) throw ...` with nothing else in it and no `else`. */
function isThrowGuard(statement: t.IfStatement): boolean {
  if (statement.alternate) return false;
  const consequent = statement.consequent;
  if (consequent.type === "ThrowStatement") return true;
  return consequent.type === "BlockStatement" && consequent.body.length === 1 && consequent.body[0].type === "ThrowStatement";
}

/* ------------------------------------------------------------------ */
/* Guarded `let` -> conditional const                                  */
/* ------------------------------------------------------------------ */

/** Whether this subtree reads `name` anywhere. */
function reads(node: t.Node, name: string): boolean {
  let found = false;
  const visit = (current: t.Node | null | undefined) => {
    if (!current || found) return;
    if (current.type === "Identifier" && current.name === name) {
      found = true;
      return;
    }
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[current.type] || []) {
      const child = (current as any)[key];
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  };
  visit(node);
  return found;
}

/** How many times this subtree assigns to `name`, counting `++` and `+=`. */
function writeCount(node: t.Node, name: string): number {
  let count = 0;
  const hits = (target: t.Node) => target.type === "Identifier" && target.name === name;
  const visit = (current: t.Node | null | undefined) => {
    if (!current) return;
    if (current.type === "AssignmentExpression" && hits(current.left)) count++;
    if (current.type === "UpdateExpression" && hits(current.argument)) count++;
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[current.type] || []) {
      const child = (current as any)[key];
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  };
  visit(node);
  return count;
}

/** The single name a declarator binds, and the expression that gives its value. */
function soleBinding(declarator: t.VariableDeclarator): { name: string; value: t.Expression } | null {
  const init = declarator.init;
  if (!init) return null;
  const id = declarator.id;
  if (id.type === "Identifier") return { name: id.name, value: init };
  if (id.type !== "ObjectPattern" || id.properties.length !== 1) return null;
  const property = id.properties[0];
  if (property.type !== "ObjectProperty" || property.computed) return null;
  const key =
    property.key.type === "Identifier"
      ? property.key.name
      : property.key.type === "StringLiteral"
        ? property.key.value
        : null;
  if (key === null) return null;
  const read = t.memberExpression(init, t.identifier(key));
  const target = property.value;
  if (target.type === "Identifier") return { name: target.name, value: read };
  if (target.type === "AssignmentPattern" && target.left.type === "Identifier") {
    // A destructuring default applies to `undefined` only, so `??` would be
    // wrong for an explicit `null`. `defaulted` reads the property once, which
    // a conditional expression could not do: a getter that counts would see
    // two reads where React makes one.
    return {
      name: target.left.name,
      value: t.callExpression(t.identifier("defaulted"), [
        read,
        t.arrowFunctionExpression([], target.right as t.Expression),
      ]),
    };
  }
  return null;
}

/**
 * A conditional's branches in source order, each with the assignments it makes
 * to the narrowed set. A trailing `test: null` branch is the `else`.
 */
interface NarrowingChain {
  node: t.IfStatement;
  branches: Array<{ test: t.Expression | null; assigns: Array<{ name: string; value: t.Expression }> }>;
}

/** Why a conditional that looked like a narrowing could not fold, keyed by its `if`. */
const NARROWING_REFUSALS = new WeakMap<t.Node, string>();

/** Globals whose call the compiler treats as free of observable effects. */
const PURE_GLOBAL_CALLS = new Set(["String", "Number", "Boolean", "parseInt", "parseFloat", "isNaN", "isFinite"]);

/** Namespace members that are pure, by namespace. `Math.random` is the one exclusion that matters. */
const PURE_NAMESPACE_CALLS: Record<string, RegExp> = {
  Math: /^(?!random$)[a-zA-Z0-9]+$/,
  Array: /^isArray$/,
  Number: /^(isNaN|isFinite|isInteger|isSafeInteger|parseInt|parseFloat)$/,
  Object: /^(keys|values|entries|hasOwn|is)$/,
};

function isPureCallee(callee: t.Node): boolean {
  // `guarded`/`defaulted` are the folder's own markers: pure functions of their
  // arguments, so a value this folder built stays duplicable for a later chain.
  if (callee.type === "Identifier") {
    return PURE_GLOBAL_CALLS.has(callee.name) || callee.name === "guarded" || callee.name === "defaulted";
  }
  if (callee.type !== "MemberExpression" || callee.computed) return false;
  if (callee.object.type !== "Identifier" || callee.property.type !== "Identifier") return false;
  const allowed = PURE_NAMESPACE_CALLS[callee.object.name];
  return allowed ? allowed.test(callee.property.name) : false;
}

/**
 * Whether evaluating this expression more than once is unobservable. Narrowing
 * several `let`s duplicates each condition — one per derived value — so the
 * fold may only do that for expressions with no side effects. A call is impure
 * unless its callee is a known-pure global.
 */
function isPureExpression(node: t.Node | null | undefined): boolean {
  if (!node) return true;
  switch (node.type) {
    case "Identifier":
    case "StringLiteral":
    case "NumericLiteral":
    case "BooleanLiteral":
    case "NullLiteral":
    case "BigIntLiteral":
    case "RegExpLiteral":
    case "ThisExpression":
      return true;
    case "TemplateLiteral":
      return node.expressions.every((expression) => isPureExpression(expression));
    case "UnaryExpression":
      return node.operator !== "delete" && isPureExpression(node.argument);
    case "BinaryExpression":
    case "LogicalExpression":
      return isPureExpression(node.left) && isPureExpression(node.right);
    case "ConditionalExpression":
      return isPureExpression(node.test) && isPureExpression(node.consequent) && isPureExpression(node.alternate);
    case "SequenceExpression":
      return node.expressions.every((expression) => isPureExpression(expression));
    case "ParenthesizedExpression":
    case "TSAsExpression":
    case "TSNonNullExpression":
    case "TSSatisfiesExpression":
      return isPureExpression((node as unknown as { expression: t.Expression }).expression);
    case "MemberExpression":
    case "OptionalMemberExpression":
      return isPureExpression(node.object) && (!node.computed || isPureExpression(node.property as t.Expression));
    case "ArrayExpression":
      return node.elements.every((element) =>
        !element
          ? true
          : element.type === "SpreadElement"
            ? isPureExpression(element.argument)
            : isPureExpression(element),
      );
    case "ObjectExpression":
      return node.properties.every((property) =>
        property.type === "SpreadElement"
          ? isPureExpression(property.argument)
          : property.type === "ObjectProperty"
            ? (!property.computed || isPureExpression(property.key as t.Expression)) &&
              isPureExpression(property.value as t.Expression)
            : false,
      );
    // Creating a closure is pure; a callback that reaches a pure callee is
    // checked as that call's argument, which is why only an expression body
    // qualifies here.
    case "ArrowFunctionExpression":
      return node.body.type !== "BlockStatement" && isPureExpression(node.body);
    case "CallExpression":
    case "OptionalCallExpression":
      return (
        isPureCallee(node.callee) &&
        node.arguments.every((argument) =>
          argument.type === "SpreadElement"
            ? isPureExpression(argument.argument)
            : isPureExpression(argument as t.Expression),
        )
      );
    default:
      return false;
  }
}

/** The first call in this subtree the compiler cannot prove pure, named for a message. */
function impureCallName(node: t.Node): string | null {
  let found: string | null = null;
  const visit = (current: t.Node | null | undefined) => {
    if (!current || found) return;
    if (
      (current.type === "CallExpression" || current.type === "OptionalCallExpression") &&
      !isPureCallee(current.callee)
    ) {
      const callee = current.callee;
      found =
        callee.type === "Identifier"
          ? `${callee.name}(...)`
          : callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier"
            ? `.${callee.property.name}(...)`
            : "a call";
      return;
    }
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[current.type] || []) {
      const child = (current as any)[key];
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  };
  visit(node);
  return found;
}

/**
 * A branch body as the assignments it makes: every statement must be
 * `name = value` for a `name` in the narrowed set. `extra` names the statement
 * that disqualified the branch, so the caller can refuse by name when the
 * branch clearly meant to narrow.
 */
function branchAssignments(
  node: t.Statement,
  declared: Set<string>,
): { assigns: Array<{ name: string; value: t.Expression }>; extra: t.Statement | null } {
  const body = node.type === "BlockStatement" ? node.body : [node];
  const assigns: Array<{ name: string; value: t.Expression }> = [];
  for (const statement of body) {
    const assignment =
      statement.type === "ExpressionStatement" && statement.expression.type === "AssignmentExpression"
        ? statement.expression
        : null;
    const target = assignment?.left.type === "Identifier" ? assignment.left.name : null;
    if (!assignment || assignment.operator !== "=" || target === null || !declared.has(target)) {
      return { assigns, extra: statement };
    }
    if (assigns.some((assign) => assign.name === target)) return { assigns, extra: statement };
    assigns.push({ name: target, value: assignment.right });
  }
  return { assigns, extra: null };
}

/**
 * An `if`/`else if`/`else` chain read as branches of assignments to the
 * narrowed set. `null` when it is not that shape at all; a `reason` when it
 * assigned into the set but carried something else too.
 */
function narrowingChain(
  statement: t.Statement,
  declared: Set<string>,
): { chain: NarrowingChain } | { reason: string } | null {
  if (statement.type !== "IfStatement") return null;
  const branches: NarrowingChain["branches"] = [];
  let touched = false;
  let cursor: t.Statement | null | undefined = statement;
  while (cursor && cursor.type === "IfStatement") {
    const read = branchAssignments(cursor.consequent, declared);
    touched ||= read.assigns.length > 0 || (read.extra !== null && assignsAny(read.extra, declared));
    if (read.extra) return touched ? { reason: branchExtraMessage(read.extra) } : null;
    branches.push({ test: cursor.test, assigns: read.assigns });
    cursor = cursor.alternate;
  }
  if (cursor) {
    const read = branchAssignments(cursor, declared);
    touched ||= read.assigns.length > 0 || (read.extra !== null && assignsAny(read.extra, declared));
    if (read.extra) return touched ? { reason: branchExtraMessage(read.extra) } : null;
    branches.push({ test: null, assigns: read.assigns });
  }
  return touched ? { chain: { node: statement, branches } } : null;
}

/** Whether this subtree assigns any of the narrowed names. */
function assignsAny(node: t.Node, declared: Set<string>): boolean {
  for (const name of declared) if (writeCount(node, name)) return true;
  return false;
}

/** Names the statement that kept a narrowing branch from folding. */
function branchExtraMessage(statement: t.Statement): string {
  if (statement.type === "IfStatement") {
    return (
      "A conditional that narrows `let` bindings may only assign them, and a branch cannot hold a nested conditional. " +
      "Flatten it into one `if`/`else if`/`else` chain (`if (a && b)` … `else if (a)` … `else`), whose every branch assigns only `let`s declared immediately above it."
    );
  }
  const shape =
    statement.type === "ReturnStatement"
      ? "a `return`"
      : statement.type === "ExpressionStatement"
        ? statement.expression.type === "AssignmentExpression"
          ? "an assignment to something other than a `let` declared just above the chain, or a second assignment to the same one"
          : "a side-effecting statement"
        : statement.type === "VariableDeclaration"
          ? "a declaration"
          : `a \`${statement.type}\``;
  return (
    `A conditional that narrows \`let\` bindings may only assign them; this branch also contains ${shape}. ` +
    "Every branch must assign only `let`s declared immediately above the chain, or the whole chain must return."
  );
}

/**
 * `let x = INIT; if (T) { x = V; }` is a conditional value someone wrote
 * imperatively, and it is how three `usehooks-ts` hooks narrow an option on the
 * server. Left alone it refuses twice: the reassignable binding holds a
 * reactive value (`mutable-reactive`) and the `if` returns no markup
 * (`control-flow`).
 *
 * Folded to `const x = T ? V : INIT` it is an ordinary derived value. A chain
 * may narrow a *set* of `let`s — "derive a level and its presentation together"
 * is the field's shape — and each name folds into its own derived value over
 * the same conditions, exactly the ternary chain per value someone would have
 * written by hand. Duplicating the conditions is what keeps the values
 * independently reactive, so with more than one narrowed name every condition
 * must be provably pure.
 *
 * The rules stay deliberately narrow, because the rewrite is only sound when
 * the chain is the *whole* story: it must follow the declarations immediately,
 * neither test nor value may read a narrowed name, and nothing else in the unit
 * may assign one. Anything else is left exactly as it was, to refuse as before.
 */
function foldGuardedLets(statements: t.Statement[]): t.Statement[] {
  const folded: t.Statement[] = [];
  for (let index = 0; index < statements.length; index++) {
    const outcome = foldNarrowing(statements, index);
    if (!outcome) {
      folded.push(statements[index]);
      continue;
    }
    folded.push(...outcome.statements);
    index = outcome.next - 1;
  }
  return folded;
}

/** The candidate `let`s of the declaration run starting at `start`, and where it ends. */
function declarationRun(
  statements: t.Statement[],
  start: number,
): { end: number; candidates: Map<string, { value: t.Expression; at: number }> } | null {
  if (statements[start]?.type !== "VariableDeclaration") return null;
  let end = start;
  const candidates = new Map<string, { value: t.Expression; at: number }>();
  while (end < statements.length && statements[end].type === "VariableDeclaration") {
    const declaration = statements[end] as t.VariableDeclaration;
    if (declaration.kind !== "const") {
      if (declaration.declarations.length === 1) {
        const single = soleBinding(declaration.declarations[0]);
        if (single) candidates.set(single.name, { value: single.value, at: end });
      } else {
        for (const declarator of declaration.declarations) {
          if (declarator.id.type === "Identifier" && declarator.init) {
            candidates.set(declarator.id.name, { value: declarator.init, at: end });
          }
        }
      }
    }
    end++;
  }
  return candidates.size ? { end, candidates } : null;
}

/**
 * Folds the declaration run at `start` together with the conditional chains
 * that narrow it, or returns null to leave every statement as it was.
 */
function foldNarrowing(statements: t.Statement[], start: number): { statements: t.Statement[]; next: number } | null {
  const run = declarationRun(statements, start);
  if (!run) return null;
  const declared = new Set(run.candidates.keys());

  const chains: NarrowingChain[] = [];
  let next = run.end;
  for (; next < statements.length; next++) {
    const read = narrowingChain(statements[next], declared);
    if (!read) break;
    if ("reason" in read) {
      NARROWING_REFUSALS.set(statements[next], read.reason);
      break;
    }
    chains.push(read.chain);
  }
  if (!chains.length) return null;

  const refuse = (reason: string): null => {
    NARROWING_REFUSALS.set(chains[0].node, reason);
    return null;
  };

  // A hook inside a branch is invalid React; leaving the chain alone lets the
  // `conditional-hook` rule name it.
  if (chains.some((chain) => callsAHook(chain.node))) return null;

  const order: string[] = [];
  const chainWrites = new Map<string, number>();
  for (const chain of chains) {
    for (const branch of chain.branches) {
      for (const assign of branch.assigns) {
        if (!chainWrites.has(assign.name)) order.push(assign.name);
        chainWrites.set(assign.name, (chainWrites.get(assign.name) ?? 0) + 1);
      }
    }
  }
  if (!order.length) return null;

  // Nothing outside the chains may assign a narrowed name, and nothing may read
  // one while it still holds the initializer.
  for (const name of order) {
    const writes = statements.reduce((count, node) => count + writeCount(node, name), 0);
    if (writes !== chainWrites.get(name)) {
      return refuse(
        `\`${name}\` is narrowed by this conditional but assigned elsewhere in the body too; a narrowed binding must be settled by the chain alone.`,
      );
    }
    const declaredAt = run.candidates.get(name)!.at;
    for (let at = start; at < run.end; at++) {
      if (at !== declaredAt && reads(statements[at], name)) {
        return refuse(
          `\`${name}\` is read between its declaration and the conditional that narrows it, where it still holds the initializer; move the read below the chain.`,
        );
      }
    }
  }

  for (const chain of chains) {
    for (const branch of chain.branches) {
      for (const expression of [branch.test, ...branch.assigns.map((assign) => assign.value)]) {
        if (!expression) continue;
        const read = order.find((name) => reads(expression, name));
        if (read) {
          return refuse(
            `This conditional narrows \`${read}\` and also reads it; a narrowed binding's own value cannot feed the chain that decides it.`,
          );
        }
      }
      // One narrowed name evaluates each condition once, as React does. Two or
      // more evaluate it once per value, so it has to be free of effects.
      if (branch.test && order.length > 1 && !isPureExpression(branch.test)) {
        return refuse(
          `Narrowing ${order.length} \`let\`s at once evaluates each condition once per value, so every condition must be provably free of effects; ` +
            `this one calls \`${impureCallName(branch.test) ?? "something opaque"}\`. Hoist it into a \`const\` above the chain and test that instead.`,
        );
      }
    }
  }

  const built = new Map<string, t.Expression>();
  for (const name of order) {
    let value: t.Expression = run.candidates.get(name)!.value;
    for (const chain of chains) {
      const carried = value;
      let uses = 0;
      const carry = (): t.Expression => (++uses === 1 ? carried : t.cloneNode(carried, true));
      const last = chain.branches[chain.branches.length - 1];
      const hasElse = last.test === null;
      const taken = hasElse ? last.assigns.find((assign) => assign.name === name) : undefined;
      let accumulated: t.Expression = hasElse && taken ? taken.value : carry();
      for (let at = chain.branches.length - (hasElse ? 2 : 1); at >= 0; at--) {
        const branch = chain.branches[at];
        const hit = branch.assigns.find((assign) => assign.name === name);
        // Later guards lose to earlier ones, so the chain builds from the last
        // branch outwards: the first `if` ends up the outermost test.
        accumulated = t.callExpression(t.identifier("guarded"), [
          accumulated,
          t.cloneNode(branch.test as t.Expression, true),
          t.arrowFunctionExpression([], hit ? hit.value : carry()),
        ]);
      }
      // The initializer is React's fall-through value. Used once it is simply
      // carried; used zero times (an `else` covers every path) or more than
      // once (some branch leaves this name alone) it has to be duplicable.
      if (uses !== 1 && !isPureExpression(carried)) {
        return refuse(
          `\`${name}\` is not assigned by every branch of this conditional, so its initializer also stands in for the branches that skip it; ` +
            "that initializer is not a plain value, so it cannot be evaluated once per branch. Assign the binding in every branch, or hoist the initializer.",
        );
      }
      value = accumulated;
    }
    built.set(name, value);
  }

  // Rebuild the declaration run, each folded name a `const` in its old place.
  const declaredName = (declaration: t.VariableDeclaration, declarator: t.VariableDeclarator): string | null => {
    const single = declaration.declarations.length === 1 ? soleBinding(declarator) : null;
    if (single) return single.name;
    return declarator.id.type === "Identifier" ? declarator.id.name : null;
  };
  const emitted: t.Statement[] = [];
  for (let at = start; at < run.end; at++) {
    const declaration = statements[at] as t.VariableDeclaration;
    const folds = (declarator: t.VariableDeclarator): string | null => {
      const name = declaredName(declaration, declarator);
      return name !== null && built.has(name) && run.candidates.get(name)!.at === at ? name : null;
    };
    if (!declaration.declarations.some((declarator) => folds(declarator))) {
      emitted.push(declaration);
      continue;
    }
    for (const declarator of declaration.declarations) {
      const name = folds(declarator);
      emitted.push(
        name
          ? t.variableDeclaration("const", [t.variableDeclarator(t.identifier(name), built.get(name)!)])
          : t.variableDeclaration(declaration.kind, [declarator]),
      );
    }
  }
  return { statements: emitted, next };
}

/* ------------------------------------------------------------------ */
/* Static loop accumulation -> `.map()`                                */
/* ------------------------------------------------------------------ */

/** Identifier reads of `name` (value space, not JSX tags) anywhere in the subtree. */
function identifierReads(node: t.Node, name: string): t.Identifier[] {
  const found: t.Identifier[] = [];
  const visit = (current: t.Node | null | undefined) => {
    if (!current) return;
    if (current.type === "Identifier" && current.name === name) found.push(current);
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[current.type] || []) {
      const child = (current as any)[key];
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  };
  visit(node);
  return found;
}

/** The JSX expression containers whose expression is exactly `name`. */
function jsxChildReads(node: t.Node, name: string): t.JSXExpressionContainer[] {
  const found: t.JSXExpressionContainer[] = [];
  const visit = (current: t.Node | null | undefined) => {
    if (!current) return;
    if (
      current.type === "JSXExpressionContainer" &&
      current.expression.type === "Identifier" &&
      current.expression.name === name
    ) {
      found.push(current);
    }
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[current.type] || []) {
      const child = (current as any)[key];
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  };
  visit(node);
  return found;
}

/**
 * `const items = []; for (const item of list) { items.push(<li key=.../>); }`
 * rendered once is `.map()` written imperatively. Folding it into the map call
 * the analyzer already lowers keeps loop support exactly as wide as list
 * support: the loop's only effect is appending renderable values to a fresh
 * array, and the array is rendered in exactly one JSX position. Any other
 * loop is left alone to refuse by name.
 */
function foldStaticLoops(statements: t.Statement[]): t.Statement[] {
  const folded = [...statements];
  for (let index = 0; index < folded.length - 1; index++) {
    const declaration = folded[index];
    const loop = folded[index + 1];
    if (declaration.type !== "VariableDeclaration" || declaration.declarations.length !== 1) continue;
    const declarator = declaration.declarations[0];
    if (
      declarator.id.type !== "Identifier" ||
      declarator.init?.type !== "ArrayExpression" ||
      declarator.init.elements.length !== 0
    ) {
      continue;
    }
    const name = declarator.id.name;
    if (loop.type !== "ForOfStatement" || loop.await) continue;
    if (loop.left.type !== "VariableDeclaration" || loop.left.kind === "var") continue;
    const item = loop.left.declarations[0]?.id;
    if (!item || item.type !== "Identifier") continue;

    // The loop body: leading `const`s plus exactly one `name.push(<jsx>)`.
    const body = loop.body.type === "BlockStatement" ? loop.body.body : [loop.body];
    const last = body[body.length - 1];
    if (!last || last.type !== "ExpressionStatement") continue;
    const push = last.expression;
    if (
      push.type !== "CallExpression" ||
      push.callee.type !== "MemberExpression" ||
      push.callee.computed ||
      push.callee.object.type !== "Identifier" ||
      push.callee.object.name !== name ||
      push.callee.property.type !== "Identifier" ||
      push.callee.property.name !== "push" ||
      push.arguments.length !== 1 ||
      (push.arguments[0].type !== "JSXElement" && push.arguments[0].type !== "JSXFragment")
    ) {
      continue;
    }
    const leading = body.slice(0, -1);
    if (!leading.every((s) => s.type === "VariableDeclaration")) continue;
    if (leading.some((s) => identifierReads(s, name).length)) continue;

    // Outside the declaration and the loop, the array must be read exactly
    // once, as a JSX child — the "rendered once" of static accumulation.
    const rest = [...folded.slice(0, index), ...folded.slice(index + 2)];
    const container = t.blockStatement(rest);
    const reads = identifierReads(container, name);
    const children = jsxChildReads(container, name);
    if (reads.length !== 1 || children.length !== 1) continue;

    children[0].expression = t.callExpression(t.memberExpression(loop.right, t.identifier("map")), [
      t.arrowFunctionExpression(
        [t.cloneNode(item)],
        leading.length
          ? t.blockStatement([...leading, t.returnStatement(push.arguments[0] as t.Expression)])
          : (push.arguments[0] as t.Expression),
      ),
    ]);
    folded.splice(index, 2);
    index--;
  }
  return folded;
}

function analyzeBody(body: t.BlockStatement, ctx: Ctx): BodyResult {
  const env = ctx.env;
  const bindings: Binding[] = [];
  const effects: EffectIR[] = [];
  const tail: BodyResult["tail"] = [];
  let returned: t.Expression | null = null;
  /** Set by a switch whose `default` returns: every path is taken, like a final return. */
  let terminated = false;
  const useCounts = countUses(body);

  // A queue rather than a plain loop, because a terminating `if`/`else`
  // flattens: when one side returns, the other side's statements are exactly
  // the code that runs after the guard, so they rejoin the body here.
  const queue = foldStaticLoops(foldGuardedLets(body.body));
  for (let index = 0; index < queue.length; index++) {
    const statement = queue[index];
    const splice = (node: t.Statement) => {
      queue.splice(index + 1, 0, ...foldGuardedLets(node.type === "BlockStatement" ? node.body : [node]));
    };
    if (returned || terminated) {
      ctx.bail("unreachable", "Statements after the component's return are not supported.", statement);
      continue;
    }

    switch (statement.type) {
      case "VariableDeclaration":
        for (const declarator of statement.declarations) {
          analyzeDeclarator(declarator, statement.kind, bindings, ctx, useCounts);
        }
        break;

      case "FunctionDeclaration": {
        if (!statement.id) break;
        if (containsJSX(statement)) {
          if (ctx.kind === "component") {
            env.unbind(statement.id.name);
            env.viewFunctions.set(statement.id.name, { fn: statement, uses: 0 });
            bindings.push({ kind: "view-function", name: statement.id.name, fn: statement });
            break;
          }
          ctx.bail(
            "jsx-in-function",
            "A hook cannot own markup; a function that returns JSX belongs to a component. Move it into one, or declare it at module level so it compiles.",
            statement,
          );
          break;
        }
        const snap = snapshotTargets(statement, env);
        bindings.push({ kind: "function", name: statement.id.name, fn: statement, ...snap });
        env.accessors.delete(statement.id.name);
        if (snap.snapshots.length || snap.propSnapshots.length) env.reactiveFunctions.set(statement.id.name, snap);
        break;
      }

      case "ExpressionStatement": {
        // After a guard, an assignment runs only when every earlier branch was
        // not taken — but a hoisted statement would run unconditionally, and a
        // binding an earlier branch rendered would change under its view.
        if (
          ctx.guarded &&
          (statement.expression.type === "AssignmentExpression" || statement.expression.type === "UpdateExpression")
        ) {
          ctx.bail(
            "control-flow",
            "A binding is reassigned after an earlier branch returned. A value that has entered a view cannot change by reassignment; derive it (`const x = cond ? a : b`) or use state.",
            statement,
          );
          break;
        }
        const effect = analyzeEffect(statement.expression, ctx);
        if (effect) {
          if (ctx.guarded) {
            ctx.bail("conditional-hook", CONDITIONAL_HOOK_MESSAGE, statement);
            break;
          }
          effect.afterBindings = bindings.length;
          effects.push(effect);
          break;
        }
        const handle = analyzeImperativeHandle(statement.expression, ctx);
        if (handle) {
          if (ctx.guarded) {
            ctx.bail("conditional-hook", CONDITIONAL_HOOK_MESSAGE, statement);
            break;
          }
          handle.afterBindings = bindings.length;
          effects.push(handle);
          break;
        }
        // `ref.current = <reactive>` is React's latest-ref pattern: an
        // assignment that re-runs every render so the ref holds the newest
        // value. Nothing re-renders here, so it becomes a render effect
        // instead — which is the same guarantee, arrived at differently.
        if (isLatestRefWrite(statement.expression, env)) {
          bindings.push({ kind: "render-effect", statement });
          break;
        }
        // A custom hook called for its effects — `useEventListener("click", h)`
        // — is a hook call whose result is discarded, not a bare expression.
        // React's own hooks in this position are Effects and were taken above.
        if (ctx.guarded && statement.expression.type === "CallExpression") {
          const ref = hookNameOf(statement.expression.callee, ctx.module);
          if (ref) {
            ctx.bail("conditional-hook", CONDITIONAL_HOOK_MESSAGE, statement);
            break;
          }
        }
        if (declareHookStatement(statement.expression, bindings, ctx)) break;
        if (containsJSX(statement.expression)) {
          const escape = renderCallbackEscapeOf(statement.expression);
          if (escape === "render") {
            bindings.push({ kind: "raw", statement });
          } else if (escape === "stored") {
            ctx.bail(
              "callback-phase",
              "A JSX callback is passed to a known non-render or deferred sink. Stored/asynchronous callbacks need an explicit scheduler, context, cleanup, and error-routing contract.",
              statement,
            );
          } else {
            ctx.bail(
              "jsx-expression",
              "JSX is handed directly to an opaque call. React render callbacks must wrap it in a function; a DOM sink needs an explicit DOM contract.",
              statement,
            );
          }
          break;
        }
        if (containsReactValueProducerCall(statement.expression, ctx.module) || containsReactValueLocal(statement.expression, env)) {
          ctx.bail(
            "react-value-position",
            "A React-renderable helper result escapes into an opaque call. Render it in child position or keep the receiving sink on React.",
            statement,
          );
          break;
        }
        if (isReactive(statement.expression, env)) {
          ctx.bail(
            "reactive-statement",
            "Bare expression statements that read reactive values have no place in the graph.",
            statement,
          );
          break;
        }
        bindings.push({ kind: "raw", statement });
        break;
      }

      case "IfStatement": {
        const consequent = guardBranch(statement.consequent, env);
        if (consequent && "branch" in consequent) {
          tail.push({ kind: "if", test: statement.test, branch: consequent.branch });
          ctx.guarded = true;
          if (statement.alternate) splice(statement.alternate);
          break;
        }
        if (statement.alternate && !consequent) {
          // `if (t) { ... } else { return x; }` is the same guard with the
          // test negated: the else returns, and the then-side runs after it.
          const alternate = guardBranch(statement.alternate, env);
          if (alternate && "branch" in alternate) {
            tail.push({ kind: "if", test: t.unaryExpression("!", statement.test), branch: alternate.branch });
            ctx.guarded = true;
            splice(statement.consequent);
            break;
          }
        }
        // An argument guard: `if (typeof x !== "boolean") throw new Error(...)`.
        // React checks it on every render, so a guard reading a reactive value
        // becomes a render effect and re-checks on change. One reading nothing
        // reactive can only ever fire at setup, so it stays a plain statement.
        if (!statement.alternate && isThrowGuard(statement)) {
          bindings.push(
            isReactive(statement.test, env)
              ? { kind: "render-effect", statement }
              : { kind: "raw", statement },
          );
          break;
        }
        // One family, a message per shape the analyzer matched, most specific
        // first. The adjust-state-during-render idiom will not be supported —
        // it needs the in-flight render discarded and restarted, and a
        // compiled body runs once. A hook call inside a branch is invalid
        // React and gets its own code. Everything else names the statement
        // that kept the branch from lowering.
        if (
          writesUnitState(statement.consequent, env) ||
          (statement.alternate ? writesUnitState(statement.alternate, env) : false)
        ) {
          ctx.bail(
            "control-flow",
            "Writing state or a ref inside an `if` is React's adjust-state-during-render idiom: it needs the in-flight render to be discarded and restarted, and a compiled body runs once. Derive the value instead, or keep this unit on React.",
            statement,
          );
          break;
        }
        if (callsAHook(statement)) {
          ctx.bail("conditional-hook", CONDITIONAL_HOOK_MESSAGE, statement);
          break;
        }
        const blocked =
          consequent ?? (statement.alternate ? guardBranch(statement.alternate, env) : null);
        ctx.bail(
          "control-flow",
          blocked && "blocked" in blocked
            ? branchStatementMessage(blocked.blocked)
            : (NARROWING_REFUSALS.get(statement) ??
              "This `if` neither returns from the branch it takes nor narrows `let`s declared immediately above it; a conditional in a unit body must be a derived value, a guard that returns, or a chain whose every branch only assigns those `let`s."),
          statement,
        );
        break;
      }

      case "SwitchStatement": {
        const outcome = analyzeSwitchTail(statement, env, ctx);
        if (!outcome) break;
        tail.push(outcome);
        ctx.guarded = true;
        if (outcome.fallback) terminated = true;
        break;
      }

      case "ReturnStatement":
        returned = (statement.argument as t.Expression) ?? t.nullLiteral();
        break;

      default:
        if (isReactive(statement, env)) {
          const message = LOOP_STATEMENTS.has(statement.type)
            ? "A loop over reactive values lowers only as static accumulation: `const items = [];` followed immediately by a `for...of` whose body only appends keyed JSX (`items.push(<li key={...}>...</li>)`), with the array rendered exactly once. Rewrite this loop as `.map()` or as that shape."
            : `\`${statement.type}\` cannot be lowered into the reactive graph.`;
          ctx.bail("unsupported-statement", message, statement);
        } else {
          bindings.push({ kind: "raw", statement });
        }
    }
  }

  // View functions are analyzed only now, with every binding in place: a
  // closure body runs at call time, so it may read state declared after it.
  for (const binding of bindings) {
    if (binding.kind !== "view-function") continue;
    const record = env.viewFunctions.get(binding.name);
    if (record) record.analyzing = true;
    const callback = analyzeViewCallback(binding.fn, ctx, env, "JSX-returning helper", true);
    if (record) record.analyzing = false;
    if (callback) binding.callback = callback;
  }

  return { bindings, effects, returned, tail, statements: queue };
}

const LOOP_STATEMENTS = new Set(["ForStatement", "ForOfStatement", "ForInStatement", "WhileStatement", "DoWhileStatement"]);

/**
 * A `switch` where every non-empty case ends in a return. Case labels must be
 * literals — the runtime's `match` selects by key — and keys are typed
 * (`s:`/`v:`) so a string discriminant never collides with a number spelled
 * the same, preserving `switch`'s strict comparison. Emits its own refusal and
 * returns null when the shape does not hold; in a hook body the discriminant is
 * re-tested per case, so it must be a plain read.
 */
function analyzeSwitchTail(statement: t.SwitchStatement, env: Env, ctx: Ctx): (TailEntry & { kind: "switch" }) | null {
  if (ctx.kind === "hook" && !isPlainRead(statement.discriminant)) {
    ctx.bail(
      "control-flow",
      "A `switch` in a hook body lowers by re-testing the discriminant per case, so the discriminant must be a plain identifier or property read; bind it to a `const` first.",
      statement.discriminant,
    );
    return null;
  }
  const cases: Array<{ key: string; literal: t.Expression; branch: GuardBranch }> = [];
  let fallback: GuardBranch | null = null;
  const seen = new Set<string>();
  let pending: Array<{ key: string; literal: t.Expression }> = [];
  let pendingDefault = false;

  for (const clause of statement.cases) {
    if (clause.test) {
      const keyed = caseKey(clause.test);
      if (!keyed) {
        ctx.bail(
          "control-flow",
          "A `switch` case label must be a literal (string, number, boolean, or null); the runtime's `match` selects branches by key, and a computed label has none.",
          clause.test,
        );
        return null;
      }
      if (seen.has(keyed.key)) {
        ctx.bail("control-flow", "Two `switch` case labels select the same branch key.", clause.test);
        return null;
      }
      seen.add(keyed.key);
      pending.push(keyed);
    } else {
      pendingDefault = true;
    }
    if (!clause.consequent.length) continue; // empty case: shares the next body

    const body = clause.consequent.length === 1 ? clause.consequent[0] : t.blockStatement(clause.consequent);
    const result = guardBranch(body, env);
    if (!result) {
      ctx.bail(
        "control-flow",
        "Every non-empty `switch` case must end in a `return`; a case that falls through or breaks has no branch value to lower.",
        clause,
      );
      return null;
    }
    if ("blocked" in result) {
      ctx.bail(
        result.hook ? "conditional-hook" : "control-flow",
        result.hook ? CONDITIONAL_HOOK_MESSAGE : branchStatementMessage(result.blocked),
        result.blocked,
      );
      return null;
    }
    for (const keyed of pending) cases.push({ ...keyed, branch: result.branch });
    if (pendingDefault) fallback = result.branch;
    pending = [];
    pendingDefault = false;
  }

  if (pending.length || pendingDefault) {
    ctx.bail("control-flow", "The last `switch` case has no body; every reachable case must return.", statement);
    return null;
  }
  if (!cases.length) {
    ctx.bail("control-flow", "A `switch` with no case labels has nothing to branch between.", statement);
    return null;
  }
  return { kind: "switch", discriminant: statement.discriminant, cases, fallback };
}

/** The typed match key for a literal case label; null when the label is not a literal. */
function caseKey(test: t.Expression): { key: string; literal: t.Expression } | null {
  if (test.type === "StringLiteral") return { key: `s:${test.value}`, literal: test };
  if (test.type === "NumericLiteral") return { key: `v:${String(test.value)}`, literal: test };
  if (test.type === "BooleanLiteral") return { key: `v:${String(test.value)}`, literal: test };
  if (test.type === "NullLiteral") return { key: "v:null", literal: test };
  if (test.type === "UnaryExpression" && test.operator === "-" && test.argument.type === "NumericLiteral") {
    return { key: `v:${String(-test.argument.value)}`, literal: test };
  }
  return null;
}

/** An identifier or a non-computed property chain: safe to evaluate more than once. */
function isPlainRead(node: t.Expression): boolean {
  if (node.type === "Identifier") return true;
  return (
    node.type === "MemberExpression" &&
    !node.computed &&
    node.property.type === "Identifier" &&
    isPlainRead(node.object as t.Expression)
  );
}

/** Reads of a binding, excluding the declaration that introduced the name. */
function consumersOf(name: string, counts: Map<string, number>): number {
  return Math.max((counts.get(name) ?? 1) - 1, 0);
}

/** Occurrence counts per identifier. Drives the memoization policy. */
function countUses(body: t.Node): Map<string, number> {
  const counts = new Map<string, number>();
  const seen = (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1);
  const visit = (node: t.Node | null | undefined) => {
    if (!node) return;
    if (node.type === "Identifier") seen(node.name);
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[node.type] || []) {
      const child = (node as any)[key];
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  };
  visit(body);
  return counts;
}

function analyzeDeclarator(
  declarator: t.VariableDeclarator,
  kind: t.VariableDeclaration["kind"],
  bindings: Binding[],
  ctx: Ctx,
  useCounts: Map<string, number>,
) {
  const env = ctx.env;
  let init = declarator.init;

  if (!init) {
    ctx.bail("uninitialized", "Uninitialized bindings are not supported in a component body.", declarator);
    return;
  }

  for (const name of Object.keys(t.getBindingIdentifiers(declarator.id))) env.localNames.add(name);
  if (declarator.id.type === "Identifier" && init.type === "ArrayExpression" && (kind === "const" || kind === "let" || kind === "var")) {
    env.localArrays.set(declarator.id.name, { node: init, kind });
  }

  if (kind === "let" || kind === "var") {
    // A capitalized mutable binding could be rendered as a tag later; record
    // it so that use refuses by name (a computed tag must be unreassigned).
    if (declarator.id.type === "Identifier" && /^[A-Z]/.test(declarator.id.name)) {
      ctx.mutableTags.add(declarator.id.name);
    }
    if (isReactive(init, env)) {
      ctx.bail(
        "mutable-reactive",
        "A reassignable binding cannot hold a reactive value; use state or a derived const.",
        declarator,
      );
      return;
    }
  }

  const ref = init.type === "CallExpression" ? hookNameOf(init.callee, ctx.module) : null;
  if (init.type === "CallExpression" && ref) {
    // A hook declared after a guard runs only when every earlier branch was
    // not taken — a conditional hook call, which React's rules forbid.
    if (ctx.guarded) {
      ctx.bail("conditional-hook", CONDITIONAL_HOOK_MESSAGE, declarator);
      return;
    }
    const hook = ref.name;
    if (ref.namespaced && !ref.react) {
      ctx.bail(
        "unknown-hook",
        `\`${hook}\` is reached through a namespace, so its reactive shape cannot be resolved statically.`,
        declarator,
      );
      return;
    }

    // Evaluate nested hook arguments before lowering the outer hook. Keeping
    // them inside e.g. a state initializer would call React's hook without its
    // dispatcher. Analyze synthetic hook calls normally; capture ordinary
    // argument values in render order. Leave the source AST intact for bailouts.
    let lastNested = -1;
    init.arguments.forEach((argument, index) => {
      if (argument.type === "CallExpression" && hookNameOf(argument.callee, ctx.module)) lastNested = index;
    });
    if (lastNested >= 0) {
      const args = init.arguments.map((argument, index) => {
        if (index > lastNested || !t.isExpression(argument)) return argument;
        const name = ctx.module.fresh("_$hookArgument");
        if (argument.type === "CallExpression" && hookNameOf(argument.callee, ctx.module)) {
          analyzeDeclarator(t.variableDeclarator(t.identifier(name), argument), "const", bindings, ctx, useCounts);
        } else {
          if (containsJSX(argument) || containsReactValueProducerCall(argument, ctx.module)) {
            ctx.bail("react-value-position", "A React-renderable hook argument cannot be hoisted across another hook; keep this unit on React.", argument);
            return argument;
          }
          const deps = reactiveDeps(argument, env);
          let memoized = shouldMemoize(argument, 1);
          if (!memoized) walk(argument, { enter(node, parent, key, _replace, scope) {
            if (t.isFunction(node)) { memoized = true; return false; }
            if (t.isIdentifier(node) && !scope.has(node.name) && isReferencePosition(node, parent, key) && env.reactiveFunctions.has(node.name)) memoized = true;
          } });
          const { propSnapshots } = snapshotTargets(argument, env);
          bindings.push({
            kind: "derived", name, expr: argument, block: null, deps, memoized,
            explicit: false, argument: { propSnapshots },
          });
          env.accessors.add(name);
        }
        return t.identifier(name);
      });
      init = { ...init, arguments: args };
      declarator = { ...declarator, init };
    }

    if (!ref.react) {
      declareHookCall(declarator, declarator.id as t.LVal, init, hook, bindings, ctx);
      return;
    }

    if (hook === "useState") {
      declareState(declarator, init, bindings, ctx);
      return;
    }

    if (hook === "useRef") {
      if (declarator.id.type !== "Identifier") {
        ctx.bail("ref-pattern", "`useRef` must be assigned to a plain identifier.", declarator);
        return;
      }
      env.refs.add(declarator.id.name);
      bindings.push({ kind: "ref", name: declarator.id.name, init: (init.arguments[0] as t.Expression) ?? null });
      return;
    }

    if (hook === "useMemo") {
      declareMemo(declarator, init, bindings, ctx, useCounts);
      return;
    }

    if (hook === "useCallback") {
      const fn = init.arguments[0];
      if (declarator.id.type !== "Identifier" || !fn || (fn.type !== "ArrowFunctionExpression" && fn.type !== "FunctionExpression")) {
        ctx.bail("callback-shape", "`useCallback` must wrap a function literal assigned to an identifier.", declarator);
        return;
      }
      const depsArg = init.arguments[1];
      let identityInputs: string[] = [];
      let staleReads: string[] = [];
      let dependencyCount: number | null = null;
      if (depsArg) {
        const resolved = resolveDepsArray(depsArg, ctx);
        if (!resolved) return;
        const entries = dependencyEntries(resolved, ctx, env);
        if (!entries) return;
        dependencyCount = entries.expressions.length;
        identityInputs = [
          ...new Set(
            entries.expressions.flatMap((dependency, index) =>
              reactiveDeps(dependency, env).length || !isStaticallyStableDependency(dependency)
                ? [entries.declared[index]]
                : [],
            ),
          ),
        ];
        const directInputs = new Set(entries.declared.filter((dependency) => dependency !== "<expression>"));
        staleReads = inferredDeps(fn, env).filter((dependency) => !directInputs.has(dependency));
      }
      const identityDiverges = !depsArg || identityInputs.length > 0;
      if (identityDiverges) {
        ctx.warn(
          "useCallback-identity",
          depsArg
            ? `React compares the written dependency values (${identityInputs
                .map((input) => (input === "<expression>" ? "a dependency expression" : `\`${input}\``))
                .join(", ")}) with Object.is and changes this callback's identity when one changes; compiled callback identity follows its capture boundary, so identity-sensitive consumers may observe a difference.`
            : "React creates a new callback on each render when no dependency array is written; compiled callback identity follows its capture boundary, so identity-sensitive consumers may observe a difference.",
          declarator,
        );
      }
      if (staleReads.length) {
        ctx.warn(
          "callback-deps-inferred",
          dependencyCount === 0
            ? `The compiled callback reads ${staleReads.join(", ")} live, but React's empty dependency array retains the mount closure and can keep an older value.`
            : `The compiled callback reads ${staleReads.join(", ")} live, while React refreshes those captured values only when a written dependency changes; between those changes React can retain an older value.`,
          declarator,
        );
      }
      const snap = snapshotTargets(fn, env);
      bindings.push({ kind: "function", name: declarator.id.name, fn, ...snap });
      if (snap.snapshots.length || snap.propSnapshots.length) env.reactiveFunctions.set(declarator.id.name, snap);
      if (dependencyCount === 0 && !staleReads.length) {
        ctx.note(
          "useCallback-redundant",
          "`useCallback` is redundant for this compiled callback: it is created once, reads reactive values at invocation, and an empty dependency array cannot introduce an identity change.",
          declarator,
        );
      }
      return;
    }

    const builtin = BUILTIN_HOOKS[hook];
    if (builtin) {
      declareBuiltinHook(declarator, init, hook, builtin, bindings, ctx, useCounts);
      return;
    }

    ctx.bail("hook-shape", `\`${hook}\` does not return a value to bind.`, declarator);
    return;
  }

  if (init.type === "ArrowFunctionExpression" || init.type === "FunctionExpression") {
    if (declarator.id.type !== "Identifier") {
      ctx.bail("function-pattern", "A function binding must be assigned to a plain identifier.", declarator);
      return;
    }
    if (containsJSX(init)) {
      // A local helper whose return is markup is part of this unit's view:
      // it compiles as a view-returning function, analyzed once the whole
      // body has been read (a closure runs at call time, so it may read
      // bindings declared after it).
      if (ctx.kind === "component") {
        env.unbind(declarator.id.name);
        env.viewFunctions.set(declarator.id.name, { fn: init, uses: 0 });
        bindings.push({ kind: "view-function", name: declarator.id.name, fn: init });
        return;
      }
      ctx.bail(
        "jsx-in-function",
        "A hook cannot own markup; a function that returns JSX belongs to a component. Move it into one, or declare it at module level so it compiles.",
        declarator,
      );
      return;
    }
    const snap = snapshotTargets(init, env);
    bindings.push({ kind: "function", name: declarator.id.name, fn: init, ...snap });
    env.accessors.delete(declarator.id.name);
    if (snap.snapshots.length || snap.propSnapshots.length) env.reactiveFunctions.set(declarator.id.name, snap);
    return;
  }

  if (containsJSX(init)) {
    // `const header = <h1>{title}</h1>` is a view local: the JSX inlines at
    // each view-position use, analyzed against this declaration-time
    // environment. Nothing is emitted here; an escape into a value position
    // is refused once the whole unit has been read.
    if (ctx.kind === "component" && kind === "const" && declarator.id.type === "Identifier") {
      env.unbind(declarator.id.name);
      env.viewLocals.set(declarator.id.name, { expr: init, env: env.fork([]), uses: 0 });
      return;
    }
    ctx.bail(
      "jsx-expression",
      ctx.kind !== "component"
        ? "JSX belongs to a component's view; a hook cannot own markup."
        : kind === "const"
          ? "JSX must bind to a plain `const` name to compose into the view; simplify the binding, or move the markup into its own component."
          : "JSX in a reassignable binding cannot be tracked; use `const` (a `let x = A; if (t) x = B;` ladder folds to one), or a conditional expression.",
      declarator,
    );
    return;
  }

  const directReactValue =
    init.type === "CallExpression" &&
    init.callee.type === "Identifier" &&
    ctx.module.reactValueFunctions.has(init.callee.name);
  if (!directReactValue && containsReactValueProducerCall(init, ctx.module)) {
    ctx.bail(
      "react-value-position",
      "A React-renderable helper result is nested in an unadapted value. Bind its direct result and render that binding in child position.",
      declarator,
    );
    return;
  }

  // A capitalized `const` may be rendered as a tag (`const Tag = cond ? A :
  // "button"`); its initializer is the tag's value set. `const` only — the
  // guarded-let folder has already rewritten the one supported mutation idiom
  // into a `guarded(...)` initializer by the time this runs.
  if (kind === "const" && declarator.id.type === "Identifier" && /^[A-Z]/.test(declarator.id.name)) {
    ctx.tagBindings.set(declarator.id.name, init);
  }

  if (
    declarator.id.type === "Identifier" &&
    directReactValue
  ) {
    env.reactValues.set(declarator.id.name, { uses: 0 });
  }

  // `const { value } = props` is semantically the same input read as a
  // destructured component parameter. The props record itself is deliberately
  // plain, so generic dependency discovery cannot identify this declaration
  // as reactive; leaving it raw hands the body's `value` binding an accessor
  // and later code calls methods on that function. Bind each supported field
  // as a lazy per-key read before classifying declarations below a guard.
  if (
    env.usesPropsObject &&
    propsObjectIdentifier(init, env.propsName) !== null
  ) {
    if (declarator.id.type === "Identifier") {
      ctx.bail(
        "props-destructure",
        "Aliasing the whole props object inside a compiled component is not supported; read fields through the original props parameter.",
        declarator,
      );
      return;
    }
    if (kind !== "const" || declarator.id.type !== "ObjectPattern") {
      ctx.bail(
        "props-destructure",
        "An in-body props destructure must be a const object pattern with flat, statically named fields.",
        declarator,
      );
      return;
    }
    declarePropsObjectDestructure(declarator.id, bindings, ctx, useCounts);
    return;
  }

  if (declarator.id.type === "Identifier" && init.type === "Identifier") {
    if (env.handlerProps.has(init.name)) env.handlerProps.add(declarator.id.name);
    const captured = env.reactiveFunctions.get(init.name);
    if (captured) env.reactiveFunctions.set(declarator.id.name, captured);
  }

  if (declarator.id.type === "Identifier" && env.usesPropsObject) {
    const key = propsKeyOf(init, env.propsName, new Set());
    if (key !== null && isHandlerProp(key)) env.handlerProps.add(declarator.id.name);
  }

  const deps = reactiveDeps(init, env);
  if (deps.length === 0) {
    bindings.push({
      kind: "const",
      name: declarator.id.type === "Identifier" ? declarator.id.name : "",
      declaration: t.variableDeclaration(kind, [declarator]),
    });
    return;
  }

  if (declarator.id.type === "Identifier") {
    const name = declarator.id.name;
    const root =
      init.type === "MemberExpression" || init.type === "OptionalMemberExpression"
        ? staticMemberRoot(init)
        : null;
    const projection = root !== null && isProjectionRoot(root, ctx);
    bindings.push({
      kind: "derived",
      name,
      expr: init,
      block: null,
      deps,
      memoized: projection || shouldMemoize(init, consumersOf(name, useCounts)),
      explicit: false,
      projection,
    });
    env.accessors.add(name);
    return;
  }

  declareDestructuredDerived(declarator, init, deps, bindings, ctx, useCounts);
}

/** The original props object through syntax-only TypeScript/Flow wrappers. */
function propsObjectIdentifier(written: t.Expression, propsName: string): t.Identifier | null {
  let expression = written;
  while (
    expression.type === "ParenthesizedExpression" ||
    expression.type === "TSAsExpression" ||
    expression.type === "TSNonNullExpression" ||
    expression.type === "TSSatisfiesExpression" ||
    expression.type === "TSTypeAssertion" ||
    expression.type === "TypeCastExpression"
  ) {
    expression = expression.expression;
  }
  return expression.type === "Identifier" && expression.name === propsName ? expression : null;
}

/** A flat body-level `const { field } = props`, preserving the component input convention. */
function declarePropsObjectDestructure(
  pattern: t.ObjectPattern,
  bindings: Binding[],
  ctx: Ctx,
  useCounts: Map<string, number>,
) {
  const env = ctx.env;
  const fields: Array<{ key: string; local: string }> = [];
  for (const property of pattern.properties) {
    if (
      property.type !== "ObjectProperty" ||
      property.computed ||
      (property.key.type !== "Identifier" && property.key.type !== "StringLiteral")
    ) {
      ctx.bail(
        "props-destructure",
        "An in-body props destructure supports flat, statically named fields only; destructure the field by name or read it through the props object.",
        property,
      );
      return;
    }
    const key = property.key.type === "Identifier" ? property.key.name : property.key.value;
    if (key === "children") {
      ctx.bail(
        "props-destructure",
        "An in-body children destructure cannot yet preserve React-owned slot topology; destructure children in the component parameter or keep this component on React.",
        property,
      );
      return;
    }
    if (isHandlerProp(key)) {
      ctx.bail(
        "props-destructure",
        "An in-body handler prop has bridge-presence semantics that native lowering cannot yet preserve; read it through props only in a callback position or keep this component on React.",
        property,
      );
      return;
    }
    const target = property.value;
    if (target.type !== "Identifier") {
      ctx.bail(
        "props-destructure",
        target.type === "AssignmentPattern"
          ? "An in-body props default has eager source-order semantics that native lowering cannot yet preserve; keep this component on React or read the prop explicitly."
          : "An in-body props destructure supports flat fields and aliases only; nested and rest patterns must stay on React or be read through the props object.",
        property,
      );
      return;
    }
    fields.push({
      key,
      local: target.name,
    });
  }

  for (const { key, local } of fields) {
    const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key);
    const access = t.memberExpression(
      t.identifier(env.propsName),
      identifier ? t.identifier(key) : t.stringLiteral(key),
      !identifier,
    );
    bindings.push({
      kind: "derived",
      name: local,
      expr: access,
      block: null,
      deps: [`${env.propsName}.${key}`],
      memoized: shouldMemoize(access, consumersOf(local, useCounts)),
      explicit: false,
    });
    env.accessors.add(local);
  }
}

/** `const { a, b } = reactiveExpr` becomes one derived accessor per bound name. */
function declareDestructuredDerived(
  declarator: t.VariableDeclarator,
  init: t.Expression,
  deps: string[],
  bindings: Binding[],
  ctx: Ctx,
  useCounts: Map<string, number>,
) {
  const env = ctx.env;
  const source = ctx.module.fresh(`__src${bindings.length}`);
  bindings.push({
    kind: "derived",
    name: source,
    expr: init,
    block: null,
    deps,
    memoized: true,
    explicit: false,
  });
  env.accessors.add(source);

  // A `void` pattern (or any future non-LVal id) falls through to `refuse`.
  bindDestructuredFields(declarator.id as t.LVal, source, bindings, ctx, useCounts, () =>
    ctx.bail("destructure-shape", "Only simple destructuring of a reactive value is supported.", declarator),
  );
}

/**
 * Binds each field of a flat destructuring pattern as a derived read off a
 * named accessor, with aliases (`{ a: b }`) and defaults (`{ a = fallback }`).
 * `refuse` reports any other spelling — nested patterns, rest, computed keys —
 * with the caller's diagnostic, so the same shapes are recognized wherever a
 * reactive value is destructured.
 */
function bindDestructuredFields(
  pattern: t.LVal,
  source: string,
  bindings: Binding[],
  ctx: Ctx,
  useCounts: Map<string, number>,
  refuse: () => void,
) {
  const env = ctx.env;
  const emit = (name: string, access: t.Expression) => {
    bindings.push({
      kind: "derived",
      name,
      expr: access,
      block: null,
      deps: [source],
      memoized: shouldMemoize(access, consumersOf(name, useCounts)),
      explicit: false,
    });
    env.accessors.add(name);
  };

  // `const { a, b = fallback } = options`. A default is re-checked on every
  // read, because the source can change without this declaration running again
  // — the same reason a hook parameter's default is an accessor. Destructuring
  // applies a default to `undefined` only, so an explicit `null` survives.
  const withDefault = (access: t.Expression, fallback: t.Expression | null): t.Expression =>
    fallback
      ? t.callExpression(t.identifier("defaulted"), [access, t.arrowFunctionExpression([], fallback)])
      : access;
  const named = (target: t.Node): { name: string; fallback: t.Expression | null } | null => {
    if (target.type === "Identifier") return { name: target.name, fallback: null };
    if (target.type === "AssignmentPattern" && target.left.type === "Identifier") {
      return { name: target.left.name, fallback: target.right as t.Expression };
    }
    return null;
  };

  if (pattern.type === "ObjectPattern") {
    for (const property of pattern.properties) {
      const bound = property.type === "ObjectProperty" && !property.computed ? named(property.value) : null;
      if (!bound) {
        refuse();
        return;
      }
      const key =
        (property as t.ObjectProperty).key.type === "Identifier"
          ? ((property as t.ObjectProperty).key as t.Identifier).name
          : String(((property as t.ObjectProperty).key as t.StringLiteral).value);
      emit(bound.name, withDefault(t.memberExpression(t.identifier(source), t.identifier(key)), bound.fallback));
    }
    return;
  }

  if (pattern.type === "ArrayPattern") {
    let ok = true;
    pattern.elements.forEach((element, index) => {
      if (!element || !ok) return;
      const bound = named(element);
      if (!bound) {
        refuse();
        ok = false;
        return;
      }
      emit(bound.name, withDefault(t.memberExpression(t.identifier(source), t.numericLiteral(index), true), bound.fallback));
    });
    return;
  }

  refuse();
}

/** An initializer React would store as is: it cannot be a function value. */
function isStaticInitial(node: t.Expression): boolean {
  if (t.isLiteral(node) || node.type === "ObjectExpression" || node.type === "ArrayExpression") return true;
  if (node.type === "Identifier") return node.name === "undefined";
  if (node.type === "UnaryExpression") return isStaticInitial(node.argument);
  return false;
}

function declareState(declarator: t.VariableDeclarator, init: t.CallExpression, bindings: Binding[], ctx: Ctx) {
  const env = ctx.env;
  const pattern = declarator.id;
  let name: string;
  let setter: string | null = null;

  // `const [{ width, height }, setSize] = useState(...)`: the state itself is
  // one signal, and each destructured field is a derived read off it. Naming
  // the signal is the only thing missing, since the fields are ordinary
  // accessors once it has a name.
  let fields: t.ObjectPattern | null = null;

  if (pattern.type === "ArrayPattern") {
    const [value, set] = pattern.elements;
    if (value?.type === "ObjectPattern") {
      fields = value;
      name = ctx.module.fresh(`_$state${bindings.length}`);
    } else if (value?.type === "Identifier") {
      name = value.name;
    } else {
      ctx.bail("state-pattern", "`useState` must destructure to `[value, setValue]`.", declarator);
      return;
    }
    if (set) {
      if (set.type !== "Identifier") {
        ctx.bail("state-pattern", "`useState` must destructure to `[value, setValue]`.", declarator);
        return;
      }
      setter = set.name;
    }
  } else if (pattern.type === "Identifier") {
    name = pattern.name;
  } else {
    ctx.bail("state-pattern", "`useState` must destructure to `[value, setValue]`.", declarator);
    return;
  }

  let initial = (init.arguments[0] as t.Expression) ?? t.identifier("undefined");
  // Lazy initial state runs once; call it at setup. React invokes any
  // function-valued initializer, so a non-literal expression is resolved by
  // the runtime, which cannot mistake it for function-valued state.
  if (initial.type === "ArrowFunctionExpression" && initial.params.length === 0 && initial.body.type !== "BlockStatement") {
    initial = initial.body;
  } else if (initial.type === "ArrowFunctionExpression" || initial.type === "FunctionExpression") {
    initial = t.callExpression(initial, []);
  }

  bindings.push({ kind: "signal", name, setter, init: initial, resolve: !isStaticInitial(initial) });
  env.accessors.add(name);
  if (setter) env.setters.set(setter, name);

  if (!fields) return;
  for (const property of fields.properties) {
    if (property.type === "RestElement") {
      ctx.bail(
        "state-pattern",
        "A rest pattern in `useState`'s destructured value is not supported; bind the state to one name and derive the remainder from it.",
        declarator,
      );
      return;
    }
    if (property.computed) {
      ctx.bail("state-pattern", "Only simple destructuring of `useState`'s value is supported.", declarator);
      return;
    }
    // Aliases and defaults, the same shapes any destructured reactive value
    // takes: `[{ width: w, depth = 1 }, setSize]`. The default is re-checked
    // on every read (the signal changes without this declaration re-running),
    // and applies to `undefined` only, as React's destructuring would.
    let target: t.Node = property.value;
    let fallback: t.Expression | null = null;
    if (target.type === "AssignmentPattern" && target.left.type === "Identifier") {
      fallback = target.right as t.Expression;
      target = target.left;
    }
    if (target.type !== "Identifier") {
      ctx.bail(
        "state-pattern",
        "Nested destructuring of `useState`'s value is not supported; bind the field to one name and destructure it in a separate statement.",
        declarator,
      );
      return;
    }
    const key = property.key.type === "Identifier" ? property.key.name : String((property.key as t.StringLiteral).value);
    const read: t.Expression = t.memberExpression(t.identifier(name), t.identifier(key));
    bindings.push({
      kind: "derived",
      name: target.name,
      expr: fallback
        ? t.callExpression(t.identifier("defaulted"), [read, t.arrowFunctionExpression([], fallback)])
        : read,
      block: null,
      deps: [name],
      memoized: false,
      explicit: false,
    });
    env.accessors.add(target.name);
  }
}

function declareMemo(
  declarator: t.VariableDeclarator,
  init: t.CallExpression,
  bindings: Binding[],
  ctx: Ctx,
  useCounts: Map<string, number>,
) {
  const env = ctx.env;
  if (declarator.id.type !== "Identifier") {
    ctx.bail("memo-pattern", "`useMemo` must be assigned to a plain identifier.", declarator);
    return;
  }
  const fn = init.arguments[0];
  if (!fn || (fn.type !== "ArrowFunctionExpression" && fn.type !== "FunctionExpression")) {
    ctx.bail("memo-shape", "`useMemo` must wrap a function literal.", declarator);
    return;
  }
  const name = declarator.id.name;
  const block = fn.body.type === "BlockStatement" ? fn.body : null;
  const expr = block ? t.nullLiteral() : (fn.body as t.Expression);
  const deps = reactiveDeps(block ?? expr, env);
  const depsArg = init.arguments[1];
  let declared: string[] | null = null;
  let dependencies: t.Expression[] | null = null;
  if (depsArg) {
    const resolved = resolveDepsArray(depsArg, ctx);
    if (!resolved) return;
    const entries = dependencyEntries(resolved, ctx, env);
    if (!entries) return;
    declared = entries.declared;
    dependencies = entries.expressions;
  }

  if (declared !== null) {
    const missing = deps.filter((dependency) => !declared!.includes(dependency));
    if (missing.length) {
      ctx.warn(
        "memo-deps-inferred",
        `The compiled factory tracks ${missing.join(", ")} directly, but the written dependency values do not; it can rerun where React keeps the previous memo.`,
        declarator,
      );
    }
  }

  bindings.push({ kind: "derived", name, expr, block, deps, memoized: true, explicit: true, dependencies });
  env.accessors.add(name);

  if (deps.length && !shouldMemoize(block ?? expr, consumersOf(name, useCounts))) {
    ctx.note("useMemo-redundant", "`useMemo` is unnecessary here; this value is cheap enough to fuse.", declarator);
  }
}

/**
 * A foreign hook with no known shape: the whole result becomes one accessor
 * (`_$hookN`), and every destructured name is a derived read off it. Fields the
 * hook returns as stable functions still work — they are read through the
 * accessor at call time.
 */
function declareHookIsland(
  node: t.Node,
  pattern: t.LVal | null,
  init: t.CallExpression,
  hook: string,
  bindings: Binding[],
  ctx: Ctx,
  signature?: HookSignature,
) {
  const env = ctx.env;
  const resultName = ctx.module.fresh(`_$hook${bindings.length}`);
  const fieldAccess = (object: t.Expression, field: string) => {
    const identifier = /^[A-Za-z_$][\w$]*$/.test(field);
    return t.optionalMemberExpression(
      object,
      identifier ? t.identifier(field) : t.stringLiteral(field),
      !identifier,
      true,
    );
  };
  // With a known shape, a field the manifest calls a stable value (a setter, a
  // register function) is read once off the first result rather than tracked.
  const roleOf = (field: string) => signature?.fields[field] ?? signature?.rest ?? "accessor";
  const call = t.callExpression(t.identifier("useReactHook"), [t.identifier(hook), ...init.arguments]);
  bindings.push({
    kind: "hook",
    pattern: t.identifier(resultName),
    call,
    hook,
    accessors: [resultName],
    setters: {},
    builtin: { helper: "useReactHook", args: ["raw", ...init.arguments.map(() => "accessor" as const)] },
  });
  env.accessors.add(resultName);

  const emit = (name: string, access: t.Expression, role: "accessor" | "setter" | "value") => {
    if (role === "accessor") {
      // Expressions are written against the accessor *name*; lowering rewrites
      // the read into a call, as for every other reactive binding.
      bindings.push({ kind: "derived", name, expr: access, block: null, deps: [resultName], memoized: false, explicit: false });
      env.accessors.add(name);
      return;
    }
    // Stable field (dispatch, register, an i18n instance): identity is stable
    // per the manifest, but a hosted island publishes one commit after setup.
    // A forwarder resolves it on first use — callable or property-readable —
    // so compiled code uses it exactly as written, with no ordering caveat.
    bindings.push({ kind: "stable", name, access });
    env.accessors.delete(name);
  };
  // Field reads are optional: a hook hosted inside a React tree renders as a
  // React child, so its first result lands one commit after the consumer's
  // setup. Until then the fields are undefined — the same view React itself
  // shows during a pending render. Nested patterns (`[count, { inc }]`)
  // derive through the same optional chain; a nested field's role comes from
  // the manifest's top-level entry (a nested stable object stays a value).
  const bindPattern = (pattern: t.LVal, access: t.Expression, role: "accessor" | "setter" | "value") => {
    if (pattern.type === "Identifier") {
      emit(pattern.name, access, role);
      return true;
    }
    if (pattern.type === "ObjectPattern") {
      const bound: string[] = [];
      for (const property of pattern.properties) {
        if (property.type === "RestElement") {
          // A remainder is enumerable only where the island's fields are: the
          // top level of a manifest-declared object result. The record is a
          // derived read off the island's one published signal, so it carries
          // the same granularity as the explicit per-field reads beside it.
          const declared =
            access.type === "Identifier" && signature?.shape === "object" && !signature.rest
              ? Object.keys(signature.fields)
              : null;
          if (!declared || property.argument.type !== "Identifier") {
            ctx.bail(
              "hook-pattern",
              access.type === "Identifier" && signature?.shape !== "object"
                ? `A rest pattern needs \`${hook}\`'s field list, and its result shape is undeclared (the whole result is one reactive value). Ship a manifest declaring its fields, or bind the result to one name and read fields off it.`
                : `A rest pattern here cannot be enumerated: only the top level of a declared object result lists its fields. Bind the value to one name and read fields off it.`,
              node,
            );
            return false;
          }
          const remainder = declared.filter((field) => !bound.includes(field));
          const record = t.objectExpression(
            remainder.map((field) =>
              t.objectProperty(
                /^[A-Za-z_$][\w$]*$/.test(field) ? t.identifier(field) : t.stringLiteral(field),
                fieldAccess(access, field),
              ),
            ),
          );
          emit(property.argument.name, record, "accessor");
          continue;
        }
        const key = property.key.type === "Identifier" ? property.key.name : String((property.key as t.StringLiteral).value);
        bound.push(key);
        const next = fieldAccess(access, key);
        const nestedRole = access.type === "Identifier" ? roleOf(key) : role;
        if (!bindPattern(property.value as t.LVal, next, nestedRole)) return false;
      }
      return true;
    }
    if (pattern.type === "ArrayPattern") {
      for (let index = 0; index < pattern.elements.length; index++) {
        const element = pattern.elements[index];
        if (!element) continue;
        const next = t.optionalMemberExpression(access, t.numericLiteral(index), true, true);
        const nestedRole = access.type === "Identifier" ? roleOf(String(index)) : role;
        if (!bindPattern(element as unknown as t.LVal, next, nestedRole)) return false;
      }
      return true;
    }
    if (pattern.type === "AssignmentPattern") {
      // The default lowers to the same fallback-read wrapper a destructured
      // reactive value uses: applied on every read, to `undefined` only. An
      // island's result is also undefined until its first commit, so the
      // default shows during that window — the view React paints while the
      // hook's first render is pending.
      const wrapped = t.callExpression(t.identifier("defaulted"), [
        access,
        t.arrowFunctionExpression([], pattern.right as t.Expression),
      ]);
      return bindPattern(pattern.left as t.LVal, wrapped, role);
    }
    ctx.bail("hook-pattern", "Unsupported destructuring of a hook island result.", node);
    return false;
  };
  // A statement-position call has nothing to bind: the island still runs the
  // hook, and there is no result anyone reads.
  if (pattern) bindPattern(pattern, t.identifier(resultName), roleOf("value"));
}

/** Binds a built-in hook's result, with the reactivity its signature declares. */
function declareBuiltinHook(
  declarator: t.VariableDeclarator,
  init: t.CallExpression,
  hook: string,
  builtin: BuiltinHook,
  bindings: Binding[],
  ctx: Ctx,
  useCounts: Map<string, number>,
) {
  const env = ctx.env;
  const accessors: string[] = [];
  const pattern = declarator.id;

  const bind = (field: string, name: string) => {
    if (builtin.fields[field] === "accessor") {
      accessors.push(name);
      env.accessors.add(name);
    }
  };

  // `const { user: u, locale = "en" } = useContext(Ctx)` (and the tuple
  // spelling): the context value is still one reactive read; each destructured
  // field is a derived accessor off it, with the same alias and default
  // handling any destructured reactive value gets. Enumerative on purpose —
  // `useContext` is the field-sighted case (#46); other value-shaped built-ins
  // keep the by-name refusal until a sighting argues for them.
  if (hook === "useContext" && builtin.shape === "value" && (pattern.type === "ObjectPattern" || pattern.type === "ArrayPattern")) {
    const source = ctx.module.fresh(`_$context${bindings.length}`);
    bind("value", source);
    bindings.push({
      kind: "hook",
      pattern: t.identifier(source),
      call: init,
      hook,
      accessors,
      setters: {},
      builtin: { helper: builtin.helper, args: builtin.args },
    });
    bindDestructuredFields(pattern, source, bindings, ctx, useCounts, () =>
      ctx.bail(
        "hook-pattern",
        "Only flat destructuring of a `useContext` result is supported (aliases and defaults included); bind a nested value to one name and destructure it in a separate statement.",
        declarator,
      ),
    );
    return;
  }

  if (pattern.type === "ArrayPattern" && builtin.shape === "array") {
    let ok = true;
    pattern.elements.forEach((element, index) => {
      if (!element) return;
      if (element.type !== "Identifier") {
        ctx.bail("hook-pattern", `\`${hook}\` must destructure to plain identifiers.`, declarator);
        ok = false;
        return;
      }
      bind(String(index), element.name);
    });
    if (!ok) return;
  } else if (pattern.type === "Identifier" && builtin.shape === "value") {
    bind("value", pattern.name);
  } else {
    ctx.bail("hook-pattern", `The binding shape does not match what \`${hook}\` returns.`, declarator);
    return;
  }

  bindings.push({ kind: "hook", pattern, call: init, hook, accessors, setters: {}, builtin: { helper: builtin.helper, args: builtin.args } });
}

/**
 * A hook called in statement position. Reported as handled only when the callee
 * really is a hook this module can name — anything else falls through to the
 * checks that follow it, so an ordinary call is still an ordinary call.
 */
function declareHookStatement(expression: t.Expression, bindings: Binding[], ctx: Ctx): boolean {
  if (expression.type !== "CallExpression") return false;
  const ref = hookNameOf(expression.callee, ctx.module);
  if (!ref || ref.react) return false;
  if (!ctx.hooks.has(ref.name) && !ctx.module.imports.has(ref.name)) return false;
  declareHookCall(expression, null, expression, ref.name, bindings, ctx);
  return true;
}

interface ResolvedCustomHookCall {
  signature: HookSignature;
  island: boolean;
}

/** Resolve a custom hook's calling convention without binding its result shape. */
function resolveCustomHookCall(hook: string, node: t.Node, ctx: Ctx): ResolvedCustomHookCall | null {
  let signature = ctx.hooks.get(hook);
  let island = false;

  if (!signature) {
    const source = ctx.module.imports.get(hook);
    if (!source) {
      ctx.bail(
        "unknown-hook",
        `\`${hook}\` is not defined in this module or imported, so its reactive shape is unknown.`,
        node,
      );
      return null;
    }
    if (source.startsWith(".") || source.startsWith("/")) {
      // A relative import is compiled by the same pipeline. The build
      // integration hands us the sibling module's recovered signature; a
      // user manifest keyed by the specifier works too. Only when neither
      // knows the hook do we refuse.
      const exportName = ctx.module.importedAs.get(hook) ?? hook;
      const sibling = ctx.module.resolveLocalHook?.(exportName, source) ?? null;
      const external = ctx.module.manifests?.[source]?.hooks?.[exportName]
        ? resolveExternalHook(exportName, source, ctx.module.manifests)
        : null;
      if (!sibling && external?.runtime === "compiled") {
        const mismatch = abiMismatch(source, ctx.module.manifests?.[source]);
        if (mismatch) {
          ctx.bail("manifest-abi", mismatch, node);
          return null;
        }
      }
      const local = sibling ?? external?.signature ?? null;
      if (!local) {
        ctx.bail(
          "cross-module-hook",
          `\`${hook}\`'s reactive shape is not visible through "${source}": that module is outside the include predicate, does not export \`${exportName}\`, or is reached through an import cycle. Compile order is never the cause — a relative sibling is analyzed on demand. Add it to the include predicate, emit its manifest with \`rfx --emit-manifest\` and pass it, or wrap the call in useReactHook() to island it on purpose.`,
          node,
        );
        return null;
      }
      signature = local;
    } else {
      // An application alias (tsconfig `paths`) looks like a bare package.
      // When the integration's resolver claims it, the hook is a compiled
      // sibling and speaks the compiled convention; an alias the resolver
      // disowns — or one resolving to a module the pipeline does not
      // compile — takes the external path below and islands, which is
      // behavior-preserving.
      const aliased = ctx.module.resolveLocalHook?.(hook, source);
      const exportName = ctx.module.importedAs.get(hook) ?? hook;
      const external = aliased ? null : resolveExternalHook(exportName, source, ctx.module.manifests);
      if (aliased) {
        signature = aliased;
      } else if (external && external.runtime === "compiled") {
        // Called directly, so the package has to speak this compiler's convention.
        const mismatch = abiMismatch(source, ctx.module.manifests?.[source]);
        if (mismatch) {
          ctx.bail("manifest-abi", mismatch, node);
          return null;
        }
        signature = external.signature;
      } else if (external) {
        // A genuine React hook with a known shape: it must run inside a hook
        // island (it uses React's dispatcher), but the manifest lets the island
        // publish each reactive field as its own signal.
        island = true;
        signature = external.signature;
        ctx.note(
          "hook-adapter",
          `\`${hook}\` from "${source}" is a React hook with a known shape (${external.source}); it runs in a hook island with per-field reactivity.`,
          node,
        );
      } else {
        // Unknown shape from a foreign package: run it as a hook island. The
        // whole result is one reactive value that re-derives when the hook's
        // arguments change — the same cost model the hook has under React.
        island = true;
        signature = { name: hook, shape: "value", fields: { value: "accessor" }, setterOf: {} };
        ctx.warn(
          "hook-island",
          `\`${hook}\` from "${source}" has no declared reactive shape; it will run inside a React hook island (re-running on argument change). Ship a manifest to compile it natively.`,
          node,
        );
      }
    }
  }

  return { signature, island };
}

/** Whether an imported/local custom hook is proven to speak the compiled argument convention. */
function isCompiledCustomHook(hook: string, ctx: Ctx): boolean {
  if (ctx.hooks.has(hook)) return true;
  const source = ctx.module.imports.get(hook);
  if (!source) return false;
  const exportName = ctx.module.importedAs.get(hook) ?? hook;
  if (source.startsWith(".") || source.startsWith("/")) {
    if (ctx.module.resolveLocalHook?.(exportName, source)) return true;
    return (
      resolveExternalHook(exportName, source, ctx.module.manifests)?.runtime === "compiled" &&
      abiMismatch(source, ctx.module.manifests?.[source]) === null
    );
  }
  if (ctx.module.resolveLocalHook?.(hook, source)) return true;
  const external = resolveExternalHook(exportName, source, ctx.module.manifests);
  return external?.runtime === "compiled" && abiMismatch(source, ctx.module.manifests?.[source]) === null;
}

function declareHookCall(
  node: t.Node,
  pattern: t.LVal | null,
  init: t.CallExpression,
  hook: string,
  bindings: Binding[],
  ctx: Ctx,
) {
  const env = ctx.env;
  const resolved = resolveCustomHookCall(hook, node, ctx);
  if (!resolved) return;
  const { signature, island } = resolved;

  const accessors: string[] = [];
  const restAccessors: string[] = [];
  const setters: Record<string, string> = {};

  if (island) {
    declareHookIsland(node, pattern, init, hook, bindings, ctx, signature);
    return;
  }

  const bind = (field: string, name: string) => {
    const role = signature!.fields[field] ?? signature!.rest;
    if (role === "accessor") {
      accessors.push(name);
      if (!(field in signature!.fields)) restAccessors.push(name);
      env.accessors.add(name);
    }
  };

  // A call in statement position binds nothing, so no shape has to match: the
  // hook runs for its effects and its result is discarded, exactly as written.
  if (!pattern) {
    bindings.push({ kind: "hook", pattern: null, call: init, hook, accessors, setters });
    return;
  }

  if (pattern.type === "ObjectPattern" && signature.shape === "object") {
    for (const property of pattern.properties) {
      if (property.type === "RestElement" || property.value.type !== "Identifier") {
        ctx.bail("hook-pattern", "Only simple destructuring of a hook result is supported.", node);
        return;
      }
      const key = property.key.type === "Identifier" ? property.key.name : String((property.key as t.StringLiteral).value);
      bind(key, property.value.name);
    }
  } else if (pattern.type === "ArrayPattern" && signature.shape === "array") {
    pattern.elements.forEach((element, index) => {
      if (!element) return;
      if (element.type !== "Identifier") {
        ctx.bail("hook-pattern", "Only simple destructuring of a hook result is supported.", node);
        return;
      }
      bind(String(index), element.name);
    });
  } else if (pattern.type === "Identifier") {
    if (signature.shape === "value") bind("value", pattern.name);
    else {
      ctx.bail(
        "hook-pattern",
        `\`${hook}\` returns a ${signature.shape}; bind it with matching destructuring so field reactivity is known.`,
        node,
      );
      return;
    }
  } else {
    ctx.bail("hook-pattern", `The binding shape does not match what \`${hook}\` returns.`, node);
    return;
  }

  bindings.push({
    kind: "hook",
    pattern,
    call: init,
    hook,
    accessors,
    ...(restAccessors.length ? { restAccessors } : {}),
    setters,
  });
}

/**
 * Resolves a hook's dependency argument to an array literal. An inline
 * array is itself; an identifier resolves when it names a `const` declared
 * with an array literal in the unit body or at module level — the extracted-
 * for-reuse (or lint-appeasement) spelling, whose elements are as fixed as an
 * inline array's. Anything reassignable, imported, or opaque refuses by name,
 * since its elements cannot be seen.
 */
function resolveDepsArray(depsArg: t.Node, ctx: Ctx): t.ArrayExpression | null {
  if (depsArg.type === "ArrayExpression") return depsArg;
  if (depsArg.type === "Identifier") {
    const name = depsArg.name;
    const local = ctx.env.localArrays.get(name);
    const declaration = local ?? (ctx.env.localNames.has(name) ? null : ctx.module.moduleArrays?.get(name));
    if (declaration) {
      if (declaration.kind !== "const") {
        ctx.bail(
          "deps-shape",
          `\`${name}\` is declared with \`${declaration.kind}\`, so its elements are not fixed; declare it \`const\` or write the array inline.`,
          depsArg,
        );
        return null;
      }
      return declaration.node;
    }
    if (ctx.module.imports.has(name)) {
      ctx.bail(
        "deps-shape",
        `\`${name}\` is imported, so its elements cannot be seen; declare the dependency array in this module or write it inline.`,
        depsArg,
      );
      return null;
    }
    ctx.bail(
      "deps-shape",
      `\`${name}\` does not resolve to a \`const\` declared with an array literal; write the dependency array inline or declare it as one.`,
      depsArg,
    );
    return null;
  }
  ctx.bail("deps-shape", "The dependency argument must be an array literal or a `const` identifier declared with one.", depsArg);
  return null;
}

interface DependencyEntries {
  declared: string[];
  expressions: t.Expression[];
}

function dependencyEntries(array: t.ArrayExpression, ctx: Ctx, env: Env): DependencyEntries | null {
  const declared: string[] = [];
  const expressions: t.Expression[] = [];
  for (const element of array.elements) {
    if (element?.type === "SpreadElement") {
      ctx.bail(
        "deps-shape",
        "react-fgr cannot compile a dependency array with a spread; write each dependency explicitly so its identity can be compared.",
        element,
      );
      return null;
    }
    const expression = element ?? t.unaryExpression("void", t.numericLiteral(0), true);
    declared.push(directDependencyIdentity(expression, env) ?? "<expression>");
    expressions.push(expression);
  }
  return { declared, expressions };
}

function directDependencyIdentity(expression: t.Expression, env: Env): string | null {
  if (expression.type === "Identifier") return expression.name;
  if (
    (expression.type === "MemberExpression" || expression.type === "OptionalMemberExpression") &&
    expression.object.type === "Identifier" &&
    expression.object.name === env.propsName
  ) {
    if (!expression.computed && expression.property.type === "Identifier") {
      return `${env.propsName}.${expression.property.name}`;
    }
    if (expression.computed && expression.property.type === "StringLiteral") {
      return `${env.propsName}.${expression.property.value}`;
    }
  }
  return null;
}

/** A dependency value React can prove is identical on every component render. */
function isStaticallyStableDependency(expression: t.Expression): boolean {
  return (
    expression.type === "StringLiteral" ||
    expression.type === "NumericLiteral" ||
    expression.type === "BooleanLiteral" ||
    expression.type === "NullLiteral" ||
    expression.type === "BigIntLiteral" ||
    (expression.type === "TemplateLiteral" && expression.expressions.length === 0) ||
    (expression.type === "UnaryExpression" &&
      expression.operator === "void" &&
      expression.argument.type === "NumericLiteral" &&
      expression.argument.value === 0)
  );
}

function analyzeEffect(expression: t.Expression, ctx: Ctx): EffectIR | null {
  if (expression.type !== "CallExpression") return null;
  const ref = hookNameOf(expression.callee, ctx.module);
  if (!ref?.react) return null;
  const name = ref.name;
  if (name !== "useEffect" && name !== "useLayoutEffect" && name !== "useInsertionEffect") return null;

  // An alias whose branches named different hooks resolved to the earliest of
  // them. That is a semantic choice, not a deduction, so it is reported: the
  // unit compiles `compat` and the warning names the timing it was given.
  if (ref.aliased?.ambiguous) {
    ctx.warn(
      "effect-alias",
      `\`${ref.aliased.local}\` names more than one effect hook; compiled as \`${name}\`, the earliest. ` +
        "Verify anything that depends on running before paint.",
      expression,
    );
  }

  const env = ctx.env;
  const fn = expression.arguments[0];
  if (!fn || (fn.type !== "ArrowFunctionExpression" && fn.type !== "FunctionExpression")) {
    ctx.bail("effect-shape", `\`${name}\` must take a function literal.`, expression);
    return null;
  }

  const depsArg = expression.arguments[1];
  let declared: string[] | null = null;
  let dependencies: t.Expression[] | null = null;
  if (depsArg) {
    const resolved = resolveDepsArray(depsArg, ctx);
    if (!resolved) return null;
    const entries = dependencyEntries(resolved, ctx, env);
    if (!entries) return null;
    declared = entries.declared;
    dependencies = entries.expressions;
  }

  const snap = snapshotTargets(fn, env);
  const inferred = inferredDeps(fn, env);
  const timing = declared !== null && declared.length === 0 ? "mount" : "tracked";

  if (declared !== null && declared.length > 0) {
    const missing = inferred.filter((dep) => !declared!.includes(dep));
    if (missing.length) {
      ctx.note(
        "deps-inferred",
        `Dependencies are inferred from the body; the written array omits ${missing.join(", ")}, which will now be tracked.`,
        expression,
      );
    }
  }

  if (timing === "mount" && inferred.length) {
    ctx.note(
      "mount-snapshot",
      `\`[]\` keeps React's mount snapshot: ${inferred.join(", ")} are captured once and will not update.`,
      expression,
    );
  }

  if (defersWork(fn)) {
    ctx.note(
      "snapshot-preserved",
      "This effect defers work; reactive reads are captured at effect entry to preserve React's snapshot semantics.",
      expression,
    );
  }

  return {
    timing,
    phase: name === "useInsertionEffect" ? "insertion" : name === "useLayoutEffect" ? "layout" : "passive",
    body: fn.body as t.BlockStatement | t.Expression,
    params: [],
    async: !!fn.async,
    snapshots: snap.snapshots,
    propSnapshots: snap.propSnapshots,
    inferred,
    declared,
    dependencies,
  };
}

/** `useImperativeHandle(ref, factory, deps?)` lowers to an effect calling the runtime helper. */
function analyzeImperativeHandle(expression: t.Expression, ctx: Ctx): EffectIR | null {
  if (expression.type !== "CallExpression") return null;
  const target = hookNameOf(expression.callee, ctx.module);
  if (!target?.react || target.name !== "useImperativeHandle") return null;
  const env = ctx.env;
  const [ref, factory, deps] = expression.arguments;
  if (!ref || !factory) {
    ctx.bail("imperative-handle", "`useImperativeHandle` needs a ref and a factory.", expression);
    return null;
  }
  const body = t.callExpression(t.identifier("useImperativeHandle"), [ref as t.Expression, factory as t.Expression]);
  let declared: string[] | null = null;
  let dependencies: t.Expression[] | null = null;
  if (deps) {
    const resolved = resolveDepsArray(deps, ctx);
    if (!resolved) return null;
    const entries = dependencyEntries(resolved, ctx, env);
    if (!entries) return null;
    declared = entries.declared;
    dependencies = entries.expressions;
  }
  const inferred = reactiveDeps(factory, env);
  // Same union rule as every other effect: inferred factory reads stay live,
  // and written entries add equality-preserving identity inputs. React would
  // keep an omitted read stale; the tracked re-run reports and retains it.
  // An empty array is different: `timing: mount` below preserves React's mount
  // snapshot and therefore neither reports nor tracks an omitted factory read.
  if (declared !== null && declared.length > 0) {
    const missing = inferred.filter((dep) => !declared!.includes(dep));
    if (missing.length) {
      ctx.note(
        "deps-inferred",
        `Dependencies are inferred from the factory; the written array omits ${missing.join(", ")}, which will now be tracked.`,
        expression,
      );
    }
  }
  const timing = declared !== null && declared.length === 0 ? "mount" : "tracked";
  return {
    timing,
    phase: "layout",
    body,
    helper: "useImperativeHandle",
    params: [],
    async: false,
    snapshots: [],
    propSnapshots: [],
    inferred,
    declared,
    dependencies,
  };
}

/* ------------------------------------------------------------------ */
/* Units                                                               */
/* ------------------------------------------------------------------ */

function readParams(fn: t.Function, ctx: Ctx, env: Env) {
  const defaults: Record<string, t.Expression> = {};
  if (fn.params.length > 1) {
    ctx.bail(
      "props-pattern",
      "A compiled component accepts one props parameter; additional parameters or defaults would be dropped by native code generation, so keep this component on React.",
      fn.params[1],
    );
  }
  const param = fn.params[0];
  if (!param) {
    env.destructured = new Set();
    return { destructured: [] as DestructuredProp[], defaults, rest: null };
  }
  if (param.type === "Identifier") {
    env.propsName = param.name;
    env.usesPropsObject = true;
    env.destructured = null;
    return { destructured: null, defaults, rest: null };
  }
  if (param.type === "ObjectPattern") {
    const props: DestructuredProp[] = [];
    let rest: { local: string; excluded: string[] } | null = null;
    for (const property of param.properties) {
      if (property.type === "RestElement") {
        // `{ label, ...rest }`: the remainder becomes a reactive record over
        // the props input minus the destructured keys. Its only supported
        // consumption is a JSX spread; anything else is checked after the body.
        if (property.argument.type !== "Identifier") {
          ctx.bail("rest-props", "A rest props binding must be a plain identifier.", property);
          continue;
        }
        rest = { local: property.argument.name, excluded: [] };
        ctx.rest = { local: property.argument.name, uses: 0 };
        continue;
      }
      if (property.computed || (property.key.type !== "Identifier" && property.key.type !== "StringLiteral")) {
        ctx.bail("props-pattern", "Computed prop keys are not supported.", property);
        continue;
      }
      const key = property.key.type === "Identifier" ? property.key.name : property.key.value;
      let value = property.value;
      if (value.type === "AssignmentPattern") {
        if (value.left.type !== "Identifier") {
          ctx.bail("props-pattern", "Nested destructuring of props is not supported.", property);
          continue;
        }
        defaults[value.left.name] = value.right as t.Expression;
        value = value.left;
      }
      if (value.type !== "Identifier") {
        ctx.bail("props-pattern", "Nested destructuring of props is not supported.", property);
        continue;
      }
      props.push({ key, local: value.name });
      env.accessors.add(value.name);
      if (isHandlerProp(key)) env.handlerProps.add(value.name);
    }
    env.destructured = new Set(props.map((prop) => prop.local));
    if (rest) {
      rest.excluded = props.map((prop) => prop.key);
      // `{ ...props }` naming the rest after the props parameter would collide
      // with the emitted parameter; give the parameter a fresh name instead.
      if (rest.local === env.propsName) env.propsName = ctx.module.fresh("_$props");
    }
    return { destructured: props, defaults, rest };
  }
  ctx.bail("props-pattern", "A component's parameter must be a props object or a destructuring pattern.", param);
  return { destructured: [] as DestructuredProp[], defaults, rest: null };
}

/**
 * The branch's view, analyzed with its `const`s in scope (reactive ones as
 * accessors). A branch `const` holding JSX becomes a branch-scoped view local
 * — it inlines where the branch's value renders it — and leaves the lowered
 * binding list, which may only carry values. Mutated in place, because the
 * guard-tree entries hand the same array to the emitted When/Match view.
 */
function branchViewOf(branch: GuardBranch, ctx: Ctx, base: Env = ctx.env): View {
  const env = base.fork([]);
  const scoped: ScopedView[] = [];
  const kept: BranchBinding[] = [];
  for (const binding of branch.bindings) {
    if (containsJSX(binding.expr)) {
      scoped.push(scopeViewLocal(binding.name, binding.expr, env));
      continue;
    }
    kept.push(binding);
    if (binding.reactive) env.accessors.add(binding.name);
    else env.unbind(binding.name);
  }
  branch.bindings.length = 0;
  branch.bindings.push(...kept);
  const view = viewFromExpression(branch.value, ctx, env);
  verifyScopedViews(scoped, [branch.value, ...kept.map((binding) => binding.expr)], ctx);
  return view;
}

function buildView(result: BodyResult, ctx: Ctx, base: Env = ctx.env): View | null {
  const env = base;
  let view: View | null = result.returned ? viewFromExpression(result.returned, ctx, env) : null;
  for (let i = result.tail.length - 1; i >= 0; i--) {
    const entry = result.tail[i];
    if (entry.kind === "if") {
      if (!view) return null;
      view = {
        kind: "when",
        test: entry.test,
        deps: reactiveDeps(entry.test, env),
        consequent: branchViewOf(entry.branch, ctx, env),
        alternate: view,
        ...(entry.branch.bindings.length ? { bindings: entry.branch.bindings } : {}),
      };
      continue;
    }
    const fallback = entry.fallback
      ? { bindings: entry.fallback.bindings, body: branchViewOf(entry.fallback, ctx, env) }
      : view
        ? { bindings: [] as BranchBinding[], body: view }
        : null;
    if (!entry.fallback && !view) return null;
    view = {
      kind: "match",
      discriminant: entry.discriminant,
      deps: reactiveDeps(entry.discriminant, env),
      cases: entry.cases.map((c) => ({ key: c.key, bindings: c.branch.bindings, body: branchViewOf(c.branch, ctx, env) })),
      fallback,
    };
  }
  return view;
}

function viewFromExpression(expression: t.Expression, ctx: Ctx, env: Env): View {
  if (expression.type === "JSXElement" || expression.type === "JSXFragment") return analyzeJSX(expression, ctx, env);
  return analyzeChildExpression(expression, ctx, env);
}

function bodyOf(fn: t.Function, ctx: Ctx): t.BlockStatement | null {
  if (fn.body.type === "BlockStatement") return fn.body;
  if (t.isExpression(fn.body)) return t.blockStatement([t.returnStatement(fn.body)]);
  ctx.bail("body-shape", "Unsupported function body.", fn);
  return null;
}

/**
 * A `"use server"` directive on a function inside a unit this compiler lowers.
 *
 * The directive marks a function the *framework* turns into a server reference,
 * by reading it off the emitted module. Lowering rewrites that function into
 * client code — its body becomes runtime calls — so honoring the directive is
 * not possible here, and dropping it silently is worse: the framework never
 * sees it, never raises its own error, and the function quietly runs in the
 * browser instead of on a server. React forbids this shape in a client module
 * anyway; refusing by name is what surfaces that.
 */
function refuseServerDirectives(fn: t.Function, ctx: Ctx): void {
  const check = (node: t.Node | null | undefined) => {
    if (!node) return;
    const directives = (node as { directives?: t.Directive[] }).directives;
    if (directives?.some((directive) => directive.value.value === "use server")) {
      ctx.bail(
        "use-server",
        'A `"use server"` function inside a compiled unit cannot become a server reference: ' +
          "lowering rewrites its body into client code. Move it to a module the compiler does not take.",
        node,
      );
    }
  };
  const visit = (node: t.Node | null | undefined) => {
    if (!node) return;
    if (
      node.type === "FunctionDeclaration" ||
      node.type === "FunctionExpression" ||
      node.type === "ArrowFunctionExpression"
    ) {
      check(node.body);
    }
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[node.type] || []) {
      const child = (node as unknown as Record<string, unknown>)[key];
      if (Array.isArray(child)) child.forEach((entry) => visit(entry as t.Node));
      else visit(child as t.Node);
    }
  };
  visit(fn.body);
}

/**
 * Rewrites every statically-keyed read off the rest binding (`rest.id`,
 * `rest["aria-label"]`) into the same read off the props record, before the
 * body is analyzed. The remainder record hands out exactly what the props
 * record hands out for a key, so one normalization puts rest reads on every
 * path a props-object member read already travels: reactive per key in a view
 * or derived, snapshotted at invocation in a handler, key-level in an effect's
 * dependencies. A key the pattern destructured is not in the remainder, so it
 * reads `undefined` — what React's rest object answers.
 *
 * The props parameter takes a synthesised name first: the source of a
 * destructuring unit may bind `props` itself, and these reads must not collide
 * with it.
 */
function normalizeRestReads(
  body: t.BlockStatement,
  ctx: Ctx,
  env: Env,
  restLocal: string,
  excluded: string[],
): t.BlockStatement | null {
  let found = false;
  walk(body, {
    enter(node, parent, key, _replace, scope) {
      if (propsKeyOf(node, restLocal, scope) !== null && !isWriteTarget(parent, key)) found = true;
    },
  });
  if (!found) return null;

  // A clone, because a unit that bails for an unrelated reason is re-emitted
  // from the source AST: normalized reads there would name a parameter React
  // never receives.
  const normalized = t.cloneNode(body, true) as t.BlockStatement;
  env.propsName = ctx.module.fresh("_$props");
  env.usesPropsObject = true;
  const skip = new Set(excluded);
  const identifierKey = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
  walk(normalized, {
    enter(node, parent, key, replace, scope) {
      const read = propsKeyOf(node, restLocal, scope);
      if (read === null || isWriteTarget(parent, key)) return;
      replace(
        skip.has(read)
          ? t.identifier("undefined")
          : t.memberExpression(
              t.identifier(env.propsName),
              identifierKey.test(read) ? t.identifier(read) : t.stringLiteral(read),
              !identifierKey.test(read),
            ),
      );
      return false;
    },
  });
  return normalized;
}

/** Assignment, update and `delete` targets are not reads, and the record has no writes. */
function isWriteTarget(parent: t.Node | null | undefined, key: string | number | null | undefined): boolean {
  if (!parent) return false;
  if (parent.type === "AssignmentExpression" && key === "left") return true;
  if (parent.type === "UpdateExpression") return true;
  return parent.type === "UnaryExpression" && parent.operator === "delete";
}

/**
 * Why a reference to the rest binding survived normalization. The remainder
 * record is a proxy over reactive inputs, not a plain object: these are the
 * ways user code could tell the difference, so each refuses under its own name
 * rather than behind one generic message.
 */
function restMisuseMessage(body: t.Node, local: string): string {
  let kind: string = "escape";
  walk(body, {
    enter(node, parent, key, _replace, scope) {
      if (
        (node.type === "MemberExpression" || node.type === "OptionalMemberExpression") &&
        node.object.type === "Identifier" &&
        node.object.name === local &&
        !scope.has(local) &&
        isWriteTarget(parent, key)
      ) {
        kind = "write";
        return false;
      }
      if (node.type !== "Identifier" || node.name !== local) return;
      if (!isReferencePosition(node, parent, key) || scope.has(local)) return;
      if (parent?.type === "JSXSpreadAttribute") return;
      if (
        (parent?.type === "MemberExpression" || parent?.type === "OptionalMemberExpression") &&
        key === "object" &&
        parent.computed
      ) {
        kind = "dynamic-key";
        return false;
      }
      if (parent?.type === "SpreadElement" || isEnumerationCall(parent)) {
        kind = "enumeration";
        return false;
      }
      return false;
    },
  });
  const supported = `A rest props binding may be forwarded with a JSX spread (\`{...${local}}\`) and read by a statically known key (\`${local}.value\`, \`${local}["aria-label"]\`).`;
  if (kind === "dynamic-key") {
    return `\`${local}\` is read with a computed key, which the remainder record cannot answer: it resolves each key when that key is read. ${supported} Destructure the key you need, or read it by name.`;
  }
  if (kind === "enumeration") {
    return `\`${local}\` is enumerated (\`Object.keys\`/\`entries\`/\`values\`, or spread into an object), which would hand user code the record's reactive inputs instead of values. ${supported}`;
  }
  if (kind === "write") {
    return `\`${local}\` is written to, but a rest props binding is a view of the props it excludes keys from, and React freezes props anyway. ${supported} Derive the value you need instead.`;
  }
  return `\`${local}\` is a rest props binding used as a value, where the receiver would see the record rather than props. ${supported}`;
}

/** `Object.keys(rest)` and its family — the enumeration shapes that stay refused. */
function isEnumerationCall(parent: t.Node | null | undefined): boolean {
  if (!parent || (parent.type !== "CallExpression" && parent.type !== "OptionalCallExpression")) return false;
  const callee = parent.callee;
  return (
    callee.type === "MemberExpression" &&
    callee.object.type === "Identifier" &&
    callee.object.name === "Object" &&
    callee.property.type === "Identifier" &&
    ["keys", "entries", "values", "assign", "fromEntries", "getOwnPropertyNames"].includes(callee.property.name)
  );
}

/** Unshadowed value references to `name` in a subtree. */
function referenceCount(root: t.Node, name: string): number {
  let count = 0;
  walk(root, {
    enter(node, parent, key, _replace, scope) {
      if (node.type === "Identifier" && node.name === name && isReferencePosition(node, parent, key) && !scope.has(name)) {
        count++;
      }
    },
  });
  return count;
}

/**
 * Every source read of a JSX `const` or a JSX-returning helper must have been
 * resolved from a claimable position (a view slot, a `.map` callback, a prop).
 * One that was not — an argument to an opaque call, a mutated collection, a
 * handler capture — is a position the module cannot see; the emitted unit
 * would reference an unbound name, so it refuses by name instead.
 */
function verifyUnitViewClaims(env: Env, statements: t.Statement[], ctx: Ctx): void {
  if (!env.viewLocals.size && !env.viewFunctions.size) return;
  const counts = countUses(t.blockStatement(statements));
  for (const [name, record] of env.viewLocals) {
    if (record.uses < consumersOf(name, counts)) {
      ctx.bail(
        "jsx-expression",
        `\`${name}\` holds JSX but also flows into a position the module cannot see (an argument, a collection, a handler); ` +
          "a JSX `const` may only be rendered in view positions or passed as a component prop. Move the escaping use into a component.",
        record.expr,
      );
    }
  }
  for (const [name, record] of env.viewFunctions) {
    if (record.uses < consumersOf(name, counts)) {
      ctx.bail(
        "jsx-in-function",
        `\`${name}\` returns markup but escapes into a position the module cannot see; a JSX-returning helper may be called ` +
          "from view positions, used as a `.map()` callback, or passed as a prop. Anything else needs a module-level component.",
        record.fn,
      );
    }
  }
}

function verifyReactValueClaims(env: Env, body: t.BlockStatement, ctx: Ctx): void {
  if (ctx.diagnostics.some((diagnostic) => diagnostic.code === "react-value-position")) return;
  const counts = countUses(body);
  for (const [name, record] of env.reactValues) {
    if (record.uses >= consumersOf(name, counts)) continue;
    ctx.bail(
      "react-value-position",
      `\`${name}\` holds a React-renderable value but escapes outside an adapted view position. Render it directly as a child or keep the receiving sink on React.`,
      body,
    );
  }
}

function containsReactValueProducerCall(root: t.Node, module: ModuleScope): boolean {
  let found = false;
  walk(root, {
    enter(node) {
      if (found) return false;
      if (
        node.type === "CallExpression" &&
        node.callee.type === "Identifier" &&
        module.reactValueFunctions.has(node.callee.name)
      ) {
        found = true;
        return false;
      }
    },
  });
  return found;
}

function containsReactValueLocal(root: t.Node, env: Env): boolean {
  let found = false;
  walk(root, {
    enter(node, parent, key, _replace, scope) {
      if (found) return false;
      if (
        node.type === "Identifier" &&
        env.reactValues.has(node.name) &&
        isReferencePosition(node, parent, key) &&
        !scope.has(node.name)
      ) {
        found = true;
        return false;
      }
    },
  });
  return found;
}

function analyzeComponent(
  name: string,
  fn: t.Function,
  hooks: Map<string, HookSignature>,
  module: ModuleScope,
): ComponentIR {
  const diagnostics: Diagnostic[] = [];
  const env = new Env();
  const ctx = makeCtx(name, "component", env, hooks, module, diagnostics);
  refuseServerDirectives(fn, ctx);
  const { destructured, defaults, rest } = readParams(fn, ctx, env);

  const source = bodyOf(fn, ctx);
  const normalized = rest && source ? normalizeRestReads(source, ctx, env, rest.local, rest.excluded) : null;
  const body = normalized ?? source;
  if (body && env.usesPropsObject) validateWholePropsObjectUses(body, ctx, env);
  const result = body
    ? analyzeBody(body, ctx)
    : { bindings: [], effects: [], returned: null, tail: [] as BodyResult["tail"], statements: [] };
  const view = buildView(result, ctx);
  verifyUnitViewClaims(env, result.statements, ctx);
  if (body) verifyReactValueClaims(env, body, ctx);

  classifyRawCallbackEscapes(result.bindings, ctx);
  result.bindings.push(...ctx.projections);

  if (!view && !diagnostics.some((d) => d.severity === "error")) {
    ctx.bail("no-view", "A component must return markup.", fn);
  }

  const outerView = view
    ? analyzeOuterComposableView(view, {
        childLocals: new Set(
          (destructured ?? [])
            .filter((entry) => entry.key === "children" && defaults[entry.local] === undefined)
            .map((entry) => entry.local),
        ),
        childSpreads: new Set([
          ...(destructured === null ? [env.propsName] : []),
          ...(rest && !rest.excluded.includes("children") ? [rest.local] : []),
        ]),
        noChildSpreads: new Set(rest?.excluded.includes("children") ? [rest.local] : []),
        propsName: destructured === null ? env.propsName : null,
      })
    : null;
  const outerComposable =
    !!outerView?.eligible &&
    outerView.carriesChildren &&
    result.bindings.length === 0 &&
    result.effects.length === 0;
  const reactOwnedSlot = !!view && !outerComposable && viewCarriesIncomingChildren(view, {
    childLocals: new Set(
      (destructured ?? [])
        .filter((entry) => entry.key === "children" && defaults[entry.local] === undefined)
        .map((entry) => entry.local),
    ),
    childSpreads: new Set([
      ...(destructured === null ? [env.propsName] : []),
      ...(rest && !rest.excluded.includes("children") ? [rest.local] : []),
    ]),
    propsName: destructured === null || !!normalized ? env.propsName : null,
  });
  if (outerComposable) {
    ctx.warn(
      "react-owned-slot",
      "This stateless component is an all-React slot closure; React owns its host topology while compiled callers keep the raw descriptor path.",
      fn,
    );
  } else if (reactOwnedSlot) {
    ctx.note(
      "react-owned-slot",
      "Opaque bridge children reach mixed host topology; the outer React render owns that host projection while component setup and computation stay compiled.",
      fn,
    );
  }

  // The remainder record is not a plain object: handing it to user code would
  // hand over accessors. Static-key reads were normalized onto the props record
  // above, so every surviving reference must be a JSX spread; the count of
  // spreads is compared against the count of references so a dynamic key, an
  // enumeration, or an escape into an opaque call refuses by name.
  if (rest && body && referenceCount(body, rest.local) !== (ctx.rest?.uses ?? 0)) {
    ctx.bail("rest-props", restMisuseMessage(body, rest.local), fn);
  }

  const mode: ComponentIR["mode"] = diagnostics.some((d) => d.severity === "error")
    ? "bailout"
    : diagnostics.some((d) => d.severity === "warning")
      ? "compat"
      : "native";
  const contextDependencies = contextDependenciesOf(fn, module, {
    propsName: env.propsName,
    destructured: new Map((destructured ?? []).map((entry) => [entry.local, entry.key])),
    defaults,
  });

  return {
    name,
    destructured,
    rest,
    defaults,
    propsName: env.propsName,
    readsProps: !!normalized,
    bindings: result.bindings,
    effects: result.effects,
    view,
    mode,
    ...(outerComposable ? { outerComposable: true } : {}),
    ...(reactOwnedSlot ? { reactOwnedSlot: true } : {}),
    diagnostics,
    contextReferences: contextDependencies.contexts,
    importedContextHooks: contextDependencies.importedHooks,
    importedContextComponents: contextDependencies.importedComponents,
    contextPropKeys: contextDependencies.propKeys,
    node: fn,
  };
}

/**
 * The props record contains per-key input sources, so handing the record to
 * ordinary JavaScript can leak those sources exactly like an unlowered body
 * destructure. Admit only positions with an explicit record convention:
 * direct member reads, JSX spreads, custom-hook arguments, and the top-level
 * flat const destructure normalized by `analyzeDeclarator`.
 */
function validateWholePropsObjectUses(body: t.BlockStatement, ctx: Ctx, env: Env): void {
  const allowed = new Set<t.Identifier>();

  // Generated components receive the compiled props record as their first
  // argument. Reading it back through `arguments` bypasses every named-input
  // rewrite. Arrow functions retain the component's arguments object;
  // ordinary nested functions and methods own a different one.
  let hiddenArgumentsRead: t.Node | null = null;
  walk(body, {
    enter(node, parent, key, _replace, scope) {
      if (hiddenArgumentsRead) return false;
      if (isTypeSpaceSubtree(node, key)) return false;
      if (
        node.type === "FunctionDeclaration" ||
        node.type === "FunctionExpression" ||
        node.type === "ObjectMethod" ||
        node.type === "ClassMethod" ||
        node.type === "ClassPrivateMethod"
      ) {
        return false;
      }
      if (
        node.type === "Identifier" &&
        node.name === "arguments" &&
        !scope.has("arguments") &&
        isReferencePosition(node, parent, key)
      ) {
        hiddenArgumentsRead = node;
        return false;
      }
    },
  });
  if (hiddenArgumentsRead) {
    ctx.bail(
      "props-destructure",
      "A compiled props record cannot be read through arguments; use statically named props fields or keep this component on React.",
      hiddenArgumentsRead,
    );
    return;
  }

  // A direct eval can name the component's props parameter without leaving an
  // AST reference for the record validator. It is safe only below a lexical
  // binding that shadows that parameter.
  let directEval: t.CallExpression | null = null;
  walk(body, {
    enter(node, _parent, key, _replace, scope) {
      if (directEval) return false;
      if (isTypeSpaceSubtree(node, key)) return false;
      if (
        node.type === "CallExpression" &&
        node.callee.type === "Identifier" &&
        node.callee.name === "eval" &&
        !scope.has("eval") &&
        !scope.has(env.propsName)
      ) {
        directEval = node;
        return false;
      }
    },
  });
  if (directEval) {
    ctx.bail(
      "props-destructure",
      "Direct eval can read the compiled props record without a statically visible reference; use ordinary expressions or keep this component on React.",
      directEval,
    );
    return;
  }

  // A method's computed key evaluates outside its parameter scope. The shared
  // walker enters that scope before visiting the key, so reject any props use
  // there rather than letting a same-named method parameter hide an outer
  // whole-record escape from this validator.
  let computedMethodPropsUse: t.Node | null = null;
  walk(body, {
    enter(node, _parent, _key, _replace, scope) {
      if (computedMethodPropsUse) return false;
      if (
        (node.type !== "ObjectMethod" && node.type !== "ClassMethod" && node.type !== "ClassPrivateMethod") ||
        !node.computed
      ) {
        return;
      }
      walk(node.key, {
        enter(keyNode, keyParent, keyKey, _keyReplace, keyScope) {
          if (isTypeSpaceSubtree(keyNode, keyKey)) return false;
          if (
            keyNode.type === "CallExpression" &&
            keyNode.callee.type === "Identifier" &&
            keyNode.callee.name === "eval" &&
            !keyScope.has("eval")
          ) {
            computedMethodPropsUse = keyNode;
            return false;
          }
          if (
            keyNode.type === "Identifier" &&
            (keyNode.name === env.propsName || keyNode.name === "arguments") &&
            !keyScope.has(keyNode.name) &&
            isReferencePosition(keyNode, keyParent, keyKey)
          ) {
            computedMethodPropsUse = keyNode;
            return false;
          }
        },
      }, undefined, scope);
    },
  });
  if (computedMethodPropsUse) {
    ctx.bail(
      "props-destructure",
      "A computed method key cannot consume the compiled props record safely; compute it from statically named fields or keep this component on React.",
      computedMethodPropsUse,
    );
    return;
  }

  // Props are inputs. A write target must never travel through the ordinary
  // reactive-read and handler-snapshot paths, which would rewrite the target
  // into a generated local and either throw or emit invalid module code.
  let propsWrite: t.Node | null = null;
  walk(body, {
    enter(node, _parent, _key, _replace, scope) {
      if (propsWrite) return false;
      const target =
        node.type === "AssignmentExpression"
          ? node.left
          : node.type === "UpdateExpression"
            ? node.argument
            : node.type === "UnaryExpression" && node.operator === "delete"
              ? node.argument
              : (node.type === "ForInStatement" || node.type === "ForOfStatement") &&
                  node.left.type !== "VariableDeclaration"
                ? node.left
                : null;
      if (!target) return;
      let writesProps = false;
      walk(target, {
        enter(targetNode, targetParent, targetKey, _targetReplace, targetScope) {
          if (isTypeSpaceSubtree(targetNode, targetKey)) return false;
          if (
            targetNode.type === "Identifier" &&
            targetNode.name === env.propsName &&
            !targetScope.has(env.propsName) &&
            !(
              (targetParent?.type === "MemberExpression" || targetParent?.type === "OptionalMemberExpression") &&
              targetKey === "property" &&
              !targetParent.computed
            ) &&
            !(
              targetParent?.type === "ObjectProperty" &&
              targetKey === "key" &&
              !targetParent.computed
            )
          ) {
            writesProps = true;
            return false;
          }
        },
      }, undefined, scope);
      if (writesProps) {
        propsWrite = node;
        return false;
      }
    },
  });
  if (propsWrite) {
    ctx.bail(
      "props-destructure",
      "Writing to a compiled props field is not supported; treat props as read-only or keep this component on React.",
      propsWrite,
    );
    return;
  }

  // `var` is function-scoped even when written in a nested block or loop. Do
  // not let traversal scope make that redeclaration look like an unrelated
  // nested binding; the component input name is ambiguous everywhere.
  let varShadow: t.VariableDeclaration | null = null;
  walk(body, {
    enter(node) {
      if (
        node !== body &&
        (node.type === "FunctionDeclaration" ||
          node.type === "FunctionExpression" ||
          node.type === "ArrowFunctionExpression" ||
          node.type === "ObjectMethod" ||
          node.type === "ClassMethod" ||
          node.type === "ClassPrivateMethod" ||
          node.type === "ClassDeclaration" ||
          node.type === "ClassExpression")
      ) {
        return false;
      }
      if (
        node.type === "VariableDeclaration" &&
        node.kind === "var" &&
        node.declarations.some((declarator) => patternNames(declarator.id).includes(env.propsName))
      ) {
        varShadow = node;
        return false;
      }
    },
  });
  if (varShadow) {
    ctx.bail(
      "props-destructure",
      "A function-scoped var shadows the props parameter, so native input ownership is ambiguous; rename the local binding or keep this component on React.",
      varShadow,
    );
    return;
  }

  // A function parameter may legally be redeclared with `var`/`function`.
  // The body analyzer tracks inputs by the parameter's name, so compiling that
  // shadow would mistake an ordinary local object for the input record.
  for (const statement of body.body) {
    const shadows =
      statement.type === "VariableDeclaration"
        ? statement.declarations.some((declarator) => patternNames(declarator.id).includes(env.propsName))
        : (statement.type === "FunctionDeclaration" || statement.type === "ClassDeclaration") &&
          statement.id?.name === env.propsName;
    if (shadows) {
      ctx.bail(
        "props-destructure",
        "A body binding shadows the props parameter, so native input ownership is ambiguous; rename the local binding or keep this component on React.",
        statement,
      );
      return;
    }
  }

  // Only top-level declarators reach the ordinary binding analyzer. A
  // destructure hidden in another statement would otherwise survive as raw JS.
  for (const statement of body.body) {
    if (statement.type !== "VariableDeclaration" || statement.kind !== "const") continue;
    for (const declarator of statement.declarations) {
      if (declarator.id.type !== "ObjectPattern" || !declarator.init) continue;
      const identifier = propsObjectIdentifier(declarator.init as t.Expression, env.propsName);
      if (identifier) allowed.add(identifier);
    }
  }

  walk(body, {
    enter(node, _parent, _key, _replace, scope) {
      if (node.type === "JSXSpreadAttribute") {
        if (
          node.argument.type === "Identifier" &&
          node.argument.name === env.propsName &&
          !scope.has(env.propsName)
        ) {
          allowed.add(node.argument);
        }
        return;
      }
      if (node.type === "CallExpression") {
        const hook = hookNameOf(node.callee, ctx.module);
        if (
          !hook ||
          hook.react ||
          node.callee.type !== "Identifier" ||
          scope.has(node.callee.name) ||
          scope.has(env.propsName) ||
          !isCompiledCustomHook(hook.name, ctx)
        ) {
          return;
        }
        for (const argument of node.arguments) {
          if (argument.type === "SpreadElement" || argument.type === "ArgumentPlaceholder") continue;
          if (argument.type === "Identifier" && argument.name === env.propsName) allowed.add(argument);
        }
      }
    },
  });

  let reported = false;
  walk(body, {
    enter(node, parent, key, _replace, scope) {
      if (isTypeSpaceSubtree(node, key)) return false;
      if (
        reported ||
        node.type !== "Identifier" ||
        node.name !== env.propsName ||
        scope.has(env.propsName) ||
        !isReferencePosition(node, parent, key) ||
        allowed.has(node)
      ) {
        return;
      }
      if ((parent?.type === "MemberExpression" || parent?.type === "OptionalMemberExpression") && key === "object") {
        const prop = propsKeyOf(parent, env.propsName, scope);
        if (prop !== null) return;
      }
      reported = true;
      ctx.bail(
        "props-destructure",
        "The whole props object escapes into ordinary JavaScript, where compiled per-key inputs would leak as source functions; use direct props fields, a JSX spread, or a direct custom-hook argument.",
        node,
      );
      return false;
    },
  });
}

function viewCarriesIncomingChildren(
  view: View,
  forwarded: {
    childLocals: Set<string>;
    childSpreads: Set<string>;
    propsName: string | null;
  },
): boolean {
  const expressionCarries = (value: t.Expression): boolean =>
    (value.type === "Identifier" && forwarded.childLocals.has(value.name)) ||
    (!!forwarded.propsName &&
      (value.type === "MemberExpression" || value.type === "OptionalMemberExpression") &&
      value.object.type === "Identifier" &&
      value.object.name === forwarded.propsName &&
      ((!value.computed && value.property.type === "Identifier" && value.property.name === "children") ||
        (value.computed && value.property.type === "StringLiteral" && value.property.value === "children")));
  const propsCarry = (props: PropIR[], allowSpreadChildren: boolean): boolean => props.some((prop) =>
    expressionCarries(prop.value) ||
    (allowSpreadChildren && prop.spread !== undefined && prop.value.type === "Identifier" && forwarded.childSpreads.has(prop.value.name)) ||
    (!!prop.jsxView && viewCarriesIncomingChildren(prop.jsxView, forwarded)) ||
    (!!prop.renderProp && viewCarriesIncomingChildren(prop.renderProp.view, forwarded)),
  );
  const childrenCarry = (children: View[]): boolean =>
    children.some((child) => viewCarriesIncomingChildren(child, forwarded));

  switch (view.kind) {
    case "dynamic":
      return expressionCarries(view.expr);
    case "element":
    case "component":
    case "dispatch":
      return propsCarry(view.props, view.children.length === 0) || childrenCarry(view.children);
    case "provider":
    case "fragment":
      return childrenCarry(view.children);
    case "when":
      return viewCarriesIncomingChildren(view.consequent, forwarded) ||
        (!!view.alternate && viewCarriesIncomingChildren(view.alternate, forwarded));
    case "match":
      return view.cases.some((entry) => viewCarriesIncomingChildren(entry.body, forwarded)) ||
        (!!view.fallback && viewCarriesIncomingChildren(view.fallback.body, forwarded));
    case "each":
      return viewCarriesIncomingChildren(view.body, forwarded);
    case "scope":
      return viewCarriesIncomingChildren(view.body, forwarded);
    case "callback":
      return viewCarriesIncomingChildren(view.callback.view, forwarded);
    case "text":
      return false;
  }
}

function analyzeOuterComposableView(
  view: View,
  forwarded: {
    childLocals: Set<string>;
    childSpreads: Set<string>;
    noChildSpreads: Set<string>;
    propsName: string | null;
  },
): { eligible: boolean; carriesChildren: boolean } {
  if (view.kind === "component") {
    if (view.islandKind !== "foreign" ||
      view.children.length > 1 ||
      view.props.some((prop) => prop.name === "children" || prop.jsxView || prop.renderProp)) {
      return { eligible: false, carriesChildren: false };
    }
    const children = view.children.map((child) => analyzeOuterComposableView(child, forwarded));
    if (children.some((child) => !child.eligible)) return { eligible: false, carriesChildren: false };
    let spreadCarriesChildren = false;
    if (view.children.length === 0) {
      for (const prop of view.props) {
        if (prop.name !== "...") continue;
        if (prop.value.type === "Identifier" && forwarded.childSpreads.has(prop.value.name)) {
          spreadCarriesChildren = true;
        } else if (!(prop.value.type === "Identifier" && forwarded.noChildSpreads.has(prop.value.name))) {
          // An unknown later spread may contain `children` and override the
          // proven carrier. A rest record that statically excludes children
          // cannot, so it leaves the current proof intact.
          spreadCarriesChildren = false;
        }
      }
    }
    return {
      eligible: true,
      carriesChildren: spreadCarriesChildren || children.some((child) => child.carriesChildren),
    };
  }
  if (view.kind === "dynamic") {
    const carriesChildren = view.expr.type === "Identifier"
      ? forwarded.childLocals.has(view.expr.name)
      : !!forwarded.propsName &&
      (view.expr.type === "MemberExpression" || view.expr.type === "OptionalMemberExpression") &&
      view.expr.object.type === "Identifier" &&
      view.expr.object.name === forwarded.propsName &&
      ((!view.expr.computed && view.expr.property.type === "Identifier" && view.expr.property.name === "children") ||
        (view.expr.computed && view.expr.property.type === "StringLiteral" && view.expr.property.value === "children"));
    return { eligible: carriesChildren, carriesChildren };
  }
  if (view.kind === "fragment") {
    if (view.children.length !== 1 || view.children[0].kind === "dynamic") {
      return { eligible: false, carriesChildren: false };
    }
    return analyzeOuterComposableView(view.children[0], forwarded);
  }
  return { eligible: false, carriesChildren: false };
}

/** Contract class for JSX nested in a callback argument to a call. */
function renderCallbackEscapeOf(root: t.Node): "render" | "stored" | null {
  let foundRender = false;
  let foundStored = false;
  const nonRenderSinks = new Set([
    "forEach", "map", "flatMap", "filter", "reduce", "reduceRight", "some", "every", "find", "findIndex", "sort",
    "then", "catch", "finally", "setTimeout", "setInterval", "queueMicrotask", "addEventListener",
  ]);
  const containsDeferredJsx = (candidate: t.Node): boolean => {
    let deferred = false;
    walk(candidate, {
      enter(node) {
        if (deferred) return false;
        if (node.type !== "CallExpression") return;
        const sink =
          node.callee.type === "Identifier"
            ? node.callee.name
            : node.callee.type === "MemberExpression" && !node.callee.computed && node.callee.property.type === "Identifier"
              ? node.callee.property.name
              : null;
        if (!sink || !nonRenderSinks.has(sink)) return;
        if (node.arguments.some((argument) =>
          (argument.type === "ArrowFunctionExpression" || argument.type === "FunctionExpression") && containsJSX(argument),
        )) {
          deferred = true;
          return false;
        }
      },
    });
    return deferred;
  };
  walk(root, {
    enter(node) {
      if (foundRender) return false;
      if (node.type !== "CallExpression") return;
      const sink =
        node.callee.type === "Identifier"
          ? node.callee.name
          : node.callee.type === "MemberExpression" && !node.callee.computed && node.callee.property.type === "Identifier"
            ? node.callee.property.name
            : null;
      const callbacks = node.arguments.filter((argument): argument is t.ArrowFunctionExpression | t.FunctionExpression =>
        (argument.type === "ArrowFunctionExpression" || argument.type === "FunctionExpression") && containsJSX(argument),
      );
      if (!callbacks.length) return;
      if (callbacks.some(containsDeferredJsx)) {
        foundStored = true;
        return false;
      }
      if (sink && nonRenderSinks.has(sink)) {
        foundStored = true;
        return false;
      }
      foundRender = true;
      return false;
    },
  });
  return foundRender ? "render" : foundStored ? "stored" : null;
}

function classifyRawCallbackEscapes(bindings: Binding[], ctx: Ctx): void {
  for (const binding of bindings) {
    if (binding.kind !== "raw" || !containsJSX(binding.statement)) continue;
    binding.reactValueEscape = renderCallbackEscapeOf(binding.statement) === "render";
    if (binding.reactValueEscape) {
      ctx.warn(
        "callback-adapter",
        "JSX escapes through a foreign call callback; its result is emitted as a React-renderable value while this unit's own execution remains compiled. Stored or asynchronous invocation is supported only when the sink's phase is explicitly documented.",
        binding.statement,
      );
    } else {
      ctx.bail(
        "jsx-expression",
        "JSX is handed directly to an opaque call. React render callbacks must wrap it in a function; a DOM sink needs an explicit DOM contract.",
        binding.statement,
      );
    }
  }
}

function copiedHookSignature(name: string, signature: HookSignature): HookSignature {
  return {
    name,
    shape: signature.shape,
    fields: { ...signature.fields },
    ...(signature.rest ? { rest: signature.rest } : {}),
    setterOf: { ...signature.setterOf },
  };
}

function builtinHookSignature(name: string, builtin: BuiltinHook): HookSignature {
  return {
    name,
    shape: builtin.shape,
    fields: { ...builtin.fields },
    setterOf: {},
  };
}

function islandForwardPattern(
  signature: HookSignature,
  module: ModuleScope,
): { pattern: t.LVal; returned: t.Expression } | null {
  if (signature.shape === "value") {
    const name = module.fresh("_$forwardedHook");
    return { pattern: t.identifier(name), returned: t.identifier(name) };
  }
  if (signature.shape === "array") {
    const indexes = Object.keys(signature.fields)
      .map(Number)
      .filter((index) => Number.isSafeInteger(index) && index >= 0);
    if (!indexes.length) return null;
    const length = Math.max(...indexes) + 1;
    const names = Array.from({ length }, (_, index) =>
      indexes.includes(index) ? module.fresh(`_$forwardedHook${index}`) : null
    );
    return {
      pattern: t.arrayPattern(names.map((name) => name ? t.identifier(name) : null)),
      returned: t.arrayExpression(names.map((name) => name ? t.identifier(name) : null)),
    };
  }
  if (signature.rest) return null;
  const entries = Object.keys(signature.fields).map((field) => ({
    field,
    identifier: /^[A-Za-z_$][\w$]*$/.test(field),
    local: module.fresh("_$forwardedHook"),
  }));
  return {
    pattern: t.objectPattern(entries.map(({ field, identifier, local }) =>
      t.objectProperty(
        identifier ? t.identifier(field) : t.stringLiteral(field),
        t.identifier(local),
        false,
      )
    )),
    returned: t.objectExpression(entries.map(({ field, identifier, local }) =>
      t.objectProperty(
        identifier ? t.identifier(field) : t.stringLiteral(field),
        t.identifier(local),
        false,
      )
    )),
  };
}

/**
 * `return useThing(...)` forwards the hook's compiled calling convention. A
 * direct call has no declarator for the normal hook-binding analysis to claim,
 * so without this step its accessor result is misclassified as a plain value
 * and its arguments are lowered in the wrong convention.
 */
function forwardDirectHookReturn(
  name: string,
  written: t.Expression,
  bindings: Binding[],
  ctx: Ctx,
): { returned: t.Expression; signature?: HookSignature } | null {
  let returned = written;
  while (
    returned.type === "ParenthesizedExpression" ||
    returned.type === "TSAsExpression" ||
    returned.type === "TSNonNullExpression" ||
    returned.type === "TSSatisfiesExpression" ||
    returned.type === "TypeCastExpression"
  ) {
    returned = returned.expression;
  }
  if (returned.type !== "CallExpression") return null;
  const ref = hookNameOf(returned.callee, ctx.module);
  if (!ref) return null;
  if (ref.namespaced && !ref.react) {
    ctx.bail(
      "unknown-hook",
      `\`${ref.name}\` is reached through a namespace, so its reactive shape cannot be resolved statically.`,
      written,
    );
    return { returned };
  }

  const bindWhole = (hook: string, signature: HookSignature, builtin?: BuiltinHook) => {
    const local = ctx.module.fresh("_$forwardedHook");
    const accessors =
      signature.shape === "value" && signature.fields.value === "accessor"
        ? [local]
        : [];
    for (const accessor of accessors) ctx.env.accessors.add(accessor);
    bindings.push({
      kind: "hook",
      pattern: t.identifier(local),
      call: returned,
      hook,
      accessors,
      setters: {},
      ...(builtin ? { builtin: { helper: builtin.helper, args: builtin.args } } : {}),
    });
    return { returned: t.identifier(local), signature: copiedHookSignature(name, signature) };
  };

  if (!ref.react) {
    const resolved = resolveCustomHookCall(ref.name, written, ctx);
    if (!resolved) return { returned: written };
    if (!resolved.island) return bindWhole(ref.name, resolved.signature);
    const forwarded = islandForwardPattern(resolved.signature, ctx.module);
    if (!forwarded) {
      const reason =
        resolved.signature.shape === "array"
          ? "an empty declared array shape"
          : "an open-ended object result";
      ctx.bail(
        "hook-return",
        `\`${ref.name}\` has ${reason}, which cannot be forwarded out of a React hook island without a closed field list. Bind the fields you use and return them explicitly.`,
        written,
      );
      return { returned: written };
    }
    declareHookIsland(written, forwarded.pattern, returned, ref.name, bindings, ctx, resolved.signature);
    return { returned: forwarded.returned, signature: copiedHookSignature(name, resolved.signature) };
  }

  const builtin = BUILTIN_HOOKS[ref.name];
  if (builtin) return bindWhole(ref.name, builtinHookSignature(name, builtin), builtin);

  const direct = (pattern: t.LVal, expression: t.Expression) => {
    const declarator = t.variableDeclarator(pattern, returned);
    t.inherits(declarator, returned);
    const uses = new Map<string, number>();
    for (const local of Object.keys(t.getBindingIdentifiers(pattern))) uses.set(local, 2);
    analyzeDeclarator(declarator, "const", bindings, ctx, uses);
    return { returned: expression };
  };

  if (ref.name === "useState") {
    const value = ctx.module.fresh("_$forwardedState");
    const setter = ctx.module.fresh("_$forwardedSetter");
    return direct(
      t.arrayPattern([t.identifier(value), t.identifier(setter)]),
      t.arrayExpression([t.identifier(value), t.identifier(setter)]),
    );
  }
  if (ref.name === "useRef" || ref.name === "useMemo" || ref.name === "useCallback") {
    const local = ctx.module.fresh("_$forwardedHook");
    return direct(t.identifier(local), t.identifier(local));
  }

  ctx.bail("hook-return", `\`${ref.name}\` does not produce a value that a custom hook can forward.`, written);
  return { returned: written };
}

/** A captured helper has one declaration-owned value, shared by every consumer. */
export function capturedFunctions(ir: { bindings: Binding[]; effects: EffectIR[] }): Set<string> {
  const bindings = new Map(ir.bindings.flatMap(binding =>
    binding.kind === "function" || binding.kind === "derived" ? [[binding.name, binding] as const] : []));
  const captured = new Set<string>();
  const visit = (node: t.Node): void => {
    for (const name of freeIdentifiers(node).names) {
      if (captured.has(name)) continue;
      const binding = bindings.get(name);
      if (!binding) continue;
      captured.add(name);
      if (binding.kind === "function") {
        visit(binding.fn);
      } else {
        visit(binding.block ?? binding.expr);
        for (const dependency of binding.dependencies ?? []) visit(dependency);
      }
    }
  };
  for (const binding of ir.bindings) if (binding.kind === "derived" && binding.argument) visit(binding.expr);
  for (const effect of ir.effects) visit(effect.body);
  return captured;
}

function analyzeHook(
  name: string,
  fn: t.Function,
  hooks: Map<string, HookSignature>,
  module: ModuleScope,
): HookIR {
  const diagnostics: Diagnostic[] = [];
  const env = new Env();
  const ctx = makeCtx(name, "hook", env, hooks, module, diagnostics);

  refuseServerDirectives(fn, ctx);

  // Hook parameters are accessors, matching how components receive props. A
  // parameter that is not a plain identifier stays positional; the names it
  // binds become accessors declared at the top of the body.
  const paramNames: string[] = [];
  const paramBindings: ParamBinding[] = [];
  const bind = (local: string) => {
    paramNames.push(local);
    env.accessors.add(local);
  };

  for (const param of fn.params) {
    if (param.type === "Identifier") {
      bind(param.name);
      continue;
    }

    // `x = <default>` and `{ … } = <default>` differ only in what is on the left.
    const pattern = param.type === "AssignmentPattern" ? param.left : param;
    const whole = param.type === "AssignmentPattern" ? param.right : null;

    if (pattern.type === "Identifier") {
      const positional = uniqueName(`_$${pattern.name}`, module.names);
      paramNames.push(positional);
      env.accessors.add(pattern.name);
      paramBindings.push({ local: pattern.name, from: positional, key: null, fallback: whole });
      continue;
    }

    if (pattern.type === "ObjectPattern") {
      const positional = uniqueName("_$options", module.names);
      paramNames.push(positional);
      // The whole-object default (`= {}`) needs no separate binding: reading a
      // field of an absent object yields undefined, which is what each field's
      // own default already answers. A rest element has no such answer, so it
      // is refused rather than silently dropped.
      let ok = true;
      for (const property of pattern.properties) {
        if (property.type !== "ObjectProperty" || property.computed) {
          ctx.bail("hook-params", "A rest or computed element in a hook parameter has no accessor form.", property);
          ok = false;
          continue;
        }
        const key =
          property.key.type === "Identifier"
            ? property.key.name
            : property.key.type === "StringLiteral"
              ? property.key.value
              : null;
        const value = property.value;
        const local = value.type === "Identifier" ? value.name : value.type === "AssignmentPattern" && value.left.type === "Identifier" ? value.left.name : null;
        if (key === null || local === null) {
          ctx.bail("hook-params", "Only plain names may be destructured from a hook parameter.", property);
          ok = false;
          continue;
        }
        const fallback = value.type === "AssignmentPattern" ? value.right : null;
        env.accessors.add(local);
        paramBindings.push({ local, from: positional, key, fallback });
      }
      if (!ok) continue;
      continue;
    }

    ctx.bail("hook-params", "Hook parameters must be plain identifiers; they are passed as accessors.", param);
  }
  env.destructured = new Set(paramNames);

  const body = bodyOf(fn, ctx);
  const result = body
    ? analyzeBody(body, ctx)
    : { bindings: [], effects: [], returned: null, tail: [] as BodyResult["tail"], statements: [] };
  classifyRawCallbackEscapes(result.bindings, ctx);
  if (body) verifyReactValueClaims(env, body, ctx);

  // A guard ladder in a hook folds into one conditional return: the runtime
  // has no view slots to select between, and a nested conditional preserves
  // exactly React's evaluation — a later arm (and its branch-local consts)
  // evaluates only when every earlier guard failed.
  const writtenReturn = result.tail.length ? mergedGuardReturn(result) : result.returned;
  let returned = writtenReturn;
  let forwardedSignature: HookSignature | undefined;
  if (returned) {
    const forwarded = forwardDirectHookReturn(name, returned, result.bindings, ctx);
    if (forwarded) {
      returned = forwarded.returned;
      forwardedSignature = forwarded.signature;
    }
  }
  if (
    writtenReturn &&
    !ctx.diagnostics.some((diagnostic) => diagnostic.code === "react-value-position") &&
    (containsReactValueProducerCall(writtenReturn, module) || containsReactValueLocal(writtenReturn, env))
  ) {
    ctx.bail(
      "react-value-position",
      "A hook cannot return a React-renderable helper result through its data shape. Return plain data and render the React value at an adapted component child edge.",
      writtenReturn,
    );
  }
  // A hook has no view to lower markup into; a returned element would be
  // emitted raw. Refuse loudly rather than ship JSX to the bundler.
  if (writtenReturn && containsJSX(writtenReturn)) {
    ctx.bail("jsx-in-function", "A hook cannot return markup; a function that returns JSX is a component.", fn);
  }
  // Lowering gives captured helpers accessor values; publish that same role.
  for (const captured of capturedFunctions(result)) env.accessors.add(captured);
  const signature = forwardedSignature ?? hookSignature(name, returned, env, ctx);

  const mode: ComponentIR["mode"] = diagnostics.some((d) => d.severity === "error")
    ? "bailout"
    : diagnostics.some((d) => d.severity === "warning")
      ? "compat"
      : "native";
  const contextDependencies = contextDependenciesOf(fn, module);

  return {
    name,
    paramBindings,
    destructured: paramNames.map((name) => ({ key: name, local: name })),
    defaults: {},
    propsName: env.propsName,
    bindings: result.bindings,
    effects: result.effects,
    mode,
    diagnostics,
    contextReferences: contextDependencies.contexts,
    importedContextHooks: contextDependencies.importedHooks,
    importedContextComponents: contextDependencies.importedComponents,
    contextPropKeys: contextDependencies.propKeys,
    node: fn,
    returns: returned,
    signature,
  };
}

/**
 * Context facts belong to analysis, not lowering. Only module-stable identity
 * expressions can seed a bridge; dynamic/local expressions remain opaque and
 * are handled by the runtime discovery path until the planner can prove them.
 */
function contextDependenciesOf(
  fn: t.Function,
  module: ModuleScope,
  props?: { propsName: string; destructured: Map<string, string>; defaults: Record<string, t.Expression> },
): { contexts: t.Expression[]; importedHooks: string[]; importedComponents: string[]; propKeys: string[] } {
  const contexts = new Map<string, t.Expression>();
  const importedHooks = new Set<string>();
  const importedComponents = new Set<string>();
  const propKeys = new Set<string>();
  const aliases = staticContextAliasesOf(fn);
  const keyOf = (expression: t.Expression): string => {
    if (expression.type === "Identifier") return `id:${expression.name}`;
    if (
      expression.type === "MemberExpression" &&
      !expression.computed &&
      expression.object.type === "Identifier" &&
      expression.property.type === "Identifier"
    ) {
      return `member:${expression.object.name}.${expression.property.name}`;
    }
    return `source:${expression.start ?? -1}:${expression.end ?? -1}`;
  };
  walk(fn, {
    enter(node, _parent, _key, _replace, scope) {
      if (
        node.type === "JSXOpeningElement" &&
        node.name.type === "JSXIdentifier" &&
        /^[A-Z]/.test(node.name.name) &&
        module.imports.has(node.name.name) &&
        !scope.has(node.name.name)
      ) {
        importedComponents.add(node.name.name);
      }
      if (node.type !== "CallExpression") return;
      if (node.callee.type === "Identifier" && !scope.has(node.callee.name)) {
        const name = node.callee.name;
        if (/^use[A-Z]/.test(name) && module.imports.has(name) && reactExportOf(name, module) === null) {
          importedHooks.add(name);
        }
      }
      const callee = node.callee;
      const hook =
        callee.type === "Identifier" && !scope.has(callee.name)
          ? reactExportOf(callee.name, module)
          : callee.type === "MemberExpression" &&
              callee.object.type === "Identifier" &&
              !scope.has(callee.object.name)
            ? reactExportOfExpression(callee, module)
            : null;
      if (hook !== "useContext") return;
      const context = node.arguments[0];
      if (!context || context.type === "SpreadElement" || context.type === "ArgumentPlaceholder") return;
      if (context.type === "Identifier" && scope.has(context.name)) {
        const aliased = aliases.get(context.name);
        // A direct body declaration lives in the body block frame. A nested
        // parameter/block shadow adds another frame and must not inherit the
        // outer immutable context identity.
        if (aliased && scope.count(context.name) === 1) {
          contexts.set(keyOf(aliased), aliased);
          return;
        }
        const key = props?.destructured.get(context.name);
        if (key && !props?.defaults[context.name]) propKeys.add(key);
        return;
      }
      if (context.type === "MemberExpression" && context.object.type === "Identifier" && scope.has(context.object.name)) {
        if (
          props &&
          context.object.name === props.propsName &&
          ((!context.computed && context.property.type === "Identifier") || (context.computed && context.property.type === "StringLiteral"))
        ) {
          propKeys.add(context.property.type === "Identifier" ? context.property.name : context.property.value);
        }
        return;
      }
      if (context.type !== "Identifier" && context.type !== "MemberExpression") return;
      if (
        context.type === "MemberExpression" &&
        (context.object.type !== "Identifier" ||
          (context.computed && context.property.type !== "StringLiteral") ||
          (!context.computed && context.property.type !== "Identifier"))
      ) return;
      contexts.set(keyOf(context), context);
    },
  });
  return {
    contexts: [...contexts.entries()]
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([, context]) => context),
    importedHooks: [...importedHooks].sort(),
    importedComponents: [...importedComponents].sort(),
    propKeys: [...propKeys].sort(),
  };
}

/** Direct immutable aliases of module context identities inside one unit. */
function staticContextAliasesOf(fn: t.Function): Map<string, t.Expression> {
  if (fn.body.type !== "BlockStatement") return new Map();
  const localNames = new Set(fn.params.flatMap((param) => patternNames(param)));
  for (const statement of fn.body.body) {
    if (statement.type !== "VariableDeclaration") continue;
    for (const declarator of statement.declarations) for (const name of patternNames(declarator.id)) localNames.add(name);
  }
  const candidates = new Map<string, t.Expression>();
  for (const statement of fn.body.body) {
    if (statement.type !== "VariableDeclaration" || statement.kind !== "const") continue;
    for (const declarator of statement.declarations) {
      if (
        declarator.id.type === "Identifier" &&
        declarator.init &&
        (declarator.init.type === "Identifier" ||
          (declarator.init.type === "MemberExpression" && declarator.init.object.type === "Identifier"))
      ) {
        candidates.set(declarator.id.name, declarator.init);
      }
    }
  }
  const resolved = new Map<string, t.Expression>();
  for (let changed = true; changed; ) {
    changed = false;
    for (const [name, candidate] of candidates) {
      if (resolved.has(name)) continue;
      const target = candidate.type === "Identifier" ? resolved.get(candidate.name) ?? candidate : candidate;
      const root =
        target.type === "Identifier"
          ? target.name
          : target.type === "MemberExpression" && target.object.type === "Identifier"
            ? target.object.name
            : null;
      if (!root || (localNames.has(root) && !resolved.has(root))) continue;
      resolved.set(name, target);
      changed = true;
    }
  }
  return resolved;
}

/** A branch arm as an expression: its `const`s scope inside an arrow the arm calls, so they re-evaluate per read, as React re-evaluates them per render. */
function branchExpression(branch: GuardBranch): t.Expression {
  if (!branch.bindings.length) return branch.value;
  return t.callExpression(
    t.arrowFunctionExpression(
      [],
      t.blockStatement([
        ...branch.bindings.map((binding) =>
          t.variableDeclaration("const", [t.variableDeclarator(t.identifier(binding.name), binding.expr)]),
        ),
        t.returnStatement(branch.value),
      ]),
    ),
    [],
  );
}

/** The guard tree as one nested conditional expression, for a hook's return. */
function mergedGuardReturn(result: BodyResult): t.Expression {
  let merged: t.Expression = result.returned ?? t.identifier("undefined");
  for (let i = result.tail.length - 1; i >= 0; i--) {
    const entry = result.tail[i];
    if (entry.kind === "if") {
      merged = t.conditionalExpression(entry.test, branchExpression(entry.branch), merged);
      continue;
    }
    // A switch desugars to strict comparisons against the (plain-read)
    // discriminant; the analyzer refused any discriminant with effects.
    let inner: t.Expression = entry.fallback ? branchExpression(entry.fallback) : merged;
    for (let j = entry.cases.length - 1; j >= 0; j--) {
      const branch = entry.cases[j];
      inner = t.conditionalExpression(
        t.binaryExpression("===", t.cloneNode(entry.discriminant, true), branch.literal),
        branchExpression(branch.branch),
        inner,
      );
    }
    merged = inner;
  }
  return merged;
}

function hookSignature(name: string, returned: t.Expression | null, env: Env, ctx: Ctx): HookSignature {
  const fields: HookSignature["fields"] = {};
  const setterOf: HookSignature["setterOf"] = {};
  let rest: HookSignature["rest"];

  // A returned identifier keeps its binding's role. Any other expression that
  // reads reactive inputs is reactive itself — lowering emits it as a thunk —
  // except a function literal, which is an imperative value by nature.
  const roleOf = (expression: t.Expression): "accessor" | "setter" | "value" => {
    if (expression.type === "Identifier") {
      if (env.accessors.has(expression.name)) return "accessor";
      if (env.setters.has(expression.name)) return "setter";
      return "value";
    }
    if (expression.type === "ArrowFunctionExpression" || expression.type === "FunctionExpression") return "value";
    return isReactive(expression, env) ? "accessor" : "value";
  };

  if (!returned) return { name, fields, setterOf, shape: "value" };

  if (returned.type === "ObjectExpression") {
    let sawExplicitField = false;
    for (const property of returned.properties) {
      if (property.type === "SpreadElement") {
        if (property.argument.type !== "Identifier" || !env.accessors.has(property.argument.name)) {
          ctx.bail(
            "hook-return",
            "A hook object spread must come from a reactive object binding so its fields can stay live.",
            property,
          );
          continue;
        }
        if (sawExplicitField) {
          ctx.bail(
            "hook-return",
            "A reactive object spread must precede explicit hook result fields; otherwise an unknown overlap could change a field's calling convention.",
            property,
          );
          continue;
        }
        rest = "accessor";
        continue;
      }
      if (property.type !== "ObjectProperty") {
        ctx.bail("hook-return", "A hook must return a plain object, array, or value.", property);
        continue;
      }
      sawExplicitField = true;
      const key = property.key.type === "Identifier" ? property.key.name : String((property.key as t.StringLiteral).value);
      fields[key] = roleOf(property.value as t.Expression);
    }
    return { name, fields, rest, setterOf, shape: "object" };
  }

  if (returned.type === "ArrayExpression") {
    returned.elements.forEach((element, index) => {
      if (!element || element.type === "SpreadElement") return;
      fields[String(index)] = roleOf(element as t.Expression);
    });
    return { name, fields, setterOf, shape: "array" };
  }

  fields.value = roleOf(returned);
  return { name, fields, setterOf, shape: "value" };
}

/* ------------------------------------------------------------------ */
/* Module                                                              */
/* ------------------------------------------------------------------ */

interface Candidate {
  name: string;
  fn: t.Function;
  kind: "component" | "hook";
}

interface ModuleSurvey {
  candidates: Candidate[];
  /** Class components (and forwardRef units the unwrap pass could not reach): React code, kept as islands. */
  reactUnits: string[];
  /** Lowercase ordinary functions containing JSX: React-value producers, not compiled units. */
  reactValueFunctions: string[];
  /** `use*` functions that call no hook: ordinary functions, emitted untouched. */
  plainFunctions: string[];
  /** `const X = lazy(...)`: compiled-convention components from the runtime. */
  lazyComponents: string[];
}

/** Subtrees reached through these keys are TypeScript type space, erased at build. */
const TYPE_SPACE_KEYS = new Set(["typeAnnotation", "typeParameters", "superTypeParameters", "returnType", "implements"]);
/** Whole statements that live entirely in type space. */
const TYPE_SPACE_NODES = new Set(["TSTypeAliasDeclaration", "TSInterfaceDeclaration", "TSTypeQuery", "TSImportType", "TSDeclareFunction"]);

/** A subtree erased by TypeScript or Flow rather than evaluated as JavaScript. */
function isTypeSpaceSubtree(node: t.Node, key: string): boolean {
  return (
    TYPE_SPACE_KEYS.has(key) ||
    TYPE_SPACE_NODES.has(node.type) ||
    t.isTSType(node) ||
    (t.isFlow(node) && node.type !== "TypeCastExpression")
  );
}

/**
 * True when `local` is referenced anywhere in value space. A name used only in
 * type positions (annotations, generics, interfaces, `typeof` queries) is
 * erased by the TypeScript transform and never reaches the bundle. Shadowed or
 * ambiguous uses count as value uses — the conservative direction keeps the
 * diagnostic rather than silencing a real one.
 */
function usedAsValue(program: t.Program, local: string): boolean {
  let found = false;
  for (const statement of program.body) {
    if (statement.type === "ImportDeclaration") continue;
    walk(statement, {
      enter(current, parent, key, _replace, scope) {
        if (found) return false;
        if (isTypeSpaceSubtree(current, key)) return false;
        if (current.type === "Identifier" && current.name === local) {
          if (isReferencePosition(current, parent, key) && !scope.has(local)) found = true;
        } else if (current.type === "JSXIdentifier" && current.name === local) {
          found = true;
        }
        return undefined;
      },
    });
    if (found) return true;
  }
  return false;
}

/**
 * A React or react-dom export the compiler does not lower stays imported, so the
 * call reaches React's implementation. That is silent twice over: the semantics
 * may be wrong, and React is now in a bundle that might have had none of it.
 *
 * Two messages, because the fixes differ. An `inert` export resolves and does
 * nothing, so the fix is to stop calling it. An unknown one may work perfectly
 * and the cost is the bundle. Both are read off `REACT_API`, so supporting a
 * construct removes its diagnostic by adding one entry.
 *
 * Type-only imports stay silent: `ChangeEvent`, `ReactNode` and the rest are
 * erased by the TypeScript transform, cost nothing at runtime, and warning on
 * them buries the diagnostics that matter.
 */
function reportUnhandledReactImports(program: t.Program, diagnostics: Diagnostic[]): void {
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration") continue;
    if (statement.importKind === "type") continue;
    const source = statement.source.value;
    if (!REACT_SOURCES.has(source)) continue;
    for (const specifier of statement.specifiers) {
      if (specifier.type !== "ImportSpecifier") continue;
      if (specifier.importKind === "type") continue;
      const exported =
        specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value;
      const line = specifier.loc?.start.line;
      if (!KNOWN_REACT_EXPORTS.has(exported) && !usedAsValue(program, specifier.local.name)) continue;
      if (INERT_REACT_EXPORTS.has(exported)) {
        diagnostics.push({
          severity: "warning",
          code: "react-import-inert",
          message: `\`${exported}\` from "${source}" acts on React's own tree, which compiled code never enters, so the call resolves and changes nothing here. Remove it, or keep this unit on React if it genuinely needs React's scheduler.`,
          ...(line ? { line } : {}),
        });
        continue;
      }
      if (KNOWN_REACT_EXPORTS.has(exported)) continue;
      diagnostics.push({
        severity: "warning",
        code: "react-import-unknown",
        message: `\`${exported}\` from "${source}" is not an export this compiler lowers, so the import survives and the call reaches React's own. It may behave correctly; the cost is that "${source}" stays in the bundle, which for a module that otherwise compiles is the whole saving.`,
        ...(line ? { line } : {}),
      });
    }
  }
}

function surveyModule(program: t.Program, scope: ReactScope, diagnostics: Diagnostic[]): ModuleSurvey {
  const candidates: Candidate[] = [];
  const reactUnits: string[] = [];
  const reactValueFunctions: string[] = [];
  const plainFunctions: string[] = [];
  const lazyComponents: string[] = [];

  // A `use*` function that calls no hook is decided after the walk: whether it
  // is a hook depends on the rest of the module, not on its own body.
  const undecided: Candidate[] = [];

  // Usage evidence, collected up front so declarations can consult it: what
  // this module calls, what it passes, and what it renders as a JSX tag.
  const called = new Set<string>();
  const passed = new Set<string>();
  surveyUses(program, called, passed);
  const tagged = jsxTagRoots(program);

  const consider = (name: string, fn: t.Function) => {
    if (/^use[A-Z]/.test(name)) {
      (callsAHook(fn) ? candidates : undecided).push({ name, fn, kind: "hook" });
    } else if (/^[A-Z]/.test(name) && (containsJSX(fn) || callsAHook(fn) || (tagged.has(name) && !called.has(name)))) {
      // JSX is sufficient but not necessary. Two more positive signals decide
      // a capitalized function: React's own classification — a function that
      // calls a hook is a component (#39) — and consumption — a function this
      // module renders as a JSX tag is consumed as one (#40), unless it is
      // also called as a plain function, which is contradictory evidence and
      // keeps the loud refusal. A capitalized function with no signal stays
      // unclaimed: nothing distinguishes a component from a plain utility,
      // and the manifest's bailout entry (#37) islands it correctly at
      // compiled call sites.
      candidates.push({ name, fn, kind: "component" });
    } else if (containsJSX(fn)) {
      reactValueFunctions.push(name);
    }
  };

  /** The React export a call's callee resolves to (`memo`, `React.memo`, `memo as m`). */
  const wrapperOf = (init: t.Expression): string | null =>
    init.type === "CallExpression" ? reactExportOfExpression(init.callee, scope) : null;

  const wrapped = (init: t.Expression): t.Function | null => {
    const inner = (init as t.CallExpression).arguments[0];
    return inner && (inner.type === "ArrowFunctionExpression" || inner.type === "FunctionExpression") ? inner : null;
  };

  for (const statement of program.body) {
    if (statement.type === "ImportDeclaration") continue;
    const node =
      statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
        ? (statement.declaration as t.Statement | null)
        : statement;
    if (!node) continue;

    if (node.type === "FunctionDeclaration" && node.id) {
      consider(node.id.name, node);
    } else if (node.type === "ClassDeclaration" && node.id && /^[A-Z]/.test(node.id.name)) {
      // A class component is React code by nature; it runs as an island.
      if (containsJSX(node) || node.superClass) {
        reactUnits.push(node.id.name);
        diagnostics.push({
          severity: "info",
          code: "class-island",
          message: `\`${node.id.name}\` is a class component; it stays on React and mounts as an island.`,
          component: node.id.name,
          line: node.loc?.start.line,
        });
      }
    } else if (node.type === "VariableDeclaration") {
      for (const declarator of node.declarations) {
        if (declarator.id.type !== "Identifier" || !declarator.init) continue;
        const init = declarator.init;
        if (init.type === "ArrowFunctionExpression" || init.type === "FunctionExpression") {
          consider(declarator.id.name, init);
          continue;
        }
        const wrapper = wrapperOf(init);
        // memo(fn) is the identity here: no re-renders exist to skip.
        const memoized = wrapper === "memo" ? wrapped(init) : null;
        if (memoized) {
          consider(declarator.id.name, memoized);
          continue;
        }
        // lazy(loader) yields a compiled-convention component from the runtime.
        if (wrapper === "lazy" && /^[A-Z]/.test(declarator.id.name)) {
          lazyComponents.push(declarator.id.name);
          continue;
        }
        if (wrapper === "forwardRef" && wrapped(init)) {
          reactUnits.push(declarator.id.name);
          diagnostics.push({
            severity: "info",
            code: "forwardref-island",
            message: `\`${declarator.id.name}\` uses forwardRef with ${forwardRefIslandReason(wrapped(init)!)}; it stays on React and mounts as an island.`,
            component: declarator.id.name,
            line: declarator.loc?.start.line,
          });
        }
      }
    }
  }

  // React's rule — a function is a hook when it calls one — is necessary here
  // and not sufficient. `function useDoubled(v) { return { doubled: v * 2 } }`
  // calls nothing, yet a compiled caller hands it an accessor, so it has to be
  // lowered to match the calling convention.
  //
  // So the remaining question is not whether it looks like a hook but whether
  // anything treats it as one, and it takes positive evidence either way. A
  // name that is called is a hook. A name that is only ever *handed to* a call
  // is a value that call will invoke on its own terms: `useThingSubscribe`, the
  // argument `useSyncExternalStore` takes, or `useHistoryStateReducer`, the
  // reducer `useReducer` takes. Counting those as units that stayed on React
  // measures a coverage number against names instead of against hooks.
  //
  // Anything with neither signal stays a hook. A module that declares one and
  // does nothing with it says nothing about which it is, and the direction that
  // costs less when wrong is the one that still publishes a manifest entry.
  for (const candidate of undecided) {
    if (!called.has(candidate.name) && passed.has(candidate.name)) plainFunctions.push(candidate.name);
    else candidates.push(candidate);
  }

  return { candidates, reactUnits, reactValueFunctions, plainFunctions, lazyComponents };
}

/**
 * Why unwrapForwardRefs left this unit wrapped. Names the shape it found, so
 * the island diagnostic says what to change instead of restating the rule.
 */
function forwardRefIslandReason(fn: t.Function): string {
  const [props, refParam] = fn.params;
  if (refParam && refParam.type === "AssignmentPattern" && refParam.left.type === "Identifier" && !simpleRefParam(refParam)) {
    return "a ref parameter whose default is not `null` or `undefined` — React always passes `null`, so the default would take effect only here";
  }
  if (refParam && refParam.type !== "Identifier") {
    return "a destructured ref parameter, which the ref-as-prop rewrite cannot express";
  }
  if (props?.type === "ObjectPattern") {
    return "a props pattern that already binds `ref`, so the forwarded ref cannot become that prop";
  }
  return "a props parameter the forwarded ref cannot be folded into";
}

/** Capitalized names this module renders as plain JSX tags (`<Gate>`, not `<Ctx.Provider>`). */
function jsxTagRoots(program: t.Program): Set<string> {
  const tagged = new Set<string>();
  const visit = (current: t.Node | null | undefined) => {
    if (!current) return;
    if (current.type === "JSXOpeningElement" && current.name.type === "JSXIdentifier" && /^[A-Z]/.test(current.name.name)) {
      tagged.add(current.name.name);
    }
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[current.type] || []) {
      const child = (current as any)[key];
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  };
  program.body.forEach(visit);
  return tagged;
}

/** Names this module calls, and names it hands to a call as a bare argument. */
function surveyUses(program: t.Program, called: Set<string>, passed: Set<string>): void {
  const visit = (current: t.Node | null | undefined) => {
    if (!current) return;
    if (current.type === "CallExpression") {
      const callee = current.callee;
      if (callee.type === "Identifier") called.add(callee.name);
      else if (callee.type === "MemberExpression" && callee.property.type === "Identifier" && !callee.computed) {
        called.add(callee.property.name);
      }
      for (const argument of current.arguments) {
        if (argument.type === "Identifier") passed.add(argument.name);
      }
    }
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[current.type] || []) {
      const child = (current as any)[key];
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  };
  program.body.forEach(visit);
}

/**
 * A forwardRef ref parameter the ref-as-prop rewrite can express: a plain
 * identifier, or one defaulted to `null`/`undefined`. `nullDefault` says the
 * unwrap must preserve React's null-when-absent value explicitly, since the
 * prop read yields `undefined` where React's render call passed `null`.
 */
function simpleRefParam(
  refParam: t.Function["params"][number],
): { ref: t.Identifier; nullDefault: boolean } | null {
  if (refParam.type === "Identifier") return { ref: refParam, nullDefault: false };
  if (refParam.type !== "AssignmentPattern" || refParam.left.type !== "Identifier") return null;
  const fallback = refParam.right;
  if (fallback.type === "NullLiteral") return { ref: refParam.left, nullDefault: true };
  if (fallback.type === "Identifier" && fallback.name === "undefined") return { ref: refParam.left, nullDefault: false };
  return null;
}

/**
 * Rewrites `forwardRef((props, ref) => ...)` into the plain component React 19
 * already accepts — ref is a prop — so the unit compiles natively instead of
 * islanding:
 *
 *     const X = forwardRef(({ a }, ref) => ...)        ->  const X = ({ a, ref }) => ...
 *     const X = forwardRef((props, ref) => ...)        ->  const X = (props) => { const ref = props.ref; ... }
 *     const X = forwardRef((props, ref = null) => ...) ->  the same, with the nullish default kept
 *
 * Runs before the survey (analyzeModule calls it), so the unit is seen as an
 * ordinary component. A defaulted ref unwraps only when the default is `null`
 * or `undefined`: React calls the render function with `null` when no ref is
 * attached, never `undefined`, so a nullish default is unobservable under
 * React — any other default would take effect here and not there. A ref
 * parameter that is a pattern, a non-nullish default, or a wrapped value that
 * is not a function literal, is left alone and still islands.
 */
export function unwrapForwardRefs(program: t.Program, scope: ReactScope): void {
  type Fn = t.ArrowFunctionExpression | t.FunctionExpression;
  const unwrap = (call: t.CallExpression): Fn | null => {
    const inner = call.arguments[0];
    if (!inner || (inner.type !== "ArrowFunctionExpression" && inner.type !== "FunctionExpression")) return null;
    const [props, refParam] = inner.params;
    if (inner.params.length < 2) return inner;
    const simple = simpleRefParam(refParam);
    if (!simple) return null;
    const { ref, nullDefault } = simple;
    if (props.type === "ObjectPattern") {
      if (props.properties.some((p) => p.type === "ObjectProperty" && p.key.type === "Identifier" && p.key.name === "ref")) return null;
      const rest = props.properties.findIndex((p) => p.type === "RestElement");
      const value = nullDefault ? t.assignmentPattern(ref, t.nullLiteral()) : ref;
      const property = t.objectProperty(t.identifier("ref"), value, false, !nullDefault && ref.name === "ref");
      props.properties.splice(rest === -1 ? props.properties.length : rest, 0, property);
    } else if (props.type === "Identifier") {
      const read: t.Expression = t.memberExpression(t.cloneNode(props), t.identifier("ref"));
      const binding = t.variableDeclaration("const", [
        t.variableDeclarator(ref, nullDefault ? t.logicalExpression("??", read, t.nullLiteral()) : read),
      ]);
      inner.body =
        inner.body.type === "BlockStatement"
          ? t.blockStatement([binding, ...inner.body.body], inner.body.directives)
          : t.blockStatement([binding, t.returnStatement(inner.body)]);
    } else return null;
    inner.params = [props];
    return inner;
  };

  const rewrite = (init: t.Expression): Fn | null => {
    if (init.type !== "CallExpression") return null;
    const target = reactExportOfExpression(init.callee, scope);
    // memo(forwardRef(fn)): rewrite in place and leave memo for the survey.
    if (target === "memo") {
      const argument = init.arguments[0];
      const inner = argument && argument.type === "CallExpression" ? rewrite(argument) : null;
      if (inner) init.arguments[0] = inner;
      return null;
    }
    if (target !== "forwardRef") return null;
    return unwrap(init);
  };

  for (const statement of program.body) {
    const node =
      statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
        ? (statement.declaration as t.Statement | null)
        : statement;
    if (node?.type !== "VariableDeclaration") continue;
    for (const declarator of node.declarations) {
      if (declarator.id.type !== "Identifier" || !declarator.init) continue;
      const rewritten = rewrite(declarator.init);
      if (rewritten) declarator.init = rewritten;
    }
  }
}

/**
 * Gives an anonymous default export a module-local name so it is surveyed,
 * compiled and re-exported like any other unit:
 *
 *     export default function () {...}   ->  export default function Default() {...}
 *     export default () => ...           ->  const Default = () => ...; export default Default;
 *     export default memo(() => ...)     ->  const Default = memo(() => ...); export default Default;
 *
 * Runs before analysis (analyzeModule calls it), so the survey, lowering and
 * the exported component modes all see the same declaration.
 */
export function nameAnonymousDefaults(program: t.Program): void {
  const isFunction = (node: t.Node) => node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression";
  for (let index = 0; index < program.body.length; index++) {
    const statement = program.body[index];
    if (statement.type !== "ExportDefaultDeclaration") continue;
    const declaration = statement.declaration;
    if (declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration") {
      if (!declaration.id) declaration.id = t.identifier(uniqueName("Default", identifierNames(program)));
      continue;
    }
    // Any default-exported call hoists, not only `wrapper(<inline fn>)`: a
    // `memo(X)` over a named local needs a binding of its own so the manifest
    // and the client-boundary bridge can name it (#38).
    const hoist = isFunction(declaration) || declaration.type === "ClassExpression" || declaration.type === "CallExpression";
    if (!hoist) continue;
    const name = uniqueName("Default", identifierNames(program));
    program.body.splice(
      index,
      1,
      t.variableDeclaration("const", [t.variableDeclarator(t.identifier(name), declaration as t.Expression)]),
      t.exportDefaultDeclaration(t.identifier(name)),
    );
    index++;
  }
}

function sameSignature(a: HookSignature, b: HookSignature): boolean {
  if (a.shape !== b.shape || a.rest !== b.rest) return false;
  const same = (x: Record<string, string>, y: Record<string, string>) => {
    const keys = Object.keys(x);
    return keys.length === Object.keys(y).length && keys.every((key) => x[key] === y[key]);
  };
  return same(a.fields, b.fields) && same(a.setterOf, b.setterOf);
}

/** Whether a function calls anything named like a hook, at any depth. */
function callsAHook(node: t.Node): boolean {
  let found = false;
  const hookName = (callee: t.Node): boolean =>
    callee.type === "Identifier"
      ? /^use[A-Z]/.test(callee.name)
      : callee.type === "MemberExpression" && callee.property.type === "Identifier" && !callee.computed
        ? /^use[A-Z]/.test(callee.property.name)
        : false;
  const visit = (current: t.Node | null | undefined) => {
    if (!current || found) return;
    if (current.type === "CallExpression" && hookName(current.callee)) {
      found = true;
      return;
    }
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[current.type] || []) {
      const child = (current as any)[key];
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  };
  visit(node);
  return found;
}

function containsJSX(node: t.Node): boolean {
  let found = false;
  const visit = (current: t.Node | null | undefined) => {
    if (!current || found) return;
    if (current.type === "JSXElement" || current.type === "JSXFragment") {
      found = true;
      return;
    }
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[current.type] || []) {
      const child = (current as any)[key];
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  };
  visit(node);
  return found;
}

export function analyzeModule(
  program: t.Program,
  options: {
    manifests?: ManifestSet;
    resolveLocalHook?: ModuleScope["resolveLocalHook"];
    resolveLocalComponent?: ModuleScope["resolveLocalComponent"];
    resolveLocalBoundary?: ModuleScope["resolveLocalBoundary"];
    /** @deprecated The accessor-backed object-spread protocol is the default; accepted as a no-op. */
    allowHookObjectSpread?: boolean;
  } = {},
): ModuleIR {
  nameAnonymousDefaults(program);
  const diagnostics: Diagnostic[] = [];
  const scope = reactScopeOf(program);
  unwrapForwardRefs(program, scope);
  const survey = surveyModule(program, scope, diagnostics);
  const signatures = new Map<string, HookSignature>();
  // A react import the runtime replaces under the same name (`useContext`,
  // `Suspense`) is dead after lowering; leaving it out lets the runtime helper
  // keep its plain spelling instead of an alias.
  const dead = new Set<string>();
  for (const [local, exported] of scope.reactBindings) {
    if (local !== exported) continue;
    // A name imported from the runtime itself is the construct the compiler is
    // about to emit; its import is dead once lowering binds the same name.
    const fromRuntime = RUNTIME_SOURCES.has(scope.imports.get(local) ?? "");
    const provided = REACT_API[exported]?.provider;
    if (REPLACED_REACT_EXPORTS.has(exported) || (fromRuntime && (provided === "runtime" || provided === "compat"))) dead.add(local);
  }
  const names = identifierNames(program, dead);

  const moduleArrays = new Map<string, { node: t.ArrayExpression; kind: "const" | "let" | "var" }>();
  for (const statement of program.body) {
    const declaration =
      statement.type === "VariableDeclaration"
        ? statement
        : statement.type === "ExportNamedDeclaration" && statement.declaration?.type === "VariableDeclaration"
          ? statement.declaration
          : null;
    if (!declaration) continue;
    for (const declarator of declaration.declarations) {
      if (declarator.id.type === "Identifier" && declarator.init?.type === "ArrayExpression") {
        moduleArrays.set(declarator.id.name, { node: declarator.init, kind: declaration.kind as "const" | "let" | "var" });
      }
    }
  }

  // Module component identities are collected to a fixed point before any
  // component body is analyzed. This is binding hoisting for analysis only:
  // the AST stays in source order, so JavaScript's const TDZ remains intact.
  // It lets an earlier JSX use resolve a later `const X = memo(Local)` or
  // plain identity alias without pretending an opaque wrapper is a component.
  const localComponents = new Set([
    ...survey.candidates.filter((candidate) => candidate.kind === "component").map((candidate) => candidate.name),
    ...survey.lazyComponents,
  ]);
  for (let changed = true; changed; ) {
    changed = false;
    for (const statement of program.body) {
      const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
      if (declaration?.type !== "VariableDeclaration") continue;
      for (const declarator of declaration.declarations) {
        if (declarator.id.type !== "Identifier" || !/^[A-Z]/.test(declarator.id.name) || localComponents.has(declarator.id.name) || !declarator.init) continue;
        const init = declarator.init;
        const target = init.type === "Identifier"
          ? init.name
          : init.type === "CallExpression" &&
              reactExportOfExpression(init.callee, scope) === "memo" &&
              init.arguments[0]?.type === "Identifier"
            ? init.arguments[0].name
            : null;
        if (target && localComponents.has(target)) {
          localComponents.add(declarator.id.name);
          changed = true;
        }
      }
    }
  }

  const module: ModuleScope = {
    ...scope,
    locals: localComponents,
    reactUnits: new Set(survey.reactUnits),
    reactValueFunctions: new Set(survey.reactValueFunctions),
    names,
    fresh: (prefix) => uniqueName(prefix, names),
    manifests: options.manifests,
    resolveLocalHook: options.resolveLocalHook,
    resolveLocalComponent: options.resolveLocalComponent,
    resolveLocalBoundary: options.resolveLocalBoundary,
    moduleArrays,
  };

  // Hooks first, to a fixed point: a hook may consume another declared later
  // in the file, whose own signature may depend on a third. Each pass sees the
  // previous pass's signatures; iteration stops once none of them change. A
  // chain of n hooks stabilises in at most n + 1 passes; the cap only guards
  // against a pathological oscillation, which is then reported.
  const hookCandidates = survey.candidates.filter((candidate) => candidate.kind === "hook");
  let hookResults: HookIR[] = [];
  let stable = false;
  for (let pass = 0; pass <= hookCandidates.length && !stable; pass++) {
    hookResults = hookCandidates.map((candidate) => analyzeHook(candidate.name, candidate.fn, signatures, module));
    stable = true;
    for (const hook of hookResults) {
      const previous = signatures.get(hook.name);
      if (!previous || !sameSignature(previous, hook.signature)) stable = false;
      signatures.set(hook.name, hook.signature);
    }
  }
  if (!stable) {
    diagnostics.push({
      severity: "error",
      code: "hook-cycle",
      message: "Custom hook signatures did not converge; the hooks in this module reference each other cyclically.",
    });
    for (const hook of hookResults) hook.mode = "bailout";
  }

  const components = survey.candidates
    .filter((candidate) => candidate.kind === "component")
    .map((candidate) => analyzeComponent(candidate.name, candidate.fn, signatures, module));

  reportUnhandledReactImports(program, diagnostics);

  return {
    components,
    hooks: hookResults,
    classComponents: survey.reactUnits,
    reactValueFunctions: survey.reactValueFunctions,
    plainFunctions: survey.plainFunctions,
    lazyComponents: survey.lazyComponents,
    names,
    diagnostics,
  };
}
