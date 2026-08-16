import { parse } from "@babel/parser";
import generatorExports from "@babel/generator";
import * as t from "@babel/types";
import { analyzeModule } from "./analyze.js";
import { lowerModule } from "./lower.js";
import type { ManifestSet, PackageManifest } from "./manifest.js";
import type { ComponentIR, Diagnostic, HookSignature, ModuleIR, View } from "./ir.js";

export * from "./ir.js";
export { analyzeModule } from "./analyze.js";
export {
  BUILTIN_MANIFESTS,
  createSiblingResolver,
  type LocalHookResolver,
  type ManifestSet,
  type PackageManifest,
  type SiblingResolver,
} from "./manifest.js";
export type { HookSignature } from "./ir.js";

// @babel/generator ships CJS; the default export lands one level deep under ESM.
const generate = (generatorExports as unknown as { default?: typeof generatorExports }).default ?? generatorExports;

export interface CompileOptions {
  filename?: string;
  /** Module specifier the emitted code imports the runtime from. */
  runtimeModule?: string;
  /** Emit `const {...} = __rt` instead of an import. Used for embedding and tests. */
  inject?: boolean;
  /** Module specifier for the React compatibility boundary, used by bailouts. */
  reactCompatModule?: string;
  /** Hook shape declarations for external packages, keyed by specifier. */
  manifests?: ManifestSet;
  /** Resolves hooks exported by relative imports; supplied by a build integration. */
  resolveLocalHook?: (name: string, specifier: string) => HookSignature | null;
  /** Claims components exported by relative imports for the same pipeline. */
  resolveLocalComponent?: (name: string, specifier: string) => boolean;
  /** Enables the experimental accessor-backed object-spread protocol. */
  allowHookObjectSpread?: boolean;
}

export interface CompileResult {
  code: string;
  diagnostics: Diagnostic[];
  ir: ModuleIR;
  /** Per-unit compilation outcome. */
  report: Array<{ name: string; kind: "component" | "hook"; mode: string }>;
  /**
   * The reactive shape of every hook this module compiled natively — a
   * manifest for whoever imports it. Emitted per module (sidecar) or merged
   * per package (publishable), so a downstream consumer resolves these hooks
   * natively instead of islanding them.
   */
  manifest: PackageManifest;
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
  const file = parseModule(source, options.filename);
  const ir = analyzeModule(file.program, {
    manifests: options.manifests,
    resolveLocalHook: options.resolveLocalHook,
    resolveLocalComponent: options.resolveLocalComponent,
    allowHookObjectSpread: options.allowHookObjectSpread,
  });

  const program = lowerModule(file.program, ir, {
    runtimeModule: options.runtimeModule ?? "react-fgr/runtime",
    inject: options.inject ?? false,
    reactCompatModule: options.reactCompatModule ?? "react-fgr/runtime/react",
  });

  const diagnostics: Diagnostic[] = [
    ...ir.diagnostics,
    ...ir.hooks.flatMap((hook) => hook.diagnostics),
    ...ir.components.flatMap((component) => component.diagnostics),
  ];

  const report = [
    ...ir.hooks.map((hook) => ({ name: hook.name, kind: "hook" as const, mode: hook.mode })),
    ...ir.components.map((component) => ({ name: component.name, kind: "component" as const, mode: component.mode })),
  ];

  const { code } = generate(t.file(program), { jsescOption: { minimal: true }, retainLines: false });
  return { code, diagnostics, ir, report, manifest: manifestOf(ir) };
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

/** Manifest entries for the hooks a module compiled natively. */
export function manifestOf(ir: ModuleIR): PackageManifest {
  const manifest: PackageManifest = {};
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

  if (unit.destructured?.length) lines.push(`  inputs      ${unit.destructured.join(", ")}`);
  else if (unit.destructured === null) lines.push(`  inputs      ${unit.propsName} (object)`);

  for (const binding of unit.bindings) {
    switch (binding.kind) {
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
      case "ref":
        lines.push(`  ref         ${binding.name}`);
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
