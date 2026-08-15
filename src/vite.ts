/**
 * Vite plugin. Compiles `.jsx`/`.tsx` through the reactive pipeline instead of
 * a JSX transform, so React source runs on the signal runtime.
 *
 * Cross-module hooks: every compiled module's hook manifest is kept in a
 * per-build registry keyed by absolute path. When a module imports a hook
 * from a sibling, the registry answers. Vite's transform order is not
 * guaranteed, so a sibling that has not been transformed yet is *analyzed* on
 * demand (parse + IR, no lowering) — deterministic regardless of order.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import {
  analyzeModule,
  compile,
  createSiblingResolver,
  describeGraph,
  manifestOf,
  parseModule,
  type Diagnostic,
  type ManifestSet,
  type PackageManifest,
} from "./compiler/index.js";

export interface PluginOptions {
  /** Files to compile. Defaults to every `.jsx`/`.tsx` outside `node_modules`. */
  include?: (id: string) => boolean;
  runtimeModule?: string;
  /** Module specifier for the React compatibility boundary, used by bailouts. */
  reactCompatModule?: string;
  /** Print the recovered dependency graph for each file. */
  logGraph?: boolean;
  /** Hook shape declarations for external packages, keyed by specifier. */
  manifests?: ManifestSet;
  /**
   * Called once per build with the merged manifest of every compiled module,
   * keyed by absolute path — for writing a publishable package manifest.
   */
  onManifest?: (manifests: Record<string, PackageManifest>) => void;
}

export default function reactFgr(options: PluginOptions = {}) {
  const include = options.include ?? ((id: string) => /\.[jt]sx$/.test(id) && !id.includes("node_modules"));

  const siblings = createSiblingResolver({
    include,
    readFile: (path) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return null;
      }
    },
    resolvePath: (importer, specifier) => resolvePath(dirname(importer), specifier),
    analyze: (source, path, resolveLocalHook) =>
      manifestOf(analyzeModule(parseModule(source, path).program, { manifests: options.manifests, resolveLocalHook })),
  });

  return {
    name: "react-fgr",
    enforce: "pre" as const,

    buildStart() {
      siblings.registry.clear();
    },

    transform(this: { warn(message: string): void }, code: string, id: string) {
      const [filename] = id.split("?");
      if (!include(filename)) return null;

      const result = compile(code, {
        filename,
        runtimeModule: options.runtimeModule ?? "react-fgr/runtime",
        reactCompatModule: options.reactCompatModule ?? "react-fgr/runtime/react",
        manifests: options.manifests,
        resolveLocalHook: siblings.forImporter(filename),
      });
      siblings.register(filename, result.manifest);

      for (const diagnostic of result.diagnostics) this.warn(format(diagnostic, filename));

      if (options.logGraph) console.log(`\n${filename}\n${describeGraph(result.ir)}\n`);

      return { code: result.code, map: null };
    },

    buildEnd() {
      if (options.onManifest) options.onManifest(Object.fromEntries(siblings.registry));
    },
  };
}

function format(diagnostic: Diagnostic, filename: string): string {
  const where = diagnostic.line ? `${filename}:${diagnostic.line}:${diagnostic.column ?? 0}` : filename;
  const unit = diagnostic.component ? ` in ${diagnostic.component}` : "";
  return `[${diagnostic.code}] ${where}${unit} — ${diagnostic.message}`;
}
