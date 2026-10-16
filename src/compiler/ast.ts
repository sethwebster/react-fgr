/**
 * Scope-aware AST utilities.
 *
 * Everything the compiler does to expressions — finding which reactive values an
 * expression reads, and rewriting those reads into accessor calls — needs to know
 * which identifiers are shadowed by an inner binding. That is the whole job of
 * this module.
 */

import * as t from "@babel/types";

type Replace = (node: t.Node) => void;

interface Visitor {
  enter(node: t.Node, parent: t.Node | null, key: string, replace: Replace, scope: ScopeChain): boolean | void;
}

export class ScopeChain {
  private frames: Set<string>[] = [new Set()];

  clone(): ScopeChain {
    const copy = new ScopeChain();
    copy.frames = this.frames.map((frame) => new Set(frame));
    return copy;
  }

  push(names: Iterable<string>) {
    this.frames.push(new Set(names));
  }

  pop() {
    this.frames.pop();
  }

  has(name: string): boolean {
    for (let i = this.frames.length - 1; i > 0; i--) if (this.frames[i].has(name)) return true;
    return false;
  }

  /** Number of nested lexical frames that bind this name. */
  count(name: string): number {
    let count = 0;
    for (let i = this.frames.length - 1; i > 0; i--) if (this.frames[i].has(name)) count++;
    return count;
  }
}

/** Names introduced by a binding pattern (params, declarators, catch clauses). */
export function patternNames(node: t.Node | null | undefined, out: string[] = []): string[] {
  if (!node) return out;
  switch (node.type) {
    case "Identifier":
      out.push(node.name);
      break;
    case "ObjectPattern":
      for (const prop of node.properties) {
        if (prop.type === "RestElement") patternNames(prop.argument, out);
        else patternNames(prop.value, out);
      }
      break;
    case "ArrayPattern":
      for (const element of node.elements) patternNames(element, out);
      break;
    case "AssignmentPattern":
      patternNames(node.left, out);
      break;
    case "RestElement":
      patternNames(node.argument, out);
      break;
    case "TSParameterProperty":
      patternNames(node.parameter, out);
      break;
  }
  return out;
}

function isFunctionNode(node: t.Node): node is t.Function {
  return (
    node.type === "FunctionDeclaration" ||
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression" ||
    node.type === "ObjectMethod" ||
    node.type === "ClassMethod" ||
    node.type === "ClassPrivateMethod"
  );
}

/** Names declared directly inside a statement list (let/const/var/function/class). */
function blockNames(body: t.Statement[]): string[] {
  const names: string[] = [];
  for (const statement of body) {
    if (statement.type === "VariableDeclaration") {
      for (const declarator of statement.declarations) patternNames(declarator.id, names);
    } else if (statement.type === "FunctionDeclaration" && statement.id) {
      names.push(statement.id.name);
    } else if (statement.type === "ClassDeclaration" && statement.id) {
      names.push(statement.id.name);
    }
  }
  // `var` belongs to the nearest function or static block even when written
  // below an if/loop/block. Collect those nested declarations into every
  // enclosing statement-list frame, stopping at constructs with their own var
  // scope. Direct declarations may repeat here; ScopeChain stores a Set.
  const collectVars = (node: t.Node) => {
    if (
      isFunctionNode(node) ||
      node.type === "ClassDeclaration" ||
      node.type === "ClassExpression" ||
      node.type === "StaticBlock"
    ) {
      return;
    }
    if (node.type === "VariableDeclaration" && node.kind === "var") {
      for (const declarator of node.declarations) patternNames(declarator.id, names);
    }
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[node.type] || []) {
      const child = (node as unknown as Record<string, unknown>)[key];
      if (Array.isArray(child)) {
        for (const entry of child) if (entry && typeof (entry as t.Node).type === "string") collectVars(entry as t.Node);
      } else if (child && typeof (child as t.Node).type === "string") {
        collectVars(child as t.Node);
      }
    }
  };
  for (const statement of body) collectVars(statement);
  return names;
}

function scopeNamesFor(node: t.Node): string[] | null {
  if (isFunctionNode(node)) {
    const names: string[] = [];
    for (const param of node.params) patternNames(param, names);
    if (node.type === "FunctionDeclaration" || node.type === "FunctionExpression") {
      if (node.id) names.push(node.id.name);
    }
    if (node.type !== "ArrowFunctionExpression") names.push("arguments");
    return names;
  }
  if (node.type === "ClassExpression" && node.id) return [node.id.name];
  if (node.type === "BlockStatement") return blockNames(node.body);
  if (node.type === "StaticBlock") return blockNames(node.body);
  if (node.type === "SwitchStatement") return blockNames(node.cases.flatMap((entry) => entry.consequent));
  if (node.type === "CatchClause") return patternNames(node.param);
  if (node.type === "ForStatement" || node.type === "ForOfStatement" || node.type === "ForInStatement") {
    const init = node.type === "ForStatement" ? node.init : node.left;
    if (init && init.type === "VariableDeclaration") {
      const names: string[] = [];
      for (const declarator of init.declarations) patternNames(declarator.id, names);
      return names;
    }
    return [];
  }
  return null;
}

export function walk(root: t.Node, visitor: Visitor, replaceRoot?: Replace, outerScope?: ScopeChain): void {
  const scope = outerScope?.clone() ?? new ScopeChain();

  function visit(node: t.Node, parent: t.Node | null, key: string, replace: Replace) {
    const result = visitor.enter(node, parent, key, replace, scope);
    if (result === false) return;

    // The switch discriminant evaluates before the shared case lexical
    // environment exists. Case tests and consequents run inside it. A generic
    // node-wide scope would let a case-local name incorrectly shadow a value
    // read by the discriminant.
    if (node.type === "SwitchStatement") {
      visit(node.discriminant, node, "discriminant", (next) => {
        node.discriminant = next as t.Expression;
      });
      scope.push(scopeNamesFor(node) ?? []);
      for (let i = 0; i < node.cases.length; i++) {
        visit(node.cases[i], node, "cases", (next) => {
          node.cases[i] = next as t.SwitchCase;
        });
      }
      scope.pop();
      return;
    }

    const names = scopeNamesFor(node);
    if (names) scope.push(names);

    const keys = (t.VISITOR_KEYS as Record<string, string[]>)[node.type] || [];
    for (const childKey of keys) {
      const child = (node as any)[childKey];
      if (Array.isArray(child)) {
        for (let i = 0; i < child.length; i++) {
          const item = child[i];
          if (item && typeof item.type === "string") {
            visit(item, node, childKey, (next) => {
              child[i] = next;
            });
          }
        }
      } else if (child && typeof child.type === "string") {
        visit(child, node, childKey, (next) => {
          (node as any)[childKey] = next;
        });
      }
    }

    if (names) scope.pop();
  }

  visit(
    root,
    null,
    "",
    replaceRoot ??
      (() => {
        throw new Error("react-fgr: cannot replace the traversal root");
      }),
  );
}

/** True when this Identifier node is a value reference rather than a name slot. */
export function isReferencePosition(node: t.Identifier, parent: t.Node | null, key: string): boolean {
  if (!parent) return true;
  switch (parent.type) {
    case "MemberExpression":
    case "OptionalMemberExpression":
      return key !== "property" || parent.computed;
    case "ObjectProperty":
      return key !== "key" || parent.computed;
    case "ObjectMethod":
    case "ClassMethod":
    case "ClassPrivateMethod":
    case "ClassProperty":
      return key !== "key" || (parent as any).computed;
    case "VariableDeclarator":
      return key !== "id";
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
    case "ClassDeclaration":
    case "ClassExpression":
      return key !== "id" && key !== "params";
    case "LabeledStatement":
    case "BreakStatement":
    case "ContinueStatement":
      return key !== "label";
    case "ImportSpecifier":
    case "ImportDefaultSpecifier":
    case "ImportNamespaceSpecifier":
    case "ExportSpecifier":
      return false;
    case "AssignmentPattern":
      return key !== "left";
    case "TSParameterProperty":
      return key !== "parameter";
    case "RestElement":
    case "ArrayPattern":
    case "ObjectPattern":
      return false;
    case "JSXAttribute":
      return false;
    default:
      return true;
  }
}

export interface FreeIdentifiers {
  /** Every free identifier referenced as a value. */
  names: Set<string>;
  /** `props.x` member reads, when the unit takes a props object. */
  props: Set<string>;
}

/**
 * The prop key a member expression reads off the props record, or null when the
 * node is not one. A statically known key is either a plain member (`props.x`)
 * or a computed one spelled with a string literal (`props["aria-label"]`) —
 * the same read, and the only spelling for a key that is not an identifier.
 */
export function propsKeyOf(
  node: t.Node,
  propsName: string | undefined,
  scope: { has(name: string): boolean },
): string | null {
  if (!propsName) return null;
  if (node.type !== "MemberExpression" && node.type !== "OptionalMemberExpression") return null;
  if (node.object.type !== "Identifier" || node.object.name !== propsName) return null;
  if (scope.has(propsName)) return null;
  if (!node.computed && node.property.type === "Identifier") return node.property.name;
  if (node.computed && node.property.type === "StringLiteral") return node.property.value;
  return null;
}

/** Free (unshadowed) value references in a subtree. */
export function freeIdentifiers(root: t.Node, propsName?: string): FreeIdentifiers {
  const result: FreeIdentifiers = { names: new Set(), props: new Set() };
  walk(root, {
    enter(node, parent, key, _replace, scope) {
      const propKey = propsKeyOf(node, propsName, scope);
      if (propKey !== null) {
        result.props.add(propKey);
        return false;
      }
      if (node.type !== "Identifier") return;
      if (!isReferencePosition(node, parent, key)) return;
      if (scope.has(node.name)) return;
      result.names.add(node.name);
    },
  });
  return result;
}

export interface RewriteEnv {
  /** The local identifier for a runtime helper (aliased when the source occupies the name). */
  helper(name: string): t.Identifier;
  /** A local name free of collisions with the source, stable per prefix. */
  local(prefix: string): string;
  isAccessor(name: string): boolean;
  /** Compiler-created compact sources are read/written through shared helpers. */
  isSource?(name: string): boolean;
  /** Component inputs accept either accessor functions or compact sources. */
  isInput?(name: string): boolean;
  /** Maps a setter name to the signal identifier it writes. */
  setterTarget(name: string): string | null;
  /** When set, reads are replaced by these locals instead of accessor calls. */
  snapshots?: Map<string, string>;
  propsName?: string;
  /** Snapshot locals keyed by prop name, for `props.x` reads. */
  propSnapshots?: Map<string, string>;
  /** Handler props are passed as plain functions, so `props.onX` is not a read. */
  isHandlerProp?(name: string): boolean;
  /**
   * A hook's positional parameters. A whole-object one can hold a bridge's
   * props proxy, whose fields are compact sources — a member read off it must
   * normalize through `readInput`, or `options.start ?? fallback` keeps the
   * truthy source record where React had `undefined`.
   */
  isHookParam?(name: string): boolean;
  onWriteToReactive?(name: string): void;
  /**
   * When set, callbacks handed to deferred callees (`setTimeout`, `.then`, ...)
   * are wrapped in the returned helper so they run against the event frame
   * that scheduled them.
   */
  bindDeferred?(): t.Identifier;
}

/** Deep-clones `node` and rewrites reactive reads/writes into runtime form. */
export function rewrite<T extends t.Node>(node: T, env: RewriteEnv): T {
  return rewriteNode(node, env, true);
}

/**
 * Whether the one required deep clone keeps source positions.
 *
 * Off, every emitted expression drops its position, which is why lowered output
 * used to map back to nothing but the component's declaration line. On, the
 * positions survive into the emitted code and a stack frame can name the line
 * the developer wrote. It costs a position object per cloned node, so it is
 * paid only by a build that asked for a map.
 */
let keepLocations = false;

export function setKeepLocations(on: boolean): void {
  keepLocations = on;
}

function rewriteNode<T extends t.Node>(node: T, env: RewriteEnv, clone: boolean, outerScope?: ScopeChain): T {
  // Recursive setter arguments are already inside that clone and are therefore
  // rewritten in place.
  let result = (clone ? t.cloneNode(node, true, !keepLocations) : node) as T;
  walk(result, {
    enter(current, parent, key, replace, scope) {
      // `{ count }` must become `{ count: count() }`, not stay shorthand.
      if (current.type === "ObjectProperty" && current.shorthand && current.key.type === "Identifier") {
        current.shorthand = false;
        current.key = t.identifier(current.key.name);
      }

      // props.x  ->  readInput(props.x)  (or a snapshot local). A rest binding's
      // static reads were normalized onto this same path by the analyzer.
      const propKey = propsKeyOf(current, env.propsName, scope);
      if (propKey !== null) {
        const snapshot = env.propSnapshots?.get(propKey);
        if (!snapshot && env.isHandlerProp?.(propKey)) return false;
        replace(
          snapshot
            ? t.identifier(snapshot)
            : t.callExpression(env.helper("readInput"), [current as t.Expression]),
        );
        return false;
      }

      // options.x -> readInput(options().x): a member VALUE READ off a hook
      // parameter normalizes, because a whole-object parameter can be the
      // bridge's props proxy and its fields are compact sources. For a plain
      // value parameter the outer readInput is the identity, so one emission
      // serves both shapes the analyzer cannot tell apart. Callee positions
      // (`start.startsWith(...)`) keep the method receiver and stay untouched;
      // handler-named fields stay plain functions; assignment targets are not
      // reads. The sixth seam family, found by the fuzzer.
      if (
        env.isHookParam &&
        (current.type === "MemberExpression" || current.type === "OptionalMemberExpression") &&
        !current.computed &&
        current.object.type === "Identifier" &&
        env.isHookParam(current.object.name) &&
        !scope.has(current.object.name) &&
        current.property.type === "Identifier" &&
        !env.isHandlerProp?.(current.property.name) &&
        !((parent?.type === "CallExpression" || parent?.type === "OptionalCallExpression") && key === "callee") &&
        !(parent?.type === "AssignmentExpression" && key === "left") &&
        !(parent?.type === "UpdateExpression") &&
        !(parent?.type === "UnaryExpression" && parent.operator === "delete")
      ) {
        const objectCall = t.callExpression(t.identifier(current.object.name), []);
        const member =
          current.type === "OptionalMemberExpression"
            ? t.optionalMemberExpression(objectCall, t.identifier(current.property.name), false, current.optional)
            : t.memberExpression(objectCall, t.identifier(current.property.name));
        replace(t.callExpression(env.helper("readInput"), [member as t.Expression]));
        return false;
      }

      if (env.bindDeferred && current.type === "CallExpression") wrapDeferredArguments(current, env.bindDeferred, scope);

      // A helper the analyzer named rather than the developer. It is bound to
      // the runtime import here, at the one place that knows both the emitter
      // and whether the name is shadowed by something in scope.
      if (
        current.type === "CallExpression" &&
        current.callee.type === "Identifier" &&
        ANALYZER_HELPERS.has(current.callee.name) &&
        !scope.has(current.callee.name)
      ) {
        current.callee = env.helper(current.callee.name);
      }

      if (current.type === "CallExpression" && current.callee.type === "Identifier" && !scope.has(current.callee.name)) {
        const target = env.setterTarget(current.callee.name);
        if (target) {
          const args = current.arguments.map((arg) =>
            rewriteNode(arg as t.Node, env, false, scope),
          ) as t.CallExpression["arguments"];
          replace(
            env.isSource?.(target)
              ? t.callExpression(env.helper("writeSource"), [t.identifier(target), ...args])
              : t.callExpression(t.memberExpression(t.identifier(target), t.identifier("set")), args),
          );
          return false;
        }
      }

      if (current.type !== "Identifier") return;
      if (!isReferencePosition(current, parent, key)) return;
      if (scope.has(current.name)) return;

      const target = env.setterTarget(current.name);
      if (target) {
        const next = env.local("_$next");
        replace(
          env.isSource?.(target)
            ? t.arrowFunctionExpression(
                [t.identifier(next)],
                t.callExpression(env.helper("writeSource"), [t.identifier(target), t.identifier(next)]),
              )
            : t.memberExpression(t.identifier(target), t.identifier("set")),
        );
        return false;
      }

      if (!env.isAccessor(current.name)) return;

      if (
        parent &&
        parent.type === "AssignmentExpression" &&
        key === "left" &&
        env.onWriteToReactive
      ) {
        env.onWriteToReactive(current.name);
        return false;
      }

      const snapshot = env.snapshots?.get(current.name);
      replace(
        snapshot
          ? t.identifier(snapshot)
          : env.isSource?.(current.name)
            ? t.callExpression(env.helper("readSource"), [t.identifier(current.name)])
            : env.isInput?.(current.name)
              ? t.callExpression(env.helper("readInput"), [t.identifier(current.name)])
            : t.callExpression(t.identifier(current.name), []),
      );
      return false;
    },
  }, (next) => {
    result = next as T;
  }, outerScope);
  return result;
}

/**
 * Calls the analyzer emits by name, which lowering binds to the runtime import.
 * A developer's own `guarded` shadows these, which is why the check consults
 * the scope chain.
 */
const ANALYZER_HELPERS = new Set(["guarded", "defaulted"]);

/** Functions whose callbacks run after the current turn, where React would have captured a snapshot. */
const DEFERRED_CALLEES = new Set([
  "setTimeout",
  "setInterval",
  "queueMicrotask",
  "requestAnimationFrame",
  "requestIdleCallback",
  "then",
  "catch",
  "finally",
]);
/** Deferred callees whose every argument is a callback; the others take one callback first. */
const THENABLE_METHODS = new Set(["then", "catch", "finally"]);

/** Wraps the callback arguments of a deferred callee in place: `setTimeout(bindFrame(fn), ms)`. */
function wrapDeferredArguments(call: t.CallExpression, helper: () => t.Identifier, scope: ScopeChain): void {
  const name = calleeName(call);
  if (!name || !DEFERRED_CALLEES.has(name)) return;
  if (call.callee.type === "Identifier" && scope.has(name)) return;
  const count = THENABLE_METHODS.has(name) ? call.arguments.length : 1;
  for (let index = 0; index < count && index < call.arguments.length; index++) {
    const argument = call.arguments[index];
    if (argument.type === "SpreadElement" || argument.type === "ArgumentPlaceholder") continue;
    call.arguments[index] = t.callExpression(helper(), [argument]);
  }
}

export function calleeName(node: t.CallExpression): string | null {
  if (node.callee.type === "Identifier") return node.callee.name;
  if (node.callee.type === "MemberExpression" && !node.callee.computed && node.callee.property.type === "Identifier") {
    return node.callee.property.name;
  }
  return null;
}

/** True when the body defers work past the current turn, so React-style snapshots are observable. */
export function defersWork(root: t.Node): boolean {
  let deferred = false;
  walk(root, {
    enter(node) {
      if (deferred) return false;
      if (node.type === "AwaitExpression") deferred = true;
      else if (node.type === "CallExpression") {
        const name = calleeName(node);
        if (name && DEFERRED_CALLEES.has(name)) deferred = true;
      } else if (isFunctionNode(node) && node.async) deferred = true;
    },
  });
  return deferred;
}

/**
 * Every identifier name the program binds or references — the names generated
 * code must not collide with. Property names (`obj.signal`, `{ signal: 1 }`)
 * are not bindings and do not count. `dead` names a module-level binding known
 * not to survive lowering: it and its unshadowed references are left out.
 */
export function identifierNames(program: t.Program, dead?: Set<string>): Set<string> {
  const names = new Set<string>();
  const isPropertyName = (parent: t.Node | null, key: string): boolean => {
    if (!parent) return false;
    switch (parent.type) {
      case "MemberExpression":
      case "OptionalMemberExpression":
        return key === "property" && !parent.computed;
      case "ObjectProperty":
      case "ObjectMethod":
      case "ClassMethod":
      case "ClassProperty":
        return key === "key" && !parent.computed;
      case "ImportSpecifier":
        return key === "imported";
      case "ExportSpecifier":
        return key === "exported";
      default:
        return false;
    }
  };
  walk(program, {
    enter(node, parent, key, _replace, scope) {
      if (node.type !== "Identifier") return;
      if (isPropertyName(parent, key)) return false;
      if (dead?.has(node.name) && !scope.has(node.name)) return false;
      names.add(node.name);
      return false;
    },
  });
  return names;
}

/** `preferred`, or `preferred_N` when taken; the result is recorded in `occupied`. */
export function uniqueName(preferred: string, occupied: Set<string>): string {
  let name = preferred;
  let suffix = 0;
  while (occupied.has(name)) name = `${preferred}_${++suffix}`;
  occupied.add(name);
  return name;
}
