/**
 * Bailout path.
 *
 * A component that cannot be lowered keeps React's execution model. Its JSX is
 * transformed to `React.createElement` so the emitted module is still valid
 * JavaScript, and any reference it makes to a compiled component is wrapped in a
 * bridge so the two runtimes meet at a defined seam.
 */

import * as t from "@babel/types";
import { isReferencePosition, walk } from "./ast.js";
import { REACT_NAMESPACED } from "./react-api.js";

export interface CompatContext {
  /** Components that were lowered, and so need a bridge when React renders them. */
  compiled: Set<string>;
  /** Records each bridge the transform needed, so it can be hoisted once. */
  requireBridge(name: string): string;
  /**
   * The React export a free module-level name is bound to (`useState`, or
   * `state` imported as `useState`), or null when it is not React's.
   */
  reactExportOf(name: string): string | null;
  /**
   * True when a free module-level name is bound to a sibling module's compiled
   * (native or compat) component export. React rendering one must go through a
   * bridge, exactly like a locally compiled component — the raw export returns
   * a DOM value, not a React element.
   */
  compiledImportOf?(name: string): boolean;
  /**
   * The manifest shape of a sibling-compiled hook this free name is bound to,
   * or null. A React-side unit calling one must go through the runtime's
   * `useCompiledHook` adapter — the raw export takes and returns accessors,
   * and React code destructuring that shape reads functions where it expects
   * values.
   */
  compiledHookOf?(name: string): CompiledHookSignature | null;
  /** The hoisted local name of the `useCompiledHook` adapter import. */
  requireCompiledHookAdapter?(): string;
}

export interface CompiledHookSignature {
  shape: "object" | "array" | "value";
  fields: Record<string, string>;
  rest?: string;
}

function signatureLiteral(signature: CompiledHookSignature): t.ObjectExpression {
  const fieldKey = (name: string) =>
    /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? t.identifier(name) : t.stringLiteral(name);
  return t.objectExpression([
    t.objectProperty(t.identifier("shape"), t.stringLiteral(signature.shape)),
    t.objectProperty(
      t.identifier("fields"),
      t.objectExpression(
        Object.entries(signature.fields).map(([name, role]) => t.objectProperty(fieldKey(name), t.stringLiteral(role))),
      ),
    ),
    ...(signature.rest ? [t.objectProperty(t.identifier("rest"), t.stringLiteral(signature.rest))] : []),
  ]);
}

const REACT = "React";

/** JSX text semantics: interior whitespace collapses, whitespace-only lines vanish. */
function normalizeText(raw: string): string {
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

function nameOf(node: t.JSXIdentifier | t.JSXMemberExpression | t.JSXNamespacedName): string {
  if (node.type === "JSXIdentifier") return node.name;
  if (node.type === "JSXNamespacedName") return `${node.namespace.name}:${node.name.name}`;
  return `${nameOf(node.object)}.${node.property.name}`;
}

function targetOf(
  node: t.JSXIdentifier | t.JSXMemberExpression | t.JSXNamespacedName,
  ctx: CompatContext,
): t.Expression {
  if (node.type === "JSXIdentifier") {
    if (/^[a-z]/.test(node.name) && !node.name.includes(".")) return t.stringLiteral(node.name);
    if (ctx.compiled.has(node.name) || ctx.compiledImportOf?.(node.name)) {
      return t.identifier(ctx.requireBridge(node.name));
    }
    const exported = ctx.reactExportOf(node.name);
    if (exported && REACT_NAMESPACED.has(exported)) return t.memberExpression(t.identifier(REACT), t.identifier(exported));
    return t.identifier(node.name);
  }
  if (node.type === "JSXNamespacedName") return t.stringLiteral(nameOf(node));
  return t.memberExpression(targetOf(node.object, ctx), t.identifier(node.property.name));
}

/**
 * The same JSX source has to work on either side of the boundary, so host-element
 * attribute names are translated to the ones React expects.
 */
const REACT_ATTRIBUTES: Record<string, string> = { class: "className", for: "htmlFor" };

function propsOf(
  attributes: Array<t.JSXAttribute | t.JSXSpreadAttribute>,
  ctx: CompatContext,
  isHost: boolean,
): t.Expression {
  if (!attributes.length) return t.nullLiteral();
  const properties: Array<t.ObjectProperty | t.SpreadElement> = [];

  for (const attribute of attributes) {
    if (attribute.type === "JSXSpreadAttribute") {
      properties.push(t.spreadElement(attribute.argument));
      continue;
    }
    const raw = nameOf(attribute.name);
    const name = isHost ? (REACT_ATTRIBUTES[raw] ?? raw) : raw;
    const key = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? t.identifier(name) : t.stringLiteral(name);
    let value: t.Expression;
    if (attribute.value == null) value = t.booleanLiteral(true);
    else if (attribute.value.type === "StringLiteral") value = attribute.value;
    else if (attribute.value.type === "JSXExpressionContainer") {
      if (attribute.value.expression.type === "JSXEmptyExpression") continue;
      value = transformNode(attribute.value.expression as t.Expression, ctx);
    } else value = transformNode(attribute.value as t.Expression, ctx);
    properties.push(t.objectProperty(key, value));
  }

  return t.objectExpression(properties);
}

function childrenOf(children: t.Node[], ctx: CompatContext): t.Expression[] {
  const out: t.Expression[] = [];
  for (const child of children) {
    switch (child.type) {
      case "JSXText": {
        const text = normalizeText(child.value);
        if (text) out.push(t.stringLiteral(text));
        break;
      }
      case "JSXExpressionContainer": {
        const expression = (child as t.JSXExpressionContainer).expression;
        if (expression.type === "JSXEmptyExpression") break;
        out.push(transformNode(expression as t.Expression, ctx));
        break;
      }
      case "JSXSpreadChild":
        out.push(t.spreadElement((child as t.JSXSpreadChild).expression) as unknown as t.Expression);
        break;
      case "JSXElement":
      case "JSXFragment":
        out.push(transformNode(child as t.Expression, ctx));
        break;
    }
  }
  return out;
}

function createElement(node: t.JSXElement | t.JSXFragment, ctx: CompatContext): t.Expression {
  const react = t.identifier(REACT);
  if (node.type === "JSXFragment") {
    return t.callExpression(t.memberExpression(react, t.identifier("createElement")), [
      t.memberExpression(react, t.identifier("Fragment")),
      t.nullLiteral(),
      ...childrenOf(node.children, ctx),
    ]);
  }
  const target = targetOf(node.openingElement.name, ctx);
  return t.callExpression(t.memberExpression(react, t.identifier("createElement")), [
    target,
    propsOf(node.openingElement.attributes, ctx, target.type === "StringLiteral"),
    ...childrenOf(node.children, ctx),
  ]);
}

/**
 * Rewrites a React-side subtree: JSX becomes `React.createElement`, and bare
 * references to React's API become `React.*` member reads.
 */
export function transformNode<T extends t.Node>(node: T, ctx: CompatContext): T {
  if (node.type === "JSXElement" || node.type === "JSXFragment") {
    return createElement(node as t.JSXElement | t.JSXFragment, ctx) as unknown as T;
  }
  walk(node, {
    enter(current, parent, key, replace, scope) {
      if (current.type === "JSXElement" || current.type === "JSXFragment") {
        replace(createElement(current as t.JSXElement | t.JSXFragment, ctx));
        return false;
      }
      // A call to a sibling-compiled hook routes through the React adapter.
      if (
        current.type === "CallExpression" &&
        current.callee.type === "Identifier" &&
        !scope.has(current.callee.name) &&
        ctx.compiledHookOf &&
        ctx.requireCompiledHookAdapter
      ) {
        const signature = ctx.compiledHookOf(current.callee.name);
        if (signature) {
          const args = current.arguments.map((argument) =>
            argument.type === "SpreadElement" || argument.type === "ArgumentPlaceholder"
              ? (argument as t.SpreadElement)
              : transformNode(argument as t.Expression, ctx),
          );
          replace(
            t.callExpression(t.identifier(ctx.requireCompiledHookAdapter()), [
              current.callee,
              t.arrayExpression(args as Array<t.Expression | t.SpreadElement>),
              signatureLiteral(signature),
            ]),
          );
          return false;
        }
      }
      // A bare reference bound to React's API — by spelling when the module
      // never binds it, or through its react import under any alias — becomes
      // `React.<export>`, so the named import can be pruned. Inside a React
      // unit that is what the name meant all along.
      if (current.type === "Identifier" && isReferencePosition(current, parent, key) && !scope.has(current.name)) {
        const exported = ctx.reactExportOf(current.name);
        if (exported && REACT_NAMESPACED.has(exported)) {
          replace(t.memberExpression(t.identifier(REACT), t.identifier(exported)));
          return false;
        }
      }
    },
  });
  return node;
}
