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
import { createRequire } from "node:module";
import { dirname, resolve as resolvePath } from "node:path";
import type { ConfigEnv, UserConfig } from "vite";
import {
  analyzeModule,
  compile,
  compileLean,
  createSiblingResolver,
  describeGraph,
  moduleManifestOf,
  parseModule,
  type ManifestSet,
  type PackageManifest,
} from "./compiler/index.js";
import { formatDiagnostic, isFatal } from "./compiler/diagnostics.js";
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

  /**
   * A relative component import is answered with the sibling's compiled mode
   * (analyzed on demand), so a parent calls a bailout through the React
   * boundary instead of as a compiled function. A sibling this plugin does not
   * compile is React code and resolves as a bailout; under transparent
   * integration it is claimed into the pipeline instead.
   */
  const resolveComponent = (importer: string) => (name: string, specifier: string) => {
    const target = resolveLocal(importer, specifier);
    if (!target) return null;
    if (!isCompiled(target)) {
      if (!transparent) return "bailout" as const;
      claimed.add(target);
    }
    return siblings.componentsFor(importer)(name, specifier);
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
    analyze: (source, path, resolvers) => {
      const program = parseModule(source, path).program;
      return moduleManifestOf(
        program,
        analyzeModule(program, {
          manifests: options.manifests,
          resolveLocalHook: resolvers.hooks,
          resolveLocalComponent: resolveComponent(path),
          allowHookObjectSpread: transparent,
        }),
      );
    },
  });

  return {
    name: "react-fgr",
    enforce: "pre" as const,

    config(config: UserConfig, env: ConfigEnv): UserConfig | undefined {
      if (env.command !== "serve") return undefined;

      // A whole-root compiled app may not import react-dom until the compiler
      // creates its first compatibility island. If Vite discovers react-dom
      // after pre-bundling a React library, the reload can briefly combine two
      // optimized React generations and produce an invalid-hook-call error.
      // Seed the optional boundary only when its peers are actually installed,
      // preserving React-free native projects and explicit user exclusions.
      const root = resolvePath(process.cwd(), config.root ?? ".");
      const fromRoot = createRequire(resolvePath(root, "package.json"));
      const excluded = new Set(config.optimizeDeps?.exclude ?? []);
      const included = new Set(config.optimizeDeps?.include ?? []);
      const boundaryDependencies = ["react", "react-dom", "react-dom/client"].filter(
        (specifier) => !excluded.has(specifier) && canResolve(fromRoot, specifier),
      );
      const missing = boundaryDependencies.filter((specifier) => !included.has(specifier));
      return missing.length ? { optimizeDeps: { include: missing } } : undefined;
    },

    configResolved(config: { command: string }) {
      devServer = config.command === "serve";
    },

    buildStart() {
      siblings.registry.clear();
      claimed.clear();
    },

    transform(this: { warn(message: string): void; error(message: string): never }, code: string, id: string) {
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

      const compileOptions = {
        filename,
        runtimeModule: options.runtimeModule ?? "react-fgr/runtime",
        reactCompatModule: options.reactCompatModule ?? "react-fgr/runtime/react",
        manifests: options.manifests,
        resolveLocalHook: siblings.forImporter(filename),
        resolveLocalComponent: resolveComponent(filename),
        allowHookObjectSpread: transparent,
      };
      const result = options.logGraph ? compile(code, compileOptions) : compileLean(code, compileOptions);
      siblings.register(filename, { hooks: result.manifest, components: result.componentModes });

      // Fatal diagnostics mean the emitted module cannot execute; everything
      // else is a per-component outcome that still runs (natively or on React).
      const fatal = result.diagnostics.filter(isFatal);
      if (fatal.length) this.error(fatal.map((diagnostic) => formatDiagnostic(diagnostic, filename)).join("\n"));
      for (const diagnostic of result.diagnostics) this.warn(formatDiagnostic(diagnostic, filename));

      if (options.logGraph && "ir" in result) {
        console.log(`\n${filename}\n${describeGraph((result as ReturnType<typeof compile>).ir)}\n`);
      }

      const output = devServer
        ? injectViteHmr(result.code, {
            moduleId: filename,
            runtimeModule: compileOptions.runtimeModule,
            units: result.report,
          })
        : result.code;

      return { code: output, map: null };
    },

    buildEnd() {
      if (options.onManifest) {
        options.onManifest(Object.fromEntries([...siblings.registry].map(([path, manifest]) => [path, manifest.hooks])));
      }
    },
  };
}

function canResolve(requireFromRoot: NodeJS.Require, specifier: string): boolean {
  try {
    requireFromRoot.resolve(specifier);
    return true;
  } catch {
    return false;
  }
}

