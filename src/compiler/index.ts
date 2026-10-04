import { parse } from "@babel/parser";
import generatorExports from "@babel/generator";
import * as t from "@babel/types";
import { analyzeModule, localHookReferencesOf, reactExportOfExpression, reactScopeOf, type LocalHookReference } from "./analyze.js";
import { isClientBoundary, lowerModule } from "./lower.js";
import { setKeepLocations } from "./ast.js";
import { injectViteHmr } from "./hmr.js";
import type { HookManifest, ManifestSet, PackageManifest } from "./manifest.js";
import type { ComponentIR, Diagnostic, HookIR, HookSignature, Mode, ModuleIR, View } from "./ir.js";
export type { ExternalSourceConfig, ExternalExport, ExternalImportResolver } from "./external.js";

export * from "./ir.js";
export { analyzeModule, localHookReferencesOf, nameAnonymousDefaults, type LocalHookReference } from "./analyze.js";
export { isClientBoundary } from "./lower.js";
export { formatDiagnostic, isFatal } from "./diagnostics.js";
export {
  censusFingerprint,
  censusRegressions,
  createCensus,
  mergeCensusJson,
  renderDiagnosticsBlock,
  summaryLineOf,
  type Census,
  type CensusJson,
  type CensusRecord,
  type DiagnosticEvent,
  type SidechannelEvent,
  type SummaryEvent,
} from "./census.js";
export {
  BUILTIN_MANIFESTS,
  COMPILED_ABI,
  abiMismatch,
  createSiblingResolver,
  rawExportNameOf,
  type LocalHookResolver,
  type HookManifest,
  type ManifestSet,
  type SourceManifest,
  type PackageManifest,
  type SiblingResolver,
} from "./manifest.js";
export type { HookSignature } from "./ir.js";

// @babel/generator ships CJS; the default export lands one level deep under ESM.
const generate = (generatorExports as unknown as { default?: typeof generatorExports }).default ?? generatorExports;

export interface CompileOptions {
  /** Build-time provenance for factories and stores imported from other modules. */
  resolveExternalImport?: import("./external.js").ExternalImportResolver;
  filename?: string;
  /** Module specifier the emitted code imports the runtime from. */
  runtimeModule?: string;
  /** Emit runtime helpers from __rt instead of imports. Adapter setup exports
   * use __rt.externalModules[module][export]. Used for embedding and tests. */
  inject?: boolean;
  /** Module specifier for the React compatibility boundary, used by bailouts. */
  reactCompatModule?: string;
  /** Hook shape declarations for external packages, keyed by specifier. */
  manifests?: ManifestSet;
  /** Resolves hooks exported by relative imports; supplied by a build integration. */
  resolveLocalHook?: (name: string, specifier: string) => HookSignature | null;
  /** Resolves the compiled mode of a component exported by a relative import; null when unknown. */
  resolveLocalComponent?: (name: string, specifier: string) => Mode | null;
  /** Resolves the true mode behind a client-boundary sibling's bridged export; null when unknown. */
  resolveLocalBoundary?: (name: string, specifier: string) => Mode | null;
  /**
   * @deprecated The accessor-backed object-spread hook-return protocol is the
   * default; the flag is accepted as a no-op for one release and then retires.
   */
  allowHookObjectSpread?: boolean;
  /**
   * Number dynamic-slot markers so server-rendered output can be hydrated
   * rather than rebuilt. Costs a few bytes of template HTML per slot, so it is
   * off unless the build actually renders on a server.
   */
  hydratable?: boolean;
  /** Emit a source map alongside the code. */
  sourceMaps?: boolean;
  /**
   * Make the module a Vite HMR endpoint. Applied to the lowered program before
   * generation, so the module is generated once and its source map survives.
   */
  hmr?: { moduleId: string; runtimeModule: string };
  /**
   * Treat a leading `"use client"` directive as a React seam. Set by a build
   * whose graph actually has a server side (RSC); in a plain client build the
   * directive means nothing and the shape must not change.
   */
  clientBoundary?: boolean;
}

/** The subset of a source map a bundler needs; what `generate` produces. */
export interface RawSourceMap {
  version: number;
  sources: string[];
  names: string[];
  mappings: string;
  file?: string;
  sourceRoot?: string;
  sourcesContent?: string[];
}

export interface CompileResult {
  code: string;
  /**
   * Source map from the emitted code back to the original module, or null when
   * the caller did not ask for one. Nodes the compiler synthesises have no
   * position and are simply unmapped; what maps is the code the developer
   * wrote — handler bodies, effect bodies, expressions — which is what a stack
   * frame needs to name.
   */
  map: RawSourceMap | null;
  diagnostics: Diagnostic[];
  /** Parsed imported-hook call edges, preserving aliases and namespace members. */
  localHookReferences: LocalHookReference[];
  /** Public hook export name to the local declaration name used by `manifest`. */
  hookExports: Record<string, string>;
  ir: ModuleIR;
  /** Per-unit compilation outcome. */
  report: Array<{ name: string; kind: "component" | "hook"; mode: string }>;
  /**
   * The reactive shape of every hook this module compiled natively — a
   * manifest for whoever imports it. Emitted per module (sidecar) or merged
   * per package (publishable), so a downstream consumer resolves these hooks
   * natively instead of islanding them.
   */
  manifest: HookManifest;
  /** Compiled mode of every component this module exports, keyed by export name. */
  componentModes: Record<string, Mode>;
  /**
   * For a compiled client boundary: the true mode behind each bridged export
   * whose unit compiled, keyed by public export name. Empty otherwise. The
   * sibling registry carries it so a compiled importer can bind the raw
   * compiled export (`rawExportNameOf`) instead of islanding the bridge.
   */
  componentBoundary: Record<string, Mode>;
}

/** Build-facing output that releases Babel-backed IR after code generation. */
export type LeanCompileResult = Omit<CompileResult, "ir">;

export function parseModule(source: string, filename = "input.tsx"): t.File {
  return parse(source, {
    sourceType: "module",
    sourceFilename: filename,
    plugins: ["jsx", "typescript", "topLevelAwait"],
  });
}

export function compile(source: string, options: CompileOptions = {}): CompileResult {
  // Positions are dropped from the lowering clone unless a map is wanted; see
  // `setKeepLocations`. Compilation is synchronous, so this is scoped to it.
  setKeepLocations(options.sourceMaps ?? false);
  const file = parseModule(source, options.filename);
  const localHookReferences = localHookReferencesOf(file.program);
  const ir = analyzeModule(file.program, {
    resolveExternalImport: options.resolveExternalImport,
    manifests: options.manifests,
    resolveLocalHook: options.resolveLocalHook,
    resolveLocalComponent: options.resolveLocalComponent,
    resolveLocalBoundary: options.resolveLocalBoundary,
  });

  enforceConventionConsistency(ir, file.program);

  const diagnostics: Diagnostic[] = [
    ...ir.diagnostics,
    ...ir.hooks.flatMap((hook) => hook.diagnostics),
    ...ir.components.flatMap((component) => component.diagnostics),
  ];

  for (const unit of [...ir.components, ...ir.hooks]) {
    if (unit.mode === "bailout" && unit.bindings.some((binding) => binding.kind === "external")) {
      const reasons = diagnostics.filter(diagnostic => diagnostic.severity !== "info").map(diagnostic =>
        `${diagnostic.component ?? options.filename ?? "module"}${diagnostic.line ? `:${diagnostic.line}` : ""} [${diagnostic.code}] ${diagnostic.message}`);
      throw new Error(`react-fgr external reads: ${unit.name} cannot fall back to React with compiler-only values; resolve its compilation errors first\n${reasons.join("\n")}`);
    }
  }

  // Read the exported modes off the analyzed program before lowering rewrites
  // it: a client boundary republishes its exports through bridges, and the
  // statement shapes this reads would be gone by then.
  const clientBoundary = (options.clientBoundary ?? false) && isClientBoundary(file.program);
  const componentModes = componentModesOf(file.program, ir, clientBoundary);
  const componentBoundary = clientBoundary ? componentBoundaryOf(file.program, ir) : {};
  const hookExports = hookExportsOf(file.program, ir);

  const program = lowerModule(file.program, ir, {
    runtimeModule: options.runtimeModule ?? "react-fgr/runtime",
    inject: options.inject ?? false,
    reactCompatModule: options.reactCompatModule ?? "react-fgr/runtime/react",
    hydratable: options.hydratable ?? false,
    clientBoundary: options.clientBoundary ?? false,
    resolveLocalComponent: options.resolveLocalComponent,
    resolveLocalHook: options.resolveLocalHook,
  });

  const units = [
    ...ir.hooks.map((hook) => ({ name: hook.name, kind: "hook" as const, mode: hook.mode })),
    ...ir.components.map((component) => ({ name: component.name, kind: "component" as const, mode: component.mode })),
  ];
  // A plain function is not a unit and must not reach the HMR gate, which
  // refuses a module holding anything it cannot swap. It is reported so the
  // denominator of a coverage number is hooks and not names.
  const report = [
    ...units,
    ...ir.plainFunctions.map((name) => ({ name, kind: "hook" as const, mode: "plain" })),
  ];

  // Before generation, so one pass produces both the code and its map.
  if (options.hmr) {
    injectViteHmr(program, { ...options.hmr, units });
  }

  const generated = generate(
    t.file(program),
    {
      jsescOption: { minimal: true },
      retainLines: false,
      ...(options.sourceMaps ? { sourceMaps: true } : {}),
    },
    options.sourceMaps ? source : undefined,
  );
  const map = options.sourceMaps ? normalizeMap(generated.map, options.filename) : null;
  // Carry the original text, so a consumer resolving a frame does not have to
  // fetch the file — and so the slot cannot end up misaligned with `sources`.
  if (map) map.sourcesContent = map.sources.map(() => source);
  return { code: generated.code, map, diagnostics, localHookReferences, hookExports, ir, report, manifest: manifestOf(ir), componentModes, componentBoundary };
}

/**
 * Compile for transforms that need code/diagnostics/manifests but never inspect
 * the analysis graph. Keeping this separate preserves the rich public API for
 * tooling while allowing watch/build callers to release the largest object.
 */
export function compileLean(source: string, options: CompileOptions = {}): LeanCompileResult {
  const { ir: _ir, ...result } = compile(source, options);
  return result;
}

/**
 * Babel opens a source slot for nodes it cannot attribute, which shows up as a
 * leading `null` in `sources` that nothing maps to. Bundlers read that slot as a
 * real file. Dropping it means shifting every segment's source index down by
 * one — and since the index is stored as a delta from the previous segment,
 * only the first segment that carries one has to change.
 */
function normalizeMap(map: unknown, filename: string | undefined): RawSourceMap | null {
  if (!map || typeof map !== "object") return null;
  const raw = map as { sources?: (string | null | undefined)[]; sourcesContent?: string[]; mappings?: string };
  const sources = raw.sources ?? [];
  // The slot reads as `null` once serialized but is a hole in the array, so it
  // has to be tested for absence rather than looked up by value.
  if (sources[0] != null || sources.length < 2) {
    if (filename && sources.length === 1 && sources[0] == null) raw.sources = [filename];
    return raw as RawSourceMap;
  }
  const shifted = shiftSourceIndex(raw.mappings ?? "");
  if (shifted === null) return raw as RawSourceMap;
  raw.mappings = shifted;
  raw.sources = sources.slice(1);
  if (raw.sourcesContent) raw.sourcesContent = raw.sourcesContent.slice(1);
  return raw as RawSourceMap;
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * Lowers the first source-index delta by one, so every segment lands one slot
 * earlier. Returns null when a segment references a slot that would go
 * negative, which means the assumption above does not hold and the map is
 * better left alone than silently rewritten wrong.
 */
function shiftSourceIndex(mappings: string): string | null {
  let done = false;
  let index = 0;
  const lines = mappings.split(";").map((line) =>
    line
      .split(",")
      .map((segment) => {
        if (!segment || done) {
          if (segment) index += decodeVlq(segment)[1] ?? 0;
          return segment;
        }
        const fields = decodeVlq(segment);
        if (fields.length < 4) return segment;
        index += fields[1];
        if (index < 1) return null;
        fields[1] -= 1;
        done = true;
        return fields.map(encodeVlq).join("");
      })
      .join(","),
  );
  return lines.some((line) => line.includes("null")) ? null : lines.join(";");
}

function decodeVlq(segment: string): number[] {
  const values: number[] = [];
  let shift = 0;
  let value = 0;
  for (const character of segment) {
    const digit = BASE64.indexOf(character);
    value += (digit & 31) << shift;
    if (digit & 32) {
      shift += 5;
      continue;
    }
    const negative = value & 1;
    value >>= 1;
    values.push(negative ? -value : value);
    shift = 0;
    value = 0;
  }
  return values;
}

function encodeVlq(value: number): string {
  let encoded = "";
  let remaining = value < 0 ? (-value << 1) | 1 : value << 1;
  do {
    let digit = remaining & 31;
    remaining >>>= 5;
    if (remaining > 0) digit |= 32;
    encoded += BASE64[digit];
  } while (remaining > 0);
  return encoded;
}

/** Manifest entries for the hooks a module compiled natively. */
/**
 * One calling convention per module edge.
 *
 * A React-mode function — a bailed-out unit, or a verbatim top-level function
 * the analyzer never claimed (a component with no JSX, `return children`) —
 * calls hooks the React way; a compiled hook takes and returns accessors. If
 * React-mode code calls a natively compiled sibling hook, the emitted module
 * hands React code an accessor where the source had a value — found in the
 * wild as `slug is not a function`, with two silently wrong reads before the
 * throw. Nothing rewrites these calls (`react-compat` bridges components
 * only), so the module must partition cleanly instead:
 *
 *   1. every local hook a React-mode caller touches bails with it — its
 *      original source is a perfectly good React hook;
 *   2. every native unit that calls a now-bailed hook goes React-mode too;
 *
 * to fixpoint. Plain functions are compiled-convention by construction
 * (Phase 8) and are neither demoted nor demoting.
 */
function enforceConventionConsistency(ir: ModuleIR, program: t.Program): void {
  const hooks = new Map(ir.hooks.map((hook) => [hook.name, hook]));
  if (!hooks.size) return;
  const units: Array<{ name: string; mode: Mode; node: t.Function; unit: ComponentIR | HookIR | null }> = [
    ...ir.components.map((component) => ({ name: component.name, mode: component.mode, node: component.node, unit: component as ComponentIR | HookIR })),
    ...ir.hooks.map((hook) => ({ name: hook.name, mode: hook.mode, node: hook.node, unit: hook as ComponentIR | HookIR })),
  ];

  const unitNames = new Set([...units.map((unit) => unit.name), ...ir.plainFunctions]);
  for (const statement of program.body) {
    const declaration = statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
      ? statement.declaration
      : statement;
    if (!declaration) continue;
    if (declaration.type === "FunctionDeclaration" && declaration.id && !unitNames.has(declaration.id.name)) {
      units.push({ name: declaration.id.name, mode: "bailout", node: declaration, unit: null });
    }
    if (declaration.type === "VariableDeclaration") {
      for (const declarator of declaration.declarations) {
        if (
          declarator.id.type === "Identifier" &&
          !unitNames.has(declarator.id.name) &&
          declarator.init &&
          (declarator.init.type === "ArrowFunctionExpression" || declarator.init.type === "FunctionExpression")
        ) {
          units.push({ name: declarator.id.name, mode: "bailout", node: declarator.init, unit: null });
        }
      }
    }
  }

  const callsOf = (node: t.Function): Set<string> => {
    const called = new Set<string>();
    t.traverseFast(node, (child) => {
      if (child.type === "CallExpression" && child.callee.type === "Identifier" && hooks.has(child.callee.name)) {
        called.add(child.callee.name);
      }
    });
    return called;
  };

  const demote = (entry: (typeof units)[number], why: string) => {
    entry.mode = "bailout";
    if (!entry.unit) return;
    entry.unit.mode = "bailout";
    entry.unit.diagnostics.push({
      severity: "warning",
      code: "convention-follows-caller",
      message: why,
      component: entry.name,
      line: entry.node.loc?.start.line,
      column: entry.node.loc?.start.column,
    });
  };

  for (let changed = true; changed; ) {
    changed = false;
    const bailedHooks = new Set(ir.hooks.filter((hook) => hook.mode === "bailout").map((hook) => hook.name));
    for (const entry of units) {
      const called = callsOf(entry.node);
      if (entry.mode === "bailout") {
        // React-mode caller: the hooks it touches must be React hooks.
        for (const name of called) {
          const hook = units.find((candidate) => candidate.unit === hooks.get(name));
          if (hook && hook.mode !== "bailout") {
            demote(hook, `\`${name}\` is called by \`${entry.name}\`, which runs on React, so it stays a React hook.`);
            changed = true;
          }
        }
      } else if ([...called].some((name) => bailedHooks.has(name))) {
        // Compiled caller of a React hook: no adapter exists for that call, so
        // the caller keeps React's execution model too.
        demote(entry, `\`${entry.name}\` calls a hook that stays on React, so it runs on React as well.`);
        changed = true;
      }
    }
  }
}

export function manifestOf(ir: ModuleIR): HookManifest {
  const manifest: HookManifest = {};
  for (const hook of ir.hooks) {
    if (hook.mode === "bailout") continue;
    const { shape, fields, rest, setterOf } = hook.signature;
    manifest[hook.name] = {
      shape,
      fields,
      ...(rest ? { rest } : {}),
      ...(Object.keys(setterOf).length ? { setterOf } : {}),
    };
  }
  return manifest;
}

/** Public hook export names keyed to the local declarations in `manifestOf`. */
export function hookExportsOf(program: t.Program, ir: ModuleIR): Record<string, string> {
  const compiled = new Set(Object.keys(manifestOf(ir)));
  const exports: Record<string, string> = {};
  const declaredNames = (declaration: t.Node | null | undefined): string[] => {
    if (!declaration) return [];
    if ((declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration") && declaration.id) {
      return [declaration.id.name];
    }
    if (declaration.type === "VariableDeclaration") {
      return declaration.declarations.flatMap((declarator) =>
        declarator.id.type === "Identifier" ? [declarator.id.name] : [],
      );
    }
    return declaration.type === "Identifier" ? [declaration.name] : [];
  };
  for (const statement of program.body) {
    if (statement.type === "ExportDefaultDeclaration") {
      const [local] = declaredNames(statement.declaration);
      if (local && compiled.has(local)) exports.default = local;
      continue;
    }
    if (statement.type !== "ExportNamedDeclaration") continue;
    for (const local of declaredNames(statement.declaration)) if (compiled.has(local)) exports[local] = local;
    for (const specifier of statement.specifiers) {
      if (specifier.type !== "ExportSpecifier" || specifier.local.type !== "Identifier") continue;
      const local = specifier.local.name;
      const exported = specifier.exported.type === "Identifier" ? specifier.exported.name : specifier.exported.value;
      if (compiled.has(local)) exports[exported] = local;
    }
  }
  return exports;
}

/**
 * Mode of each exported component, keyed by the name an importer sees
 * (`default` for the default export). A sibling module calls a bailout
 * through the React boundary and everything else by the compiled convention.
 */
export function componentModesOf(program: t.Program, ir: ModuleIR, clientBoundary = false): Record<string, Mode> {
  const modes = exportModesOf(program, ir);
  // Across a `"use client"` seam the module publishes bridges, so what an
  // importer receives is a React component whichever mode the compiler reached.
  if (clientBoundary) for (const name of Object.keys(modes)) modes[name] = "bailout";
  return modes;
}

/**
 * What a `"use client"` seam hides: the true mode of each bridged export whose
 * unit actually compiled. The module also exports that raw unit under
 * `rawExportNameOf(name)`, so a compiled importer can bind it directly instead
 * of islanding the bridge `componentModesOf` reports.
 */
export function componentBoundaryOf(program: t.Program, ir: ModuleIR): Record<string, Mode> {
  const boundary: Record<string, Mode> = {};
  for (const [name, mode] of Object.entries(exportModesOf(program, ir))) {
    if (mode !== "bailout") boundary[name] = mode;
  }
  return boundary;
}

/** True mode of each exported component, before any seam flattening. */
function exportModesOf(program: t.Program, ir: ModuleIR): Record<string, Mode> {
  const local = new Map<string, Mode>([
    ...ir.components.map((component) => [component.name, component.mode] as const),
    // Class components are React code: islanded like a bailout.
    ...ir.classComponents.map((name) => [name, "bailout"] as const),
    // lazy(...) yields a compiled-convention component from the runtime.
    ...ir.lazyComponents.map((name) => [name, "native"] as const),
  ]);
  // A capitalized name the analyzer did not claim can still be a component to
  // whoever imports it. Without an entry the export vanishes from the manifest
  // and a compiled importer hard-bails with cross-module-component. Three
  // shapes resolve here (#37, #38):
  //   - a plain function with no JSX (a `return children` gate): a React
  //     component whose hooks need React's dispatcher — `bailout`;
  //   - `memo(X)` over a local: the runtime's memo is the identity, so the
  //     export *is* X and carries X's mode;
  //   - a plain alias (`const Y = X`): likewise X's mode.
  // Aliases of imports and unknown wrappers stay unresolved on purpose: the
  // truth is not knowable module-locally, and a wrong `bailout` would island
  // a compiled function silently where today's null bails loudly.
  const claimed = new Set([
    ...local.keys(),
    ...ir.hooks.map((hook) => hook.name),
    ...ir.plainFunctions,
  ]);
  const scope = reactScopeOf(program);
  const inits = new Map<string, t.Expression | "fn">();
  for (const statement of program.body) {
    const declaration =
      statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
        ? statement.declaration
        : statement;
    if (!declaration) continue;
    if (declaration.type === "FunctionDeclaration" && declaration.id && /^[A-Z]/.test(declaration.id.name) && !claimed.has(declaration.id.name)) {
      inits.set(declaration.id.name, "fn");
    }
    if (declaration.type === "VariableDeclaration") {
      for (const declarator of declaration.declarations) {
        if (declarator.id.type === "Identifier" && /^[A-Z]/.test(declarator.id.name) && !claimed.has(declarator.id.name) && declarator.init) {
          inits.set(declarator.id.name, declarator.init);
        }
      }
    }
  }
  const resolving = new Set<string>();
  const modeOfName = (name: string): Mode | null => {
    const known = local.get(name);
    if (known) return known;
    const init = inits.get(name);
    if (!init || resolving.has(name)) return null;
    resolving.add(name);
    const mode = init === "fn" ? "bailout" : modeOfInit(init);
    resolving.delete(name);
    if (mode) local.set(name, mode);
    return mode;
  };
  const modeOfInit = (init: t.Expression): Mode | null => {
    if (init.type === "ArrowFunctionExpression" || init.type === "FunctionExpression") return "bailout";
    if (init.type === "Identifier") return scope.imports.has(init.name) ? null : modeOfName(init.name);
    if (init.type === "CallExpression" && reactExportOfExpression(init.callee, scope) === "memo") {
      const wrapped = init.arguments[0];
      if (wrapped?.type === "Identifier") return scope.imports.has(wrapped.name) ? null : modeOfName(wrapped.name);
    }
    return null;
  };
  for (const name of inits.keys()) modeOfName(name);
  const modes: Record<string, Mode> = {};
  const declared = (declaration: t.Node | null | undefined): string | null =>
    declaration && (declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration") && declaration.id
      ? declaration.id.name
      : declaration?.type === "Identifier"
        ? declaration.name
        : null;
  for (const statement of program.body) {
    if (statement.type === "ExportDefaultDeclaration") {
      const name = declared(statement.declaration);
      const mode = name && local.get(name);
      if (mode) modes.default = mode;
    } else if (statement.type === "ExportNamedDeclaration") {
      const declaration = statement.declaration;
      if (declaration?.type === "VariableDeclaration") {
        for (const declarator of declaration.declarations) {
          const name = declared(declarator.id);
          const mode = name && local.get(name);
          if (mode) modes[name] = mode;
        }
      } else {
        const name = declared(declaration);
        const mode = name && local.get(name);
        if (mode) modes[name] = mode;
      }
      for (const specifier of statement.specifiers) {
        if (specifier.type !== "ExportSpecifier") continue;
        const mode = local.get(specifier.local.name);
        const exported = specifier.exported.type === "Identifier" ? specifier.exported.name : specifier.exported.value;
        if (mode) modes[exported] = mode;
      }
    }
  }
  return modes;
}

/** Everything a sibling module needs to link against this one. */
export function moduleManifestOf(program: t.Program, ir: ModuleIR, clientBoundary = false): PackageManifest {
  const hookExports = hookExportsOf(program, ir);
  const manifest: PackageManifest = {
    hooks: manifestOf(ir),
    hookExports,
    components: componentModesOf(program, ir, clientBoundary),
  };
  if (clientBoundary) {
    const boundary = componentBoundaryOf(program, ir);
    if (Object.keys(boundary).length) manifest.boundary = boundary;
  }
  return manifest;
}

/* ------------------------------------------------------------------ */
/* Graph rendering                                                     */
/* ------------------------------------------------------------------ */

/** Human-readable dependency graph, for inspecting what the compiler recovered. */
export function describeGraph(ir: ModuleIR): string {
  const lines: string[] = [];

  for (const hook of ir.hooks) {
    lines.push(`hook ${hook.name}  [${hook.mode}]`);
    lines.push(...describeUnit(hook as unknown as ComponentIR, null));
    lines.push("");
  }

  for (const component of ir.components) {
    lines.push(`component ${component.name}  [${component.mode}]`);
    lines.push(...describeUnit(component, component.view));
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

function describeUnit(unit: ComponentIR, view: View | null): string[] {
  const lines: string[] = [];

  if (unit.destructured?.length) {
    lines.push(`  inputs      ${unit.destructured.map((p) => (p.key === p.local ? p.local : `${p.key}:${p.local}`)).join(", ")}`);
  }
  else if (unit.destructured === null) lines.push(`  inputs      ${unit.propsName} (object)`);

  for (const binding of unit.bindings) {
    switch (binding.kind) {
      case "external":
        lines.push(`  external    ${binding.name} <- ${binding.root}.${binding.path?.join(".") ?? "[dynamic]"}${binding.operation === "keys" ? " (keys)" : ""}`);
        break;
      case "signal":
        lines.push(`  signal      ${binding.name}`);
        break;
      case "derived":
        lines.push(
          `  ${binding.memoized ? "memo   " : "derived"}     ${binding.name} <- ${binding.deps.join(", ") || "()"}`,
        );
        break;
      case "function":
        lines.push(
          `  event       ${binding.name}${
            binding.snapshots.length || binding.propSnapshots.length
              ? ` (snapshots ${[...binding.snapshots, ...binding.propSnapshots].join(", ")})`
              : ""
          }`,
        );
        break;
      case "view-function":
        lines.push(`  view-fn     ${binding.name}`);
        break;
      case "ref":
        lines.push(`  ref         ${binding.name}`);
        break;
      case "stable":
        lines.push(`  stable      ${binding.name}`);
        break;
      case "hook":
        lines.push(`  hook        ${binding.hook} -> ${binding.accessors.join(", ") || "(no reactive fields)"}`);
        break;
    }
  }

  for (const effect of unit.effects) {
    lines.push(`  effect      ${effect.timing} <- ${effect.inferred.join(", ") || "()"}`);
  }

  if (view) {
    lines.push("  view");
    lines.push(...describeView(view, "    "));
  }

  return lines;
}

function describeView(view: View, indent: string): string[] {
  switch (view.kind) {
    case "text":
      return [`${indent}"${view.value}"`];
    case "dynamic":
      return [`${indent}{...} <- ${view.deps.join(", ") || "static"}`];
    case "fragment":
      return [`${indent}<>`, ...view.children.flatMap((child) => describeView(child, indent + "  "))];
    case "element":
      return [
        `${indent}<${view.tag}>${describeProps(view.props)}`,
        ...view.children.flatMap((child) => describeView(child, indent + "  ")),
      ];
    case "component":
      return [
        `${indent}<${describeTarget(view.target)}${view.island ? " (island)" : view.runtime ? " (runtime)" : ""}/>${describeProps(view.props)}`,
        ...view.children.flatMap((child) => describeView(child, indent + "  ")),
      ];
    case "when":
      return [
        `${indent}when <- ${view.deps.join(", ") || "static"}`,
        ...describeView(view.consequent, indent + "  "),
        ...(view.alternate ? describeView(view.alternate, indent + "  ") : []),
      ];
    case "match":
      return [
        `${indent}match <- ${view.deps.join(", ") || "static"}`,
        ...view.cases.flatMap((entry) => [
          `${indent}  case ${entry.key}`,
          ...describeView(entry.body, indent + "    "),
        ]),
        ...(view.fallback ? [`${indent}  default`, ...describeView(view.fallback.body, indent + "    ")] : []),
      ];
    case "dispatch":
      return [
        `${indent}<{${describeTarget(view.tag)}}/> (dispatch: string -> element, component -> island)${describeProps(view.props)}`,
        ...view.children.flatMap((child) => describeView(child, indent + "  ")),
      ];
    case "each":
      return [
        `${indent}each <- ${view.deps.join(", ") || "static"}${view.key ? " (keyed)" : " (by index)"}`,
        ...describeView(view.body, indent + "  "),
      ];
    case "provider":
      return [
        `${indent}provide ${describeTarget(view.context)} <- ${view.valueDeps.join(", ") || "static"}`,
        ...view.children.flatMap((child) => describeView(child, indent + "  ")),
      ];
    case "callback":
      return [`${indent}(...) =>`, ...describeView(view.callback.view, indent + "  ")];
    case "scope":
      return [
        `${indent}scope ${view.bindings.map((binding) => binding.name).join(", ")}`,
        ...describeView(view.body, indent + "  "),
      ];
  }
}

function describeProps(props: Array<{ name: string; dynamic: boolean; handler: boolean; deps: string[] }>): string {
  const parts = props.map((prop) => {
    if (prop.handler) return `${prop.name}=fn`;
    if (prop.dynamic) return `${prop.name}<-${prop.deps.join("+") || "()"}`;
    return `${prop.name}=const`;
  });
  return parts.length ? ` ${parts.join(" ")}` : "";
}

function describeTarget(target: t.Expression): string {
  if (target.type === "Identifier") return target.name;
  if (target.type === "MemberExpression" && target.property.type === "Identifier") {
    return `${describeTarget(target.object as t.Expression)}.${target.property.name}`;
  }
  return "?";
}
