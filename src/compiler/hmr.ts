import generatorExports from "@babel/generator";
import { parse } from "@babel/parser";
import * as t from "@babel/types";

const generate = (generatorExports as unknown as { default?: typeof generatorExports }).default ?? generatorExports;

export interface HmrUnit {
  name: string;
  mode: string;
}

/**
 * Gives compiled functions a stable identity and makes their module a Vite
 * HMR endpoint. This pass runs only for the dev server; production output is
 * exactly the compiler's normal output.
 */
export function injectViteHmr(
  code: string,
  options: { moduleId: string; runtimeModule: string; units: HmrUnit[] },
): string {
  if (options.units.some((unit) => unit.mode !== "native" && unit.mode !== "compat")) return code;

  const hotNames = new Set(options.units.map((unit) => unit.name));
  if (!hotNames.size) return code;

  const program = parse(code, { sourceType: "module", plugins: ["typescript", "topLevelAwait"] }).program;
  // A self-accepting Vite module must own every runtime export. Otherwise an
  // importer could retain a stale class, React bailout, or plain value while
  // the compiled functions update. Let ordinary Vite propagation handle that
  // mixed module instead.
  if (hasUnmanagedRuntimeExport(program, hotNames)) return code;

  const helper = uniqueTopLevelName(program, "_$fgrHotExport");
  const handledHelper = uniqueTopLevelName(program, "_$fgrHotUpdateHandled");
  const wrap = (name: string, value: t.Expression): t.CallExpression =>
    t.callExpression(t.identifier(helper), [t.stringLiteral(options.moduleId), t.stringLiteral(name), value]);
  const assignment = (name: string): t.ExpressionStatement =>
    t.expressionStatement(t.assignmentExpression("=", t.identifier(name), wrap(name, t.identifier(name))));

  const rewritten: t.Statement[] = [];
  for (const statement of program.body) {
    if (statement.type === "ExportDefaultDeclaration") {
      const declaration = statement.declaration;
      if (declaration.type === "FunctionDeclaration" && declaration.id && hotNames.has(declaration.id.name)) {
        const name = declaration.id.name;
        rewritten.push(declaration, assignment(name), t.exportDefaultDeclaration(t.identifier(name)));
        continue;
      }
      rewritten.push(statement);
      continue;
    }

    const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (!declaration) {
      rewritten.push(statement);
      continue;
    }

    if (declaration.type === "VariableDeclaration") {
      for (const declarator of declaration.declarations) {
        if (declarator.id.type !== "Identifier" || !declarator.init || !hotNames.has(declarator.id.name)) continue;
        declarator.init = wrap(declarator.id.name, declarator.init as t.Expression);
      }
      rewritten.push(statement);
      continue;
    }

    if (declaration.type === "FunctionDeclaration" && declaration.id && hotNames.has(declaration.id.name)) {
      rewritten.push(statement, assignment(declaration.id.name));
      continue;
    }

    rewritten.push(statement);
  }
  program.body = rewritten;

  program.body.unshift(
    t.importDeclaration(
      [
        t.importSpecifier(t.identifier(helper), t.identifier("hotExport")),
        t.importSpecifier(t.identifier(handledHelper), t.identifier("hotUpdateHandled")),
      ],
      t.stringLiteral(options.runtimeModule),
    ),
  );
  program.body.push(
    t.ifStatement(
      hotMember(),
      t.expressionStatement(
        t.callExpression(t.memberExpression(hotMember(), t.identifier("accept")), [
          t.arrowFunctionExpression(
            [],
            t.blockStatement([
              t.ifStatement(
                t.unaryExpression(
                  "!",
                  t.callExpression(t.identifier(handledHelper), [t.stringLiteral(options.moduleId)]),
                ),
                t.expressionStatement(
                  t.callExpression(t.memberExpression(hotMember(), t.identifier("invalidate")), [
                    t.stringLiteral("react-fgr export is not mounted through a hot bridge"),
                  ]),
                ),
              ),
            ]),
          ),
        ]),
      ),
    ),
  );

  return generate(t.file(program), { jsescOption: { minimal: true }, retainLines: false }).code;
}

function hotMember(): t.MemberExpression {
  return t.memberExpression(t.metaProperty(t.identifier("import"), t.identifier("meta")), t.identifier("hot"));
}

function hasUnmanagedRuntimeExport(program: t.Program, hotNames: Set<string>): boolean {
  for (const statement of program.body) {
    if (statement.type === "ExportAllDeclaration") {
      if (statement.exportKind !== "type") return true;
      continue;
    }

    if (statement.type === "ExportDefaultDeclaration") {
      const declaration = statement.declaration;
      if (isErasedTypeDeclaration(declaration)) continue;
      if (declaration.type === "Identifier") {
        if (!hotNames.has(declaration.name)) return true;
      } else if (declaration.type === "FunctionDeclaration" && declaration.id) {
        if (!hotNames.has(declaration.id.name)) return true;
      } else {
        return true;
      }
      continue;
    }

    if (statement.type !== "ExportNamedDeclaration") continue;
    if (statement.exportKind === "type") continue;
    if (statement.source) return true;

    const declaration = statement.declaration;
    if (declaration && isErasedTypeDeclaration(declaration)) {
      continue;
    } else if (declaration?.type === "FunctionDeclaration") {
      if (!declaration.id || !hotNames.has(declaration.id.name)) return true;
    } else if (declaration?.type === "VariableDeclaration") {
      for (const declarator of declaration.declarations) {
        if (declarator.id.type !== "Identifier" || !hotNames.has(declarator.id.name)) return true;
      }
    } else if (declaration) {
      return true;
    }

    for (const specifier of statement.specifiers) {
      if (specifier.type === "ExportSpecifier" && specifier.exportKind === "type") continue;
      if (
        specifier.type !== "ExportSpecifier" ||
        specifier.local.type !== "Identifier" ||
        !hotNames.has(specifier.local.name)
      ) {
        return true;
      }
    }
  }
  return false;
}

function isErasedTypeDeclaration(node: t.Node): boolean {
  if ("declare" in node && node.declare === true) return true;
  return (
    node.type === "TSInterfaceDeclaration" ||
    node.type === "TSTypeAliasDeclaration" ||
    node.type === "TSDeclareFunction"
  );
}

function uniqueTopLevelName(program: t.Program, preferred: string): string {
  const names = new Set<string>();
  for (const statement of program.body) {
    if (statement.type === "ImportDeclaration") {
      for (const specifier of statement.specifiers) names.add(specifier.local.name);
      continue;
    }
    const declaration =
      statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
        ? statement.declaration
        : statement;
    if (!declaration) continue;
    if ((declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration") && declaration.id) {
      names.add(declaration.id.name);
    } else if (declaration.type === "VariableDeclaration") {
      for (const declarator of declaration.declarations) {
        if (declarator.id.type === "Identifier") names.add(declarator.id.name);
      }
    }
  }

  let candidate = preferred;
  let suffix = 0;
  while (names.has(candidate)) candidate = `${preferred}${++suffix}`;
  return candidate;
}
