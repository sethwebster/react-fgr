/**
 * Consumer-side compilation of an installed dependency.
 *
 * A package that ships a `react-fgr` export condition is already compiled and
 * needs none of this. Most do not, and a consumer has no way to ask their
 * author. `compileDependencies` takes what is actually installed — the ESM
 * build in `node_modules` — compiles it in place, and writes the result to a
 * vendored tree the Vite plugin resolves *only for compiled importers*. React
 * code in the same application keeps importing the package it always did.
 *
 * The result is partial by design: WP-D let context cross the seam, so a
 * package compiles as far as the compiler can take it and the rest islands.
 * What matters most here is therefore the report, which names every export
 * that stayed on React and the diagnostic that kept it there.
 *
 * Rejected: compiling `node_modules` silently during the bundle. A dependency
 * is someone else's code, and changing how it executes is a decision the
 * application should be able to see, diff and revert.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve as resolvePath } from "node:path";
import {
  analyzeModule,
  COMPILED_ABI,
  compile,
  createSiblingResolver,
  moduleManifestOf,
  parseModule,
  type ManifestSet,
  type PackageManifest,
  type SiblingResolver,
} from "./compiler/index.js";
import { isFatal } from "./compiler/diagnostics.js";
import type { Diagnostic } from "./compiler/ir.js";

/** Where a vendored build lives, relative to the consumer root. */
export const VENDOR_DIR = join("node_modules", ".fgr");

/** The sidecar each vendored package carries; the plugin reads exactly this. */
export interface VendoredBuild {
  /** Bare specifier this build answers for. */
  package: string;
  /** Entry module, relative to the vendored package directory. */
  entry: string;
  /** Specifiers the compiler injected, which resolve from the consumer rather than the package. */
  injected: string[];
  manifest: PackageManifest;
}

export interface CompiledUnit {
  name: string;
  kind: "component" | "hook";
  mode: string;
  /** Diagnostic codes that kept this unit on React; empty when it compiled. */
  because: string[];
}

export interface DependencyReport {
  package: string;
  /** Absolute path of the installed module that was compiled. */
  source: string;
  /** Absolute path of the vendored directory written. */
  out: string;
  /** Entry module, relative to `out`. */
  entryFile: string;
  files: number;
  units: CompiledUnit[];
  manifest: PackageManifest;
  /** Diagnostics whose output cannot execute; a package with any of these is not written. */
  fatal: Diagnostic[];
}

export interface CompileDependenciesOptions {
  root?: string;
  /** Vendored output directory; defaults to `<root>/node_modules/.fgr`. */
  out?: string;
  manifests?: ManifestSet;
  runtimeModule?: string;
  reactCompatModule?: string;
  hydratable?: boolean;
}

export function compileDependencies(names: string[], options: CompileDependenciesOptions = {}): DependencyReport[] {
  const root = resolvePath(options.root ?? process.cwd());
  const out = resolvePath(options.out ?? join(root, VENDOR_DIR));
  const runtimeModule = options.runtimeModule ?? "react-fgr/runtime";
  const reactCompatModule = options.reactCompatModule ?? "react-fgr/runtime/react";
  return names.map((name) =>
    compileOne(name, { root, out, runtimeModule, reactCompatModule, manifests: options.manifests, hydratable: options.hydratable }),
  );
}

function compileOne(
  name: string,
  o: { root: string; out: string; runtimeModule: string; reactCompatModule: string; manifests?: ManifestSet; hydratable?: boolean },
): DependencyReport {
  const directory = packageDirectory(o.root, name);
  if (!directory) throw new Error(`${name} is not installed under ${o.root}`);
  const entry = entryModule(directory);
  if (!entry) throw new Error(`${name} exposes no ESM entry to compile (looked at exports, module, main)`);

  const graph = moduleGraph(entry, directory);
  const siblings = siblingResolver(o.manifests);
  const target = join(o.out, name);
  const units: CompiledUnit[] = [];
  const fatal: Diagnostic[] = [];
  const written: Array<[string, string]> = [];

  for (const file of graph) {
    const result = compile(readFileSync(file, "utf8"), {
      filename: file,
      runtimeModule: o.runtimeModule,
      reactCompatModule: o.reactCompatModule,
      hydratable: o.hydratable,
      manifests: o.manifests,
      resolveLocalHook: siblings.forImporter(file),
      resolveLocalComponent: siblings.componentsFor(file),
    });
    siblings.register(file, { hooks: result.manifest, components: result.componentModes });
    fatal.push(...result.diagnostics.filter(isFatal));
    if (file === entry) units.push(...unitsOf(result.report, result.diagnostics));
    written.push([join(target, relative(directory, file)), result.code]);
  }

  const manifest = packageManifestOf(entry, siblings);
  // A package whose output cannot execute is not written at all. Half a
  // vendored build resolves for compiled importers and fails at run time,
  // which is strictly worse than the React package it would have replaced.
  if (!fatal.length) {
    for (const [path, code] of written) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, code);
    }
    const sidecar: VendoredBuild = {
      package: name,
      entry: relative(directory, entry),
      injected: [o.runtimeModule, o.reactCompatModule],
      manifest,
    };
    writeFileSync(join(target, "fgr.json"), `${JSON.stringify(sidecar, null, 2)}\n`);
  }

  return { package: name, source: entry, out: target, entryFile: relative(directory, entry), files: graph.length, units, manifest, fatal };
}

/**
 * Every unit the entry produced, each carrying the codes that shaped it: the
 * errors that stopped a bailout, or the warnings a `compat` unit compiled
 * despite. A `compat` unit *is* compiled — it is lowered with a semantic
 * warning — so its codes are things to test, not reasons it stayed on React.
 */
function unitsOf(report: Array<{ name: string; kind: "component" | "hook"; mode: string }>, diagnostics: Diagnostic[]): CompiledUnit[] {
  const blame = new Map<string, Set<string>>();
  for (const diagnostic of diagnostics) {
    const wanted = diagnostic.severity === "error" || diagnostic.severity === "warning";
    if (!wanted || !diagnostic.component) continue;
    const codes = blame.get(diagnostic.component) ?? new Set<string>();
    codes.add(diagnostic.code);
    blame.set(diagnostic.component, codes);
  }
  return report.map((unit) => ({
    ...unit,
    because: unit.mode === "native" || unit.mode === "plain" ? [] : [...(blame.get(unit.name) ?? [])].sort(),
  }));
}

/* ------------------------------------------------------------------ */
/* Locating what to compile                                            */
/* ------------------------------------------------------------------ */

/** Installed location of a dependency, whether or not its `exports` hide package.json. */
export function packageDirectory(root: string, name: string): string | null {
  const fromRoot = createRequire(resolvePath(root, "package.json"));
  try {
    return dirname(fromRoot.resolve(`${name}/package.json`));
  } catch {
    const guess = resolvePath(root, "node_modules", name);
    return existsSync(join(guess, "package.json")) ? guess : null;
  }
}

/**
 * The ESM build to compile. `exports` is consulted first with the conditions a
 * bundler targeting the browser would use, because that is the artifact the
 * application would otherwise have loaded. `require` is never followed: CommonJS
 * is not a shape this compiler reads.
 */
function entryModule(directory: string): string | null {
  const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
  const selected =
    selectCondition(manifest.exports?.["."] ?? manifest.exports) ??
    (typeof manifest.module === "string" ? manifest.module : null) ??
    (typeof manifest.main === "string" ? manifest.main : null) ??
    "index.js";
  const path = resolvePath(directory, selected);
  return existsSync(path) ? path : null;
}

/** Walk a conditional export until it yields a path, preferring the ESM browser branch. */
function selectCondition(node: unknown): string | null {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object" || Array.isArray(node)) return null;
  const conditions = node as Record<string, unknown>;
  for (const key of ["react-fgr", "browser", "import", "module", "default"]) {
    if (key in conditions) {
      const found = selectCondition(conditions[key]);
      if (found) return found;
    }
  }
  return null;
}

const EXTENSIONS = [".js", ".mjs", ".jsx", ".ts", ".tsx"];

/** The entry plus every module it reaches by relative import, depth first, entry first. */
function moduleGraph(entry: string, directory: string): string[] {
  const seen = new Set<string>();
  const order: string[] = [];
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    order.push(file);
    const program = parseModule(readFileSync(file, "utf8"), file).program;
    for (const statement of program.body) {
      const source =
        statement.type === "ImportDeclaration" ||
        ((statement.type === "ExportNamedDeclaration" || statement.type === "ExportAllDeclaration") && statement.source)
          ? statement.source?.value
          : undefined;
      if (!source?.startsWith(".")) continue;
      const resolved = resolveRelative(dirname(file), source);
      // A relative import that leaves the package is not ours to compile.
      if (resolved && !relative(directory, resolved).startsWith("..")) visit(resolved);
    }
  };
  visit(entry);
  return order;
}

function resolveRelative(from: string, specifier: string): string | null {
  const base = resolvePath(from, specifier);
  const candidates = [base, ...EXTENSIONS.map((ext) => base + ext), ...EXTENSIONS.map((ext) => join(base, `index${ext}`))];
  return candidates.find((path) => existsSync(path) && !path.endsWith("/")) ?? null;
}

/* ------------------------------------------------------------------ */
/* Shared with the CLI's package build                                 */
/* ------------------------------------------------------------------ */

/**
 * Relative hook and component imports resolve by analyzing the sibling file,
 * exactly as the Vite plugin does — a CLI run sees what a build would see.
 */
export function siblingResolver(manifests: ManifestSet | undefined): SiblingResolver {
  return createSiblingResolver({
    readFile: (path) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return null;
      }
    },
    resolvePath: (importer, specifier) => resolvePath(dirname(importer), specifier),
    analyze: (text, path, resolvers) => {
      const program = parseModule(text, path).program;
      return moduleManifestOf(
        program,
        analyzeModule(program, {
          manifests,
          resolveLocalHook: resolvers.hooks,
          resolveLocalComponent: resolvers.components,
          resolveLocalBoundary: resolvers.boundary,
        }),
      );
    },
  });
}

/**
 * What consumers see when they import the package: the entry module's own
 * exports plus everything it re-exports from siblings, since a barrel entry is
 * how most packages publish.
 */
export function packageManifestOf(entry: string, siblings: SiblingResolver): PackageManifest {
  const own = siblings.registry.get(entry) ?? { hooks: {}, components: {} };
  const hooks = { ...own.hooks };
  const components = { ...own.components };
  const program = parseModule(readFileSync(entry, "utf8"), entry).program;
  for (const statement of program.body) {
    if (statement.type === "ExportAllDeclaration") {
      const source = siblings.moduleFor(entry, statement.source.value);
      if (!source) continue;
      Object.assign(hooks, source.hooks);
      Object.assign(components, source.components);
      continue;
    }
    if (statement.type !== "ExportNamedDeclaration" || !statement.source) continue;
    const source = siblings.moduleFor(entry, statement.source.value);
    if (!source) continue;
    for (const specifier of statement.specifiers) {
      if (specifier.type !== "ExportSpecifier") continue;
      const local = specifier.local.name;
      const exported = specifier.exported.type === "Identifier" ? specifier.exported.name : specifier.exported.value;
      if (source.hooks?.[local]) hooks[exported] = source.hooks[local];
      const mode = source.components?.[local];
      if (mode) components[exported] = mode;
    }
  }
  return { abi: COMPILED_ABI, hooks, components };
}

/** Human-readable form of one package's outcome, for the CLI and the plugin's log. */
export function describeDependency(report: DependencyReport): string {
  const lines: string[] = [];
  // Four outcomes, not two. `compat` is compiled — counting it as "stayed on
  // React" understates coverage and hides the warning that is the whole point
  // of the mode. `plain` is not a unit at all: a function the `use*` convention
  // swept up that calls no hook and is only ever handed to one. It is listed
  // rather than dropped, because the rule that finds it reads the module rather
  // than the function, and a listed misclassification is visible while a silent
  // one reads as coverage.
  const native = report.units.filter((unit) => unit.mode === "native");
  const compat = report.units.filter((unit) => unit.mode === "compat");
  const islanded = report.units.filter((unit) => unit.mode === "bailout");
  const plain = report.units.filter((unit) => unit.mode === "plain");
  if (report.fatal.length) {
    lines.push(`${report.package}: not written — ${report.fatal.map((d) => d.code).join(", ")}`);
    return lines.join("\n");
  }
  const compiled = native.length + compat.length;
  lines.push(
    `${report.package} -> ${report.out} (${report.files} file(s)); ` +
      `${compiled} of ${compiled + islanded.length} unit(s) compiled` +
      (compat.length ? ` (${compat.length} with a semantic warning)` : "") +
      `, ${islanded.length} stayed on React` +
      (plain.length ? `, ${plain.length} not hooks` : ""),
  );
  for (const unit of compat) {
    lines.push(`  compat  ${unit.kind} ${unit.name}${unit.because.length ? ` — ${unit.because.join(", ")}` : ""}`);
  }
  for (const unit of islanded) {
    lines.push(`  react   ${unit.kind} ${unit.name}${unit.because.length ? ` — ${unit.because.join(", ")}` : ""}`);
  }
  for (const unit of plain) {
    lines.push(`  plain   function ${unit.name} — passed to a hook, never called`);
  }
  const reasons = new Map<string, number>();
  for (const unit of islanded) for (const code of unit.because) reasons.set(code, (reasons.get(code) ?? 0) + 1);
  if (reasons.size) {
    const ranked = [...reasons].sort((a, b) => b[1] - a[1]).map(([code, count]) => `${count} ${code}`);
    lines.push(`  reasons: ${ranked.join(", ")}`);
  }
  return lines.join("\n");
}
