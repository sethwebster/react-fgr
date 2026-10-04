import * as t from "@babel/types";
import type { ManifestSet } from "./manifest.js";
import { isReferencePosition, patternNames, walk, type ScopeChain } from "./ast.js";
import type { ExternalBinding } from "./ir.js";

/** Experimental: opt a library's value surface into compiled property reads. */
export interface ExternalSourceConfig {
  module: string;
  /** Named exports whose calls create a source in a module or component const. */
  factories?: string[];
  /** Constructors that return a source; ordinary factory calls stay separate. */
  constructors?: string[];
  /** Zero-argument factory calls that return another configured factory. */
  curriedFactories?: string[];
  /** Named exports that already hold a source (e.g. application store modules). */
  values?: string[];
  /** Explicit escape functions accepting the source handle, not its value. */
  handles?: string[];
  /** Zero-argument methods equivalent to explicit value consumption. */
  readMethods?: string[];
  /** Calls resolved by the adapter against its original library handle. */
  methods?: string[];
  /** Root properties exposing the source's value (e.g. store.state). */
  valueProperties?: string[];
  /** Root properties exposing native metadata or API namespaces. */
  handleProperties?: string[];
  /** Idempotent registration of the original source before reader preparation. */
  setup?: { module: string; export: string };
}

/** Normalize module-keyed manifest policies once, before source discovery. */
export function sourcesOf(manifests: ManifestSet | undefined): ExternalSourceConfig[] {
  return Object.entries(manifests ?? {}).flatMap(([module, manifest]) => {
    const invalid = (field: string): never => { throw new Error(`react-fgr: invalid source manifest for ${module}: ${field}`); };
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) invalid("expected a package manifest object");
    if (manifest.sources === undefined) return [];
    if (!Array.isArray(manifest.sources)) invalid("sources must be an array");
    return manifest.sources.map(source => {
      if (!source || typeof source !== "object" || Array.isArray(source)) invalid("each source must be an object");
      for (const field of ["factories", "curriedFactories", "constructors", "values", "handles", "readMethods", "methods", "valueProperties", "handleProperties"] as const) {
        const names = source[field];
        if (names !== undefined && (!Array.isArray(names) || names.some(name => typeof name !== "string"))) invalid(`${field} must be an array of names`);
      }
      if (source.setup !== undefined && (!source.setup || typeof source.setup.module !== "string" || typeof source.setup.export !== "string")) invalid("setup must name a module and export");
      return { ...source, module };
    });
  });
}

export interface ExternalScope {
  handles: Set<string>;
  objectKeys: boolean;
  readMethods: Set<string>;
  methods: Set<string>;
  configs: Map<string, ExternalSourceConfig>;
  locals: ReturnType<typeof externalLocalsOf>;
}

/** Build-time provenance; no state-library names or runtime values are inspected. */
export interface ExternalExport {
  kind: "factory" | "constructor" | "value" | "handle";
  config: ExternalSourceConfig;
  /** Declaration identity distinguishes conflicting star re-exports. */
  origin: string;
  curried?: boolean;
}
export type ExternalImportResolver = (name: string, specifier: string) => ExternalExport | null;

function configuredExport(configs: ExternalSourceConfig[], module: string, name: string): ExternalExport | null {
  for (const config of configs) {
    if (config.module !== module) continue;
    const kind = config.factories?.includes(name) ? "factory" : config.constructors?.includes(name) ? "constructor" : config.values?.includes(name) ? "value"
      : config.handles?.includes(name) ? "handle" : undefined;
    if (kind) return { kind, config, origin: JSON.stringify([module, name]), ...(kind === "factory" && config.curriedFactories?.includes(name) ? { curried: true } : {}) };
  }
  return null;
}

/** Resolve local const aliases lazily, so unrelated utilities need no traversal. */
function externalLocalsOf(
  program: t.Program,
  configs: ExternalSourceConfig[],
  resolve?: ExternalImportResolver,
  filename = "",
  rejectMutable = false,
  outer?: { local(name: string): ExternalExport | null; expression(node: t.Expression, origin: string): ExternalExport | null },
  shadowed: string[] = [],
) {
  const declarations = new Map<string, { expression: t.Expression; constant: boolean }>();
  const imports = new Map<string, { name: string; module: string }>();
  const namespaces = new Map<string, string>();
  const blocked = new Set(shadowed);
  for (const statement of program.body) {
    if (t.isImportDeclaration(statement) && statement.importKind !== "type") {
      for (const specifier of statement.specifiers) {
        if (t.isImportSpecifier(specifier) && specifier.importKind !== "type") {
          imports.set(specifier.local.name, { name: t.isIdentifier(specifier.imported) ? specifier.imported.name : specifier.imported.value, module: statement.source.value });
        } else if (t.isImportDefaultSpecifier(specifier)) {
          imports.set(specifier.local.name, { name: "default", module: statement.source.value });
        } else if (t.isImportNamespaceSpecifier(specifier)) namespaces.set(specifier.local.name, statement.source.value);
      }
    }
    const declaration = t.isExportNamedDeclaration(statement) ? statement.declaration : statement;
    if ((t.isFunctionDeclaration(declaration) || t.isClassDeclaration(declaration)) && declaration.id) blocked.add(declaration.id.name);
    if (!t.isVariableDeclaration(declaration)) continue;
    for (const item of declaration.declarations) {
      for (const name of patternNames(item.id)) blocked.add(name);
      if (t.isIdentifier(item.id) && item.init && t.isExpression(item.init)) {
        declarations.set(item.id.name, { expression: item.init, constant: declaration.kind === "const" });
      }
    }
  }
  const imported = (name: string, module: string) => configuredExport(configs, module, name) ?? resolve?.(name, module) ?? null;
  const visiting = new Set<string>();
  const cache = new Map<string, ExternalExport | null>();
  const expression = (node: t.Expression, origin: string): ExternalExport | null => {
    if (t.isTSAsExpression(node) || t.isTSTypeAssertion(node) || t.isTSNonNullExpression(node) || t.isTSSatisfiesExpression(node)) return expression(node.expression, origin);
    if (t.isIdentifier(node)) return local(node.name);
    if (t.isMemberExpression(node) && t.isIdentifier(node.object) && namespaces.has(node.object.name)) {
      const name = !node.computed && t.isIdentifier(node.property) ? node.property.name : t.isStringLiteral(node.property) ? node.property.value : undefined;
      return name ? imported(name, namespaces.get(node.object.name)!) : null;
    }
    if (t.isCallExpression(node) && t.isExpression(node.callee)) {
      const callee = expression(node.callee, origin);
      return callee?.kind === "factory" ? callee.curried && !node.arguments.length
        ? { ...callee, curried: false } : { ...callee, kind: "value", origin, curried: undefined } : null;
    }
    if (t.isNewExpression(node) && t.isExpression(node.callee)) {
      const callee = expression(node.callee, origin);
      return callee?.kind === "constructor" ? { ...callee, kind: "value", origin } : null;
    }
    if (t.isMemberExpression(node) && t.isIdentifier(node.object) && !blocked.has(node.object.name)) return outer?.expression(node, origin) ?? null;
    return null;
  };
  const local = (name: string): ExternalExport | null => {
    if (cache.has(name)) return cache.get(name)!;
    if (visiting.has(name)) return null;
    if (blocked.has(name) && !declarations.has(name)) return null;
    visiting.add(name);
    try {
      const entry = imports.get(name);
      const declaration = declarations.get(name);
      let result = entry ? imported(entry.name, entry.module)
        : declaration ? expression(declaration.expression, JSON.stringify([filename, name])) : outer?.local(name) ?? null;
      if (result && declaration && !declaration.constant) {
        if (rejectMutable) throw new Error("react-fgr external reads: source roots must be const declarations");
        result = null;
      }
      cache.set(name, result);
      return result;
    } finally { visiting.delete(name); }
  };
  if (rejectMutable) for (const statement of program.body) {
    const declaration = t.isExportNamedDeclaration(statement) ? statement.declaration : statement;
    if (!t.isVariableDeclaration(declaration)) continue;
    for (const item of declaration.declarations) {
      if (!t.isIdentifier(item.id) && item.init && t.isExpression(item.init) && expression(item.init, "")?.kind === "value") {
        throw new Error("react-fgr external reads: source factory results cannot be destructured");
      }
    }
  }
  return { names: [...imports.keys(), ...declarations.keys()], local, expression, imported };
}

/** Inspect an export without compiling the store module or evaluating its code. */
export function externalExportOf(program: t.Program, name: string, configs: ExternalSourceConfig[], resolve: ExternalImportResolver, filename: string): ExternalExport | null {
  const locals = externalLocalsOf(program, configs, resolve, filename);
  let star: ExternalExport | null = null;
  for (const statement of program.body) {
    if (t.isExportDefaultDeclaration(statement) && name === "default") {
      return t.isExpression(statement.declaration) ? locals.expression(statement.declaration, JSON.stringify([filename, "default"])) : null;
    }
    if (t.isExportNamedDeclaration(statement) && statement.exportKind !== "type") {
      if (t.isVariableDeclaration(statement.declaration)) {
        for (const item of statement.declaration.declarations) if (t.isIdentifier(item.id, { name })) return locals.local(name);
      }
      for (const specifier of statement.specifiers) {
        if (!t.isExportSpecifier(specifier) || specifier.exportKind === "type") continue;
        const exported = t.isIdentifier(specifier.exported) ? specifier.exported.name : specifier.exported.value;
        if (exported !== name) continue;
        const original = specifier.local.name;
        return statement.source ? locals.imported(original, statement.source.value) : locals.local(original);
      }
    }
  }
  for (const statement of program.body) {
    if (t.isExportAllDeclaration(statement) && statement.exportKind !== "type" && name !== "default") {
      const found = locals.imported(name, statement.source.value);
      if (found && star && found.origin !== star.origin) throw new Error(`react-fgr external reads: ambiguous star export ${name} in ${filename}`);
      if (found) star = found;
    }
  }
  return star;
}

export function externalScopeOf(program: t.Program, configs: ExternalSourceConfig[] = [], resolve?: ExternalImportResolver): ExternalScope {
  const handles = new Set<string>();
  const sourceConfigs = new Map<string, ExternalSourceConfig>();
  const locals = externalLocalsOf(program, configs, resolve, "", true);
  for (const name of locals.names) {
    const entry = locals.local(name);
    if (entry?.kind === "value") sourceConfigs.set(name, entry.config);
    if (entry?.kind === "handle") handles.add(name);
  }
  const objectKeys = !program.body.some((statement) => {
    if (t.isImportDeclaration(statement)) return statement.specifiers.some((entry) => entry.local.name === "Object");
    const declaration = t.isExportNamedDeclaration(statement) || t.isExportDefaultDeclaration(statement)
      ? statement.declaration : statement;
    if (t.isVariableDeclaration(declaration)) return declaration.declarations.some((entry) => patternNames(entry.id).includes("Object"));
    return (t.isFunctionDeclaration(declaration) || t.isClassDeclaration(declaration)) && declaration.id?.name === "Object";
  });
  return { handles, objectKeys, locals,
    readMethods: new Set(configs.flatMap((config) => config.readMethods ?? [])),
    methods: new Set(configs.flatMap((config) => config.methods ?? [])),
    configs: sourceConfigs,
  };
}

/**
 * Replace known paths with accessors or dynamic reader calls BEFORE dependency
 * analysis. Ordinary FGR derivations/props/sinks then see real reactive inputs.
 * Clone the body: a failed compilation must never mutate the React fallback.
 */
export function externalReadsOf(
  body: t.BlockStatement,
  params: t.Function["params"],
  external: ExternalScope,
  fresh: (prefix: string) => string,
): { body: t.BlockStatement; bindings: ExternalBinding[]; localRoots: Map<string, ExternalSourceConfig> } {
  const local = externalLocalsOf(t.program(body.body), [], undefined, "", true, external.locals, params.flatMap(param => patternNames(param)));
  const configs = new Map(external.configs);
  const localRoots = new Map<string, ExternalSourceConfig>();
  const usedLocalRoots = new Map<string, ExternalSourceConfig>();
  for (const statement of body.body) {
    if (!t.isVariableDeclaration(statement)) continue;
    for (const declarator of statement.declarations) {
      if (!t.isIdentifier(declarator.id)) continue;
      const entry = local.local(declarator.id.name);
      let init = declarator.init;
      while (init && (t.isTSAsExpression(init) || t.isTSNonNullExpression(init) || t.isTSSatisfiesExpression(init) || t.isTSTypeAssertion(init))) init = init.expression;
      if (entry?.kind === "value" && (t.isCallExpression(init) || t.isNewExpression(init))) {
        configs.set(declarator.id.name, entry.config);
        localRoots.set(declarator.id.name, entry.config);
      }
    }
  }
  if (!configs.size) return { body, bindings: [], localRoots };
  const visible = (name: string, scope: ScopeChain) => scope.count(name) === (localRoots.has(name) ? 1 : 0);
  const fn = t.functionExpression(null, params.map((param) => t.cloneNode(param, true)) as t.FunctionExpression["params"], t.cloneNode(body, true));
  const parameterNodes = new Set<t.Node>();
  for (const param of fn.params) walk(param, { enter(node) { parameterNodes.add(node); } });
  const bindings = new Map<string, ExternalBinding>();
  const handleOf = (value: t.Identifier) => {
    const helper = t.identifier("externalHandle");
    helper.extra = { fgrHelper: "externalHandle" };
    return t.callExpression(helper, [value]);
  };
  const nativeRoot = (node: t.MemberExpression | t.OptionalMemberExpression, name: string) => {
    let member = node;
    while (t.isMemberExpression(member.object) || t.isOptionalMemberExpression(member.object)) member = member.object;
    member.object = handleOf(t.identifier(name));
  };
  const nativeKeys = (node: t.Node, scope: Parameters<typeof walk>[3]) => {
    while (t.isMemberExpression(node) || t.isOptionalMemberExpression(node)) {
      if (node.computed && t.isExpression(node.property)) {
        const member = node;
        walk(member.property, visitor, next => { member.property = next as t.Expression; }, scope);
      }
      node = node.object;
    }
  };
  const visitor: Parameters<typeof walk>[1] = {
    enter(node, parent, key, replace, scope) {
      if (t.isOptionalCallExpression(node) && (t.isMemberExpression(node.callee) || t.isOptionalMemberExpression(node.callee))) {
        let root: t.Node = node.callee;
        const parts: string[] = [];
        while (t.isMemberExpression(root) || t.isOptionalMemberExpression(root)) {
          parts.unshift(!root.computed && t.isIdentifier(root.property) ? root.property.name
            : t.isStringLiteral(root.property) ? root.property.value : "");
          root = root.object;
        }
        const config = t.isIdentifier(root) && visible(root.name, scope) ? configs.get(root.name) : undefined;
        if (config && !config.handleProperties?.includes(parts[0]) &&
          (!config.methods?.includes(parts[parts.length - 1]) || config.readMethods?.includes(parts[parts.length - 1]))) {
          throw new Error("react-fgr external reads: optional paths are not supported");
        }
      }
      // Keep library method calls intact for lowering, but turn their receiver
      // into an unbound path. Arguments stay in their original lexical scope.
      if (t.isCallExpression(node) && t.isMemberExpression(node.callee)) {
        const callee = node.callee;
        let owner: t.Node = callee.object;
        const prefix: string[] = [];
        while (t.isMemberExpression(owner)) {
          if (!owner.computed && t.isIdentifier(owner.property)) prefix.unshift(owner.property.name);
          else if (t.isStringLiteral(owner.property)) prefix.unshift(owner.property.value);
          else prefix.unshift("");
          owner = owner.object;
        }
        const config = t.isIdentifier(owner) && visible(owner.name, scope) ? configs.get(owner.name) : undefined;
        const name = !callee.computed && t.isIdentifier(callee.property) ? callee.property.name
          : t.isStringLiteral(callee.property) ? callee.property.value : undefined;
        const handleProperty = config?.handleProperties?.includes(prefix[0]);
        const valueProperty = config?.valueProperties?.includes(prefix[0]);
        const readMethod = name !== undefined && config?.readMethods?.includes(name);
        const method = readMethod || name !== undefined && config?.methods?.includes(name);
        if (handleProperty || valueProperty || method) {
          if (t.isIdentifier(owner) && localRoots.has(owner.name)) usedLocalRoots.set(owner.name, config!);
          if (handleProperty) {
            // Native namespaces own arbitrary calls, including computed keys.
            if (t.isIdentifier(owner) && localRoots.has(owner.name)) nativeRoot(callee, owner.name);
            nativeKeys(callee, scope);
          } else {
            if (!valueProperty && readMethod && node.arguments.length) {
              throw new Error("react-fgr external reads: configured read methods currently require zero arguments");
            }
            walk(callee.object, visitor, (next) => { callee.object = next as t.Expression; }, scope);
          }
          for (let i = 0; i < node.arguments.length; i++) {
            walk(node.arguments[i], visitor, (next) => { node.arguments[i] = next as t.CallExpression["arguments"][number]; }, scope);
          }
          return false;
        }
      }
      // Object.keys observes membership, rather than an object snapshot. Only
      // the unshadowed built-in gets this meaning; library semantics stay out.
      const keys = external.objectKeys && t.isCallExpression(node) && node.arguments.length === 1 &&
        t.isMemberExpression(node.callee) && !node.callee.computed &&
        t.isIdentifier(node.callee.object, { name: "Object" }) && !scope.has("Object") &&
        t.isIdentifier(node.callee.property, { name: "keys" });
      const access = keys ? (node as t.CallExpression).arguments[0] : node;
      if (t.isMemberExpression(access) || t.isOptionalMemberExpression(access) || (keys && t.isIdentifier(access))) {
        let root: t.Node = access;
        const parts: t.Expression[] = [];
        let optional = false;
        let unsupportedKey = false;
        while (t.isMemberExpression(root) || t.isOptionalMemberExpression(root)) {
          if (t.isOptionalMemberExpression(root)) optional = true;
          if (!root.computed && t.isIdentifier(root.property)) parts.unshift(t.stringLiteral(root.property.name));
          else if (t.isStringLiteral(root.property) || t.isNumericLiteral(root.property)) parts.unshift(t.stringLiteral(String(root.property.value)));
          else if (t.isExpression(root.property)) parts.unshift(root.property);
          else unsupportedKey = true;
          root = root.object;
        }
        if (!t.isIdentifier(root) || !configs.has(root.name) || !visible(root.name, scope)) return;
        const config = configs.get(root.name)!;
        if (localRoots.has(root.name)) usedLocalRoots.set(root.name, config);
        const first = t.isStringLiteral(parts[0]) ? parts[0].value : undefined;
        const last = t.isStringLiteral(parts[parts.length - 1]) ? (parts[parts.length - 1] as t.StringLiteral).value : undefined;
        const valueProperty = first !== undefined && config.valueProperties?.includes(first);
        if (!valueProperty && (first !== undefined && config.handleProperties?.includes(first) || last !== undefined &&
          (config.methods?.includes(last) || config.readMethods?.includes(last)) && !(t.isCallExpression(parent) && key === "callee"))) {
          if (localRoots.has(root.name) && (t.isMemberExpression(access) || t.isOptionalMemberExpression(access))) nativeRoot(access, root.name);
          nativeKeys(access, scope);
          return false; // Preserve original metadata, namespaces and function identity.
        }
        if (unsupportedKey) throw new Error("react-fgr external reads: unsupported property key");
        if (parameterNodes.has(node)) throw new Error("react-fgr external reads: parameter defaults are not supported");
        if (optional) throw new Error("react-fgr external reads: optional paths are not supported");
        if (
          (t.isAssignmentExpression(parent) && key === "left") ||
          t.isUpdateExpression(parent) ||
          (t.isUnaryExpression(parent) && parent.operator === "delete") ||
          ((t.isCallExpression(parent) || t.isOptionalCallExpression(parent)) && key === "callee")
        ) throw new Error("react-fgr external reads: use the explicit handle API for writes and methods");
        const path = parts.every((part) => t.isStringLiteral(part))
          ? parts.map((part) => (part as t.StringLiteral).value) : null;
        const operation = keys ? "keys" : "value";
        const identity = JSON.stringify([root.name, path, operation]);
        let binding = bindings.get(identity);
        if (!binding) {
          binding = { kind: "external", name: fresh("__external"), root: root.name, path, operation, config, readMethods: valueProperty ? [] : config.readMethods };
          bindings.set(identity, binding);
        }
        // Keep dynamic expressions in their original lexical scope. This also
        // lets ordinary FGR analysis find props, local state, and row inputs.
        const value = path ? t.identifier(binding.name) : t.callExpression(t.identifier(binding.name), [
          t.arrayExpression(parts.map((part) => {
            walk(part, visitor, (next) => { part = next as t.Expression; }, scope);
            return part;
          })),
        ]);
        replace(t.inherits(value, node));
        return false;
      }
      if (t.isIdentifier(node) && configs.has(node.name) && visible(node.name, scope) && isReferencePosition(node, parent, key)) {
        if (localRoots.has(node.name)) usedLocalRoots.set(node.name, configs.get(node.name)!);
        const handle = t.isCallExpression(parent) && key === "arguments" && t.isIdentifier(parent.callee) &&
          external.handles.has(parent.callee.name) && !scope.has(parent.callee.name);
        if (handle) {
          if (localRoots.has(node.name)) replace(handleOf(node));
          return false;
        }
        if (parameterNodes.has(node)) throw new Error("react-fgr external reads: parameter defaults are not supported");
        if ((t.isAssignmentExpression(parent) && key === "left") || t.isUpdateExpression(parent)) {
          throw new Error("react-fgr external reads: use the explicit handle API for writes");
        }
        if (t.isVariableDeclarator(parent) && !t.isIdentifier(parent.id)) {
          throw new Error("react-fgr external reads: whole-source destructuring is not supported");
        }
        const identity = JSON.stringify([node.name, [], "value"]);
        let binding = bindings.get(identity);
        if (!binding) {
          binding = { kind: "external", name: fresh("__external"), root: node.name, path: [], operation: "value", config: configs.get(node.name), readMethods: configs.get(node.name)?.readMethods };
          bindings.set(identity, binding);
        }
        replace(t.inherits(t.identifier(binding.name), node));
        return false;
      }
    },
  };
  walk(fn, visitor);
  return { body: fn.body, bindings: [...bindings.values()], localRoots: usedLocalRoots };
}
