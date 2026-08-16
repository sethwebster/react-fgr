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
import { linkReactModule } from "./compiler/react-link.js";
import { injectViteHmr } from "./compiler/hmr.js";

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
   * Prototype only: link React import edges automatically, claim relative
   * component/hook dependencies, and enable accessor-backed hook spreads.
   * This is intentionally opt-in until ownership is tracked per export ABI.
   */
  experimentalTransparentIntegration?: boolean;
  /**
   * Called once per build with the merged manifest of every compiled module,
   * keyed by absolute path — for writing a publishable package manifest.
   */
  onManifest?: (manifests: Record<string, PackageManifest>) => void;
}

export default function reactFgr(options: PluginOptions = {}) {
  const include = options.include ?? ((id: string) => /\.[jt]sx$/.test(id) && !id.includes("node_modules"));
  const transparent = options.experimentalTransparentIntegration ?? false;
  let devServer = false;
  const claimed = new Set<string>();
  const isSource = (id: string) => /\.[jt]sx?$/.test(id) && !id.includes("node_modules");
  const isCompiled = (id: string) => include(id) || (transparent && claimed.has(id));

  /** Resolve one application-local source import without depending on Vite's graph order. */
  const resolveLocal = (importer: string, specifier: string): string | null => {
    if (!specifier.startsWith(".")) return null;
    const base = resolvePath(dirname(importer), specifier.split("?")[0]);
    const candidates = [base, ...[".tsx", ".jsx", ".ts", ".js"].map((ext) => base + ext), ...[".tsx", ".jsx", ".ts", ".js"].map((ext) => `${base}/index${ext}`)];
    for (const candidate of candidates) {
      if (!isSource(candidate)) continue;
      try {
        readFileSync(candidate, "utf8");
        return candidate;
      } catch {
        // Try the next source extension.
      }
    }
    return null;
  };

  const claimComponent = (importer: string) => (_name: string, specifier: string): boolean => {
    const target = resolveLocal(importer, specifier);
    if (!target) return false;
    claimed.add(target);
    return true;
  };

  const siblings = createSiblingResolver({
    // A relative hook requested by a selected component joins its compilation
    // closure automatically. createSiblingResolver only asks this predicate
    // while resolving an actual hook call, so unrelated utility imports remain
    // under the consumer's normal toolchain.
    include: (path) => {
      if (include(path)) return true;
      if (!transparent || !isSource(path)) return false;
      claimed.add(path);
      return true;
    },
    readFile: (path) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return null;
      }
    },
    resolvePath: (importer, specifier) => resolvePath(dirname(importer), specifier),
    analyze: (source, path, resolveLocalHook) =>
      manifestOf(
        analyzeModule(parseModule(source, path).program, {
          manifests: options.manifests,
          resolveLocalHook,
          allowHookObjectSpread: transparent,
        }),
      ),
  });

  return {
    name: "react-fgr",
    enforce: "pre" as const,

    configResolved(config: { command: string }) {
      devServer = config.command === "serve";
    },

    buildStart() {
      siblings.registry.clear();
      claimed.clear();
    },

    transform(this: { warn(message: string): void }, code: string, id: string) {
      const [filename] = id.split("?");
      if (!isCompiled(filename)) {
        if (!transparent || !/\.[jt]sx$/.test(filename) || filename.includes("node_modules")) return null;
        const linked = linkReactModule(code, {
          filename,
          reactCompatModule: options.reactCompatModule ?? "react-fgr/runtime/react",
          isCompiledImport: (specifier) => {
            const target = resolveLocal(filename, specifier);
            return target ? isCompiled(target) : false;
          },
        });
        if (!linked) return null;
        if (options.logGraph) console.log(`\n${filename}\nreact adapters  ${linked.bridged.join(", ")}\n`);
        return { code: linked.code, map: null };
      }

      const result = compile(code, {
        filename,
        runtimeModule: options.runtimeModule ?? "react-fgr/runtime",
        reactCompatModule: options.reactCompatModule ?? "react-fgr/runtime/react",
        manifests: options.manifests,
        resolveLocalHook: siblings.forImporter(filename),
        resolveLocalComponent: transparent ? claimComponent(filename) : undefined,
        allowHookObjectSpread: transparent,
      });
      siblings.register(filename, result.manifest);

      for (const diagnostic of result.diagnostics) this.warn(format(diagnostic, filename));

      if (options.logGraph) console.log(`\n${filename}\n${describeGraph(result.ir)}\n`);

      const output = devServer
        ? injectViteHmr(result.code, {
            moduleId: filename,
            runtimeModule: options.runtimeModule ?? "react-fgr/runtime",
            units: result.report,
          })
        : result.code;

      return { code: output, map: null };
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
