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
import { PROPERTY_PROPS, parserFostersText, parserRestructures, reactEventName } from "../shared/dom-tables.js";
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

  /** Static HTML -> hoisted template identifier, shared across call sites. */
  templates = new Map<string, string>();

  template(html: string): t.Identifier {
    let name = this.templates.get(html);
    if (!name) {
      name = `_$tmpl${this.templates.size}`;
      this.templates.set(html, name);
      this.used.add("template");
    }
    return t.identifier(name);
  }
}

/** Lowering-time mirror of the analyzer's environment. */
interface LEnv {
  accessors: Set<string>;
  /** Reactive bindings represented by compact source records, not functions. */
  sources: Set<string>;
  /** Component prop locals that may be an accessor or compact source. */
  inputs: Set<string>;
  setters: Map<string, string>;
  propsName?: string;
  snapshots?: Map<string, string>;
  propSnapshots?: Map<string, string>;
  /** Inside a keyed-list row: the row-scoped accessor names (item, index). */
  rowScope?: Set<string>;
  /** Selector locals hoisted for this list, keyed by source accessor name. */
  selectors?: Map<string, t.Identifier>;
}

function newEnv(propsName?: string): LEnv {
  return { accessors: new Set(), sources: new Set(), inputs: new Set(), setters: new Map(), propsName };
}

function fork(env: LEnv, add: string[] = [], remove: string[] = []): LEnv {
  const accessors = new Set(env.accessors);
  const sources = new Set(env.sources);
  const inputs = new Set(env.inputs);
  for (const name of add) accessors.add(name);
  for (const name of remove) {
    accessors.delete(name);
    sources.delete(name);
    inputs.delete(name);
  }
  return { ...env, accessors, sources, inputs };
}

function rewriteEnv(env: LEnv): RewriteEnv {
  return {
    isAccessor: (name) => env.accessors.has(name),
    isSource: (name) => env.sources.has(name),
    isInput: (name) => env.inputs.has(name),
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
    return (
      value.callee.name === "when" ||
      value.callee.name === "each" ||
      value.callee.name === "eachSource" ||
      value.callee.name === "match"
    );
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
        t.variableDeclarator(
          t.identifier(local),
          env.sources.has(name)
            ? t.callExpression(t.identifier("readSource"), [t.identifier(name)])
            : env.inputs.has(name)
              ? t.callExpression(t.identifier("readInput"), [t.identifier(name)])
            : t.callExpression(t.identifier(name), []),
        ),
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
 * and the body run as one event frame so it and every local function it calls
 * share a single React render snapshot. Writes apply together when the frame
 * ends, and callbacks it defers stay bound to that frame's reads.
 */
function emitImperative(
  fn: t.FunctionExpression | t.ArrowFunctionExpression | t.FunctionDeclaration,
  snapshots: string[],
  propSnapshots: string[],
  env: LEnv,
  e: Emitter,
): t.ArrowFunctionExpression | t.FunctionExpression {
  const { prelude, env: inner } = snapshotPrelude(env, snapshots, propSnapshots);
  const rewritten = rewrite(fn as t.Node, { ...rewriteEnv(inner), bindDeferred: () => e.helper("bindFrame") }) as typeof fn;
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
  return t.functionExpression(null, rewritten.params, body, false, rewritten.async);
}

/* ------------------------------------------------------------------ */
/* Bindings                                                            */
/* ------------------------------------------------------------------ */

function emitBinding(binding: Binding, env: LEnv, e: Emitter, compactSources: boolean): t.Statement[] {
  switch (binding.kind) {
    case "signal": {
      const init = binding.init ? expr(binding.init, env) : t.identifier("undefined");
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
        // Arguments past the declared list follow the last declared policy,
        // so a variadic helper like useReactHook(hook, ...args) can say
        // "hook raw, everything after it as accessors".
        const policyAt = (index: number) => spec.args[index] ?? spec.args[spec.args.length - 1] ?? "raw";
        const args = binding.call.arguments.map((arg, index) => {
          const rewritten = expr(arg as t.Expression, env);
          return policyAt(index) === "accessor" ? accessor(rewritten, env) : rewritten;
        });
        // The hook island lives in the React compatibility entry: only a
        // module that actually islands a hook pays for React.
        const helper = spec.helper === "useReactHook" ? e.compatHelper(spec.helper) : e.helper(spec.helper);
        call = t.callExpression(helper, args);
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
  const helper = `${effect.phase}Effect`;
  return t.expressionStatement(
    t.callExpression(e.helper(helper), [fn, t.booleanLiteral(effect.timing === "tracked")]),
  );
}

/* ------------------------------------------------------------------ */
/* View                                                                */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Template compilation                                                */
/* ------------------------------------------------------------------ */

const VOID_ELEMENTS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr",
]);

const ATTRIBUTE_NAMES: Record<string, string> = { className: "class", htmlFor: "for" };

/** Events that bubble reliably and are safe to delegate to the document. */
const DELEGATABLE_EVENTS = new Set([
  "click", "dblclick", "mousedown", "mouseup", "input", "change",
  "keydown", "keyup", "keypress", "pointerdown", "pointerup", "touchstart", "touchend",
]);

function escapeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

type TplOp =
  | { kind: "bind"; path: number[]; name: string; value: t.Expression }
  | { kind: "set"; path: number[]; name: string; value: t.Expression }
  | { kind: "event"; path: number[]; event: string; capture: boolean; handler: t.Expression }
  | { kind: "ref"; path: number[]; value: t.Expression }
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

function isMarkerChild(view: View): boolean {
  return view.kind !== "text" && view.kind !== "element";
}

/** Exact static dependency vector available for safe scalar-sink fusion. */
function scalarSinkDeps(view: View): string[] | undefined {
  return view.kind === "dynamic" && view.reactive && view.deps.length ? [...view.deps].sort() : undefined;
}

interface TplPlan {
  html: string[];
  ops: TplOp[];
}

/** A literal the serializer can place directly in the HTML string. */
function staticAttrText(value: t.Expression): string | true | null | undefined {
  switch (value.type) {
    case "StringLiteral":
      return value.value;
    case "NumericLiteral":
      return String(value.value);
    case "BooleanLiteral":
      return value.value ? true : undefined;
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
  const plan: TplPlan = { html: [], ops: [] };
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
  const selection = expr(prop.value, env);
  if (prop.value.type === "Identifier" || !prop.deps.length) return selection;
  const args = t.identifier("_$args");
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

  for (const prop of view.props) {
    if (prop.jsxView) {
      plan.ops.push({ kind: "set", path, name: prop.name, value: thunk(emitView(prop.jsxView, env, e)) });
      continue;
    }
    if (prop.name === "ref") {
      plan.ops.push({ kind: "ref", path, value: expr(prop.value, env) });
      continue;
    }
    if (prop.handler) {
      const event = reactEventName(prop.name);
      if (event) {
        plan.ops.push({ kind: "event", path, event: event.type, capture: event.capture, handler: emitHandler(prop, env, e) });
        continue;
      }
    }
    if (prop.dynamic) {
      plan.ops.push({ kind: "bind", path, name: prop.name, value: accessor(expr(prop.value, env), env) });
      continue;
    }
    const literal = staticAttrText(prop.value);
    if (literal === null || PROPERTY_PROPS.has(prop.name) || prop.name === "style") {
      plan.ops.push({ kind: "set", path, name: prop.name, value: expr(prop.value, env) });
      continue;
    }
    if (literal === undefined) continue;
    const attr = ATTRIBUTE_NAMES[prop.name] ?? prop.name;
    plan.html.push(literal === true ? ` ${attr}=""` : ` ${attr}="${escapeAttr(literal)}"`);
  }

  plan.html.push(">");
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
          plan.html.push("<!---->");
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

/** Turns a plan into `(() => { const _r = _$tmplN(); ...ops; return _r; })()`. */
function emitTemplate(plan: TplPlan, env: LEnv, e: Emitter): t.Expression {
  const statements: t.Statement[] = [];
  const locals = new Map<string, t.Identifier>();
  const root = t.identifier("_$r");
  statements.push(
    t.variableDeclaration("const", [t.variableDeclarator(root, t.callExpression(e.template(plan.html.join("")), []))]),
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

    const id = t.identifier(`_$n${locals.size}`);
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

  type InsertOp = Extract<TplOp, { kind: "insert" }>;
  const candidates = new Map<string, Array<{ index: number; op: InsertOp }>>();
  for (let index = 0; index < plan.ops.length; index++) {
    const op = plan.ops[index];
    if (op.kind !== "insert" || !op.bind || !op.deps?.length) continue;
    const key = op.deps.join("\u0000");
    const group = candidates.get(key) || [];
    group.push({ index, op });
    candidates.set(key, group);
  }
  const fusedAt = new Map<number, InsertOp[]>();
  const fusedRest = new Set<number>();
  for (const group of candidates.values()) {
    if (group.length < 2) continue;
    fusedAt.set(group[0].index, group.map((entry) => entry.op));
    for (let index = 1; index < group.length; index++) fusedRest.add(group[index].index);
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
      const currents = fused.map(() => t.identifier(`_$s${fusedSlot++}`));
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
            !op.capture && DELEGATABLE_EVENTS.has(op.event)
              ? t.callExpression(e.helper("delegate"), [
                  nodeRef(op.path),
                  t.stringLiteral(op.event),
                  op.handler,
                ])
              : t.callExpression(t.memberExpression(nodeRef(op.path), t.identifier("addEventListener")), [
                  t.stringLiteral(op.event),
                  op.handler,
                  ...(op.capture ? [t.booleanLiteral(true)] : []),
                ]),
          ),
        );
        break;
      case "ref": {
        const statement = t.expressionStatement(
          t.callExpression(e.helper("applyRef"), [nodeRef(op.path), op.value]),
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
              t.callExpression(e.helper(op.bind ? "bindText" : "insert"), [nodeRef(op.path), op.value]),
            ),
          );
          break;
        }
        const marker = nodeRef(op.path);
        const parent = nodeRef(op.path.slice(0, -1));
        statements.push(
          t.expressionStatement(
            t.callExpression(e.helper(op.bind ? "bindText" : "insert"), [parent, op.value, marker]),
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
    if (current.kind === "each") walk(current.body);
  };
  walk(view);
  return [...sources];
}

/** A view that is a foreign React component (island) or fragments/text around them. */
function isForeignComponentView(view: View): boolean {
  if (view.kind === "component") return !!view.island;
  if (view.kind === "fragment") return view.children.every(isForeignComponentView);
  return false;
}

function propKey(name: string): t.Identifier | t.StringLiteral {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? t.identifier(name) : t.stringLiteral(name);
}

function emitProp(prop: PropIR, env: LEnv, e: Emitter, compactInput = false): t.ObjectProperty {
  let value: t.Expression;
  if (prop.jsxView) {
    // A JSX-valued prop is a view, not data: wrapped so a React island can
    // tell it from a plain array/object prop and compose it as an element.
    return t.objectProperty(
      propKey(prop.name),
      t.callExpression(e.helper("jsxProp"), [thunk(emitView(prop.jsxView, env, e))]),
    );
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
      value = thunk(t.callExpression(selectorId, [expr(match.key, env)]));
    } else if (
      prop.value.type === "Identifier" &&
      compactInput &&
      (env.sources.has(prop.value.name) || env.inputs.has(prop.value.name))
    ) {
      // Native component inputs use readInput(), so an already-reactive source
      // can cross directly instead of being wrapped in one accessor closure.
      value = t.identifier(prop.value.name);
    } else {
      const rewritten = accessor(expr(prop.value, env), env);
      value = prop.cutoff ? t.callExpression(e.helper("computed"), [rewritten]) : rewritten;
    }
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
      const plan = planElement(view, env, e);
      if (plan) return emitTemplate(plan, env, e);
      const props = view.props.map((prop) => emitProp(prop, env, e));
      const children = emitChildren(view.children, env, e);
      const args: t.Expression[] = [t.stringLiteral(view.tag)];
      if (props.length || children.length) args.push(props.length ? t.objectExpression(props) : t.nullLiteral());
      if (children.length) args.push(t.arrayExpression(children));
      return t.callExpression(e.helper(view.namespace === "svg" ? "svg" : "h"), args);
    }

    case "component": {
      const name = view.target.type === "Identifier" ? view.target.name : null;
      const isIsland = view.island || (name && e.bailouts.has(name));
      const props = view.props.map((prop) => emitProp(prop, env, e, !isIsland && !view.runtime));

      if (view.children.length) {
        const children = emitChildren(view.children, env, e);
        // An island whose children are themselves all foreign components (a
        // <Routes> of <Route>s, a Radix compound) gets them as a plain array of
        // descriptors — no thunk — so the runtime composes one React element
        // tree without evaluating anything, and libraries that introspect their
        // children see the real component types.
        const allForeign = isIsland && view.children.every(isForeignComponentView);
        const single = children.length === 1 && isAccessorExpression(children[0], env);
        props.push(
          t.objectProperty(
            t.identifier("children"),
            allForeign
              ? t.arrayExpression(children)
              : single
                ? children[0]
                : thunk(children.length === 1 ? children[0] : t.arrayExpression(children)),
          ),
        );
      }
      if (isIsland) {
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
      return t.callExpression(e.helper(view.logical ? "and" : "when"), args);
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
      // The key callback always receives (item, index); the render arrow's
      // arity tells the runtime whether the row needs an index signal at all.
      const keyParams = [t.identifier(itemName), t.identifier(indexName)];
      const params = view.index
        ? [t.identifier(itemName), t.identifier(indexName)]
        : [t.identifier(itemName)];

      // The key runs against raw values; the body runs against accessors.
      const keyEnv = fork(env, [], [itemName, indexName]);
      const keyBody = view.key ? expr(view.key, keyEnv) : t.identifier(indexName);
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
          const id = t.identifier(`_$sel_${source}`);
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

      const call = t.callExpression(e.helper("eachSource"), [
        accessor(expr(view.list, env), env),
        t.arrowFunctionExpression(keyParams, keyBody),
        t.arrowFunctionExpression(params, emitView(view.body, rowEnv, e)),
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
  if (ir.destructured === null) {
    env.propsName = ir.propsName;
    e.helper("readInput");
    return [];
  }
  const statements: t.Statement[] = [];
  for (const { key, local: name } of ir.destructured) {
    const property = propKey(key);
    const access = t.memberExpression(t.identifier(ir.propsName), property, property.type === "StringLiteral");
    const fallback = ir.defaults[name];
    // Handler props stay plain functions on both sides of the boundary.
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
    statements.push(t.variableDeclaration("const", [t.variableDeclarator(t.identifier(name), value)]));
    if (!handler) {
      env.accessors.add(name);
      env.inputs.add(name);
      e.helper("readInput");
    }
  }
  return statements;
}

/** Bindings and effects must be emitted before the tail, so the env is complete when it runs. */
function emitSetup(ir: ComponentIR | HookIR, env: LEnv, e: Emitter, compactSources: boolean): t.Statement[] {
  const statements: t.Statement[] = [];
  for (const binding of ir.bindings) statements.push(...emitBinding(binding, env, e, compactSources));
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
  return t.functionExpression(
    t.identifier(ir.name),
    [t.identifier(ir.propsName)],
    componentScope(statements, e),
  );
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
    if (value.type === "Identifier") return env.accessors.has(value.name) ? value : expr(value, env);
    if (value.type === "ArrowFunctionExpression" || value.type === "FunctionExpression") return expr(value, env);
    const rewritten = expr(value, env);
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
  for (const { local } of ir.destructured ?? []) env.accessors.add(local);
  const statements = emitSetup(ir, env, e, false);
  if (ir.returns) statements.push(t.returnStatement(emitHookReturn(ir.returns, env, e)));
  const params = (ir.destructured ?? []).map(({ local }) => t.identifier(local));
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

  // Hoisted templates go directly under the imports: one parse per shape.
  if (e.templates.size) {
    const declarations = [...e.templates].map(([html, name]) =>
      t.variableDeclaration("const", [
        t.variableDeclarator(
          t.identifier(name),
          t.callExpression(t.identifier("template"), [t.stringLiteral(html)]),
        ),
      ]),
    );
    program.body.unshift(...declarations);
  }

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
  "useOptimistic",
  "useActionState",
  "useDeferredValue",
  "useId",
  "useImperativeHandle",
  "Suspense",
  "ErrorBoundary",
  "Portal",
  "stableField",
  "initialState",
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
  "useEffectEvent",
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
