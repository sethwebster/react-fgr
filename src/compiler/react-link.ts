/**
 * React-side import linking.
 *
 * A compiled component has an internal calling convention: it accepts accessor
 * props and returns a DOM value. React callers should never need to know that.
 * This pass keeps the imported component's ordinary React interface by
 * inserting the existing bridge once, at module scope, in the React importer.
 */

import { parse } from "@babel/parser";
import generatorExports from "@babel/generator";
import * as t from "@babel/types";

// @babel/generator ships CJS; the default export lands one level deep under ESM.
const generate = (generatorExports as unknown as { default?: typeof generatorExports }).default ?? generatorExports;

export interface LinkReactModuleOptions {
  filename: string;
  reactCompatModule: string;
  /** True when this import resolves to a module owned by react-fgr. */
  isCompiledImport: (specifier: string) => boolean;
}

export interface LinkReactModuleResult {
  code: string;
  /** Local component names whose React interface was restored. */
  bridged: string[];
}

/**
 * Restores the React calling convention for direct imports used as JSX tags.
 *
 *     import { Panel } from "./Panel";
 *     <Panel />
 *
 * becomes, in generated code only:
 *
 *     import { Panel as _$fgr_raw_Panel } from "./Panel";
 *     const Panel = _$fgr_bridge(_$fgr_raw_Panel);
 *
 * The consumer's source, public component name, and React tree stay unchanged.
 */
export function linkReactModule(source: string, options: LinkReactModuleOptions): LinkReactModuleResult | null {
  const file = parse(source, {
    sourceType: "module",
    sourceFilename: options.filename,
    plugins: ["jsx", "typescript", "topLevelAwait"],
  });

  const jsxTags = directJsxTags(file.program);
  if (!jsxTags.size) return null;

  const occupied = identifierNames(file.program);
  const bridgeLocal = uniqueName("_$fgr_bridge", occupied);
  const declarations: t.VariableDeclarator[] = [];
  const bridged: string[] = [];

  for (const statement of file.program.body) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") continue;
    if (!options.isCompiledImport(statement.source.value)) continue;

    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportNamespaceSpecifier") continue;
      if (specifier.type === "ImportSpecifier" && specifier.importKind === "type") continue;

      const publicName = specifier.local.name;
      if (!jsxTags.has(publicName)) continue;

      const rawName = uniqueName(`_$fgr_raw_${publicName}`, occupied);
      specifier.local = t.identifier(rawName);
      declarations.push(
        t.variableDeclarator(
          t.identifier(publicName),
          t.callExpression(t.identifier(bridgeLocal), [t.identifier(rawName)]),
        ),
      );
      bridged.push(publicName);
    }
  }

  if (!declarations.length) return null;

  let lastImport = -1;
  for (let index = 0; index < file.program.body.length; index++) {
    if (file.program.body[index].type === "ImportDeclaration") lastImport = index;
  }
  file.program.body.splice(
    lastImport + 1,
    0,
    t.importDeclaration(
      [t.importSpecifier(t.identifier(bridgeLocal), t.identifier("bridge"))],
      t.stringLiteral(options.reactCompatModule),
    ),
    t.variableDeclaration("const", declarations),
  );

  const { code } = generate(file, { jsescOption: { minimal: true }, retainLines: false });
  return { code, bridged };
}

/** Direct identifier tags only. Namespace/member imports remain an explicit prototype limit. */
function directJsxTags(program: t.Program): Set<string> {
  const tags = new Set<string>();
  const visit = (node: t.Node | null | undefined) => {
    if (!node) return;
    if (node.type === "JSXOpeningElement" && node.name.type === "JSXIdentifier") {
      tags.add(node.name.name);
    }
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[node.type] || []) {
      const child = (node as any)[key];
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  };
  visit(program);
  return tags;
}

function identifierNames(program: t.Program): Set<string> {
  const names = new Set<string>();
  const visit = (node: t.Node | null | undefined) => {
    if (!node) return;
    if (node.type === "Identifier") names.add(node.name);
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[node.type] || []) {
      const child = (node as any)[key];
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  };
  visit(program);
  return names;
}

function uniqueName(preferred: string, occupied: Set<string>): string {
  let name = preferred;
  let suffix = 0;
  while (occupied.has(name)) name = `${preferred}_${++suffix}`;
  occupied.add(name);
  return name;
}
