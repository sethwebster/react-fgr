/**
 * Backend: Reactive IR -> JavaScript against the signal runtime.
 *
 * The IR says what depends on what. This file decides how each relationship is
 * realised: a thunk or a cached node for a derived value, an accessor or a
 * one-shot value for a prop, a tracked effect or a mount effect, a snapshot
 * prelude or a live read.
 */

import * as t from "@babel/types";
import { rewrite, type RewriteEnv } from "./ast.js";
import { isHandlerProp } from "./analyze.js";
import { transformNode, type CompatContext } from "./react-compat.js";
import type {
  Binding,
  ComponentIR,
  EffectIR,
  HookIR,
  ModuleIR,
  PropIR,
  View,
} from "./ir.js";

export interface LowerOptions {
  /** Module specifier the emitted code imports the runtime from. */
  runtimeModule: string;
  /** Emit `const {...} = __rt` instead of an import, for embedding. */
  inject: boolean;
  /** Module specifier for the React compatibility boundary. */
  reactCompatModule: string;
}

class Emitter {
  used = new Set<string>();
  /** Helpers from the React compatibility entry, kept apart so an app with no
   *  bailouts never imports React. */
  usedCompat = new Set<string>();
  /** Components that bailed out, and so are React components at their call sites. */
  bailouts = new Set<string>();
  /** Compiled components referenced from React code, and the bridge hoisted for each. */
  bridges = new Map<string, string>();

  helper(name: string): t.Identifier {
    this.used.add(name);
    return t.identifier(name);
  }

  compatHelper(name: string): t.Identifier {
    this.usedCompat.add(name);
    return t.identifier(name);
  }

  requireBridge = (name: string): string => {
    const local = `_$bridge_${name}`;
    if (!this.bridges.has(name)) {
      this.bridges.set(name, local);
      this.usedCompat.add("bridge");
    }
    return local;
  };
}

/** Lowering-time mirror of the analyzer's environment. */
interface LEnv {
  accessors: Set<string>;
  setters: Map<string, string>;
  propsName?: string;
  snapshots?: Map<string, string>;
  propSnapshots?: Map<string, string>;
}

function newEnv(propsName?: string): LEnv {
  return { accessors: new Set(), setters: new Map(), propsName };
}

function fork(env: LEnv, add: string[] = [], remove: string[] = []): LEnv {
  const accessors = new Set(env.accessors);
  for (const name of add) accessors.add(name);
  for (const name of remove) accessors.delete(name);
  return { ...env, accessors };
}

function rewriteEnv(env: LEnv): RewriteEnv {
  return {
    isAccessor: (name) => env.accessors.has(name),
    setterTarget: (name) => env.setters.get(name) ?? null,
    propsName: env.propsName,
    snapshots: env.snapshots,
    propSnapshots: env.propSnapshots,
    isHandlerProp,
  };
}

function expr<T extends t.Node>(node: T, env: LEnv): T {
  return rewrite(node, rewriteEnv(env));
}

function thunk(body: t.Expression): t.ArrowFunctionExpression {
  return t.arrowFunctionExpression([], body);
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
    return value.callee.name === "when" || value.callee.name === "each" || value.callee.name === "match";
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* Snapshots                                                           */
/* ------------------------------------------------------------------ */

const snapName = (name: string) => `_$${name}`;
const propSnapName = (name: string) => `_$p_${name}`;

/**
 * React freezes props and state for the duration of a render, and every handler
 * or effect body closes over that frozen view. Reproducing that means reading
 * each reactive value once, on entry, rather than at the point of use.
 */
function snapshotPrelude(env: LEnv, snapshots: string[], propSnapshots: string[]): { prelude: t.Statement[]; env: LEnv } {
  if (!snapshots.length && !propSnapshots.length) return { prelude: [], env };

  const prelude: t.Statement[] = [];
  const snapMap = new Map<string, string>();
  const propMap = new Map<string, string>();

  for (const name of snapshots) {
    const local = snapName(name);
    snapMap.set(name, local);
    prelude.push(
      t.variableDeclaration("const", [
        t.variableDeclarator(t.identifier(local), t.callExpression(t.identifier(name), [])),
      ]),
    );
  }
  for (const name of propSnapshots) {
    const local = propSnapName(name);
    propMap.set(name, local);
    prelude.push(
      t.variableDeclaration("const", [
        t.variableDeclarator(
          t.identifier(local),
          t.callExpression(t.memberExpression(t.identifier(env.propsName ?? "props"), t.identifier(name)), []),
        ),
      ]),
    );
  }

  return { prelude, env: { ...env, snapshots: snapMap, propSnapshots: propMap } };
}

function blockOf(body: t.BlockStatement | t.Expression): t.BlockStatement {
  return body.type === "BlockStatement" ? body : t.blockStatement([t.returnStatement(body)]);
}

/**
 * An imperative function: params preserved, reactive reads captured at entry,
 * and the body batched so effects observe only the final state of a handler —
 * React never exposes a half-applied event.
 */
function emitImperative(
  fn: t.FunctionExpression | t.ArrowFunctionExpression | t.FunctionDeclaration,
  snapshots: string[],
  propSnapshots: string[],
  env: LEnv,
  e: Emitter,
): t.ArrowFunctionExpression | t.FunctionExpression {
  const { prelude, env: inner } = snapshotPrelude(env, snapshots, propSnapshots);
  const rewritten = expr(fn as t.Node, inner) as typeof fn;
  const original = blockOf(rewritten.body as t.BlockStatement | t.Expression);

  // Async bodies flush per-write after the first await, as React does.
  const body = rewritten.async
    ? t.blockStatement([...prelude, ...original.body])
    : t.blockStatement([
        ...prelude,
        t.returnStatement(t.callExpression(e.helper("batch"), [t.arrowFunctionExpression([], original)])),
      ]);

  if (rewritten.type === "ArrowFunctionExpression") {
    return t.arrowFunctionExpression(rewritten.params, body, rewritten.async);
  }
  return t.functionExpression(null, rewritten.params, body, false, rewritten.async);
}

/* ------------------------------------------------------------------ */
/* Bindings                                                            */
/* ------------------------------------------------------------------ */

function emitBinding(binding: Binding, env: LEnv, e: Emitter): t.Statement[] {
  switch (binding.kind) {
    case "signal": {
      const init = binding.init ? expr(binding.init, env) : t.identifier("undefined");
      const statement = t.variableDeclaration("const", [
        t.variableDeclarator(t.identifier(binding.name), t.callExpression(e.helper("signal"), [init])),
      ]);
      env.accessors.add(binding.name);
      if (binding.setter) env.setters.set(binding.setter, binding.name);
      return [statement];
    }

    case "derived": {
      const body = binding.block ? expr(binding.block, env) : expr(binding.expr, env);
      const fn = t.arrowFunctionExpression([], body as t.BlockStatement | t.Expression);
      const value = binding.memoized ? t.callExpression(e.helper("computed"), [fn]) : fn;
      env.accessors.add(binding.name);
      return [t.variableDeclaration("const", [t.variableDeclarator(t.identifier(binding.name), value)])];
    }

    case "const":
      return [expr(binding.declaration, env)];

    case "function": {
      const fn = emitImperative(binding.fn, binding.snapshots, binding.propSnapshots, env, e);
      return [t.variableDeclaration("const", [t.variableDeclarator(t.identifier(binding.name), fn)])];
    }

    case "ref": {
      const init = binding.init ? expr(binding.init, env) : t.identifier("undefined");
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
        const args = binding.call.arguments.map((arg, index) => {
          const rewritten = expr(arg as t.Expression, env);
          return (spec.args[index] ?? "raw") === "accessor" ? accessor(rewritten, env) : rewritten;
        });
        call = t.callExpression(e.helper(spec.helper), args);
      } else {
        // Custom hook parameters are accessors, exactly like component props.
        const args = binding.call.arguments.map((arg) => thunk(expr(arg as t.Expression, env)));
        call = t.callExpression(t.identifier(binding.hook), args);
      }
      for (const name of binding.accessors) env.accessors.add(name);
      return [t.variableDeclaration("const", [t.variableDeclarator(binding.pattern, call)])];
    }

    case "raw":
      return [expr(binding.statement, env)];
  }
}

function emitEffect(effect: EffectIR, env: LEnv, e: Emitter): t.Statement {
  const { prelude, env: inner } = snapshotPrelude(env, effect.snapshots, effect.propSnapshots);
  const body = blockOf(expr(effect.body as t.Node, inner) as t.BlockStatement | t.Expression);
  body.body.unshift(...prelude);
  const fn = t.arrowFunctionExpression([], body, effect.async);
  const helper = effect.timing === "mount" ? "onMount" : "effect";
  return t.expressionStatement(t.callExpression(e.helper(helper), [fn]));
}

/* ------------------------------------------------------------------ */
/* View                                                                */
/* ------------------------------------------------------------------ */

function propKey(name: string): t.Identifier | t.StringLiteral {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? t.identifier(name) : t.stringLiteral(name);
}

function emitProp(prop: PropIR, env: LEnv, e: Emitter): t.ObjectProperty {
  let value: t.Expression;
  if (prop.jsxView) {
    return t.objectProperty(propKey(prop.name), thunk(emitView(prop.jsxView, env, e)));
  }
  if (prop.handler) {
    value =
      prop.value.type === "ArrowFunctionExpression" || prop.value.type === "FunctionExpression"
        ? emitImperative(prop.value, prop.snapshots, prop.propSnapshots, env, e)
        : expr(prop.value, env);
  } else if (prop.dynamic) {
    value = accessor(expr(prop.value, env), env);
  } else {
    value = expr(prop.value, env);
  }
  return t.objectProperty(propKey(prop.name), value);
}

function emitChildren(children: View[], env: LEnv, e: Emitter): t.Expression[] {
  return children.map((child) => emitView(child, env, e));
}

function emitView(view: View, env: LEnv, e: Emitter): t.Expression {
  switch (view.kind) {
    case "text":
      return t.stringLiteral(view.value);

    case "dynamic": {
      const value = expr(view.expr, env);
      return view.reactive ? accessor(value, env) : value;
    }

    case "fragment":
      return t.arrayExpression(emitChildren(view.children, env, e));

    case "element": {
      const props = view.props.map((prop) => emitProp(prop, env, e));
      const children = emitChildren(view.children, env, e);
      const args: t.Expression[] = [t.stringLiteral(view.tag)];
      if (props.length || children.length) args.push(props.length ? t.objectExpression(props) : t.nullLiteral());
      if (children.length) args.push(t.arrayExpression(children));
      return t.callExpression(e.helper(view.namespace === "svg" ? "svg" : "h"), args);
    }

    case "component": {
      const props = view.props.map((prop) => emitProp(prop, env, e));
      if (view.children.length) {
        const children = emitChildren(view.children, env, e);
        const single = children.length === 1 && isAccessorExpression(children[0], env);
        props.push(
          t.objectProperty(
            t.identifier("children"),
            single ? children[0] : thunk(children.length === 1 ? children[0] : t.arrayExpression(children)),
          ),
        );
      }
      const name = view.target.type === "Identifier" ? view.target.name : null;
      if (view.island || (name && e.bailouts.has(name))) {
        return t.callExpression(e.compatHelper("island"), [view.target, t.objectExpression(props)]);
      }
      const target = view.runtime && name ? e.helper(name) : view.target;
      return t.callExpression(target, [t.objectExpression(props)]);
    }

    case "when": {
      const args: t.Expression[] = [
        accessor(expr(view.test, env), env),
        thunk(emitView(view.consequent, env, e)),
      ];
      if (view.alternate) args.push(thunk(emitView(view.alternate, env, e)));
      return t.callExpression(e.helper("when"), args);
    }

    case "provider": {
      const children = emitChildren(view.children, env, e);
      const value = view.valueDeps.length
        ? accessor(expr(view.value, env), env)
        : expr(view.value, env);
      return t.callExpression(e.helper("provideContext"), [
        expr(view.context, env),
        value,
        thunk(children.length === 1 ? children[0] : t.arrayExpression(children)),
      ]);
    }

    case "each": {
      const itemName = (view.item as t.Identifier).name;
      const indexName = view.index ? view.index.name : "_$i";
      const params = [t.identifier(itemName), t.identifier(indexName)];

      // The key runs against raw values; the body runs against accessors.
      const keyEnv = fork(env, [], [itemName, indexName]);
      const keyBody = view.key ? expr(view.key, keyEnv) : t.identifier(indexName);
      const rowEnv = fork(env, [itemName, indexName]);

      return t.callExpression(e.helper("each"), [
        accessor(expr(view.list, env), env),
        t.arrowFunctionExpression(params, keyBody),
        t.arrowFunctionExpression(params, emitView(view.body, rowEnv, e)),
      ]);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Units                                                               */
/* ------------------------------------------------------------------ */

function emitPropBindings(ir: ComponentIR, env: LEnv, e: Emitter): t.Statement[] {
  if (ir.destructured === null) {
    env.propsName = ir.propsName;
    return [];
  }
  const statements: t.Statement[] = [];
  for (const name of ir.destructured) {
    const access = t.memberExpression(t.identifier(ir.propsName), t.identifier(name));
    const fallback = ir.defaults[name];
    // Handler props stay plain functions on both sides of the boundary.
    const handler = isHandlerProp(name);
    const value = !fallback
      ? (access as t.Expression)
      : handler
        ? t.conditionalExpression(
            t.binaryExpression("===", access, t.identifier("undefined")),
            fallback,
            access,
          )
        : t.callExpression(e.helper("prop"), [access, thunk(fallback)]);
    statements.push(t.variableDeclaration("const", [t.variableDeclarator(t.identifier(name), value)]));
    if (!handler) env.accessors.add(name);
  }
  return statements;
}

/** Bindings and effects must be emitted before the tail, so the env is complete when it runs. */
function emitSetup(ir: ComponentIR | HookIR, env: LEnv, e: Emitter): t.Statement[] {
  const statements: t.Statement[] = [];
  for (const binding of ir.bindings) statements.push(...emitBinding(binding, env, e));
  for (const effect of ir.effects) statements.push(emitEffect(effect, env, e));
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

export function emitComponent(ir: ComponentIR, e: Emitter): t.FunctionExpression {
  const env = newEnv();
  const statements = emitPropBindings(ir, env, e);
  statements.push(...emitSetup(ir, env, e));
  if (ir.view) statements.push(t.returnStatement(emitView(ir.view, env, e)));
  return t.functionExpression(
    t.identifier(ir.name),
    [t.identifier(ir.propsName)],
    untracked(statements, e),
  );
}

/**
 * A hook hands accessors to its caller; it must not read them on the way out.
 * `return { count }` exposes the node, where `return { total: a + b }` computes
 * a value.
 */
function emitHookReturn(returns: t.Expression, env: LEnv): t.Expression {
  const passthrough = (value: t.Expression): t.Expression =>
    value.type === "Identifier" && env.accessors.has(value.name) ? value : expr(value, env);

  if (returns.type === "ObjectExpression") {
    return t.objectExpression(
      returns.properties.map((property) => {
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
  for (const name of ir.destructured ?? []) env.accessors.add(name);
  const statements = emitSetup(ir, env, e);
  if (ir.returns) statements.push(t.returnStatement(emitHookReturn(ir.returns, env)));
  const params = (ir.destructured ?? []).map((name) => t.identifier(name));
  return t.functionExpression(t.identifier(ir.name), params, untracked(statements, e));
}

/* ------------------------------------------------------------------ */
/* Module                                                              */
/* ------------------------------------------------------------------ */

export function lowerModule(program: t.Program, module: ModuleIR, options: LowerOptions): t.Program {
  const e = new Emitter();
  const compiled = new Map<string, t.FunctionExpression>();

  // Which side of the boundary each component ends up on has to be known before
  // anything is emitted: a call site's shape depends on its target's mode.
  for (const component of module.components) {
    if (component.mode === "bailout") e.bailouts.add(component.name);
  }
  const lowered = new Set(module.components.filter((c) => c.mode !== "bailout").map((c) => c.name));

  for (const hook of module.hooks) {
    if (hook.mode === "bailout") continue;
    compiled.set(hook.name, emitHook(hook, e));
  }
  for (const component of module.components) {
    if (component.mode === "bailout") continue;
    compiled.set(component.name, emitComponent(component, e));
  }

  // Bailed-out components, class components and forwardRef units keep React's
  // execution model: their JSX becomes `React.createElement`, bare React API
  // references become `React.*`, and references to compiled components are
  // bridged. Only those declarations are touched; everything else is about to
  // be replaced by its lowered form.
  const reactSide = new Set([...e.bailouts, ...module.classComponents]);
  if (reactSide.size) {
    const ctx: CompatContext = {
      compiled: lowered,
      requireBridge: e.requireBridge,
      moduleLocals: topLevelNames(program),
    };
    for (const statement of program.body) {
      if (declaresAny(statement, reactSide)) transformNode(statement, ctx);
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
          declarator.init = compiled.get(declarator.id.name)!;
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
  // (bare or previously imported from React) resolves to the runtime, not to
  // React: `createContext`, `use`, `lazy` and friends carry their contract
  // with them.
  resolveRuntimeGlobals(program, e);

  // A bridge is created once per compiled component that React renders, so its
  // identity is stable and React never remounts the subtree.
  for (const [component, local] of e.bridges) {
    program.body.push(
      t.variableDeclaration("const", [
        t.variableDeclarator(
          t.identifier(local),
          t.callExpression(t.identifier("bridge"), [t.identifier(component)]),
        ),
      ]),
    );
  }

  const needsReact = reactSide.size > 0;
  pruneReactImports(program, needsReact);

  const destructure = (names: string[], source: t.Expression) =>
    t.variableDeclaration("const", [
      t.variableDeclarator(
        t.objectPattern(names.map((name) => t.objectProperty(t.identifier(name), t.identifier(name), false, true))),
        source,
      ),
    ]);

  if (options.inject) {
    const names = [...new Set([...e.used, ...e.usedCompat, ...(needsReact ? ["React"] : [])])].sort();
    if (names.length) program.body.unshift(destructure(names, t.identifier("__rt")));
  } else {
    if (e.usedCompat.size) {
      program.body.unshift(
        t.importDeclaration(
          [...e.usedCompat].sort().map((name) => t.importSpecifier(t.identifier(name), t.identifier(name))),
          t.stringLiteral(options.reactCompatModule),
        ),
      );
    }
    if (e.used.size) {
      program.body.unshift(
        t.importDeclaration(
          [...e.used].sort().map((name) => t.importSpecifier(t.identifier(name), t.identifier(name))),
          t.stringLiteral(options.runtimeModule),
        ),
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

/**
 * Names the runtime provides as module-level globals. When emitted code (or
 * surviving source) references one and nothing local declares it, it is
 * imported from the runtime — including when the source originally imported it
 * from React: the semantic replacement travels with the name.
 */
const RUNTIME_GLOBALS = new Set([
  "use",
  "lazy",
  "memo",
  "createContext",
  "provideContext",
  "useContext",
  "useReducer",
  "useSyncExternalStore",
  "useTransition",
  "useDeferredValue",
  "useId",
  "useImperativeHandle",
  "Suspense",
  "ErrorBoundary",
  "Portal",
]);

/** React named exports whose semantics the runtime replaces; their react-import specifiers are dead. */
const REPLACED_REACT_EXPORTS = new Set([
  ...RUNTIME_GLOBALS,
  "useState",
  "useEffect",
  "useLayoutEffect",
  "useInsertionEffect",
  "useMemo",
  "useCallback",
  "useRef",
  "forwardRef",
]);

function topLevelNames(program: t.Program): Set<string> {
  const names = new Set<string>();
  for (const statement of program.body) {
    const node =
      statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
        ? (statement.declaration as t.Statement | null)
        : statement;
    if (!node) continue;
    if ((node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") && node.id) names.add(node.id.name);
    else if (node.type === "VariableDeclaration") {
      for (const declarator of node.declarations) {
        if (declarator.id.type === "Identifier") names.add(declarator.id.name);
      }
    }
  }
  return names;
}

/** Loose reference scan: every identifier name outside import declarations. */
function referencedNames(program: t.Program): Set<string> {
  const names = new Set<string>();
  const visit = (node: t.Node | null | undefined) => {
    if (!node || node.type === "ImportDeclaration") return;
    if (node.type === "Identifier") names.add(node.name);
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[node.type] || []) {
      const child = (node as any)[key];
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  };
  for (const statement of program.body) visit(statement);
  return names;
}

function resolveRuntimeGlobals(program: t.Program, e: Emitter) {
  const declared = topLevelNames(program);
  const referenced = referencedNames(program);
  for (const name of RUNTIME_GLOBALS) {
    if (referenced.has(name) && !declared.has(name)) e.used.add(name);
  }
}

/**
 * Drops react/react-dom import specifiers whose semantics moved to the runtime,
 * and whole react imports once nothing references them. A module with React
 * units keeps (or gains) the React namespace import instead.
 */
function pruneReactImports(program: t.Program, needsReact: boolean) {
  program.body = program.body.filter((statement) => {
    if (statement.type !== "ImportDeclaration") return true;
    const source = statement.source.value;
    if (source !== "react" && source !== "react-dom" && source !== "react-dom/client") return true;

    statement.specifiers = statement.specifiers.filter((specifier) => {
      if (specifier.type === "ImportSpecifier" && REPLACED_REACT_EXPORTS.has(specifier.local.name)) return false;
      return true;
    });

    if (!needsReact) return false;
    return statement.specifiers.length > 0;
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
