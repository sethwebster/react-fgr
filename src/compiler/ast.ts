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
  externalReads?: boolean;
  externalObjectKeys?: boolean;
  externalReadMethods?: ReadonlySet<string>;
  externalMethods?: ReadonlySet<string>;
  isExternalReference?(name: string): boolean;
  externalMethodRead?(name: string, method: string): boolean;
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
export function rewrite<T extends t.Node>(node: T, env: RewriteEnv, referenceResult = false): T {
  return rewriteNode(node, env, true, undefined, referenceResult);
}

function hasReactiveRoot(expression: t.Node, env: RewriteEnv, scope: ScopeChain): boolean {
  while (t.isMemberExpression(expression) || t.isOptionalMemberExpression(expression) || t.isCallExpression(expression) || t.isOptionalCallExpression(expression)) {
    expression = t.isMemberExpression(expression) || t.isOptionalMemberExpression(expression) ? expression.object : expression.callee;
  }
  return t.isIdentifier(expression) && !scope.has(expression.name) &&
    (env.isAccessor(expression.name) || expression.name === env.propsName);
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

interface OptionalContext {
  blocks: WeakMap<t.Node, t.BlockStatement>;
  declarations: Map<t.BlockStatement, t.Identifier[]>;
  next: number;
}

function rewriteNode<T extends t.Node>(node: T, env: RewriteEnv, clone: boolean, outerScope?: ScopeChain, referenceResult = false, optionalContext?: OptionalContext): T {
  // Recursive setter arguments are already inside that clone and are therefore
  // rewritten in place.
  let result = (clone ? t.cloneNode(node, true, !keepLocations) : node) as T;
  const ownsContext = env.externalReads && !optionalContext;
  const context = optionalContext ?? (env.externalReads ? { blocks: new WeakMap<t.Node, t.BlockStatement>(), declarations: new Map<t.BlockStatement, t.Identifier[]>(), next: 0 } : undefined);
  if (ownsContext && context) {
    const collect = (node: t.Node, block?: t.BlockStatement) => {
      if (t.isArrowFunctionExpression(node) && node.async && !t.isBlockStatement(node.body)) node.body = t.blockStatement([t.returnStatement(node.body)]);
      if (t.isFunction(node)) block = t.isBlockStatement(node.body) ? node.body : undefined;
      if (t.isBlockStatement(node)) block = node;
      if (block) context.blocks.set(node, block);
      for (const key of t.VISITOR_KEYS[node.type] ?? []) {
        const child = (node as any)[key];
        for (const value of Array.isArray(child) ? child : [child]) if (value?.type) collect(value, block);
      }
    };
    collect(result);
  }
  const recurse = <N extends t.Node>(node: N, env: RewriteEnv, clone: boolean, scope?: ScopeChain, forward = false): N =>
    rewriteNode(node, env, clone, scope, forward, context);
  const references = new Set<t.Node>();
  const preserve = (node: t.Node) => {
    references.add(node);
    if (t.isConditionalExpression(node)) { preserve(node.consequent); preserve(node.alternate); }
    else if (t.isLogicalExpression(node)) preserve(node.right);
    else if (t.isSequenceExpression(node)) preserve(node.expressions[node.expressions.length - 1]);
    else if (t.isObjectExpression(node)) {
      for (const property of node.properties) if (t.isObjectProperty(property)) preserve(property.value);
    } else if (t.isArrayExpression(node)) {
      for (const element of node.elements) if (element && !t.isSpreadElement(element)) preserve(element);
    } else if (t.isTSAsExpression(node) || t.isTSTypeAssertion(node) || t.isTSSatisfiesExpression(node) || t.isTSNonNullExpression(node) || t.isParenthesizedExpression(node)) preserve(node.expression);
  };
  if (referenceResult) preserve(result);
  const consume = (value: t.Expression, original: t.Node) => {
    if (!env.externalReads || references.has(original)) return value;
    return t.callExpression(env.helper("externalValue"), [value]);
  };
  walk(result, {
    enter(current, parent, key, replace, scope) {
      if (env.externalReads && references.has(current) && t.isLogicalExpression(current) && current.operator !== "&&") {
        // Selecting an external object needs a presence dependency as well as
        // the eventual leaf. The path contract deliberately does not bind that
        // intermediate value; require an explicit read before forwarding it.
        replace(t.logicalExpression(current.operator,
          t.callExpression(env.helper("externalFallback"), [recurse(current.left, env, false, scope, true)]),
          recurse(current.right, env, false, scope, true),
        ));
        return false;
      }
      // `{ count }` must become `{ count: count() }`, not stay shorthand.
      if (current.type === "ObjectProperty" && current.shorthand && current.key.type === "Identifier") {
        current.shorthand = false;
        current.key = t.identifier(current.key.name);
      }

      if (env.externalReads && context) {
        const optionalCall = t.isOptionalCallExpression(current) ? current : undefined;
        const optionalDelete = t.isUnaryExpression(current, { operator: "delete" }) && t.isOptionalMemberExpression(current.argument) ? current : undefined;
        const chain = optionalCall ? optionalCall.callee : optionalDelete ? optionalDelete.argument : current;
        if ((t.isOptionalMemberExpression(chain) || optionalCall) && hasReactiveRoot(chain, env, scope)) {
          const steps: (t.MemberExpression | t.OptionalMemberExpression | t.OptionalCallExpression)[] = [];
          let base: t.Expression | t.Super | t.V8IntrinsicIdentifier = optionalCall ?? chain as t.Expression;
          while (t.isMemberExpression(base) || t.isOptionalMemberExpression(base) || t.isOptionalCallExpression(base)) {
            steps.unshift(base);
            base = t.isMemberExpression(base) || t.isOptionalMemberExpression(base) ? base.object : base.callee;
          }
          const block = context.blocks.get(current);
          const step = (index: number, receiver: t.Expression, thisArg?: t.Expression): t.Expression => {
            const node = steps[index];
            const local = t.identifier(env.local(`_$optional_${context.next++}`));
            const member = t.isMemberExpression(node) || t.isOptionalMemberExpression(node);
            let access: t.Expression;
            let input = receiver;
            if (member) {
              const name = !node.computed && t.isIdentifier(node.property) ? node.property.name
                : t.isStringLiteral(node.property) || t.isNumericLiteral(node.property) ? String(node.property.value) : undefined;
              input = t.callExpression(env.helper("externalGuard"), [receiver, t.stringLiteral(optionalDelete ? "write" : "optional"), ...(name !== undefined ? [t.stringLiteral(name)] : [])]);
              const property = node.computed ? recurse(node.property, env, false, scope) as t.Expression : node.property as t.Expression;
              access = t.memberExpression(local, property, node.computed);
            } else {
              if (index === 0) input = t.callExpression(env.helper("externalGuard"), [receiver, t.stringLiteral("optional")]);
              access = t.callExpression(env.helper("externalInvoke"), [local, thisArg ?? t.unaryExpression("void", t.numericLiteral(0)), ...node.arguments.map(arg => recurse(arg, env, false, scope))]);
            }
            const next = index + 1 < steps.length ? step(index + 1, access, member ? local : undefined)
              : optionalDelete ? t.unaryExpression("delete", access)
              : t.callExpression(env.helper("externalGuard"), [access, t.stringLiteral("optional")]);
            const optional = (t.isOptionalMemberExpression(node) || t.isOptionalCallExpression(node)) && node.optional;
            const value = optional
              ? t.conditionalExpression(t.logicalExpression("||", t.binaryExpression("===", local, t.nullLiteral()), t.binaryExpression("===", local, t.unaryExpression("void", t.numericLiteral(0)))), optionalDelete ? t.booleanLiteral(true) : t.unaryExpression("void", t.numericLiteral(0)), next)
              : next;
            if (!block) return t.callExpression(t.arrowFunctionExpression([local], value), [input]);
            const declarations = context.declarations.get(block) ?? [];
            declarations.push(local); context.declarations.set(block, declarations);
            return t.sequenceExpression([t.assignmentExpression("=", local, input), value]);
          };
          replace(step(0, recurse(base, env, false, scope, true) as t.Expression));
          return false;
        }
        if (t.isMemberExpression(current) && hasReactiveRoot(current, env, scope) &&
          ((t.isAssignmentExpression(parent) && key === "left") || t.isUpdateExpression(parent) || t.isUnaryExpression(parent, { operator: "delete" }))) {
          const name = !current.computed && t.isIdentifier(current.property) ? current.property.name
            : t.isStringLiteral(current.property) || t.isNumericLiteral(current.property) ? String(current.property.value) : undefined;
          replace(t.memberExpression(t.callExpression(env.helper("externalGuard"), [
            recurse(current.object, env, false, scope, true) as t.Expression, t.stringLiteral("write"), ...(name !== undefined ? [t.stringLiteral(name)] : []),
          ]), (current.computed ? recurse(current.property, env, false, scope) : current.property) as t.Expression, current.computed));
          return false;
        }
      }

      // props.x  ->  readInput(props.x)  (or a snapshot local). A rest binding's
      // static reads were normalized onto this same path by the analyzer.
      const propKey = propsKeyOf(current, env.propsName, scope);
      if (propKey !== null) {
        if (env.isHandlerProp?.(propKey)) return false;
        const snapshot = env.propSnapshots?.get(propKey);
        replace(consume(
          snapshot
            ? t.identifier(snapshot)
            : t.callExpression(env.helper("readInput"), [current as t.Expression]),
          current,
        ));
        return false;
      }

      if (env.externalReads && t.isCallExpression(current) && t.isMemberExpression(current.callee) &&
        hasReactiveRoot(current.callee.object, env, scope)) {
        const callee = current.callee;
        const name = !callee.computed && t.isIdentifier(callee.property) ? callee.property.name
          : t.isStringLiteral(callee.property) ? callee.property.value : undefined;
        if (name && (env.externalReadMethods?.has(name) || env.externalMethods?.has(name))) {
          const reader = t.isIdentifier(callee.object) ? callee.object.name
            : t.isCallExpression(callee.object) && t.isIdentifier(callee.object.callee) ? callee.object.callee.name : undefined;
          if (reader && env.externalMethodRead?.(reader, name) && env.isExternalReference?.(reader)) {
            if (current.arguments.length) throw new Error("react-fgr external reads: configured read methods currently require zero arguments");
            // Known source reads use the same prepared/direct reader as bare
            // consumption. An explicit read materializes even when forwarded.
            replace(recurse(callee.object, env, false, scope));
          } else {
            const receiver = recurse(callee.object, env, false, scope, true) as t.Expression;
            // Forwarded inputs may originate in different libraries. Let the
            // registered adapter decide the method's meaning, including reads.
            const method = t.callExpression(env.helper("externalMethod"), [receiver, t.stringLiteral(name)]);
            replace(t.callExpression(method, current.arguments.map((arg) => recurse(arg, env, false, scope)) as t.CallExpression["arguments"]));
          }
          return false;
        }
      }

      // A reactive input can carry an external object reference across any
      // number of compiled prop/alias boundaries. Ordinary objects retain JS
      // property semantics. This is opt-in and does not inspect library types.
      if (env.externalReads && t.isMemberExpression(current) && hasReactiveRoot(current, env, scope) &&
        !((t.isCallExpression(parent) || t.isOptionalCallExpression(parent)) && key === "callee") &&
        !(t.isAssignmentExpression(parent) && key === "left") && !t.isUpdateExpression(parent) &&
        !(t.isUnaryExpression(parent) && parent.operator === "delete")) {
        // Only fuse static suffixes. Dynamic keys must retain their original
        // evaluation order relative to ordinary getters and null failures.
        const suffix: string[] = [];
        let base: t.Expression | t.Super = current;
        while (t.isMemberExpression(base) && propsKeyOf(base, env.propsName, scope) === null) {
          const part = !base.computed && t.isIdentifier(base.property) ? base.property.name
            : t.isStringLiteral(base.property) || t.isNumericLiteral(base.property) ? String(base.property.value) : undefined;
          if (part === undefined) break;
          suffix.unshift(part);
          base = base.object;
        }
        if (suffix.length > 1) {
          const consumed = !references.has(current);
          replace(t.callExpression(env.helper("externalPath"), [
            recurse(base, env, false, scope, true) as t.Expression,
            t.arrayExpression(suffix.map((part) => t.stringLiteral(part))),
            ...(!consumed ? [t.booleanLiteral(true)] : []),
          ]));
          return false;
        }
        const object = recurse(current.object, env, false, scope, true);
        const property = current.computed
          ? recurse(current.property, env, false, scope) as t.Expression
          : t.stringLiteral((current.property as t.Identifier).name);
        const consumed = !references.has(current);
        replace(t.callExpression(env.helper(consumed ? "externalProperty" : "externalMember"), [object, property]));
        return false;
      }
      if (env.externalObjectKeys && t.isCallExpression(current) && current.arguments.length === 1 &&
        t.isMemberExpression(current.callee) && !current.callee.computed &&
        t.isIdentifier(current.callee.object, { name: "Object" }) && !scope.has("Object") &&
        t.isIdentifier(current.callee.property, { name: "keys" }) && hasReactiveRoot(current.arguments[0], env, scope)) {
        replace(t.callExpression(env.helper("externalKeys"), [
          recurse(current.arguments[0], env, false, scope, true) as t.Expression,
        ]));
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
        (ANALYZER_HELPERS.has(current.callee.name) || current.callee.extra?.fgrHelper === "externalHandle") &&
        !scope.has(current.callee.name)
      ) {
        current.callee = env.helper(current.callee.extra?.fgrHelper === "externalHandle" ? "externalHandle" : current.callee.name);
      }

      if (current.type === "CallExpression" && current.callee.type === "Identifier" && !scope.has(current.callee.name)) {
        if (env.isExternalReference?.(current.callee.name)) {
          const args = current.arguments.map((arg) => recurse(arg, env, false, scope)) as t.CallExpression["arguments"];
          replace(t.callExpression(references.has(current)
            ? current.callee : t.memberExpression(current.callee, t.identifier("read")), args));
          return false;
        }
        const target = env.setterTarget(current.callee.name);
        if (target) {
          const args = current.arguments.map((arg) =>
            recurse(arg as t.Node, env, false, scope),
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
      if (!snapshot && env.isExternalReference?.(current.name) && !references.has(current)) {
        replace(t.callExpression(t.memberExpression(t.identifier(current.name), t.identifier("read")), []));
        return false;
      }
      replace(consume(
        snapshot
          ? t.identifier(snapshot)
          : env.isSource?.(current.name)
            ? t.callExpression(env.helper("readSource"), [t.identifier(current.name)])
            : env.isInput?.(current.name)
              ? t.callExpression(env.helper("readInput"), [t.identifier(current.name)])
            : t.callExpression(t.identifier(current.name), []),
        current,
      ));
      return false;
    },
  }, (next) => {
    result = next as T;
  }, outerScope);
  if (ownsContext && context) for (const [block, declarations] of context.declarations) {
    block.body.unshift(t.variableDeclaration("let", declarations.map(local => t.variableDeclarator(local))));
  }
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
