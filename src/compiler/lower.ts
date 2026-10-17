/**
 * Backend: Reactive IR -> JavaScript against the signal runtime.
 *
 * The IR says what depends on what. This file decides how each relationship is
 * realised: a thunk or a cached node for a derived value, an accessor or a
 * one-shot value for a prop, a tracked effect or a mount effect, a snapshot
 * prelude or a live read.
 */

import * as t from "@babel/types";
import { freeIdentifiers, isReferencePosition, patternNames, propsKeyOf, rewrite, uniqueName, walk, type RewriteEnv } from "./ast.js";
import { capturedFunctions, isHandlerProp, reactExportOf, reactExportOfExpression, reactScopeOf, RUNTIME_SOURCES, type ReactScope } from "./analyze.js";
import { REACT_API } from "./react-api.js";
import { transformNode, type CompatContext } from "./react-compat.js";
import { rawExportNameOf } from "./manifest.js";
import { BOOLEAN_ATTRIBUTES, DEFAULT_PROPS, DELEGATABLE_EVENTS, ENUMERATED_ATTRIBUTES, FORM_ACTION_SENTINEL, PROPERTY_PROPS, RESERVED_PROPS, SUPPRESS_HYDRATION_ATTR, VOID_ELEMENTS, attributeName, isEventAttributeName, parserFostersText, parserRestructures, reactEventName, sanitizeUrlAttribute } from "../shared/dom-tables.js";
import type {
  Binding,
  BranchBinding,
  ComponentIR,
  EffectIR,
  HookIR,
  ModuleIR,
  PropIR,
  View,
  ViewCallback,
  ParamBinding,
  Mode,
} from "./ir.js";

export interface LowerOptions {
  /** Module specifier the emitted code imports the runtime from. */
  runtimeModule: string;
  /** Emit `const {...} = __rt` instead of an import, for embedding. */
  inject: boolean;
  /** Module specifier for the React compatibility boundary. */
  reactCompatModule: string;
  /** Number dynamic-slot markers so the output can be hydrated. */
  hydratable?: boolean;
  /**
   * Treat a leading `"use client"` directive as a React seam: the module's
   * compiled component exports are published through their bridge, because in
   * an RSC graph the importer on the other side of that directive is React.
   */
  clientBoundary?: boolean;
  /** Compiled mode of a component a relative import exports; null when unknown. */
  resolveLocalComponent?: (name: string, specifier: string) => Mode | null;
  /**
   * Manifest signature of a hook a relative import exports, when the sibling
   * compiled it; null otherwise. A React-side (bailed) unit calling one is
   * rewritten through the runtime's `useCompiledHook` adapter — the raw
   * export speaks the accessor convention.
   */
  resolveLocalHook?: (name: string, specifier: string) => { shape: "object" | "array" | "value"; fields: Record<string, string>; rest?: string } | null;
}

/**
 * Allocates every name the emitted module introduces — runtime helpers,
 * hoisted templates, bridges, and the temporaries inside compiled bodies —
 * against the identifiers the source already occupies, so generated code
 * never captures or shadows a user binding.
 */
class Emitter {
  /** Runtime helper -> local name (aliased when the source occupies the helper's name). */
  helpers = new Map<string, string>();
  /** Helpers from the React compatibility entry, kept apart so an app with no
   *  bailouts never imports React. */
  compatHelpers = new Map<string, string>();
  /** Components that bailed out, and so are React components at their call sites. */
  bailouts = new Set<string>();
  /** Compiled components referenced from React code, and the bridge hoisted for each. */
  bridges = new Map<string, string>();
  /** Static HTML -> hoisted template identifier, shared across call sites. */
  templates = new Map<string, string>();
  /** Raw compiled exports imported from client-boundary siblings: `source\n exported` -> local. */
  rawImports = new Map<string, string>();
  /** Number the dynamic-slot markers, so a hydrating client can find them. */
  hydratable = false;
  preparing = false;
  private locals = new Map<string, string>();

  constructor(private occupied: Set<string>) {}

  /** A module-unique name: `prefix`, or `prefix_N` when the source uses it. */
  fresh(prefix: string): string {
    return uniqueName(prefix, this.occupied);
  }

  /**
   * A body-local temporary. Stable per prefix, so nested compiled scopes reuse
   * the same spelling (each declares its own), and never a name the source
   * or an earlier allocation holds.
   */
  local(prefix: string): string {
    let name = this.locals.get(prefix);
    if (!name) {
      name = this.fresh(prefix);
      this.locals.set(prefix, name);
    }
    return name;
  }

  /** True when the runtime import will bind this local name. */
  bindsHelper(local: string): boolean {
    for (const name of this.helpers.values()) if (name === local) return true;
    for (const name of this.compatHelpers.values()) if (name === local) return true;
    return false;
  }

  private bind(table: Map<string, string>, name: string): t.Identifier {
    let local = table.get(name);
    if (!local) {
      local = this.occupied.has(name) ? this.fresh(`_$${name}`) : name;
      this.occupied.add(local);
      table.set(name, local);
    }
    return t.identifier(local);
  }

  helper(name: string): t.Identifier {
    return this.bind(this.helpers, name);
  }

  compatHelper(name: string): t.Identifier {
    return this.bind(this.compatHelpers, name);
  }

  requireBridge = (name: string): string => {
    let local = this.bridges.get(name);
    if (!local) {
      local = this.fresh(`_$bridge_${name}`);
      this.bridges.set(name, local);
      this.compatHelper("bridge");
    }
    return local;
  };

  /** The local bound to a client-boundary sibling's raw compiled export. */
  requireRawImport(source: string, exported: string): t.Identifier {
    const key = `${source}\n${exported}`;
    let local = this.rawImports.get(key);
    if (!local) {
      local = this.fresh(`_$raw_${exported.replace(/[^A-Za-z0-9_$]/g, "_")}`);
      this.rawImports.set(key, local);
    }
    return t.identifier(local);
  }

  template(html: string): t.Identifier {
    let name = this.templates.get(html);
    if (!name) {
      name = this.fresh(`_$tmpl${this.templates.size}`);
      this.templates.set(html, name);
      this.helper("template");
    }
    return t.identifier(name);
  }
}

/** Lowering-time mirror of the analyzer's environment. */
interface LEnv {
  accessors: Set<string>;
  projections: Set<string>;
  /** Local view helper name -> implementation accepting a live argument tuple. */
  viewFunctions: Map<string, string>;
  /** Reactive bindings represented by compact source records, not functions. */
  sources: Set<string>;
  /** Component prop locals that may be an accessor or compact source. */
  inputs: Set<string>;
  /** A hook's positional parameters; member value-reads off them normalize. */
  hookParams: Set<string>;
  setters: Map<string, string>;
  capturedFunctions: Set<string>;
  functions: Set<string>;
  handlers: Set<string>;
  propsName?: string;
  snapshots?: Map<string, string>;
  propSnapshots?: Map<string, string>;
  /** Inside a keyed-list row: the row-scoped accessor names (item, index). */
  rowScope?: Set<string>;
  /** Selector locals hoisted for this list, keyed by source accessor name. */
  selectors?: Map<string, t.Identifier>;
}

function newEnv(propsName?: string): LEnv {
  return { accessors: new Set(), projections: new Set(), viewFunctions: new Map(), sources: new Set(), inputs: new Set(), setters: new Map(), capturedFunctions: new Set(), functions: new Set(), handlers: new Set(), hookParams: new Set(), propsName };
}

function fork(env: LEnv, add: string[] = [], remove: string[] = []): LEnv {
  const accessors = new Set(env.accessors);
  const projections = new Set(env.projections);
  const sources = new Set(env.sources);
  const inputs = new Set(env.inputs);
  const viewFunctions = new Map(env.viewFunctions);
  const capturedFunctions = new Set(env.capturedFunctions);
  const functions = new Set(env.functions);
  const handlers = new Set(env.handlers);
  for (const name of add) accessors.add(name);
  for (const name of remove) {
    accessors.delete(name);
    projections.delete(name);
    sources.delete(name);
    inputs.delete(name);
    viewFunctions.delete(name);
    capturedFunctions.delete(name);
    functions.delete(name);
    handlers.delete(name);
  }
  return { ...env, accessors, projections, sources, inputs, viewFunctions, capturedFunctions, functions, handlers };
}

function rewriteEnv(env: LEnv, e: Emitter): RewriteEnv {
  return {
    helper: (name) => e.helper(name),
    local: (prefix) => e.local(prefix),
    isAccessor: (name) => env.accessors.has(name) || env.capturedFunctions.has(name),
    isSource: (name) => env.sources.has(name),
    isInput: (name) => env.inputs.has(name),
    isHookParam: (name) => env.hookParams.has(name),
    setterTarget: (name) => env.setters.get(name) ?? null,
    propsName: env.propsName,
    snapshots: env.snapshots,
    propSnapshots: env.propSnapshots,
    isHandlerProp,
  };
}

function expr<T extends t.Node>(node: T, env: LEnv, e: Emitter): T {
  return rewrite(node, rewriteEnv(env, e));
}

function thunk(body: t.Expression): t.ArrowFunctionExpression {
  return t.arrowFunctionExpression([], body);
}

/**
 * A guard branch's thunk: its `const`s are scoped inside the branch closure —
 * a reactive one as a thunk that recomputes per read (the same shape as a list
 * row's bindings), a static one as a plain value — and shadow any outer
 * binding of the same name for the branch's view.
 */
function branchThunk(bindings: BranchBinding[] | undefined, view: View, env: LEnv, e: Emitter): t.ArrowFunctionExpression {
  if (!bindings?.length) return thunk(emitView(view, env, e));
  const scope = scopeDeclarations(bindings, env, e);
  return t.arrowFunctionExpression(
    [],
    t.blockStatement([...scope.declarations, t.returnStatement(emitView(view, scope.env, e))]),
  );
}

/**
 * `const`s scoped to a closure: a reactive one as a thunk that recomputes per
 * read (the same shape a list row's bindings take), a static one as a plain
 * value. Each shadows any outer binding of the same name for what follows.
 */
function scopeDeclarations(
  bindings: readonly BranchBinding[],
  env: LEnv,
  e: Emitter,
): { declarations: t.Statement[]; env: LEnv } {
  const inner = fork(env);
  const declarations: t.Statement[] = [];
  for (const binding of bindings) {
    const value = expr(binding.expr, inner, e);
    declarations.push(
      t.variableDeclaration("const", [
        t.variableDeclarator(t.identifier(binding.name), binding.reactive ? t.arrowFunctionExpression([], value) : value),
      ]),
    );
    if (binding.reactive) inner.accessors.add(binding.name);
    else {
      inner.accessors.delete(binding.name);
      inner.sources.delete(binding.name);
      inner.inputs.delete(binding.name);
      inner.capturedFunctions.delete(binding.name);
    }
  }
  return { declarations, env: inner };
}

/**
 * A view-returning function: a render prop, or a local JSX-returning helper.
 * Parameters shadow outer bindings. Local helpers accept a live argument tuple
 * and resolve parameter patterns reactively; render props take plain values.
 * Leading declarations scope like a list row's, with reactive values emitted
 * as thunks. A local call site's produced view survives argument updates.
 */
function emitViewCallback(callback: ViewCallback, env: LEnv, e: Emitter): t.ArrowFunctionExpression {
  const names = callback.params.flatMap((param) => patternNames(param));
  const inner = fork(env, [], names);
  let params = callback.params.map((param) => expr(param as t.Node, inner, e)) as t.ArrowFunctionExpression["params"];
  const declarations: t.Statement[] = [];
  if (callback.liveParams) {
    const args = t.identifier(e.fresh("_$args"));
    const values = t.identifier(e.fresh("_$params"));
    // Resolve the original parameter patterns together. This retains defaults
    // referring to earlier parameters, destructuring, rest, and function values.
    const resolve = t.arrowFunctionExpression(params, t.arrayExpression(names.map((name) => t.identifier(name))));
    const resolved = t.callExpression(resolve, [t.spreadElement(t.callExpression(args, []))]);
    declarations.push(
      t.variableDeclaration("const", [
        t.variableDeclarator(values, t.callExpression(e.helper("computed"), [thunk(resolved)])),
      ]),
    );
    params = [args];
    for (const [index, name] of names.entries()) {
      declarations.push(
        t.variableDeclaration("const", [
          t.variableDeclarator(t.identifier(name),
            thunk(t.memberExpression(t.callExpression(values, []), t.numericLiteral(index), true))),
        ]),
      );
      inner.accessors.add(name);
    }
  }
  for (const binding of callback.bindings) {
    const value = expr(binding.expr, inner, e);
    declarations.push(
      t.variableDeclaration("const", [
        t.variableDeclarator(t.identifier(binding.name), binding.reactive ? thunk(value) : value),
      ]),
    );
    if (binding.reactive) inner.accessors.add(binding.name);
    else {
      inner.accessors.delete(binding.name);
      inner.sources.delete(binding.name);
      inner.inputs.delete(binding.name);
      inner.capturedFunctions.delete(binding.name);
    }
  }
  const body = emitView(callback.view, inner, e);
  return t.arrowFunctionExpression(
    params,
    declarations.length ? t.blockStatement([...declarations, t.returnStatement(body)]) : body,
  );
}

/**
 * `() => count()` is just `count`. Collapsing it removes a closure per binding
 * and makes the emitted graph read the way the IR describes it.
 */
function accessor(value: t.Expression, env: LEnv): t.Expression {
  if (
    value.type === "CallExpression" &&
    value.callee.type === "Identifier" &&
    value.arguments.length === 0 &&
    env.accessors.has(value.callee.name)
  ) {
    return value.callee;
  }
  return thunk(value);
}

/** True when the expression already evaluates to an accessor. */
function isAccessorExpression(value: t.Expression, env: LEnv): boolean {
  if (value.type === "ArrowFunctionExpression" && value.params.length === 0) return true;
  if (value.type === "Identifier") return env.accessors.has(value.name);
  if (value.type === "CallExpression" && value.callee.type === "Identifier") {
    return (
      value.callee.name === "when" ||
      value.callee.name === "each" ||
      value.callee.name === "eachSource" ||
      value.callee.name === "match" ||
      value.callee.name === "dynamicTag"
    );
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* Snapshots                                                           */
/* ------------------------------------------------------------------ */


/**
 * React freezes props and state for the duration of a render, and every handler
 * or effect body closes over that frozen view. Reproducing that means reading
 * each reactive value once, on entry, rather than at the point of use.
 */
function snapshotPrelude(
  env: LEnv,
  snapshots: string[],
  propSnapshots: string[],
  e: Emitter,
  untrackCallbacks = false,
): { prelude: t.VariableDeclaration[]; env: LEnv } {
  if (!snapshots.length && !propSnapshots.length) return { prelude: [], env };

  const prelude: t.VariableDeclaration[] = [];
  const snapMap = new Map<string, string>();
  const propMap = new Map<string, string>();

  for (const name of snapshots) {
    const local = e.local(`_$${name}`);
    snapMap.set(name, local);
    const value = env.sources.has(name)
      ? t.callExpression(e.helper("readSource"), [t.identifier(name)])
      : env.inputs.has(name) ? t.callExpression(e.helper("readInput"), [t.identifier(name)])
      : t.callExpression(t.identifier(name), []);
    prelude.push(t.variableDeclaration("const", [t.variableDeclarator(t.identifier(local),
      untrackCallbacks && (env.handlers.has(name) || env.functions.has(name))
        ? t.callExpression(e.helper("untrack"), [thunk(value)]) : value,
    )]));
  }
  for (const name of propSnapshots) {
    const local = e.local(`_$p_${name.replace(/[^A-Za-z0-9_$]/g, "_")}`);
    propMap.set(name, local);
    const key = propKey(name);
    const access = t.memberExpression(t.identifier(env.propsName ?? "props"), key, key.type === "StringLiteral");
    const value = isHandlerProp(name) ? access : t.callExpression(e.helper("readInput"), [access]);
    prelude.push(t.variableDeclaration("const", [t.variableDeclarator(t.identifier(local),
      untrackCallbacks && isHandlerProp(name) ? t.callExpression(e.helper("untrack"), [thunk(value)]) : value,
    )]));
  }

  return { prelude, env: { ...env, snapshots: snapMap, propSnapshots: propMap } };
}

function blockOf(body: t.BlockStatement | t.Expression): t.BlockStatement {
  return body.type === "BlockStatement" ? body : t.blockStatement([t.returnStatement(body)]);
}

/**
 * An imperative function: params preserved, reactive reads captured at entry,
 * and the body run as one event frame so it and every local function it calls
 * share a single React render snapshot. Direct-call writes apply when the frame
 * ends; delegated urgent event writes join that dispatch's microtask
 * checkpoint. Callbacks it defers stay bound to the entry frame's reads.
 */
function emitImperative(
  fn: t.FunctionExpression | t.ArrowFunctionExpression | t.FunctionDeclaration,
  snapshots: string[],
  propSnapshots: string[],
  env: LEnv,
  e: Emitter,
): t.ArrowFunctionExpression | t.FunctionExpression {
  const { prelude, env: inner } = snapshotPrelude(env, snapshots, propSnapshots, e, true);
  const rewritten = rewrite(fn as t.Node, { ...rewriteEnv(inner, e), bindDeferred: () => e.helper("bindFrame") }) as typeof fn;
  const original = blockOf(rewritten.body as t.BlockStatement | t.Expression);

  // The prelude runs inside the frame so its reads seed the frame's snapshot.
  // An async body stays async: its synchronous prefix is one frame, and writes
  // after the first await flush individually, as React does.
  const framed = t.blockStatement([...prelude, ...original.body]);
  const body = t.blockStatement([
    t.returnStatement(t.callExpression(e.helper("runEvent"), [t.arrowFunctionExpression([], framed, rewritten.async)])),
  ]);

  if (rewritten.type === "ArrowFunctionExpression") {
    return t.arrowFunctionExpression(rewritten.params, body, rewritten.async);
  }
  return t.functionExpression(rewritten.type === "FunctionExpression" ? rewritten.id : null, rewritten.params, body, false, rewritten.async);
}

/* ------------------------------------------------------------------ */
/* Bindings                                                            */
/* ------------------------------------------------------------------ */

/**
 * A field claimed through a signature's `rest` role has no declared entry, so
 * the hook's result may not carry it (a misspelling, or a spread source that
 * gains the key later). Destructuring defaults it to an accessor that reads
 * `undefined` — what React's destructuring of the missing field reads — instead
 * of leaving a bare `undefined` that the accessor rewrite would then call.
 */
function withRestDefaults(pattern: t.LVal, restAccessors: string[] | undefined): t.LVal {
  if (!restAccessors?.length || pattern.type !== "ObjectPattern") return pattern;
  const names = new Set(restAccessors);
  return t.objectPattern(
    pattern.properties.map((property) => {
      if (property.type !== "ObjectProperty" || property.value.type !== "Identifier" || !names.has(property.value.name)) {
        return property;
      }
      return t.objectProperty(
        property.key,
        t.assignmentPattern(property.value, t.arrowFunctionExpression([], t.identifier("undefined"))),
        property.computed,
      );
    }),
  );
}

function emitBinding(binding: Binding, env: LEnv, e: Emitter, compactSources: boolean): t.Statement[] {
  switch (binding.kind) {
    case "signal": {
      let init = binding.init ? expr(binding.init, env, e) : t.identifier("undefined");
      if (binding.resolve) init = t.callExpression(e.helper("initialState"), [init]);
      const statement = t.variableDeclaration("const", [
        t.variableDeclarator(
          t.identifier(binding.name),
          t.callExpression(e.helper(compactSources ? "source" : "signal"), [init]),
        ),
      ]);
      env.accessors.add(binding.name);
      if (compactSources) {
        env.sources.add(binding.name);
        e.helper("readSource");
        if (binding.setter) e.helper("writeSource");
      }
      if (binding.setter) env.setters.set(binding.setter, binding.name);
      return [statement];
    }

    case "derived": {
      if (t.isIdentifier(binding.expr)) {
        if (env.functions.has(binding.expr.name)) env.functions.add(binding.name);
        if (env.handlers.has(binding.expr.name)) env.handlers.add(binding.name);
      }
      const key = propsKeyOf(binding.expr, env.propsName, new Set());
      if (key !== null && isHandlerProp(key)) env.handlers.add(binding.name);
      const dependencyDeclarations: t.VariableDeclaration[] = [];
      const dependencyReads: t.CallExpression[] = [];
      for (const [index, dependency] of (binding.dependencies ?? []).entries()) {
        const reader = t.identifier(e.local(`_$memoDep_${binding.name}_${index}`));
        dependencyDeclarations.push(
          t.variableDeclaration("const", [
            t.variableDeclarator(
              reader,
              t.callExpression(e.helper("computed"), [
                t.arrowFunctionExpression([], expr(dependency, env, e) as t.Expression),
              ]),
            ),
          ]),
        );
        dependencyReads.push(t.callExpression(reader, []));
      }
      const captured = binding.argument ? snapshotPrelude(env, [...freeIdentifiers(binding.expr).names].filter(name => env.accessors.has(name)), binding.argument.propSnapshots, e) : { prelude: [], env };
      let body = binding.block ? expr(binding.block, captured.env, e) : expr(binding.expr, captured.env, e);
      if (captured.prelude.length) {
        body = blockOf(body as t.BlockStatement | t.Expression);
        body.body.unshift(...captured.prelude);
      }
      if (dependencyReads.length) {
        if (body.type === "BlockStatement") {
          body.body.unshift(...dependencyReads.map((read) => t.expressionStatement(read)));
        } else {
          body = t.sequenceExpression([...dependencyReads, body]);
        }
      }
      const fn = t.arrowFunctionExpression([], body as t.BlockStatement | t.Expression);
      const args: t.Expression[] = [fn];
      if (binding.projection) {
        env.projections.add(binding.name);
        args.push(t.objectExpression([t.objectProperty(t.identifier("equals"), e.helper("equalPrimitives"))]));
      }
      const value = binding.argument
        ? t.callExpression(e.helper("prepareHookArgument"), [fn,
          thunk(t.arrayExpression(captured.prelude.map((statement) => statement.declarations[0].init as t.Expression))),
          t.booleanLiteral(binding.memoized),
        ])
        : binding.memoized ? t.callExpression(e.helper("computed"), args) : fn;
      env.accessors.add(binding.name);
      return [
        ...dependencyDeclarations,
        t.variableDeclaration("const", [t.variableDeclarator(t.identifier(binding.name), value)]),
      ];
    }

    case "const":
      return [expr(binding.declaration, env, e)];

    case "stable":
      return [
        t.variableDeclaration("const", [
          t.variableDeclarator(
            t.identifier(binding.name),
            t.callExpression(e.helper("stableField"), [thunk(expr(binding.access, env, e))]),
          ),
        ]),
      ];

    case "function": {
      env.functions.add(binding.name);
      if (!env.capturedFunctions.has(binding.name)) {
        const fn = emitImperative(binding.fn, binding.snapshots, binding.propSnapshots, env, e);
        return [t.variableDeclaration("const", [t.variableDeclarator(t.identifier(binding.name), fn)])];
      }
      const snapshots = [...freeIdentifiers(binding.fn).names].filter(name => env.accessors.has(name));
      const captured = snapshotPrelude(env, snapshots, binding.propSnapshots, e);
      const inner = fork(captured.env, [...env.capturedFunctions], [binding.name]);
      const fn = emitImperative(binding.fn, [], [], inner, e);
      const value = t.callExpression(e.helper("prepareHookArgument"), [
        t.arrowFunctionExpression([], t.blockStatement([
          ...captured.prelude,
          t.variableDeclaration("const", [t.variableDeclarator(t.identifier(binding.name), fn)]),
          t.returnStatement(t.identifier(binding.name)),
        ])),
        thunk(t.arrayExpression(captured.prelude.map(statement => statement.declarations[0].init as t.Expression))),
        t.booleanLiteral(true),
      ]);
      env.accessors.add(binding.name);
      return [t.variableDeclaration("const", [t.variableDeclarator(t.identifier(binding.name), value)])];
    }

    case "view-function": {
      // Direct local calls use the live implementation. A render prop handed
      // to another component retains the plain-value convention and marker.
      const implementation = t.identifier(env.viewFunctions.get(binding.name)!);
      const args = t.identifier(e.fresh("_$values"));
      const fn = t.callExpression(e.helper("renderProp"), [
        t.arrowFunctionExpression([t.restElement(args)], t.callExpression(implementation, [thunk(args)])),
      ]);
      return [
        t.variableDeclaration("const", [t.variableDeclarator(implementation, emitViewCallback(binding.callback!, env, e))]),
        t.variableDeclaration("const", [t.variableDeclarator(t.identifier(binding.name), fn)]),
      ];
    }

    case "ref": {
      const init = binding.init ? expr(binding.init, env, e) : t.identifier("undefined");
      return [
        t.variableDeclaration("const", [
          t.variableDeclarator(t.identifier(binding.name), t.callExpression(e.helper("ref"), [init])),
        ]),
      ];
    }

    case "hook": {
      let call: t.CallExpression;
      if (binding.builtin) {
        // A built-in lowers to its runtime helper; each argument crosses as
        // its contract requires (a live accessor, or a value evaluated once).
        const spec = binding.builtin;
        // Arguments past the declared list follow the last declared policy,
        // so a variadic helper like useReactHook(hook, ...args) can say
        // "hook raw, everything after it as accessors".
        const policyAt = (index: number) => spec.args[index] ?? spec.args[spec.args.length - 1] ?? "raw";
        const args = binding.call.arguments.map((arg, index) => {
          const rewritten = expr(arg as t.Expression, env, e);
          if (policyAt(index) === "accessor") return accessor(rewritten, env);
          if (policyAt(index) === "callback" && !t.isFunction(arg) &&
              (depsWithin(arg, env).length || freeIdentifiers(arg, env.propsName).props.size)) {
            const args = t.identifier(e.local("_$args"));
            const forward = t.arrowFunctionExpression([t.restElement(args)], t.callExpression(t.sequenceExpression([t.numericLiteral(0), rewritten]), [t.spreadElement(args)]));
            return t.conditionalExpression(t.binaryExpression("===", rewritten, t.identifier("undefined")), rewritten, forward);
          }
          return rewritten;
        });
        // The hook island lives in the React compatibility entry: only a
        // module that actually islands a hook pays for React.
        const helper = spec.helper === "useReactHook" ? e.compatHelper(spec.helper) : e.helper(spec.helper);
        call = t.callExpression(helper, args);
      } else {
        // Custom hook parameters are accessors, exactly like component props.
        const args = binding.call.arguments.map((arg) => thunk(expr(arg as t.Expression, env, e)));
        call = t.callExpression(t.identifier(binding.hook), args);
      }
      for (const name of binding.accessors) env.accessors.add(name);
      // A call in statement position stays one: the hook runs for its effects
      // and there is no result to name.
      if (!binding.pattern) return [t.expressionStatement(call)];
      return [
        t.variableDeclaration("const", [
          t.variableDeclarator(withRestDefaults(binding.pattern, binding.restAccessors), call),
        ]),
      ];
    }

    case "render-effect":
      // Eager at setup and re-run on change, like the render-phase statement it
      // replaces — not a commit-phase effect, which would land too late for
      // anything reading the result during the same commit.
      return [
        t.expressionStatement(
          t.callExpression(e.helper("effectOwned"), [
            t.arrowFunctionExpression([], t.blockStatement([expr(binding.statement, env, e)])),
          ]),
        ),
      ];

    case "raw":
      return [expr(binding.statement, env, e)];
  }
}

function emitEffect(effect: EffectIR, env: LEnv, e: Emitter, bindings: Binding[]): t.Statement {
  // A captured helper is read untracked for identity. Track its data separately,
  // including helpers declared after the effect, without subscribing to handlers.
  const data = new Set<string>();
  const props = new Set<string>();
  const visited = new Set<string>();
  const follow = (node: t.Node, capture = false): void => {
    const free = freeIdentifiers(node, env.propsName);
    for (const name of free.names) {
      if (visited.has(name)) continue;
      visited.add(name);
      const binding = bindings.find(binding => (binding.kind === "function" || binding.kind === "derived") && binding.name === name);
      if (binding?.kind === "function") follow(binding.fn, true);
      else if (binding?.kind === "derived" && env.functions.has(name)) follow(binding.expr, true);
      else if (capture && env.accessors.has(name) && !env.handlers.has(name)) data.add(name);
    }
    if (capture) for (const name of free.props) if (!isHandlerProp(name)) props.add(name);
  };
  if (effect.timing === "tracked") follow(effect.body);
  const tracking = [
    ...[...data].map(name => t.expressionStatement(expr(t.identifier(name), env, e))),
    ...[...props].map(name => t.expressionStatement(expr(t.memberExpression(t.identifier(env.propsName!), propKey(name), propKey(name).type === "StringLiteral"), env, e))),
  ];
  const snapshots = [...new Set([...effect.snapshots,
    ...[...freeIdentifiers(effect.body).names].filter(name => env.capturedFunctions.has(name) && env.accessors.has(name)),
  ])];
  const { prelude, env: inner } = snapshotPrelude(env, snapshots, effect.propSnapshots, e, true);
  const call = effect.helper ? (effect.body as t.CallExpression) : null;
  const body = blockOf(
    call
      ? t.callExpression(e.helper(effect.helper!), call.arguments.map((arg) => expr(arg as t.Expression, inner, e)))
      : (expr(effect.body as t.Node, inner, e) as t.BlockStatement | t.Expression),
  );
  body.body.unshift(...tracking, ...prelude);
  const fn = t.arrowFunctionExpression([], body, effect.async);
  const helper = `${effect.phase}Effect`;
  const args: t.Expression[] = [fn, t.booleanLiteral(effect.timing === "tracked")];
  if (effect.dependencies?.length) {
    args.push(
      t.arrayExpression(
        effect.dependencies.map((dependency) =>
          t.arrowFunctionExpression([], expr(dependency, env, e) as t.Expression),
        ),
      ),
    );
  }
  return t.expressionStatement(
    t.callExpression(e.helper(helper), args),
  );
}

/* ------------------------------------------------------------------ */
/* View                                                                */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Template compilation                                                */
/* ------------------------------------------------------------------ */

/**
 * `<form action={fn}>` and `<button formAction={fn}>` name an Action, not a
 * URL. The compiler knows both statically, so the runtime helper is linked only
 * by an application that actually has one.
 */
function isFormActionProp(tag: string, name: string): boolean {
  if (name === "action") return tag === "form";
  return name === "formAction" && (tag === "button" || tag === "input");
}

function escapeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

type TplOp =
  | { kind: "bind"; path: number[]; name: string; value: t.Expression }
  | { kind: "set"; path: number[]; name: string; value: t.Expression }
  | { kind: "event"; path: number[]; event: string; reactName: string; capture: boolean; handler: t.Expression }
  | { kind: "ref"; path: number[]; value: t.Expression; reactive: boolean }
  | { kind: "formAction"; path: number[]; name: string; value: t.Expression }
  | { kind: "spread"; path: number[]; segments: t.Expression[]; children: boolean; explicitChildren: boolean }
  | {
      kind: "insert";
      path: number[];
      value: t.Expression;
      soleChild?: boolean;
      bind?: boolean;
      deps?: string[];
    };

/** Fragments are transparent for child-shape decisions. */
function flattenChildren(children: View[]): View[] {
  return children.flatMap((child) => (child.kind === "fragment" ? flattenChildren(child.children) : [child]));
}

/** React's `props.children` is definitely non-null without evaluating a dynamic child. */
function hasDefiniteExplicitChildren(children: View[]): boolean {
  if (children.length !== 1) return children.length > 0;
  const child = children[0];
  if (child.kind === "scope") return hasDefiniteExplicitChildren([child.body]);
  return child.kind !== "dynamic" && child.kind !== "when" && child.kind !== "match";
}

function isMarkerChild(view: View): boolean {
  return view.kind !== "text" && view.kind !== "element";
}

/**
 * A view that materializes lazily — the runtime calls it, so it claims server
 * markup at its own position rather than during array construction. A scope
 * wrapper is whatever it wraps: it runs once, at the moment the view it
 * carries would have been built.
 */
function isSlotView(view: View): boolean {
  if (view.kind === "scope") return isSlotView(view.body);
  return (
    view.kind === "when" ||
    view.kind === "match" ||
    view.kind === "each" ||
    view.kind === "dispatch" ||
    (view.kind === "dynamic" && view.reactive)
  );
}

/** Exact static dependency vector available for safe scalar-sink fusion. */
function scalarSinkDeps(view: View): string[] | undefined {
  return view.kind === "dynamic" && view.reactive && view.deps.length ? [...view.deps].sort() : undefined;
}

interface TplPlan {
  html: string[];
  ops: TplOp[];
  /** Slots emitted so far, which numbers this template's hydration markers. */
  slots: number;
}

/** A literal the serializer can place directly in the HTML string. */
function staticAttrText(value: t.Expression): string | boolean | null | undefined {
  switch (value.type) {
    case "StringLiteral":
      return value.value;
    case "NumericLiteral":
      return String(value.value);
    case "BooleanLiteral":
      // `false` is returned rather than folded into "omit it", because an
      // enumerated attribute has to write the word: a missing `spellcheck`
      // inherits from the parent where `spellcheck="false"` does not.
      return value.value;
    case "NullLiteral":
      return undefined;
    default:
      return null; // not serializable; set at bind time
  }
}

/**
 * Serializes an element view into static HTML plus a list of bind-time
 * operations addressed by childNodes paths. Returns null when the tree cannot
 * be templated: an svg-namespace root, or nesting the HTML parser would
 * restructure (`<table><tr>`), both fall back to the builder path.
 */
function planElement(view: View & { kind: "element" }, env: LEnv, e: Emitter): TplPlan | null {
  const plan: TplPlan = { html: [], ops: [], slots: 0 };
  if (!serializeElement(view, [], plan, env, e)) return null;
  return plan;
}

/**
 * The function bound to an element or passed to a component for an `on*`
 * prop. A literal is compiled as an imperative callback; a selection such as
 * `flip ? b : a` is re-read on every event, so a state change picks the new
 * handler without re-binding, as React's re-render would.
 */
function emitHandler(prop: PropIR, env: LEnv, e: Emitter): t.Expression {
  if (prop.value.type === "ArrowFunctionExpression" || prop.value.type === "FunctionExpression") {
    return emitImperative(prop.value, prop.snapshots, prop.propSnapshots, env, e);
  }
  const selection = expr(prop.value, env, e);
  if (e.preparing || (prop.value.type === "Identifier" && !env.accessors.has(prop.value.name)) || !prop.deps.length) return selection;
  const args = t.identifier(e.local("_$args"));
  return t.arrowFunctionExpression(
    [t.restElement(args)],
    t.optionalCallExpression(selection, [t.spreadElement(args)], true),
  );
}

function serializeElement(
  view: View & { kind: "element" },
  path: number[],
  plan: TplPlan,
  env: LEnv,
  e: Emitter,
): boolean {
  if (view.namespace === "svg") return false;
  plan.html.push(`<${view.tag}`);

  // A spread cannot join the static attribute text: its keys are unknown until
  // runtime and merge with the static props in source order (later-wins). The
  // template keeps the bare tag — hydration compares structure, not attributes
  // — and one runtime op reconciles the whole merged set on the claimed or
  // freshly cloned node. Ref, event and controlled-value keys route through
  // their existing paths inside that op.
  if (view.props.some((prop) => prop.spread)) {
    for (const prop of view.props) {
      if (prop.spread) continue;
      if (prop.jsxView) {
        plan.ops.push({ kind: "set", path, name: prop.name, value: thunk(emitView(prop.jsxView, env, e)) });
        continue;
      }
      if (prop.name === "suppressHydrationWarning") {
        if (e.hydratable && staticAttrText(prop.value) === true) plan.html.push(` ${SUPPRESS_HYDRATION_ATTR}=""`);
        continue;
      }
      if (isFormActionProp(view.tag, prop.name) && staticAttrText(prop.value) === null) {
        plan.html.push(` ${prop.name.toLowerCase()}="${escapeAttr(FORM_ACTION_SENTINEL)}"`);
        plan.ops.push({ kind: "formAction", path, name: prop.name, value: thunk(expr(prop.value, env, e)) });
      }
    }
    const segments = emitSpreadSegments(view.props, env, e, false, (prop) =>
      !!prop.jsxView ||
      prop.name === "suppressHydrationWarning" ||
      (isFormActionProp(view.tag, prop.name) && staticAttrText(prop.value) === null),
    );
    plan.ops.push({
      kind: "spread",
      path,
      segments,
      children: view.children.length === 0,
      explicitChildren: hasDefiniteExplicitChildren(view.children),
    });
    plan.html.push(">");
    return serializeElementChildren(view, path, plan, env, e);
  }

  for (const prop of view.props) {
    if (prop.jsxView) {
      plan.ops.push({ kind: "set", path, name: prop.name, value: thunk(emitView(prop.jsxView, env, e)) });
      continue;
    }
    if (prop.name === "ref") {
      plan.ops.push({ kind: "ref", path, value: expr(prop.value, env, e),
        reactive: prop.value.type === "Identifier" && env.accessors.has(prop.value.name) });
      continue;
    }
    if (isFormActionProp(view.tag, prop.name) && staticAttrText(prop.value) === null) {
      // Markup gets a sentinel so a submit before the Action is attached throws
      // instead of navigating away; the runtime intercepts submit long before
      // the sentinel could ever run.
      plan.html.push(` ${prop.name.toLowerCase()}="${escapeAttr(FORM_ACTION_SENTINEL)}"`);
      plan.ops.push({ kind: "formAction", path, name: prop.name, value: thunk(expr(prop.value, env, e)) });
      continue;
    }
    if (prop.handler) {
      const event = reactEventName(prop.name);
      if (event) {
        plan.ops.push({ kind: "event", path, event: event.type, reactName: prop.name, capture: event.capture, handler: emitHandler(prop, env, e) });
        continue;
      }
    }
    if (prop.dynamic) {
      plan.ops.push({ kind: "bind", path, name: prop.name, value: accessor(expr(prop.value, env, e), env) });
      continue;
    }
    // Resolve the alias before deciding property-or-attribute: `defaultValue`
    // is React's spelling of `value`, and `value` is a property on the elements
    // whose markup carries it as text rather than as an attribute.
    // `suppressHydrationWarning` is the developer saying a divergence here is
    // intended. It is written into the template under a private name that
    // `template()` records and strips, so hydration can read it while neither
    // the server's markup nor the client's DOM carries it.
    if (prop.name === "suppressHydrationWarning") {
      // Only a build that will hydrate has anything to suppress, so a
      // client-only one carries no marker and nothing to strip.
      if (e.hydratable && staticAttrText(prop.value) === true) plan.html.push(` ${SUPPRESS_HYDRATION_ATTR}=""`);
      continue;
    }
    // Any other prop React gives meaning to is never an attribute, and baking
    // it into the template is how this one came to be both rendered and
    // ignored.
    if (RESERVED_PROPS.has(prop.name)) continue;
    // Raw HTML is a runtime write, not template text: escaping it here would
    // defeat the one prop whose whole purpose is to go in unescaped.
    if (prop.name === "dangerouslySetInnerHTML") {
      plan.ops.push({ kind: "set", path, name: prop.name, value: expr(prop.value, env, e) });
      continue;
    }
    const named = attributeName(prop.name);
    const literal = staticAttrText(prop.value);
    // `defaultValue` and `defaultChecked` name the element's initial
    // *attribute*, and resolving the alias before this decision turned them
    // into the `value`/`checked` properties instead — after which
    // `form.reset()`, which restores what the markup said, emptied the field.
    // `<select>` and `<textarea>` are the exceptions, because their default is
    // not an attribute at all: one picks an option and the other is text. Both
    // keep the React spelling so the runtime can tell a default from a value.
    const isDefault = DEFAULT_PROPS.has(prop.name);
    const property = isDefault ? view.tag === "select" || view.tag === "textarea" : PROPERTY_PROPS.has(named);
    if (literal === null || property || prop.name === "style") {
      plan.ops.push({ kind: "set", path, name: isDefault ? prop.name : named, value: expr(prop.value, env, e) });
      continue;
    }
    if (literal === undefined) continue;
    if (literal === false && !ENUMERATED_ATTRIBUTES.has(prop.name) && !/^(data|aria)-/.test(named)) continue;
    // A literal baked into the template never passes the runtime's guards, so
    // the same two rules apply here: a handler-shaped name is not written at
    // all, and a script-bearing URL is neutralized.
    if (isEventAttributeName(prop.name) && !reactEventName(prop.name)) continue;
    const attr = named;
    // The same three rules `setProp` applies, because a literal baked into the
    // template never reaches it: an enumerated attribute carries the word, a
    // `data-`/`aria-` boolean carries the word, a known boolean carries its
    // presence, and any other boolean-valued prop is not written at all.
    if (literal === true || literal === false) {
      if (ENUMERATED_ATTRIBUTES.has(prop.name) || /^(data|aria)-/.test(attr)) {
        plan.html.push(` ${attr}="${literal}"`);
      } else if (literal === true && BOOLEAN_ATTRIBUTES.has(prop.name)) {
        plan.html.push(` ${attr}=""`);
      }
      continue;
    }
    plan.html.push(` ${attr}="${escapeAttr(sanitizeUrlAttribute(prop.name, literal))}"`);
  }

  plan.html.push(">");
  return serializeElementChildren(view, path, plan, env, e);
}

/** The children half of `serializeElement`, shared by the static and spread prop paths. */
function serializeElementChildren(
  view: View & { kind: "element" },
  path: number[],
  plan: TplPlan,
  env: LEnv,
  e: Emitter,
): boolean {
  if (VOID_ELEMENTS.has(view.tag)) return true;

  // A dynamic slot that is its element's only child needs no marker: insert
  // appends at the end, and the text fast-path binds the sole text node.
  const flat = flattenChildren(view.children);
  if (flat.length === 1 && isMarkerChild(flat[0])) {
    const value = emitView(flat[0], env, e);
    plan.ops.push({
      kind: "insert",
      path,
      value,
      soleChild: true,
      bind: isAccessorExpression(value, env),
      deps: scalarSinkDeps(flat[0]),
    });
    plan.html.push(`</${view.tag}>`);
    return true;
  }

  let index = 0;
  let lastWasText = false;
  const walkChildren = (children: View[]): boolean => {
    for (const child of children) {
      switch (child.kind) {
        case "text":
          if (parserFostersText(view.tag)) return false;
          plan.html.push(escapeText(child.value));
          // Adjacent source texts parse as one node; count once.
          if (!lastWasText) index++;
          lastWasText = true;
          break;
        case "fragment":
          if (!walkChildren(child.children)) return false;
          break;
        case "element":
          if (parserRestructures(view.tag, child.tag)) return false;
          if (!serializeElement(child, [...path, index], plan, env, e)) return false;
          index++;
          lastWasText = false;
          break;
        default: {
          // Dynamic content anchors to a comment marker baked into the shape.
          // Under `hydratable` the marker is numbered, which is what lets a
          // hydrating client tell its own anchors apart from server-rendered
          // content when it lifts that content back out — see `claim` in the
          // runtime. Unnumbered otherwise, so an app that never hydrates pays
          // nothing for the distinction.
          plan.html.push(e.hydratable ? `<!--${plan.slots++}-->` : "<!---->");
          const value = emitView(child, env, e);
          plan.ops.push({
            kind: "insert",
            path: [...path, index],
            value,
            bind: isAccessorExpression(value, env),
            deps: scalarSinkDeps(child),
          });
          index++;
          lastWasText = false;
        }
      }
    }
    return true;
  };
  if (!walkChildren(view.children)) return false;

  plan.html.push(`</${view.tag}>`);
  return true;
}

/** Share the formatter call site across projected sinks without capturing its value. */
function textBindingArgs(
  parent: t.Expression,
  value: t.Expression,
  marker: t.Expression | undefined,
  env: LEnv,
): t.Expression[] {
  const args = [parent, value, ...(marker ? [marker] : [])];
  if (value.type !== "ArrowFunctionExpression" || value.body.type !== "CallExpression") return args;
  const call = value.body;
  const argument = call.arguments[0];
  if (
    call.callee.type !== "Identifier" ||
    call.callee.name === "eval" ||
    call.arguments.length !== 1 ||
    argument?.type !== "CallExpression" ||
    argument.arguments.length !== 0 ||
    argument.callee.type !== "Identifier" ||
    !env.projections.has(argument.callee.name)
  ) {
    return args;
  }
  return [parent, argument.callee, marker ?? t.unaryExpression("void", t.numericLiteral(0)), thunk(call.callee)];
}

/** Turns a plan into `(() => { const _r = _$tmplN(); ...ops; return _r; })()`. */
function emitTemplate(plan: TplPlan, env: LEnv, e: Emitter, host?: t.Identifier): t.Expression {
  const statements: t.Statement[] = [];
  const locals = new Map<string, t.Identifier>();
  const root = t.identifier(e.local("_$r"));
  statements.push(
    t.variableDeclaration("const", [t.variableDeclarator(root, host
      ? t.callExpression(e.helper("mountTemplate"), [host, t.callExpression(e.template(plan.html.join("")), [])])
      : t.callExpression(e.template(plan.html.join("")), []))]),
  );

  const nodeRef = (path: number[]): t.Identifier => {
    if (!path.length) return root;
    const key = path.join(".");
    const cached = locals.get(key);
    if (cached) return cached;
    const parent = nodeRef(path.slice(0, -1));
    const childIndex = path[path.length - 1];
    let expression: t.Expression | null = null;
    let expressionIndex = 0;

    // Reuse the nearest already-pinned previous sibling when possible. DOM
    // childNodes is a live NodeList, so retaining `parent.childNodes[index]`
    // paths on every mounted instance also retains collection wrappers. Static
    // template shape makes firstChild/nextSibling traversal sufficient.
    for (let index = childIndex - 1; index >= 0; index--) {
      const sibling = locals.get([...path.slice(0, -1), index].join("."));
      if (!sibling) continue;
      expression = t.memberExpression(sibling, t.identifier("nextSibling"));
      expressionIndex = index + 1;
      break;
    }
    if (!expression) {
      expression = t.memberExpression(parent, t.identifier("firstChild"));
      expressionIndex = 0;
    }
    while (expressionIndex < childIndex) {
      expression = t.memberExpression(expression, t.identifier("nextSibling"));
      expressionIndex++;
    }

    const id = t.identifier(e.local(`_$n${locals.size}`));
    statements.push(
      t.variableDeclaration("const", [
        t.variableDeclarator(id, expression),
      ]),
    );
    locals.set(key, id);
    return id;
  };

  // Resolve every node reference before any op runs: an insert shifts sibling
  // positions, so later paths must be pinned to the pristine clone.
  for (const op of plan.ops) {
    nodeRef(op.path);
    if (op.kind === "insert" && !op.soleChild) nodeRef(op.path.slice(0, -1));
  }

  const pathKey = (path: number[]) => path.join(".");
  const watchedChildPaths = new Set<string>();
  for (const op of plan.ops) {
    if (op.kind !== "spread" || op.children || op.explicitChildren) continue;
    watchedChildPaths.add(pathKey(op.path));
    // Publish every watched host before any fused child effect is created: a
    // fused run may span sibling hosts whose spread ops occur on either side
    // of the run's first insert.
    statements.push(
      t.expressionStatement(t.callExpression(e.helper("watchChildProps"), [nodeRef(op.path)])),
    );
  }

  type InsertOp = Extract<TplOp, { kind: "insert" }>;
  // Fuse only *runs*: consecutive same-dependency inserts, where any other
  // insert breaks the run. A global grouping moved a later slot's evaluation to
  // the first member's position, and hydration claims server text in
  // evaluation order — so a differently-dependent slot sitting between two
  // fused ones made the claims walk the document out of order, and the row
  // mismatched on markup that was correct. Non-insert ops (attribute binds,
  // events, refs) claim nothing and do not break a run.
  const fusedAt = new Map<number, InsertOp[]>();
  const fusedRest = new Set<number>();
  {
    let run: Array<{ index: number; op: InsertOp }> = [];
    let runKey: string | null = null;
    const close = () => {
      if (run.length >= 2) {
        fusedAt.set(run[0].index, run.map((entry) => entry.op));
        for (let at = 1; at < run.length; at++) fusedRest.add(run[at].index);
      }
      run = [];
      runKey = null;
    };
    for (let index = 0; index < plan.ops.length; index++) {
      const op = plan.ops[index];
      if (op.kind !== "insert") continue;
      const parentPath = op.soleChild ? op.path : op.path.slice(0, -1);
      if (watchedChildPaths.has(pathKey(parentPath))) {
        // Raw-HTML coordination adds a parent-local dependency. Folding two
        // watched parents into one effect would let either parent's ownership
        // change re-evaluate the other's child.
        close();
        continue;
      }
      const key = op.bind && op.deps?.length ? op.deps.join("\u0000") : null;
      if (key === null || key !== runKey) close();
      if (key !== null) {
        run.push({ index, op });
        runKey = key;
      }
    }
    close();
  }

  // A ref attaches after everything inside its element, matching React's
  // commit traversal (a host node completes after its subtree).
  const isWithin = (outer: number[], inner: number[]) =>
    inner.length >= outer.length && outer.every((step, index) => inner[index] === step);
  const refsAfter = new Map<number, t.Statement[]>();
  const flushRefs = (opIndex: number) => {
    const deferred = refsAfter.get(opIndex);
    if (deferred) statements.push(...deferred);
  };

  let fusedSlot = 0;
  for (let opIndex = 0; opIndex < plan.ops.length; opIndex++) {
    flushRefs(opIndex - 1);
    const op = plan.ops[opIndex];
    const fused = fusedAt.get(opIndex);
    if (fused) {
      const currents = fused.map(() => t.identifier(e.local(`_$s${fusedSlot++}`)));
      statements.push(
        t.variableDeclaration(
          "let",
          currents.map((current) => t.variableDeclarator(current, t.nullLiteral())),
        ),
      );
      const updates = fused.map((sink, index) => {
        const parent = sink.soleChild ? nodeRef(sink.path) : nodeRef(sink.path.slice(0, -1));
        const next =
          sink.value.type === "ArrowFunctionExpression" &&
          sink.value.params.length === 0 &&
          sink.value.body.type !== "BlockStatement"
            ? sink.value.body
            : t.callExpression(sink.value, []);
        const args: t.Expression[] = [
          parent,
          currents[index],
          next,
        ];
        if (!sink.soleChild) args.push(nodeRef(sink.path));
        return t.expressionStatement(
          t.assignmentExpression(
            "=",
            currents[index],
            t.callExpression(e.helper("updateChild"), args),
          ),
        );
      });
      statements.push(
        t.expressionStatement(
          t.callExpression(e.helper("effectOwned"), [t.arrowFunctionExpression([], t.blockStatement(updates))]),
        ),
      );
      continue;
    }
    if (fusedRest.has(opIndex)) continue;
    switch (op.kind) {
      case "bind":
        statements.push(
          t.expressionStatement(
            t.callExpression(e.helper("bindProp"), [nodeRef(op.path), t.stringLiteral(op.name), op.value]),
          ),
        );
        break;
      case "set":
        statements.push(
          t.expressionStatement(
            t.callExpression(e.helper("applyProp"), [nodeRef(op.path), t.stringLiteral(op.name), op.value]),
          ),
        );
        break;
      case "event":
        statements.push(
          t.expressionStatement(
            DELEGATABLE_EVENTS.has(op.event)
              ? t.callExpression(e.helper("delegate"), [
                  nodeRef(op.path),
                  t.stringLiteral(op.event),
                  op.handler,
                  t.stringLiteral(op.reactName),
                  t.booleanLiteral(op.capture),
                ])
              : t.callExpression(e.helper("listen"), [
                  nodeRef(op.path),
                  t.stringLiteral(op.event),
                  op.handler,
                  t.booleanLiteral(op.capture),
                  t.stringLiteral(op.reactName),
                ]),
          ),
        );
        break;
      case "formAction":
        statements.push(
          t.expressionStatement(
            t.callExpression(e.helper("formAction"), [nodeRef(op.path), t.stringLiteral(op.name), op.value]),
          ),
        );
        break;
      case "spread": {
        const watchChildren = !op.children && !op.explicitChildren;
        const statement = t.expressionStatement(
          t.callExpression(e.helper("spreadProps"), [
            nodeRef(op.path),
            t.arrayExpression(op.segments),
            t.booleanLiteral(op.children),
            t.booleanLiteral(op.explicitChildren),
          ]),
        );
        // A dynamic explicit child publishes its current presence before the
        // spread validates raw HTML. Creation order also preserves that fact
        // on later updates when both depend on the same source.
        let last = opIndex;
        if (watchChildren) {
          for (let index = opIndex + 1; index < plan.ops.length; index++) {
            if (isWithin(op.path, plan.ops[index].path)) last = index;
          }
        }
        if (last === opIndex) statements.push(statement);
        else refsAfter.set(last, [statement, ...(refsAfter.get(last) || [])]);
        break;
      }
      case "ref": {
        const statement = t.expressionStatement(
          t.callExpression(e.helper(op.reactive ? "bindRef" : "applyRef"), [nodeRef(op.path), op.reactive ? thunk(op.value) : op.value]),
        );
        let last = opIndex;
        for (let index = opIndex + 1; index < plan.ops.length; index++) {
          if (isWithin(op.path, plan.ops[index].path)) last = index;
        }
        if (last === opIndex) statements.push(statement);
        else refsAfter.set(last, [...(refsAfter.get(last) || []), statement]);
        break;
      }
      case "insert": {
        if (op.soleChild) {
          statements.push(
            t.expressionStatement(
              t.callExpression(
                e.helper(op.bind ? "bindText" : "insert"),
                op.bind ? textBindingArgs(nodeRef(op.path), op.value, undefined, env) : [nodeRef(op.path), op.value],
              ),
            ),
          );
          break;
        }
        const marker = nodeRef(op.path);
        const parent = nodeRef(op.path.slice(0, -1));
        statements.push(
          t.expressionStatement(
            t.callExpression(
              e.helper(op.bind ? "bindText" : "insert"),
              op.bind ? textBindingArgs(parent, op.value, marker, env) : [parent, op.value, marker],
            ),
          ),
        );
        break;
      }
    }
  }

  flushRefs(plan.ops.length - 1);
  statements.push(t.returnStatement(root));
  return t.callExpression(t.arrowFunctionExpression([], t.blockStatement(statements)), []);
}

/**
 * A prop of the shape `rowKey === sharedAccessor` (either side) inside a keyed
 * list. Returns the shared accessor's name and the row-side key expression.
 */
function matchSelectorProp(prop: PropIR, env: LEnv): { source: string; key: t.Expression } | null {
  if (!env.rowScope || !prop.cutoff) return null;
  const value = prop.value;
  if (value.type !== "BinaryExpression" || value.operator !== "===") return null;
  const sides = [value.left, value.right] as [t.Expression | t.PrivateName, t.Expression];
  for (let i = 0; i < 2; i++) {
    const shared = sides[i];
    const rowSide = sides[1 - i];
    if (shared.type !== "Identifier" || !env.accessors.has(shared.name) || env.rowScope.has(shared.name)) continue;
    const rowDeps = rowSide.type === "PrivateName" ? [] : depsWithin(rowSide, env);
    if (rowSide.type === "PrivateName") continue;
    if (!rowDeps.every((name) => env.rowScope!.has(name)) || !rowDeps.length) continue;
    return { source: shared.name, key: rowSide as t.Expression };
  }
  return null;
}

/** Accessor names an expression reads, per the lowering env. */
function depsWithin(node: t.Node, env: LEnv): string[] {
  const names: string[] = [];
  const visit = (current: t.Node | null | undefined) => {
    if (!current) return;
    if (current.type === "Identifier" && env.accessors.has(current.name)) names.push(current.name);
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[current.type] || []) {
      const child = (current as any)[key];
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  };
  visit(node);
  return names;
}

/** Shared signals compared against row keys anywhere in a list body. */
function collectSelectorSources(view: View, env: LEnv): string[] {
  const sources = new Set<string>();
  const walk = (current: View) => {
    if ("props" in current && Array.isArray(current.props)) {
      for (const prop of current.props) {
        const match = matchSelectorProp(prop, env);
        if (match) sources.add(match.source);
      }
    }
    if ("children" in current && Array.isArray(current.children)) current.children.forEach(walk);
    if (current.kind === "when") {
      walk(current.consequent);
      if (current.alternate) walk(current.alternate);
    }
    if (current.kind === "match") {
      for (const entry of current.cases) walk(entry.body);
      if (current.fallback) walk(current.fallback.body);
    }
    if (current.kind === "each") walk(current.body);
    if (current.kind === "scope") walk(current.body);
  };
  walk(view);
  return [...sources];
}

/** A view that is a foreign React component (island) or fragments/text around them. */
function isForeignComponentView(view: View): boolean {
  if (view.kind === "component") return !!view.island;
  if (view.kind === "fragment") return view.children.every(isForeignComponentView);
  // A conditional between foreign branches is still foreign: React owns the
  // whole slot, including whether it is there at all.
  if (view.kind === "when") {
    return (
      isForeignComponentView(view.consequent) &&
      (!view.alternate || isForeignComponentView(view.alternate) || isEmptyView(view.alternate))
    );
  }
  return false;
}

/** A branch that renders nothing: the `: null` of a presence conditional. */
function isEmptyView(view: View): boolean {
  return (
    view.kind === "dynamic" &&
    (view.expr.type === "NullLiteral" || (view.expr.type === "Identifier" && view.expr.name === "undefined"))
  );
}

function propKey(name: string): t.Identifier | t.StringLiteral {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? t.identifier(name) : t.stringLiteral(name);
}

function emitProp(prop: PropIR, env: LEnv, e: Emitter, compactInput = false, island = false): t.ObjectProperty | t.ObjectMethod {
  // Native event wrappers keep one identity even when their bodies read state.
  if ((compactInput || island) && !e.preparing && prop.handler && prop.deps.length && !t.isFunction(prop.value) &&
      !(t.isIdentifier(prop.value) && env.functions.has(prop.value.name) && !env.accessors.has(prop.value.name))) {
    return t.objectMethod("get", propKey(prop.name), [], t.blockStatement([t.returnStatement(expr(prop.value, env, e))]));
  }
  if (prop.name === "ref" && (e.preparing || (!compactInput && !island))) {
    const value = t.isFunctionExpression(prop.value) || t.isArrowFunctionExpression(prop.value)
      ? emitImperative(prop.value, prop.snapshots, prop.propSnapshots, env, e) : expr(prop.value, env, e);
    return !e.preparing && prop.value.type === "Identifier" && env.accessors.has(prop.value.name)
      ? t.objectMethod("get", propKey(prop.name), [], t.blockStatement([t.returnStatement(value)]))
      : t.objectProperty(propKey(prop.name), value);
  }
  let value: t.Expression;
  if (prop.jsxView) {
    // A JSX-valued prop is a view, not data: wrapped so a React island can
    // tell it from a plain array/object prop and compose it as an element.
    return t.objectProperty(
      propKey(prop.name),
      t.callExpression(e.helper("jsxProp"), [thunk(emitView(prop.jsxView, env, e))]),
    );
  }
  if (prop.renderProp) {
    // A render prop crosses as a function value behind the accessor protocol:
    // a compiled callee reads it through readInput and calls it; a React
    // island unwraps to the marked function and re-wraps it into an
    // element-producing callback (see toReactElement). An island's `children`
    // skips the thunk — React's children position never goes through
    // readInput, so the marked function must arrive bare for the seam to
    // recognize function-as-children.
    const marked = t.callExpression(e.helper("renderProp"), [emitViewCallback(prop.renderProp, env, e)]);
    return t.objectProperty(propKey(prop.name), island && prop.name === "children" ? marked : thunk(marked));
  }
  if (prop.handler) {
    value = emitHandler(prop, env, e);
    // A function-valued prop is data to the child, read through readInput():
    // it crosses as an accessor yielding the function itself.
    if (prop.functionValue) value = thunk(value);
  } else if (prop.dynamic) {
    const match = env.selectors ? matchSelectorProp(prop, env) : null;
    const selectorId = match ? env.selectors!.get(match.source) : undefined;
    if (match && selectorId) {
      value = thunk(t.callExpression(selectorId, [expr(match.key, env, e)]));
    } else if (
      prop.value.type === "Identifier" &&
      compactInput &&
      (env.sources.has(prop.value.name) || env.inputs.has(prop.value.name))
    ) {
      // Native component inputs use readInput(), so an already-reactive source
      // can cross directly instead of being wrapped in one accessor closure.
      value = t.identifier(prop.value.name);
    } else {
      const rewritten = accessor(expr(prop.value, env, e), env);
      value = prop.cutoff ? t.callExpression(e.helper("computed"), [rewritten]) : rewritten;
    }
  } else {
    value = expr(prop.value, env, e);
  }
  return t.objectProperty(propKey(prop.name), value);
}

function emitChildren(children: View[], env: LEnv, e: Emitter): t.Expression[] {
  return children.map((child) => emitView(child, env, e));
}

/**
 * The ordered segment list a spread-carrying prop set merges from: runs of
 * static props become record objects (each value in the compiled input
 * convention emitProp establishes), a `record` spread forwards the remainder
 * record itself, and an `expr` spread becomes a thunk snapshotted per read.
 * Source order is preserved, which is what gives React's later-wins merge.
 */
function emitSpreadSegments(
  props: PropIR[],
  env: LEnv,
  e: Emitter,
  compactInput: boolean,
  skip?: (prop: PropIR) => boolean,
  island = false,
): t.Expression[] {
  const segments: t.Expression[] = [];
  let current: Array<t.ObjectProperty | t.ObjectMethod> = [];
  const flush = () => {
    if (current.length) {
      segments.push(t.objectExpression(current));
      current = [];
    }
  };
  for (const prop of props) {
    if (skip?.(prop)) continue;
    if (prop.spread) {
      flush();
      segments.push(prop.spread === "record" ? (prop.value as t.Expression) : thunk(expr(prop.value, env, e)));
      continue;
    }
    current.push(emitProp(prop, env, e, compactInput, island));
  }
  flush();
  return segments;
}

/**
 * Evaluation order is claim order under hydration, same as the provider case:
 * an eager child — a template, a compiled component call — built during array
 * construction would claim the server's markup ahead of a lazy slot written
 * before it (found by the store's /expand page once its sibling call compiled
 * direct instead of islanding). Children after the first slot become slots
 * themselves, so materialization claims in document order. Islands stay eager:
 * they position through their own host mount.
 */
function deferEagerAfterSlot(views: View[], children: t.Expression[]): t.Expression[] {
  const isSlot = isSlotView;
  const lazyAt = views.findIndex(isSlot);
  if (lazyAt === -1) return children;
  return children.map((child, index) => {
    if (index <= lazyAt) return child;
    const view = views[index];
    if (isSlot(view) || (view.kind === "component" && (view.island || !!view.runtime))) return child;
    return thunk(child);
  });
}

/** The prepared backend emits values and instance boundaries, never DOM operations. */
function emitPreparedView(view: View, env: LEnv, e: Emitter): t.Expression {
  const children = (views: View[]) => t.arrayExpression(views.map((child) => emitView(child, env, e)));
  const branch = (bindings: BranchBinding[] | undefined, body: View) => {
    const scoped = scopeDeclarations(bindings ?? [], env, e);
    const value = emitView(body, scoped.env, e);
    return scoped.declarations.length
      ? t.callExpression(t.arrowFunctionExpression([], t.blockStatement([...scoped.declarations, t.returnStatement(value)])), [])
      : value;
  };
  const node = (kind: string, target: t.Expression, props: PropIR[], views?: View[]) => {
    return t.callExpression(e.helper("preparedView"), [
      t.stringLiteral(kind), target, t.arrayExpression(emitSpreadSegments(props, env, e, false)),
      ...(views ? [children(views)] : []),
    ]);
  };
  switch (view.kind) {
    case "text": return t.stringLiteral(view.value);
    case "dynamic": {
      if (view.localHelper && t.isCallExpression(view.expr) && t.isIdentifier(view.expr.callee)) {
        return t.callExpression(t.identifier(env.viewFunctions.get(view.expr.callee.name)!), [
          thunk(t.arrayExpression(view.expr.arguments.map((arg) => expr(arg, env, e)) as t.Expression[])),
        ]);
      }
      return expr(view.expr, env, e);
    }
    case "fragment": return children(view.children);
    case "element": return node("element", t.stringLiteral(view.tag), view.props, view.children);
    case "component": {
      const name = t.isIdentifier(view.target) ? view.target.name : null;
      const foreign = view.island || (name && e.bailouts.has(name));
      if (view.runtime) return node("runtime", t.stringLiteral(view.runtime), view.props, view.children);
      const target = view.rawImport ? e.requireRawImport(view.rawImport.source, view.rawImport.exported) : view.target;
      return node(foreign ? "foreign" : "component", target, view.props, view.children);
    }
    case "dispatch": return node("foreign", expr(view.tag, env, e), view.props, view.children);
    case "provider": return t.callExpression(e.helper("preparedView"), [
      t.stringLiteral("provider"), expr(view.context, env, e),
      t.arrayExpression([t.objectExpression([t.objectProperty(t.identifier("value"), thunk(expr(view.value, env, e)))])]), children(view.children),
    ]);
    case "callback": return t.callExpression(e.helper("renderProp"), [emitViewCallback(view.callback, env, e)]);
    case "scope": return branch(view.bindings, view.body);
    case "when": return view.logical
      ? t.logicalExpression("&&", expr(view.test, env, e), branch(view.bindings, view.consequent))
      : t.conditionalExpression(expr(view.test, env, e), branch(view.bindings, view.consequent), view.alternate ? emitView(view.alternate, env, e) : t.nullLiteral());
    case "match": {
      const disc = t.identifier(e.fresh("_$disc"));
      let value = view.fallback ? branch(view.fallback.bindings, view.fallback.body) : t.nullLiteral();
      for (const entry of [...view.cases].reverse()) {
        const raw = entry.key.slice(2);
        const key = entry.key.startsWith("s:") ? t.stringLiteral(raw)
          : raw === "undefined" ? t.identifier("undefined") : raw === "null" ? t.nullLiteral()
          : raw === "true" || raw === "false" ? t.booleanLiteral(raw === "true") : t.numericLiteral(Number(raw));
        value = t.conditionalExpression(t.binaryExpression("===", disc, key), branch(entry.bindings, entry.body), value);
      }
      return t.callExpression(t.arrowFunctionExpression([disc], value), [expr(view.discriminant, env, e)]);
    }
    case "each": {
      const item = (view.item as t.Identifier).name;
      const index = view.index?.name ?? e.fresh("_$index");
      const row = fork(env, [item, index]);
      row.sources.add(item); row.sources.add(index);
      const scoped = scopeDeclarations(view.bindings, row, e);
      const body = emitView(view.body, scoped.env, e);
      const render = t.arrowFunctionExpression([t.identifier(item), t.identifier(index)], scoped.declarations.length
        ? t.blockStatement([...scoped.declarations, t.returnStatement(body)]) : body);
      return t.callExpression(e.helper("preparedEach"), [
        thunk(expr(view.list, env, e)),
        t.arrowFunctionExpression([t.identifier(item), t.identifier(index)], view.key ? expr(view.key, fork(env, [], [item, index]), e) : t.identifier(index)),
        render,
      ]);
    }
  }
}

function emitView(view: View, env: LEnv, e: Emitter, host?: t.Identifier): t.Expression {
  if (e.preparing) return emitPreparedView(view, env, e);
  switch (view.kind) {
    case "text":
      return t.stringLiteral(view.value);

    case "dynamic": {
      if (view.localHelper && view.expr.type === "CallExpression" && view.expr.callee.type === "Identifier") {
        const implementation = env.viewFunctions.get(view.expr.callee.name)!;
        const args = view.expr.arguments.map((arg) => expr(arg, env, e)) as (t.Expression | t.SpreadElement)[];
        return t.callExpression(t.identifier(implementation), [thunk(t.arrayExpression(args))]);
      }
      const value = expr(view.expr, env, e);
      if (view.reactValue) return t.callExpression(e.compatHelper("reactValue"), [accessor(value, env)]);
      return view.reactive ? accessor(value, env) : value;
    }

    case "fragment":
      return t.arrayExpression(deferEagerAfterSlot(view.children, emitChildren(view.children, env, e)));

    case "callback":
      // A render prop in children position: a marked view-returning function
      // the callee invokes. Constructing it claims nothing.
      return t.callExpression(e.helper("renderProp"), [emitViewCallback(view.callback, env, e)]);

    case "scope": {
      // An inline IIFE's leading `const`s. The wrapper runs exactly once, when
      // the view it carries would otherwise have been built, so claim order is
      // the view's own; nothing re-invokes it on update — the branches inside
      // are `when`/`match` slots reading these bindings live.
      const scope = scopeDeclarations(view.bindings, env, e);
      const body = emitView(view.body, scope.env, e);
      if (!scope.declarations.length) return body;
      return t.callExpression(
        t.arrowFunctionExpression([], t.blockStatement([...scope.declarations, t.returnStatement(body)])),
        [],
      );
    }

    case "element": {
      const plan = planElement(view, env, e);
      if (plan) return emitTemplate(plan, env, e, host);
      // The builder path cannot template this element (an svg root, a nesting
      // the parser would restructure); Action props still bind through their
      // own helper, not as attributes.
      const actions = view.props.filter((prop) => isFormActionProp(view.tag, prop.name) && staticAttrText(prop.value) === null);
      const hasSpread = view.props.some((prop) => prop.spread);
      const reactiveRef = !hasSpread ? view.props.find(prop => prop.name === "ref" && prop.value.type === "Identifier" && env.accessors.has(prop.value.name)) : undefined;
      const props = hasSpread
        ? []
        : view.props.filter((prop) => prop !== reactiveRef && !actions.includes(prop)).map((prop) => emitProp(prop, env, e));
      const children = emitChildren(view.children, env, e);
      const args: t.Expression[] = [host ?? t.stringLiteral(view.tag)];
      if (props.length || children.length) args.push(props.length ? t.objectExpression(props) : t.nullLiteral());
      if (children.length) args.push(t.arrayExpression(children));
      if (hasSpread && children.length && !hasDefiniteExplicitChildren(view.children)) {
        args.push(t.booleanLiteral(true));
      }
      const call = t.callExpression(e.helper(host ? "build" : view.namespace === "svg" ? "svg" : "h"), args);
      if (!actions.length && !hasSpread && !reactiveRef) return call;
      const element = t.identifier(e.local("_$el"));
      return t.callExpression(
        t.arrowFunctionExpression(
          [],
          t.blockStatement([
            t.variableDeclaration("const", [t.variableDeclarator(element, call)]),
            // A spread element's whole prop set — static and spread alike —
            // merges in source order through the runtime applier, exactly as
            // on the template path.
            ...(hasSpread
              ? [
                  t.expressionStatement(
                    t.callExpression(e.helper("spreadProps"), [
                      element,
                      t.arrayExpression(
                        emitSpreadSegments(view.props, env, e, false, (prop) => actions.includes(prop)),
                      ),
                      t.booleanLiteral(children.length === 0),
                      t.booleanLiteral(hasDefiniteExplicitChildren(view.children)),
                    ]),
                  ),
                ]
              : []),
            ...(reactiveRef ? [t.expressionStatement(t.callExpression(e.helper("bindRef"), [element, thunk(expr(reactiveRef.value, env, e))]))] : []),
            ...actions.map((prop) =>
              t.expressionStatement(
                t.callExpression(e.helper("formAction"), [
                  element,
                  t.stringLiteral(prop.name),
                  thunk(expr(prop.value, env, e)),
                ]),
              ),
            ),
            t.returnStatement(element),
          ]),
        ),
        [],
      );
    }

    case "component": {
      const name = view.target.type === "Identifier" ? view.target.name : null;
      const isIsland = view.island || (name && e.bailouts.has(name));
      const compactInput = !isIsland && !view.runtime;
      const hasSpread = view.props.some((prop) => prop.spread);
      const props = hasSpread ? [] : view.props.map((prop) => emitProp(prop, env, e, compactInput, !!isIsland));

      let childrenProperty: t.ObjectProperty | null = null;
      if (view.children.length) {
        const children = emitChildren(view.children, env, e);
        // An island whose children are themselves all foreign components (a
        // <Routes> of <Route>s, a Radix compound) gets them as descriptors —
        // no thunk — so the runtime composes one React element tree without
        // evaluating anything, and libraries that introspect their children
        // see the real component types. A conditional among them is marked so
        // the island re-reads it on render: presence changes then travel
        // through React, not around it.
        const allForeign = isIsland && view.children.every(isForeignComponentView);
        const foreign = allForeign
          ? children.map((child, index) =>
              view.children[index].kind === "when" ? t.callExpression(e.helper("foreignChildren"), [child]) : child,
            )
          : children;
        const single = children.length === 1 && isAccessorExpression(children[0], env);
        // A sole render-prop child crossing to an island arrives bare: React's
        // children position never goes through readInput, and the seam
        // recognizes the marked function as function-as-children.
        const soleCallback = isIsland && view.children.length === 1 && view.children[0].kind === "callback";
        // The children array claims when its thunk runs, so the same
        // document-order rule as the fragment case applies inside it. Island
        // children belong to React, which orders its own hydration.
        const ordered = isIsland ? children : deferEagerAfterSlot(view.children, children);
        childrenProperty = t.objectProperty(
          t.identifier("children"),
          allForeign
            ? foreign.length === 1
              ? foreign[0]
              : t.arrayExpression(foreign)
            : single || soleCallback
              ? children[0]
              : thunk(ordered.length === 1 ? ordered[0] : t.arrayExpression(ordered)),
        );
        if (!hasSpread) props.push(childrenProperty);
      }
      // A spread call site merges its segments in source order through the
      // runtime's keyed record; JSX children land last, beating any children
      // arriving through a spread, as under React. The merged record answers
      // per-key reads reactively, so the seam stays the ordinary accessor
      // convention — an island snapshots it to plain values per commit.
      const propsValue = hasSpread
        ? t.callExpression(e.helper("mergeProps"), [
            t.arrayExpression([
              ...emitSpreadSegments(view.props, env, e, compactInput, undefined, !!isIsland),
              ...(childrenProperty ? [t.objectExpression([childrenProperty])] : []),
            ]),
          ])
        : t.objectExpression(props);
      if (isIsland) {
        return t.callExpression(e.compatHelper("island"), [view.target, propsValue]);
      }
      // A client-boundary sibling's public export is its bridge; the call
      // binds the sibling's raw compiled export instead, so both sides stay
      // fine-grained with no React round trip.
      const target = view.runtime
        ? e.helper(view.runtime)
        : view.rawImport
          ? e.requireRawImport(view.rawImport.source, view.rawImport.exported)
          : view.target;
      return t.callExpression(target, [propsValue]);
    }

    case "dispatch": {
      // A data-carried tag: one props record in the island input convention
      // (accessors for reactive values, plain handlers, a children thunk), so
      // both runtime arms can consume it — the element arm reconciles it onto
      // the created node through `spreadProps`, the island arm hands it to
      // React through the ordinary island machinery.
      const hasSpread = view.props.some((prop) => prop.spread);
      const props = hasSpread ? [] : view.props.map((prop) => emitProp(prop, env, e, false, true));
      let childrenProperty: t.ObjectProperty | null = null;
      if (view.children.length) {
        const children = emitChildren(view.children, env, e);
        const single = children.length === 1 && isAccessorExpression(children[0], env);
        // Same claim-order rule as a component's children: the thunk runs
        // inside the claimed element, so eager children after a lazy slot
        // must defer to claim in document order.
        const ordered = deferEagerAfterSlot(view.children, children);
        childrenProperty = t.objectProperty(
          t.identifier("children"),
          single ? children[0] : thunk(ordered.length === 1 ? ordered[0] : t.arrayExpression(ordered)),
        );
        if (!hasSpread) props.push(childrenProperty);
      }
      const propsValue = hasSpread
        ? t.callExpression(e.helper("mergeProps"), [
            t.arrayExpression([
              ...emitSpreadSegments(view.props, env, e, false, undefined, true),
              ...(childrenProperty ? [t.objectExpression([childrenProperty])] : []),
            ]),
          ])
        : t.objectExpression(props);
      const tagAccessor = expr(t.arrowFunctionExpression([], t.cloneNode(view.tag, true)), env, e);
      const args: t.Expression[] = [tagAccessor, propsValue];
      if (view.namespace === "svg") args.push(t.booleanLiteral(true));
      return t.callExpression(e.compatHelper("dynamicTag"), args);
    }

    case "when": {
      const args: t.Expression[] = [
        accessor(expr(view.test, env, e), env),
        branchThunk(view.bindings, view.consequent, env, e),
      ];
      if (view.alternate) args.push(thunk(emitView(view.alternate, env, e)));
      return t.callExpression(e.helper(view.logical ? "and" : "when"), args);
    }

    case "match": {
      // `switch` compares strictly, `match` selects by string key. Typing the
      // key (`s:` for strings, `v:` for everything else) keeps a string
      // discriminant from colliding with a number spelled the same.
      const value = t.identifier(e.local("_$disc"));
      const key = t.arrowFunctionExpression(
        [],
        t.blockStatement([
          t.variableDeclaration("const", [t.variableDeclarator(value, expr(view.discriminant, env, e))]),
          t.returnStatement(
            t.conditionalExpression(
              t.binaryExpression("===", t.unaryExpression("typeof", value), t.stringLiteral("string")),
              t.binaryExpression("+", t.stringLiteral("s:"), value),
              t.binaryExpression("+", t.stringLiteral("v:"), t.callExpression(t.identifier("String"), [value])),
            ),
          ),
        ]),
      );
      const cases = t.objectExpression(
        view.cases.map((entry) =>
          t.objectProperty(t.stringLiteral(entry.key), branchThunk(entry.bindings, entry.body, env, e)),
        ),
      );
      const args: t.Expression[] = [key, cases];
      if (view.fallback) args.push(branchThunk(view.fallback.bindings, view.fallback.body, env, e));
      return t.callExpression(e.helper("match"), args);
    }

    case "provider": {
      // A provider's children cannot join the parent template, so they mount
      // as one slot — and inside it, evaluation order is claim order under
      // hydration. An eager element built during array construction would
      // claim the server's markup ahead of the lazy slot written before it
      // ("expected <button>, found text", found by the fuzzer). Every child
      // that is not already a slot function becomes its own thunk, so the
      // runtime materializes — and claims — them one by one, in document
      // order, on the server and the client alike.
      const parts = view.children.map((child) => {
        const emitted = emitView(child, env, e);
        return isSlotView(child) ? emitted : thunk(emitted);
      });
      const value = view.valueDeps.length
        ? accessor(expr(view.value, env, e), env)
        : expr(view.value, env, e);
      return t.callExpression(e.helper("provideContext"), [
        expr(view.context, env, e),
        value,
        thunk(parts.length === 1 ? parts[0] : t.arrayExpression(parts)),
      ]);
    }

    case "each": {
      const itemName = (view.item as t.Identifier).name;
      const indexName = view.index ? view.index.name : e.local("_$i");
      // The key callback always receives (item, index); the render arrow's
      // arity tells the runtime whether the row needs an index signal at all.
      const keyParams = [t.identifier(itemName), t.identifier(indexName)];
      const params = view.index
        ? [t.identifier(itemName), t.identifier(indexName)]
        : [t.identifier(itemName)];

      // The key runs against raw values; the body runs against accessors.
      const keyEnv = fork(env, [], [itemName, indexName]);
      const keyBody = view.key ? expr(view.key, keyEnv, e) : t.identifier(indexName);
      const rowEnv = fork(env, [itemName, indexName]);
      rowEnv.rowScope = new Set([itemName, indexName]);
      rowEnv.sources.add(itemName);
      if (view.index) rowEnv.sources.add(indexName);
      e.helper("readSource");

      // Hoist one selector per shared signal compared against a row key, so a
      // shared-value change wakes O(changed) rows instead of recomputing all.
      const selectorSources = collectSelectorSources(view.body, rowEnv);
      const selectorDecls: t.Statement[] = [];
      if (selectorSources.length) {
        rowEnv.selectors = new Map();
        for (const source of selectorSources) {
          const id = t.identifier(e.local(`_$sel_${source}`));
          rowEnv.selectors.set(source, id);
          selectorDecls.push(
            t.variableDeclaration("const", [
              t.variableDeclarator(
                id,
                t.callExpression(e.helper(env.sources.has(source) ? "selectorSource" : "selector"), [
                  t.identifier(source),
                ]),
              ),
            ]),
          );
        }
      }

      // Row-scoped bindings from a block-bodied callback: a reactive one is a
      // thunk (recomputes when its dependencies change, per row), a static one
      // a plain const. Registered before the body lowers, and each binding may
      // read the ones before it.
      const rowDecls: t.Statement[] = [];
      for (const binding of view.bindings ?? []) {
        const value = expr(binding.expr, rowEnv, e);
        rowDecls.push(
          t.variableDeclaration("const", [
            t.variableDeclarator(
              t.identifier(binding.name),
              binding.reactive ? t.arrowFunctionExpression([], value) : value,
            ),
          ]),
        );
        if (binding.reactive) rowEnv.accessors.add(binding.name);
      }
      const rowBody = emitView(view.body, rowEnv, e);
      const render = rowDecls.length
        ? t.arrowFunctionExpression(params, t.blockStatement([...rowDecls, t.returnStatement(rowBody)]))
        : t.arrowFunctionExpression(params, rowBody);

      const call = t.callExpression(e.helper("eachSource"), [
        accessor(expr(view.list, env, e), env),
        t.arrowFunctionExpression(keyParams, keyBody),
        render,
      ]);
      if (!selectorDecls.length) return call;
      return t.callExpression(
        t.arrowFunctionExpression([], t.blockStatement([...selectorDecls, t.returnStatement(call)])),
        [],
      );
    }
  }
}

/* ------------------------------------------------------------------ */
/* Units                                                               */
/* ------------------------------------------------------------------ */

function emitPropBindings(ir: ComponentIR, env: LEnv, e: Emitter): t.Statement[] {
  if (ir.destructured === null || ir.readsProps) {
    env.propsName = ir.propsName;
    e.helper("readInput");
    if (ir.destructured === null) return [];
  }
  const statements: t.Statement[] = [];
  // The rest binding is a reactive remainder record over the props input minus
  // the destructured keys. It is not an accessor: its only consumption is a
  // JSX spread (the analyzer refused anything else), where it crosses as-is.
  if (ir.rest) {
    statements.push(
      t.variableDeclaration("const", [
        t.variableDeclarator(
          t.identifier(ir.rest.local),
          t.callExpression(e.helper("restProps"), [
            t.identifier(ir.propsName),
            t.arrayExpression(ir.rest.excluded.map((key) => t.stringLiteral(key))),
          ]),
        ),
      ]),
    );
  }
  for (const { key, local: name } of ir.destructured) {
    const property = propKey(key);
    const access = t.memberExpression(t.identifier(ir.propsName), property, property.type === "StringLiteral");
    const fallback = ir.defaults[name];
    // Handler transport stays plain; read the current function at each use.
    const handler = isHandlerProp(key);
    const value = !fallback
      ? (access as t.Expression)
      : handler
        ? t.conditionalExpression(
            t.binaryExpression("===", access, t.identifier("undefined")),
            fallback,
            access,
          )
        : t.callExpression(e.helper("prop"), [access, thunk(fallback)]);
    let binding = value;
    if (handler) {
      binding = thunk(value);
      if (fallback) {
        const cached = t.callExpression(e.helper("computed"), [thunk(value)]);
        // Pure compiled closures used the native bridge before preparation.
        // Foreign-hook defaults retain their pre-existing execution path.
        binding = e.preparing ? t.conditionalExpression(
          t.callExpression(e.helper("needsPreparation"), [t.identifier(ir.name)]), binding, cached,
        ) : cached;
      }
    }
    statements.push(t.variableDeclaration("const", [t.variableDeclarator(t.identifier(name), binding)]));
    env.accessors.add(name);
    if (handler) env.handlers.add(name);
    if (!handler) {
      env.inputs.add(name);
      e.helper("readInput");
    }
  }
  return statements;
}

/** Bindings and effects must be emitted before the tail, so the env is complete when it runs. */
function emitSetup(ir: ComponentIR | HookIR, env: LEnv, e: Emitter, compactSources: boolean): t.Statement[] {
  const statements: t.Statement[] = [];
  env.capturedFunctions = capturedFunctions(ir);
  for (const binding of ir.bindings) {
    if (binding.kind === "view-function") env.viewFunctions.set(binding.name, e.fresh(`_$${binding.name}`));
  }
  const bindings = ir.bindings.map((binding) => emitBinding(binding, env, e, compactSources));
  for (let index = 0; index <= bindings.length; index++) {
    for (const effect of ir.effects) if ((effect.afterBindings ?? bindings.length) === index) statements.push(emitEffect(effect, env, e, ir.bindings));
    if (index < bindings.length) statements.push(...bindings[index]);
  }
  return statements;
}

/**
 * A component's setup reads props and state to wire its graph. Those reads must
 * not be attributed to whatever effect happens to be instantiating the
 * component, or the parent would tear it down and rebuild it on every change.
 */
function untracked(statements: t.Statement[], e: Emitter): t.BlockStatement {
  return t.blockStatement([
    t.returnStatement(
      t.callExpression(e.helper("untrack"), [t.arrowFunctionExpression([], t.blockStatement(statements))]),
    ),
  ]);
}

/** Each compiled component owns one lifecycle scope; custom hooks share it. */
function componentScope(statements: t.Statement[], e: Emitter): t.BlockStatement {
  return t.blockStatement([
    t.returnStatement(
      t.callExpression(e.helper("scope"), [
        t.arrowFunctionExpression(
          [],
          t.callExpression(e.helper("untrack"), [t.arrowFunctionExpression([], t.blockStatement(statements))]),
        ),
      ]),
    ),
  ]);
}

export function emitComponent(ir: ComponentIR, e: Emitter): t.FunctionExpression {
  const env = newEnv();
  const statements = emitPropBindings(ir, env, e);
  statements.push(...emitSetup(ir, env, e, true));
  if (ir.view) statements.push(t.returnStatement(emitView(ir.view, env, e)));
  let body = componentScope(statements, e);
  let mayPrepare = ir.bindings.some((binding) => binding.kind === "hook" && (!binding.builtin || binding.builtin.helper === "useReactHook"));
  const inspect = (value: unknown): void => {
    if (!value || typeof value !== "object" || t.isNode(value)) return;
    if ((value as View).kind === "component") mayPrepare = true;
    Object.values(value).forEach(inspect);
  };
  inspect(ir.view);
  if (mayPrepare) body = t.blockStatement([t.returnStatement(t.callExpression(e.helper("prepareComponent"), [
    t.identifier(ir.name), t.identifier(ir.propsName), t.arrowFunctionExpression([], body),
  ]))]);
  return t.functionExpression(t.identifier(ir.name), [t.identifier(ir.propsName)], body);
}

function canMountNative(ir: ComponentIR | HookIR, e: Emitter): boolean {
  // Effects consuming declaration-owned render captures need the React commit
  // lifetime when bridged; raw native callers keep their graph backend.
  const captured = capturedFunctions(ir);
  if (ir.effects.length && ir.bindings.some(binding => binding.kind === "function" && captured.has(binding.name))) return false;
  let native = !("view" in ir && ir.reactOwnedSlot) && !ir.bindings.some((binding) =>
    binding.kind === "view-function" || (binding.kind === "hook" && binding.builtin?.helper === "useReactHook"));
  const inspect = (value: unknown): void => {
    if (!value || typeof value !== "object" || t.isNode(value)) return;
    const view = value as View;
    if (view.kind === "dispatch" || view.kind === "callback" ||
      (view.kind === "component" && (view.island || (t.isIdentifier(view.target) && e.bailouts.has(view.target.name)))) ||
      (view.kind === "dynamic" && view.reactValue)) native = false;
    Object.values(value).forEach(inspect);
  };
  if ("view" in ir) inspect(ir.view);
  return native;
}

function emitComponentPreparation(ir: ComponentIR, e: Emitter): t.FunctionExpression {
  e.preparing = true;
  try {
    const env = newEnv();
    const statements = emitPropBindings(ir, env, e);
    statements.push(...emitSetup(ir, env, e, true));
    let native: t.Expression | null = null;
    let mount: t.Expression | null = null;
    if (canMountNative(ir, e)) {
      e.preparing = false;
      native = thunk(ir.view ? emitView(ir.view, env, e) : t.nullLiteral());
      if (ir.view?.kind === "element") {
        const host = t.identifier(e.fresh("_$host"));
        mount = t.arrowFunctionExpression([host], emitView(ir.view, env, e, host));
      }
      e.preparing = true;
    }
    statements.push(t.returnStatement(t.objectExpression([
      ...(native ? [t.objectProperty(t.identifier("native"), native)] : []),
      ...(mount ? [t.objectProperty(t.identifier("mount"), mount), t.objectProperty(t.identifier("tag"), t.stringLiteral((ir.view as View & {tag: string}).tag))] : []),
      t.objectProperty(t.identifier("view"), thunk(ir.view ? emitView(ir.view, env, e) : t.nullLiteral())),
      t.objectProperty(t.identifier("track"), thunk(t.arrayExpression(ir.bindings.flatMap((binding) => binding.kind === "hook" ? binding.accessors : []).map((name) => expr(t.identifier(name), env, e))))),
    ])));
    return t.functionExpression(null, [t.identifier(ir.propsName)], componentScope(statements, e));
  } finally {
    e.preparing = false;
  }
}

/**
 * A hook hands accessors to its caller; it must not read them on the way out.
 * `return { count }` exposes the node, where `return { total: a + b }` creates
 * an equality-cutoff node for that field.
 */
function emitHookReturn(returns: t.Expression, env: LEnv, e: Emitter): t.Expression {
  // Mirrors the analyzer's role rule: an accessor identifier passes through
  // untouched, a function literal is a value, and any other expression that
  // reads reactive inputs gets its own computed. The field-level equality
  // cutoff keeps a whole-object snapshot update from waking consumers of
  // fields whose values did not change.
  const passthrough = (value: t.Expression): t.Expression => {
    if (value.type === "Identifier") return env.accessors.has(value.name) ? value : expr(value, env, e);
    if (value.type === "ArrowFunctionExpression" || value.type === "FunctionExpression") return expr(value, env, e);
    const rewritten = expr(value, env, e);
    return depsWithin(value, env).length
      ? t.callExpression(e.helper("computed"), [thunk(rewritten)])
      : rewritten;
  };

  if (returns.type === "ObjectExpression") {
    return t.objectExpression(
      returns.properties.map((property) => {
        if (property.type === "SpreadElement") {
          if (property.argument.type === "Identifier" && env.accessors.has(property.argument.name)) {
            return t.spreadElement(
              t.callExpression(e.helper("spreadAccessors"), [t.identifier(property.argument.name)]),
            );
          }
          return property;
        }
        if (property.type !== "ObjectProperty") return property;
        return t.objectProperty(property.key, passthrough(property.value as t.Expression), property.computed);
      }),
    );
  }
  if (returns.type === "ArrayExpression") {
    return t.arrayExpression(
      returns.elements.map((element) =>
        element && element.type !== "SpreadElement" ? passthrough(element as t.Expression) : element,
      ),
    );
  }
  return passthrough(returns);
}

export function emitHook(ir: HookIR, e: Emitter): t.FunctionExpression {
  const env = newEnv();
  for (const { local } of ir.destructured ?? []) {
    env.accessors.add(local);
    // Member value-reads off a positional parameter normalize (see the
    // isHookParam rule in ast.ts) — a whole-object parameter can be the
    // bridge's props proxy.
    env.hookParams.add(local);
  }
  const prelude = emitParamBindings(ir.paramBindings ?? [], env, e);
  const statements = [...prelude, ...emitSetup(ir, env, e, false)];
  if (ir.returns) statements.push(t.returnStatement(emitHookReturn(ir.returns, env, e)));
  const params = (ir.destructured ?? []).map(({ local }) => t.identifier(local));
  return t.functionExpression(t.identifier(ir.name), params, untracked(statements, e));
}

/**
 * Accessors for the names a hook's parameter list binds beyond its positional
 * arguments — a default value, or a field of a destructured options object.
 *
 * `prop` is the same helper a component's defaulted prop uses, and for the same
 * reason: the default applies when the *value* is `undefined`, which is React's
 * rule, and it has to be re-checked on every read rather than resolved once,
 * because the argument can change without the hook running again. Reading a
 * field of an absent options object yields `undefined`, so a whole-object
 * default (`= {}`) needs nothing of its own — each field's default answers it.
 */
function emitParamBindings(bindings: readonly ParamBinding[], env: LEnv, e: Emitter): t.Statement[] {
  return bindings.map((binding) => {
    const source = t.callExpression(e.helper("readInput"), [t.identifier(binding.from)]);
    const access: t.Expression = binding.key
      ? t.optionalMemberExpression(source, t.identifier(binding.key), false, true)
      : source;
    const value = binding.fallback
      ? t.callExpression(e.helper("prop"), [t.arrowFunctionExpression([], access), thunk(binding.fallback)])
      : t.arrowFunctionExpression([], access);
    env.accessors.add(binding.local);
    env.inputs.add(binding.local);
    e.helper("readInput");
    return t.variableDeclaration("const", [t.variableDeclarator(t.identifier(binding.local), value)]);
  });
}

/* ------------------------------------------------------------------ */
/* Module                                                              */
/* ------------------------------------------------------------------ */

export function lowerModule(program: t.Program, module: ModuleIR, options: LowerOptions): t.Program {
  const scope = reactScopeOf(program);
  const e = new Emitter(module.names);
  e.hydratable = options.hydratable ?? false;
  const compiled = new Map<string, t.FunctionExpression>();

  // Which side of the boundary each component ends up on has to be known before
  // anything is emitted: a call site's shape depends on its target's mode.
  for (const component of module.components) {
    if (component.mode === "bailout") e.bailouts.add(component.name);
  }
  for (const component of module.components) {
    if ((!component.outerComposable && !component.reactOwnedSlot) || component.mode === "bailout") continue;
    const marker = component.outerComposable
      ? "react-fgr.outer-composable"
      : "react-fgr.react-owned-slot";
    program.body.push(
      t.expressionStatement(
        t.assignmentExpression(
          "=",
          t.memberExpression(
            t.identifier(component.name),
            t.callExpression(t.memberExpression(t.identifier("Symbol"), t.identifier("for")), [t.stringLiteral(marker)]),
            true,
          ),
          t.booleanLiteral(true),
        ),
      ),
    );
  }
  const lowered = new Set(module.components.filter((c) => c.mode !== "bailout").map((c) => c.name));
  // The runtime dispatches on this when a component arrives as a value it
  // cannot type at build time — a `lazy` target above all. A lowered unit is
  // called in the compiled convention; anything unmarked is React's and must
  // be rendered by React (#107). Emitted at the module tail, so it runs after
  // the hot-export reassignment and the mark lands on the stable proxy that
  // importers hold under Vite dev.
  for (const name of lowered) {
    program.body.push(
      t.expressionStatement(
        t.assignmentExpression(
          "=",
          t.memberExpression(
            t.identifier(name),
            t.callExpression(t.memberExpression(t.identifier("Symbol"), t.identifier("for")), [t.stringLiteral("react-fgr.compiled")]),
            true,
          ),
          t.booleanLiteral(true),
        ),
      ),
    );
  }

  // What React-side code and the client boundary must bridge: the lowered
  // units, lazy components (compiled-convention from the runtime), and their
  // identity aliases — the runtime's `memo` is the identity, so a
  // `const Y = memo(X)` or `const Y = X` binding holds the compiled function
  // itself, and publishing it unbridged would hand React a DOM value (#38).
  const linked = new Set([...lowered, ...module.lazyComponents]);
  const bridgeContexts = contextExpressionsOf(module);
  const importedContextHooks = importedContextHookNamesOf(module);
  const importedContextComponents = importedContextComponentNamesOf(module);
  const importedContextUnits = [...new Set([...importedContextHooks, ...importedContextComponents])].sort();
  for (let changed = true; changed; ) {
    changed = false;
    for (const statement of program.body) {
      const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
      if (!declaration || declaration.type !== "VariableDeclaration") continue;
      for (const declarator of declaration.declarations) {
        if (declarator.id.type !== "Identifier" || linked.has(declarator.id.name) || !declarator.init) continue;
        const init = declarator.init;
        const target =
          init.type === "Identifier"
            ? init.name
            : init.type === "CallExpression" &&
                reactExportOfExpression(init.callee, scope) === "memo" &&
                init.arguments[0]?.type === "Identifier"
              ? init.arguments[0].name
              : null;
        if (target && linked.has(target)) {
          linked.add(declarator.id.name);
          changed = true;
        }
      }
    }
  }

  const compatContext: CompatContext = {
    compiled: linked,
    requireBridge: e.requireBridge,
    reactExportOf: (name) => reactExportOf(name, scope),
    // A sibling module's compiled component rendered from React-side code needs
    // the same bridge a local one does; only React call sites consult this, so
    // native units in this module keep calling the raw import directly (#96).
    compiledImportOf: (name) => {
      if (!options.resolveLocalComponent) return false;
      const specifier = scope.imports.get(name);
      if (!specifier) return false;
      const mode = options.resolveLocalComponent(scope.importedAs.get(name) ?? name, specifier);
      return mode === "native" || mode === "compat";
    },
    compiledHookOf: (name) => {
      if (!options.resolveLocalHook) return null;
      const specifier = scope.imports.get(name);
      if (!specifier) return null;
      return options.resolveLocalHook(scope.importedAs.get(name) ?? name, specifier);
    },
    requireCompiledHookAdapter: () => e.compatHelper("useCompiledHook").name,
  };

  // JSX inside an otherwise raw foreign-call statement is an escaping React
  // value, not this component's DOM view. Transform only that raw statement:
  // compiled component references bridge at the callback edge while the
  // containing component's own view/state still lowers normally.
  let transformedReactValueEscape = false;
  for (const unit of [...module.hooks, ...module.components]) {
    if (unit.mode === "bailout") continue;
    for (const binding of unit.bindings) {
      if (binding.kind === "raw" && binding.reactValueEscape) {
        transformNode(binding.statement, compatContext);
        transformedReactValueEscape = true;
      }
    }
  }

  for (const hook of module.hooks) {
    if (hook.mode === "bailout") continue;
    compiled.set(hook.name, emitHook(hook, e));
  }
  for (const component of module.components) {
    if (component.mode === "bailout") continue;
    compiled.set(component.name, emitComponent(component, e));
  }

  const preparations = [...module.components, ...module.hooks].filter((unit) => unit.mode !== "bailout").map((unit) => {
    const dependencies: t.Expression[] = [];
    const collect = (value: unknown): void => {
      if (!value || typeof value !== "object" || t.isNode(value)) return;
      const node = value as View | Binding;
      if (node.kind === "component" && !node.island && !node.runtime) dependencies.push(node.rawImport
        ? e.requireRawImport(node.rawImport.source, node.rawImport.exported) : node.target);
      if (node.kind === "hook" && !node.builtin) dependencies.push(t.identifier(node.hook));
      Object.values(value).forEach(collect);
    };
    collect(unit);
    const captured = capturedFunctions(unit);
    const hasHookSlot = (binding: Binding) => ["hook", "signal", "ref"].includes(binding.kind) ||
      (binding.kind === "function" && captured.has(binding.name)) || (binding.kind === "derived" && !!binding.argument && binding.memoized);
    return t.expressionStatement(t.assignmentExpression("=", t.memberExpression(
      t.identifier(unit.name), t.callExpression(t.memberExpression(t.identifier("Symbol"), t.identifier("for")), [t.stringLiteral("react-fgr.prepare")]), true,
    ), t.objectExpression([
      ...("view" in unit ? [t.objectProperty(t.identifier("setup"), emitComponentPreparation(unit, e))] : []),
      t.objectProperty(t.identifier("signature"), t.stringLiteral(JSON.stringify([
        unit.bindings.filter(hasHookSlot).map((binding) => binding.kind === "hook" ? binding.hook : binding.kind === "derived" ? "argument-memo" : binding.kind),
        unit.effects.map((effect) => [effect.phase, unit.bindings.slice(0, effect.afterBindings).filter(hasHookSlot).length]),
      ]))),
      t.objectProperty(t.identifier("native"), t.booleanLiteral(canMountNative(unit, e))),
      t.objectProperty(t.identifier("effects"), t.booleanLiteral(unit.effects.length > 0)),
      t.objectProperty(t.identifier("foreign"), t.booleanLiteral(unit.bindings.some((binding) => binding.kind === "hook" && binding.builtin?.helper === "useReactHook"))),
      t.objectProperty(t.identifier("dependencies"), thunk(t.arrayExpression(dependencies))),
    ])));
  });

  // Bailed-out components and class components keep React's
  // execution model: their JSX becomes `React.createElement`, bare React API
  // references become `React.*`, and references to compiled components are
  // bridged. Only those declarations are touched; everything else is about to
  // be replaced by its lowered form.
  const reactSide = new Set([...e.bailouts, ...module.classComponents, ...module.reactValueFunctions]);
  if (reactSide.size) {
    for (const statement of program.body) {
      if (declaresAny(statement, reactSide)) transformNode(statement, compatContext);
    }
  }

  const replaceIn = (statement: t.Statement): t.Statement => {
    if (statement.type === "FunctionDeclaration" && statement.id && compiled.has(statement.id.name)) {
      const fn = compiled.get(statement.id.name)!;
      return t.functionDeclaration(t.identifier(statement.id.name), fn.params, fn.body);
    }
    if (statement.type === "VariableDeclaration") {
      for (const declarator of statement.declarations) {
        if (declarator.id.type === "Identifier" && compiled.has(declarator.id.name)) {
          const name = declarator.id.name;
          const fn = compiled.get(name)!;
          // The instance boundary must resolve the live module binding (the
          // hot proxy in development), not a named expression's private self.
          if (module.components.some((component) => component.name === name)) fn.id = null;
          declarator.init = fn;
        }
      }
    }
    return statement;
  };

  program.body = program.body.map((statement) => {
    if (statement.type === "ExportNamedDeclaration" && statement.declaration) {
      statement.declaration = replaceIn(statement.declaration as t.Statement) as t.Declaration;
      return statement;
    }
    if (statement.type === "ExportDefaultDeclaration") {
      const declaration = statement.declaration;
      if (declaration.type === "FunctionDeclaration" && declaration.id && compiled.has(declaration.id.name)) {
        const fn = compiled.get(declaration.id.name)!;
        statement.declaration = t.functionDeclaration(t.identifier(declaration.id.name), fn.params, fn.body);
      }
      return statement;
    }
    return replaceIn(statement);
  });

  program.body.push(...preparations);

  // Inject mode embeds the module inside a function scope, where `export` is a
  // syntax error. Unwrap declarations and drop re-export statements.
  if (options.inject) {
    program.body = program.body.flatMap((statement) => {
      if (statement.type === "ExportNamedDeclaration") return statement.declaration ? [statement.declaration] : [];
      if (statement.type === "ExportDefaultDeclaration") {
        const declaration = statement.declaration;
        return declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration"
          ? [declaration as t.Statement]
          : [];
      }
      if (statement.type === "ExportAllDeclaration") return [];
      if (statement.type === "ImportDeclaration") return [];
      return [statement];
    });
  }

  // Semantics the runtime provides natively. A free reference to one of these
  // (bare, or bound to React by import or namespace) resolves to the runtime,
  // not to React: `createContext`, `use`, `lazy` and friends carry their
  // contract with them.
  resolveRuntimeGlobals(program, e, scope, reactSide);

  // A bridge renders inside React before compiled setup runs. Publishing the
  // statically known context identities on the raw component lets the bridge
  // read them with public `React.use(Context)` and seed the seam without
  // guessing at React renderer internals. Module-wide is conservative but
  // finite; lowering/ownership still stays per component and per value edge.
  if (bridgeContexts.length || importedContextUnits.length) {
    const metadata = () => t.arrayExpression([
      ...bridgeContexts.map((context) => t.cloneNode(context, true)),
      ...importedContextUnits.map((hook) =>
        t.spreadElement(
          t.conditionalExpression(
            t.logicalExpression(
              "||",
              t.binaryExpression("===", t.unaryExpression("typeof", t.identifier(hook)), t.stringLiteral("undefined")),
              t.binaryExpression("===", t.identifier(hook), t.nullLiteral()),
            ),
            t.arrayExpression([]),
            t.logicalExpression(
              "??",
              t.memberExpression(
                t.identifier(hook),
                t.callExpression(t.memberExpression(t.identifier("Symbol"), t.identifier("for")), [t.stringLiteral("react-fgr.bridge-contexts")]),
                true,
              ),
              t.arrayExpression([]),
            ),
          ),
        ),
      ),
    ]);
    // Hooks carry the same metadata across module boundaries; components
    // consume it when they are bridged. The module-wide union is conservative
    // but prevents an imported compiled hook from hiding its context read.
    for (const unit of compiled.keys()) {
      program.body.push(
        t.expressionStatement(
          t.assignmentExpression(
            "=",
            t.memberExpression(
              t.identifier(unit),
              t.callExpression(t.memberExpression(t.identifier("Symbol"), t.identifier("for")), [t.stringLiteral("react-fgr.bridge-contexts")]),
              true,
            ),
            metadata(),
          ),
        ),
      );
    }
  }
  for (const component of module.components) {
    if (component.mode === "bailout" || !component.contextPropKeys?.length) continue;
    program.body.push(
      t.expressionStatement(
        t.assignmentExpression(
          "=",
          t.memberExpression(
            t.identifier(component.name),
            t.callExpression(t.memberExpression(t.identifier("Symbol"), t.identifier("for")), [t.stringLiteral("react-fgr.bridge-context-props")]),
            true,
          ),
          t.arrayExpression(component.contextPropKeys.map((key) => t.stringLiteral(key))),
        ),
      ),
    );
  }

  // In an RSC build, `"use client"` names the seam React resolves across, so
  // the module's compiled exports are republished as React components. Runs
  // before the bridges are emitted, so the constants it asks for are hoisted
  // with every other bridge.
  if (options.clientBoundary) bridgeClientExports(program, linked, e, options.resolveLocalComponent);

  // A bridge is created once per compiled component that React renders, so its
  // identity is stable and React never remounts the subtree.
  for (const [component, local] of e.bridges) {
    program.body.push(
      t.variableDeclaration("const", [
        t.variableDeclarator(
          t.identifier(local),
          t.callExpression(e.compatHelper("bridge"), [t.identifier(component)]),
        ),
      ]),
    );
  }

  const needsReact = reactSide.size > 0 || e.bridges.size > 0 || transformedReactValueEscape;
  pruneReactImports(program, e, new Set(scope.effectAliases.keys()));

  // Hoisted templates go directly under the imports: one parse per shape.
  if (e.templates.size) {
    const declarations = [...e.templates].map(([html, name]) =>
      t.variableDeclaration("const", [
        t.variableDeclarator(t.identifier(name), t.callExpression(e.helper("template"), [t.stringLiteral(html)])),
      ]),
    );
    program.body.unshift(...declarations);
  }

  const bindings = (table: Map<string, string>) => [...table].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  if (options.inject) {
    const entries = [...bindings(e.helpers), ...bindings(e.compatHelpers), ...(needsReact ? [["React", "React"]] : [])];
    if (entries.length) {
      program.body.unshift(
        t.variableDeclaration("const", [
          t.variableDeclarator(
            t.objectPattern(
              entries.map(([name, local]) => t.objectProperty(t.identifier(name), t.identifier(local), false, name === local)),
            ),
            t.identifier("__rt"),
          ),
        ]),
      );
    }
  } else {
    if (e.compatHelpers.size) {
      program.body.unshift(
        t.importDeclaration(
          bindings(e.compatHelpers).map(([name, local]) => t.importSpecifier(t.identifier(local), t.identifier(name))),
          t.stringLiteral(options.reactCompatModule),
        ),
      );
    }
    if (e.helpers.size) {
      program.body.unshift(
        t.importDeclaration(
          bindings(e.helpers).map(([name, local]) => t.importSpecifier(t.identifier(local), t.identifier(name))),
          t.stringLiteral(options.runtimeModule),
        ),
      );
    }
    for (const [key, local] of e.rawImports) {
      const separator = key.indexOf("\n");
      const source = key.slice(0, separator);
      const raw = rawExportNameOf(key.slice(separator + 1));
      program.body.unshift(
        t.importDeclaration([t.importSpecifier(t.identifier(local), moduleName(raw))], t.stringLiteral(source)),
      );
    }
    if (needsReact && !bindsReact(program)) {
      program.body.unshift(
        t.importDeclaration([t.importNamespaceSpecifier(t.identifier("React"))], t.stringLiteral("react")),
      );
    }
  }

  return program;
}

/** Context identities directly named by compiled units in this module. */
function contextExpressionsOf(module: ModuleIR): t.Expression[] {
  const contexts = new Map<string, t.Expression>();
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
  for (const unit of [...module.hooks, ...module.components]) {
    if (unit.mode === "bailout") continue;
    for (const context of unit.contextReferences ?? []) contexts.set(keyOf(context), context);
  }
  return [...contexts.entries()]
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .map(([, context]) => context);
}


/** Imported compiled hooks whose own static context metadata must propagate. */
function importedContextHookNamesOf(module: ModuleIR): string[] {
  const hooks = new Set<string>();
  for (const unit of [...module.hooks, ...module.components]) {
    if (unit.mode === "bailout") continue;
    for (const hook of unit.importedContextHooks ?? []) hooks.add(hook);
  }
  return [...hooks].sort();
}

/** Imported compiled components whose nested context metadata must propagate. */
function importedContextComponentNamesOf(module: ModuleIR): string[] {
  const components = new Set<string>();
  for (const unit of [...module.hooks, ...module.components]) {
    if (unit.mode === "bailout") continue;
    for (const component of unit.importedContextComponents ?? []) components.add(component);
  }
  return [...components].sort();
}

/** True when the module opens with the directive that names a client boundary. */
export function isClientBoundary(program: t.Program): boolean {
  return program.directives.some((directive) => directive.value.value === "use client");
}

/** A module export/import name as AST: an identifier when it can be one, a string otherwise. */
function moduleName(name: string): t.Identifier | t.StringLiteral {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? t.identifier(name) : t.stringLiteral(name);
}

/**
 * Republishes a `"use client"` module's compiled component exports through
 * their bridges.
 *
 * The directive names the one seam React resolves across: in an RSC graph the
 * server build turns this module into client references and the ssr/client
 * builds load it for React to render. A compiled component returns DOM rather
 * than a React element, so what leaves the module has to be the bridge. The raw
 * function keeps its own name and stays in scope, so a compiled caller inside
 * this module still calls it directly.
 *
 * A re-export (`export { X } from "./x"`) is not touched: the value is not
 * local, so there is nothing here to bridge. `componentModesOf` reports the
 * exports as React's, which is what makes a compiled *importer* island them.
 */
function bridgeClientExports(
  program: t.Program,
  compiled: Set<string>,
  e: Emitter,
  resolveLocalComponent?: (name: string, specifier: string) => Mode | null,
): void {
  if (!isClientBoundary(program)) return;

  // Beside each bridged export, the raw compiled unit leaves under a mangled
  // name (`rawExportNameOf`): a compiled sibling importer binds it directly
  // instead of paying the bridge's React round trip. Re-exports are not
  // covered — the value is not local, and the manifest carries no boundary
  // entry for them either.
  const rawExports: t.ExportSpecifier[] = [];
  const published = (local: string, as: string): t.ExportSpecifier => {
    if (!compiled.has(local)) return t.exportSpecifier(t.identifier(local), t.identifier(as));
    rawExports.push(t.exportSpecifier(t.identifier(local), moduleName(rawExportNameOf(as))));
    return t.exportSpecifier(t.identifier(e.requireBridge(local)), t.identifier(as));
  };

  const body: t.Statement[] = [];
  for (const statement of program.body) {
    if (statement.type === "ExportDefaultDeclaration") {
      const declaration = statement.declaration;
      // `nameAnonymousDefaults` ran during analysis, so a default export is
      // either a named declaration or an identifier by the time we get here.
      if (declaration.type === "FunctionDeclaration" && declaration.id && compiled.has(declaration.id.name)) {
        body.push(declaration, t.exportNamedDeclaration(null, [published(declaration.id.name, "default")]));
        continue;
      }
      if (declaration.type === "Identifier" && compiled.has(declaration.name)) {
        body.push(t.exportNamedDeclaration(null, [published(declaration.name, "default")]));
        continue;
      }
      body.push(statement);
      continue;
    }

    // `export { X } from "./x"` — the value is not local, so there is nothing
    // here to bridge as written. It still has to be bridged: what leaves this
    // module crosses the seam, and a compiled sibling exports a function that
    // returns DOM, which React would call and be handed a node. Importing the
    // binding first is what gives it a local value to wrap.
    if (statement.type === "ExportNamedDeclaration" && statement.source) {
      const source = statement.source.value;
      const passthrough: t.ExportSpecifier[] = [];
      const republished: t.ExportSpecifier[] = [];
      for (const specifier of statement.specifiers) {
        const mode =
          specifier.type === "ExportSpecifier" && resolveLocalComponent
            ? resolveLocalComponent(specifier.local.name, source)
            : null;
        if (specifier.type !== "ExportSpecifier" || mode === null || mode === "bailout") {
          if (specifier.type === "ExportSpecifier") passthrough.push(specifier);
          else body.push(t.exportNamedDeclaration(null, [specifier], statement.source));
          continue;
        }
        const local = e.fresh(`_$reexport_${specifier.local.name}`);
        body.push(
          t.importDeclaration(
            [t.importSpecifier(t.identifier(local), t.identifier(specifier.local.name))],
            t.stringLiteral(source),
          ),
        );
        const exported =
          specifier.exported.type === "Identifier" ? specifier.exported.name : specifier.exported.value;
        republished.push(t.exportSpecifier(t.identifier(e.requireBridge(local)), t.identifier(exported)));
      }
      if (passthrough.length) body.push(t.exportNamedDeclaration(null, passthrough, statement.source));
      if (republished.length) body.push(t.exportNamedDeclaration(null, republished));
      continue;
    }

    if (statement.type !== "ExportNamedDeclaration") {
      body.push(statement);
      continue;
    }

    const declaration = statement.declaration;
    if (!declaration) {
      // `export { A, B as C }` — swap in the bridge for each compiled local.
      const specifiers = statement.specifiers.map((specifier) =>
        specifier.type === "ExportSpecifier" && compiled.has(specifier.local.name)
          ? published(
              specifier.local.name,
              specifier.exported.type === "Identifier" ? specifier.exported.name : specifier.exported.value,
            )
          : specifier,
      );
      body.push(t.exportNamedDeclaration(null, specifiers));
      continue;
    }

    const names =
      declaration.type === "FunctionDeclaration" && declaration.id
        ? [declaration.id.name]
        : declaration.type === "VariableDeclaration"
          ? declaration.declarations.flatMap((d) => (d.id.type === "Identifier" ? [d.id.name] : []))
          : [];
    if (!names.some((name) => compiled.has(name))) {
      body.push(statement);
      continue;
    }
    // The declaration loses its `export`; every name it bound is republished,
    // bridged where the compiler lowered it and untouched where it did not.
    body.push(declaration as t.Statement, t.exportNamedDeclaration(null, names.map((name) => published(name, name))));
  }
  if (rawExports.length) body.push(t.exportNamedDeclaration(null, rawExports));
  program.body = body;
}

/** Free (unshadowed) value references anywhere outside import declarations, JSX tag roots included. */
function freeReferences(program: t.Program): Set<string> {
  const names = new Set<string>();
  for (const statement of program.body) {
    if (statement.type === "ImportDeclaration") continue;
    walk(statement, {
      enter(node, parent, key, _replace, scope) {
        if (node.type === "JSXIdentifier" && parent?.type !== "JSXAttribute" && !scope.has(node.name)) {
          names.add(node.name);
        }
        if (node.type === "Identifier" && isReferencePosition(node, parent, key) && !scope.has(node.name)) {
          names.add(node.name);
        }
      },
    });
  }
  return names;
}

/**
 * Rewrites every free reference to a runtime-provided React construct —
 * bare, through its react import (`createContext as cc`), or through a React
 * namespace (`React.createContext`) — into the runtime helper. React-side
 * units are left alone: there the same names mean React.
 */
function resolveRuntimeGlobals(program: t.Program, e: Emitter, scope: ReactScope, reactSide: Set<string>) {
  const runtimeHelper = (api: string | null): t.Identifier | null =>
    api && REACT_API[api]?.provider === "runtime" ? e.helper(api) : null;
  for (const statement of program.body) {
    if (statement.type === "ImportDeclaration" || declaresAny(statement, reactSide)) continue;
    walk(statement, {
      enter(node, parent, key, replace, chain) {
        if (node.type === "MemberExpression" && node.object.type === "Identifier" && !chain.has(node.object.name)) {
          const helper = runtimeHelper(reactExportOfExpression(node, scope));
          if (helper) {
            replace(helper);
            return false;
          }
          return;
        }
        if (node.type !== "Identifier" || !isReferencePosition(node, parent, key) || chain.has(node.name)) return;
        const helper = runtimeHelper(reactExportOf(node.name, scope));
        if (helper) {
          replace(helper);
          return false;
        }
      },
    });
  }
}

const REACT_SOURCES = new Set(["react", "react-dom", "react-dom/client"]);

/**
 * Drops react/react-dom import bindings nothing references after lowering,
 * and those the runtime import now binds under the same name — including a
 * source import of a runtime construct (`import { Suspense } from
 * "react-fgr/runtime"`), which lowering re-emits itself. Whatever a
 * React-side unit still reads (an aliased hook, `Component`) stays.
 */
function pruneReactImports(program: t.Program, e: Emitter, aliases: ReadonlySet<string>) {
  // An effect-hook alias that every call site resolved is dead: the calls became
  // runtime helpers, so the declaration is unreferenced and exists only to hold
  // React imports. Dropping it is what keeps a module with no island from
  // importing React at all, which is the point of the whole boundary.
  dropResolvedAliases(program, aliases);
  const referenced = freeReferences(program);
  program.body = program.body.filter((statement) => {
    if (statement.type !== "ImportDeclaration") return true;
    if (!REACT_SOURCES.has(statement.source.value) && !RUNTIME_SOURCES.has(statement.source.value)) return true;
    statement.specifiers = statement.specifiers.filter(
      (specifier) => referenced.has(specifier.local.name) && !e.bindsHelper(specifier.local.name),
    );
    return statement.specifiers.length > 0;
  });
}

/**
 * Removes a module-level effect-hook alias that every call site resolved away.
 *
 * Deliberately not general dead-code elimination: only names the analyzer
 * recorded as aliases are considered, and only while nothing still refers to
 * them. A broader rule would have to reason about member access on the
 * right-hand side, which can run a getter — worth nothing here, since the one
 * declaration this exists to remove is `const useIso = cond ? a : b`.
 */
function dropResolvedAliases(program: t.Program, aliases: ReadonlySet<string>) {
  if (!aliases.size) return;
  const used = freeReferences(program);
  program.body = program.body.filter((statement) => {
    if (statement.type !== "VariableDeclaration") return true;
    statement.declarations = statement.declarations.filter(
      (declarator) =>
        declarator.id.type !== "Identifier" || !aliases.has(declarator.id.name) || used.has(declarator.id.name),
    );
    return statement.declarations.length > 0;
  });
}

/** True when the statement declares one of the given names. */
function declaresAny(statement: t.Statement, names: Set<string>): boolean {
  const node =
    statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
      ? (statement.declaration as t.Statement | null)
      : statement;
  if (!node) return false;
  if (node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") {
    return !!node.id && names.has(node.id.name);
  }
  if (node.type === "VariableDeclaration") {
    return node.declarations.some((d) => d.id.type === "Identifier" && names.has(d.id.name));
  }
  return false;
}

/** True when the module already has a `React` binding from an import. */
function bindsReact(program: t.Program): boolean {
  return program.body.some(
    (statement) =>
      statement.type === "ImportDeclaration" &&
      statement.source.value === "react" &&
      statement.specifiers.some(
        (specifier) =>
          (specifier.type === "ImportDefaultSpecifier" || specifier.type === "ImportNamespaceSpecifier") &&
          specifier.local.name === "React",
      ),
  );
}

export { Emitter };
