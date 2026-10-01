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

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve as resolvePath } from "node:path";
import type { ConfigEnv, EnvironmentOptions, UserConfig, HmrContext } from "vite";
import {
  analyzeModule,
  compile,
  compileLean,
  createCensus,
  createSiblingResolver,
  renderDiagnosticsBlock,
  type SidechannelEvent,
  describeGraph,
  isClientBoundary,
  moduleManifestOf,
  parseModule,
  type ManifestSet,
  type HookManifest,
  type RawSourceMap,
} from "./compiler/index.js";
import { formatDiagnostic, isFatal } from "./compiler/diagnostics.js";
import { VENDOR_DIR, packageDirectory, type VendoredBuild } from "./compile-deps.js";
import { linkReactModule } from "./compiler/react-link.js";

/**
 * A leading `"use client"` or `"use server"` directive is how a framework
 * decides which module graph a file belongs to, and it only counts as the first
 * statement — so anything injected has to go after it.
 */
export const DIRECTIVE = /^\s*(['"])use (?:client|server)\1;?[^\S\n]*\n?/;

/** True for an environment that runs on a server: Vite's `ssr`, an RSC one, or a custom name. */
function isServerEnvironment(environment: { name?: string; config?: { consumer?: string } } | undefined): boolean {
  if (!environment) return false;
  if (environment.config?.consumer) return environment.config.consumer === "server";
  return environment.name !== undefined && environment.name !== "client";
}

/**
 * True for the environment that holds Server Components. `react-server` is
 * React's own name for that resolution graph, so this recognizes any RSC
 * integration rather than one plugin's environment naming.
 */
function resolvesReactServer(config: { resolve?: { conditions?: readonly string[] } } | undefined): boolean {
  return (config?.resolve?.conditions ?? []).includes("react-server");
}

/**
 * Server rendering only happens once something has registered it, and the
 * natural place for that import — the server entry — belongs to the framework,
 * not the application. So a compiled module carries its own registration when
 * it is built for a server environment. The island renderer costs
 * `react-dom/server`, so it is imported only by a module that actually has an
 * island.
 */
/**
 * Hydration only happens once something has registered it, and the client entry
 * belongs to the framework as often as the server one does — waku owns both, so
 * an application there has nowhere to put the import. A compiled module built
 * for the browser therefore carries it, and only when the build is `hydratable`:
 * that flag is what says this application has a server side whose markup will
 * need adopting. Without it a bridged subtree finds server markup and refuses by
 * name, which is where this was found.
 */
/**
 * Opens `lines` blank rows in a source map at `atLine`, matching an injection
 * that pushed the generated code down by that much. `mappings` is one
 * `;`-separated entry per generated line, so the shift is exactly that many
 * empty entries — and a map left unshifted points every frame at the wrong row,
 * which is worse than no map at all.
 */
export function shiftMap(map: RawSourceMap | null, atLine: number, lines: number): RawSourceMap | null {
  if (!map || lines <= 0) return map;
  if (typeof map.mappings !== "string") return map;
  const rows = map.mappings.split(";");
  rows.splice(atLine, 0, ...Array.from({ length: lines }, () => ""));
  map.mappings = rows.join(";");
  return map;
}

/** How many lines an injection added, and where it put them. */
export function injectionShift(before: string, after: string): { atLine: number; lines: number } {
  const directive = DIRECTIVE.exec(before);
  const atLine = directive ? 1 : 0;
  return { atLine, lines: after.split("\n").length - before.split("\n").length };
}

export function withHydrationRegistration(
  code: string,
  environment: { name?: string; config?: { consumer?: string } } | undefined,
  options: PluginOptions,
): string {
  if (!options.hydratable || isServerEnvironment(environment)) return code;
  const directive = DIRECTIVE.exec(code);
  const at = directive ? directive[0].length : 0;
  const line = `import ${JSON.stringify(options.hydrateModule ?? "react-fgr/runtime/hydrate")};\n`;
  return `${code.slice(0, at)}${line}${code.slice(at)}`;
}

export function withServerRegistration(
  code: string,
  environment: { name?: string; config?: { consumer?: string } } | undefined,
  report: Array<{ mode: string }>,
  options: PluginOptions,
): string {
  if (!isServerEnvironment(environment)) return code;
  // A named import, not a bare one: the module registers the renderer, and the
  // call declares which realm this is. Only the build knows that, and guessing
  // it from the absence of `document` is wrong wherever a server has a DOM.
  const declare = "_$fgrServerEnvironment";
  const imports = [
    `import { declareServerEnvironment as ${declare} } from ${JSON.stringify(options.serverModule ?? "react-fgr/server")};`,
    `${declare}();`,
  ];
  if (report.some((unit) => unit.mode === "bailout")) {
    imports.push(`import ${JSON.stringify(options.reactServerModule ?? "react-fgr/runtime/react-server")};`);
  }
  const directive = DIRECTIVE.exec(code);
  const at = directive ? directive[0].length : 0;
  return `${code.slice(0, at)}${imports.join("\n")}\n${code.slice(at)}`;
}

export interface PluginOptions {
  /** Files to compile. Defaults to every `.jsx`/`.tsx` outside `node_modules`. */
  include?: (id: string) => boolean;
  runtimeModule?: string;
  /** Module specifier for the React compatibility boundary, used by bailouts. */
  reactCompatModule?: string;
  /** Print the recovered dependency graph for each file. */
  logGraph?: boolean;
  /**
   * Number the dynamic-slot anchors so server-rendered markup can be adopted by
   * `hydrate` instead of rebuilt. Required for SSR; off by default, because it
   * adds a few bytes of template HTML per slot to a build that never needs it.
   */
  hydratable?: boolean;
  /**
   * Module that registers server rendering, imported automatically into every
   * compiled module built for a server environment. A framework owns its own
   * server entry, so an application often has nowhere to put this import —
   * and without it a bridged subtree serializes as an empty host rather than
   * failing, which is the worst way for it to go wrong.
   */
  serverModule?: string;
  /** Module that registers React-island server rendering; imported only when a module has one. */
  reactServerModule?: string;
  /**
   * Module that registers hydration, imported automatically into every compiled
   * module built for the browser when `hydratable` is set. A framework may own
   * the client entry too, leaving the application nowhere to put it.
   */
  hydrateModule?: string;
  /** Hook shape declarations for external packages, keyed by specifier. */
  manifests?: ManifestSet;
  /** Experimental external reactive value surfaces, forwarded to the compiler. */
  externalSources?: import("./compiler/index.js").ExternalSourceConfig[];
  /**
   * Treat a leading `"use client"` directive as the seam React resolves across:
   * the module publishes its compiled components as bridges, and a compiled
   * importer islands them. Defaults to on exactly when the build has a
   * `react-server` environment, because only there does the directive divide
   * one module graph from another.
   */
  clientBoundary?: boolean;
  /**
   * Prototype only: claim relative component/hook dependencies automatically
   * and enable accessor-backed hook spreads.
   * This is intentionally opt-in until ownership is tracked per export ABI.
   */
  experimentalTransparentIntegration?: boolean;
  /**
   * Called once per build with the merged manifest of every compiled module,
   * keyed by absolute path — for writing a publishable package manifest.
   */
  onManifest?: (manifests: Record<string, HookManifest>) => void;
  /**
   * The compilation census: counts by mode, islands by specifier, fallback
   * modules with their causing diagnostic. The one-line summary always prints
   * at build end; set a path (or `true` for `react-fgr-census.json`) to also
   * write the JSON artifact.
   */
  census?: boolean | string;
  /**
   * How advisory diagnostics reach the console in a build (issue #30).
   * `"summary"` (default): buffered per file and rendered as one grouped
   * block at build end. `"inline"`: printed per transform, as before. The dev
   * server always prints inline — Vite's own logger presents those well.
   */
  diagnostics?: "summary" | "inline";
  /**
   * Path to a committed census baseline. The build fails when a unit that was
   * native regresses, or a compiled module falls back to React — the deopt
   * regression gate for CI.
   */
  censusBaseline?: string;
}

export default function reactFgr(options: PluginOptions = {}) {
  const include = options.include ?? ((id: string) => /\.[jt]sx$/.test(id) && !id.includes("node_modules"));
  const transparent = options.experimentalTransparentIntegration ?? false;
  // Application manifests, plus the ones installed packages publish through
  // their `react-fgr` package.json field. Filled in during config resolution.
  let manifests: ManifestSet | undefined = options.manifests;
  let devServer = false;
  let root = process.cwd();
  // True once any environment in this build resolves with the `react-server`
  // condition — the fact that makes `"use client"` mean something.
  let rscBuild = false;
  const claimed = new Set<string>();
  // Dependencies compiled by `rfx compile-deps`, keyed by bare specifier.
  let vendored = new Map<string, Vendored>();
  const isSource = (id: string) => /\.[jt]sx?$/.test(id) && !id.includes("node_modules");
  const isCompiled = (id: string) => include(id) || (transparent && claimed.has(id));
  /** Whether `"use client"` divides two module graphs in this build. */
  const clientBoundary = () => options.clientBoundary ?? rscBuild;
  const census = createCensus();
  let censusPrinted = "";
  const pendingDiagnostics: SidechannelEvent[] = [];
  const externalDependencies = new Map<string, Set<string>>();
  let collectingExternalFiles: Set<string> | undefined;
  let sourceAliases: { find: string | RegExp; replacement: string }[] = [];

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
    externalSources: options.externalSources,
    onExternalFile: (path) => collectingExternalFiles?.add(path),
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
    resolveBare: (_importer, specifier) => {
      for (const alias of sourceAliases) {
        if (typeof alias.find === "string") {
          if (specifier !== alias.find && !specifier.startsWith(`${alias.find}/`)) continue;
        } else { alias.find.lastIndex = 0; if (!alias.find.test(specifier)) continue; alias.find.lastIndex = 0; }
        const target = typeof alias.find === "string" ? alias.replacement + specifier.slice(alias.find.length)
          : specifier.replace(alias.find, alias.replacement);
        return isAbsolute(target) ? [target] : null;
      }
      return null;
    },
    analyze: (source, path, resolvers) => {
      const program = parseModule(source, path).program;
      return moduleManifestOf(
        program,
        analyzeModule(program, {
          externalSources: options.externalSources,
          resolveExternalImport: siblings.externalsFor(path),
          manifests,
          resolveLocalHook: resolvers.hooks,
          resolveLocalComponent: resolveComponent(path),
          resolveLocalBoundary: resolvers.boundary,
        }),
        clientBoundary() && isClientBoundary(program),
      );
    },
  });

  /**
   * The local modules a file calls an imported hook from. A compiled hook takes
   * and returns accessors, so ownership travels across one of these edges in
   * both directions; the census folds them into groups a consumer can include or
   * exclude whole instead of discovering the closure one runtime failure at a
   * time (issue #48).
   */
  const hookEdgesOf = (importer: string, references: readonly { specifier: string }[]): string[] => {
    const files = new Set<string>();
    for (const reference of references) {
      const file = siblings.fileFor(importer, reference.specifier);
      if (file && file !== importer) files.add(file);
    }
    return [...files];
  };

  return {
    name: "react-fgr",
    enforce: "pre" as const,

    handleHotUpdate(context: HmrContext) {
      const modules = new Set(context.modules);
      for (const [importer, dependencies] of externalDependencies) {
        if (!dependencies.has(context.file)) continue;
        const module = context.server.moduleGraph.getModuleById(importer);
        if (module) {
          context.server.moduleGraph.invalidateModule(module);
          modules.add(module);
        }
      }
      return [...modules];
    },

    config(config: UserConfig, env: ConfigEnv): void {
      root = resolvePath(process.cwd(), config.root ?? ".");
      const aliases = config.resolve?.alias;
      sourceAliases = Array.isArray(aliases) ? aliases : Object.entries(aliases ?? {}).map(([find, replacement]) => ({ find, replacement }));
      devServer = env.command === "serve";
      // Packages that ship a compiled build expose it under this export
      // condition; the manifest they publish lets consumers call it directly
      // instead of islanding it.
      vendored = discoverVendored(root);
      manifests = {
        ...discoverManifests(root),
        ...Object.fromEntries([...vendored].map(([name, build]) => [name, build.manifest])),
        ...options.manifests,
      };
    },

    /**
     * Per environment, because an RSC build is several graphs at once and this
     * plugin belongs to only some of them. A `react-server` environment holds
     * Server Components — React's, never compiled — so nothing is added to it
     * and nothing in it is transformed.
     */
    configEnvironment(name: string, config: EnvironmentOptions): EnvironmentOptions | undefined {
      if (resolvesReactServer(config)) {
        rscBuild = true;
        return undefined;
      }
      const resolution: EnvironmentOptions = {
        resolve: {
          conditions: ["react-fgr", ...(config.resolve?.conditions ?? [])],
          // The bridge reads React's own dispatcher to decide when a flush is
          // legal, so a second copy of React in the graph is fatal to it
          // specifically: ours reads the copy whose dispatcher is null and
          // fails inside `Bridged` with no hint of the cause. Both RSC
          // harnesses needed this before it moved here (JOURNAL.md 2026-08-18).
          dedupe: ["react", "react-dom", ...(config.resolve?.dedupe ?? [])],
        },
      };
      // `consumer` is not always resolved yet when this hook runs, so fall back
      // to the environment's name, as `isServerEnvironment` does.
      const browser = config.consumer ? config.consumer === "client" : name === "client";
      if (!devServer || !browser) return resolution;

      // A whole-root compiled app may not import react-dom until the compiler
      // creates its first compatibility island. If Vite discovers react-dom
      // after pre-bundling a React library, the reload can briefly combine two
      // optimized React generations and produce an invalid-hook-call error.
      // Seed the optional boundary only when its peers are actually installed,
      // preserving React-free native projects and explicit user exclusions.
      const fromRoot = createRequire(resolvePath(root, "package.json"));
      const excluded = new Set(config.optimizeDeps?.exclude ?? []);
      const included = new Set(config.optimizeDeps?.include ?? []);
      const boundaryDependencies = ["react", "react-dom", "react-dom/client"].filter(
        (specifier) => !excluded.has(specifier) && canResolve(fromRoot, specifier),
      );
      const missing = boundaryDependencies.filter((specifier) => !included.has(specifier));
      return missing.length ? { ...resolution, optimizeDeps: { include: missing } } : resolution;
    },

    /**
     * Routes a compiled importer to a vendored dependency build.
     *
     * The redirect is per importer rather than per build, which is the whole
     * point: a compiled hook takes and returns accessors, so React code in the
     * same application must keep resolving the package it always did. An export
     * condition cannot express that — conditions are a property of the graph,
     * not of who is asking.
     *
     * Only the package's own entry is redirected. A subpath import resolves to
     * the installed package as usual, and carries no manifest key, so a
     * compiled caller islands it — which is what it is.
     */
    async resolveId(
      this: { resolve(source: string, importer?: string, options?: { skipSelf?: boolean }): Promise<{ id: string } | null> },
      source: string,
      importer: string | undefined,
    ) {
      if (!vendored.size || !importer) return null;

      const home = vendored.get(source);
      if (home && (isCompiled(importer.split("?")[0]) || importer.startsWith(vendorRoot(root)))) {
        return join(home.directory, home.entry);
      }

      // A vendored module's own bare imports belong to the package it came
      // from, not to a directory we invented; resolving them from the original
      // location is what makes a non-hoisting installer work. The runtime
      // specifiers are the exception — the compiler put those there.
      const from = [...vendored.values()].find((build) => importer.startsWith(build.directory));
      if (!from || source.startsWith(".") || source.startsWith("/") || from.injected.includes(source)) return null;
      return this.resolve(source, from.installed, { skipSelf: true });
    },

    buildStart() {
      siblings.registry.clear();
      claimed.clear();
    },

    transform(
      this: {
        warn(message: string): void;
        error(message: string): never;
        addWatchFile?(path: string): void;
        environment?: { name?: string; config?: { consumer?: string; resolve?: { conditions?: readonly string[] } } };
      },
      code: string,
      id: string,
    ) {
      // Server Components are React's. The `react-server` environment is where
      // they live, so this plugin does nothing there — not the compile, not the
      // React-linking pass, not the server registration.
      if (resolvesReactServer(this.environment?.config)) return null;

      const [filename] = id.split("?");
      if (!isCompiled(filename)) {
        if (!/\.[jt]sx$/.test(filename) || filename.includes("node_modules")) return null;
        const linked = linkReactModule(code, {
          filename,
          reactCompatModule: options.reactCompatModule ?? "react-fgr/runtime/react",
          isCompiledImport: (name, specifier) => {
            const target = resolveLocal(filename, specifier);
            if (!target || !isCompiled(target)) return false;
            const mode = siblings.componentsFor(filename)(name, specifier);
            return mode !== null && mode !== "bailout";
          },
        });
        if (!linked) return null;
        if (options.logGraph) console.log(`\n${filename}\nreact adapters  ${linked.bridged.join(", ")}\n`);
        return { code: linked.code, map: linked.map };
      }

      const compileOptions = {
        externalSources: options.externalSources,
        resolveExternalImport: options.externalSources?.length ? siblings.externalsFor(filename) : undefined,
        filename,
        runtimeModule: options.runtimeModule ?? "react-fgr/runtime",
        reactCompatModule: options.reactCompatModule ?? "react-fgr/runtime/react",
        manifests,
        resolveLocalHook: siblings.forImporter(filename),
        resolveLocalComponent: resolveComponent(filename),
        resolveLocalBoundary: siblings.boundaryFor(filename),
        hydratable: options.hydratable ?? false,
        clientBoundary: clientBoundary(),
        sourceMaps: true,
        ...(devServer ? { hmr: { moduleId: filename, runtimeModule: options.runtimeModule ?? "react-fgr/runtime" } } : {}),
      };
      const dependencies = options.externalSources?.length ? new Set<string>() : undefined;
      collectingExternalFiles = dependencies;
      let result;
      try {
        result = options.logGraph ? compile(code, compileOptions) : compileLean(code, compileOptions);
      } finally {
        collectingExternalFiles = undefined;
        if (dependencies) {
          externalDependencies.set(filename, dependencies);
          for (const dependency of dependencies) this.addWatchFile?.(dependency);
        }
      }
      siblings.register(filename, {
        hooks: result.manifest,
        hookExports: result.hookExports,
        components: result.componentModes,
        ...(Object.keys(result.componentBoundary).length ? { boundary: result.componentBoundary } : {}),
      });

      // Fatal diagnostics mean the emitted module cannot execute; everything
      // else is a per-component outcome that still runs (natively or on React).
      const fatal = result.diagnostics.filter(isFatal);
      if (fatal.length) this.error(fatal.map((diagnostic) => formatDiagnostic(diagnostic, filename)).join("\n"));
      census.record({
        file: filename,
        units: result.report as never,
        diagnostics: result.diagnostics,
        hookEdges: hookEdgesOf(filename, result.localHookReferences),
      });
      // Once per file *content*, not once per compile: a multi-environment
      // build meets the same module two or three times, and each pass used to
      // reprint identical warnings.
      if (census.shouldReport(filename, code)) {
        // Build + summary mode: buffer for the grouped build-end block. The
        // dev server (and inline mode) keeps per-transform printing.
        if (!devServer && (options.diagnostics ?? "summary") === "summary") {
          for (const diagnostic of result.diagnostics) {
            if (diagnostic.severity === "info") continue;
            pendingDiagnostics.push({
              type: "diagnostic",
              file: filename,
              hash: "",
              severity: diagnostic.severity,
              code: diagnostic.code,
              line: formatDiagnostic(diagnostic, filename),
            });
          }
        } else {
          for (const diagnostic of result.diagnostics) this.warn(formatDiagnostic(diagnostic, filename));
        }
      }

      if (options.logGraph && "ir" in result) {
        console.log(`\n${filename}\n${describeGraph((result as ReturnType<typeof compile>).ir)}\n`);
      }

      const output = result.code;

      const registered = withServerRegistration(output, this.environment, result.report, options);
      const hydrated = withHydrationRegistration(registered, this.environment, options);
      // Each injection pushes the generated code down; the map has to move with
      // it or every frame lands a few lines off.
      const serverShift = injectionShift(output, registered);
      const hydrateShift = injectionShift(registered, hydrated);
      let map = shiftMap(result.map, serverShift.atLine, serverShift.lines);
      map = shiftMap(map, hydrateShift.atLine, hydrateShift.lines);
      return { code: hydrated, map };
    },

    buildEnd() {
      if (options.onManifest) {
        options.onManifest(Object.fromEntries([...siblings.registry].map(([path, manifest]) => [path, manifest.hooks])));
      }
      // One summary per build, not one per environment: buildEnd fires for
      // each environment of an RSC build over the same folded census.
      const fingerprint = census.fingerprint();
      if (fingerprint === censusPrinted) return;
      censusPrinted = fingerprint;
      const root = process.cwd();
      if (!devServer && (options.diagnostics ?? "summary") === "summary" && pendingDiagnostics.length) {
        const block = renderDiagnosticsBlock([...pendingDiagnostics, { type: "summary", line: census.summaryLine(), fingerprint }], root);
        pendingDiagnostics.length = 0;
        if (block) console.log(block);
      } else {
        console.log(census.summaryLine());
      }
      if (options.census) {
        const file = typeof options.census === "string" ? options.census : "react-fgr-census.json";
        writeFileSync(file, JSON.stringify(census.toJSON(root), null, 2) + "\n");
      }
      if (options.censusBaseline) {
        const baseline = JSON.parse(readFileSync(options.censusBaseline, "utf8"));
        const regressions = census.regressions(baseline, root);
        if (regressions.length) {
          throw new Error(`react-fgr census gate: ${regressions.length} regression(s) against ${options.censusBaseline}\n  ` + regressions.join("\n  "));
        }
      }
    },
  };
}

/**
 * Manifests published by installed packages: a package that shipped an
 * `rfx build` points at it with a `react-fgr` field in its package.json. The
 * file is already keyed by package specifier, so the set merges directly.
 */
function discoverManifests(root: string): ManifestSet {
  const fromRoot = createRequire(resolvePath(root, "package.json"));
  let dependencies: string[];
  try {
    const pkg = JSON.parse(readFileSync(resolvePath(root, "package.json"), "utf8"));
    dependencies = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies });
  } catch {
    return {};
  }
  const discovered: ManifestSet = {};
  for (const name of dependencies) {
    try {
      // `exports` may hide package.json; the installed path answers those.
      const manifestPath = tryResolve(fromRoot, `${name}/package.json`) ?? resolvePath(root, "node_modules", name, "package.json");
      const declared = JSON.parse(readFileSync(manifestPath, "utf8"))["react-fgr"];
      if (typeof declared !== "string") continue;
      Object.assign(discovered, JSON.parse(readFileSync(resolvePath(dirname(manifestPath), declared), "utf8")));
    } catch {
      // A dependency that is not installed, or ships no readable manifest.
    }
  }
  return discovered;
}

function tryResolve(requireFromRoot: NodeJS.Require, specifier: string): string | null {
  try {
    return requireFromRoot.resolve(specifier);
  } catch {
    return null;
  }
}

function canResolve(requireFromRoot: NodeJS.Require, specifier: string): boolean {
  return tryResolve(requireFromRoot, specifier) !== null;
}


/** A vendored dependency build, paired with where the package it came from is installed. */
interface Vendored extends VendoredBuild {
  /** Directory holding the compiled mirror of the package. */
  directory: string;
  /** The package's own installed entry, used to resolve its bare imports. */
  installed: string;
}

const vendorRoot = (root: string): string => resolvePath(root, VENDOR_DIR);

/**
 * Builds written by `rfx compile-deps`. Each is a directory under
 * `node_modules/.fgr` carrying an `fgr.json`; a scoped package nests one level
 * deeper, exactly as it does in `node_modules`.
 */
function discoverVendored(root: string): Map<string, Vendored> {
  const found = new Map<string, Vendored>();
  const base = vendorRoot(root);
  if (!existsSync(base)) return found;
  const directories = readdirSync(base).flatMap((name) =>
    name.startsWith("@") ? readdirSync(join(base, name)).map((scoped) => join(name, scoped)) : [name],
  );
  for (const name of directories) {
    const directory = join(base, name);
    let build: VendoredBuild;
    try {
      build = JSON.parse(readFileSync(join(directory, "fgr.json"), "utf8"));
    } catch {
      continue; // Not a vendored build, or one interrupted mid-write.
    }
    const installed = packageDirectory(root, build.package);
    if (!installed) continue; // The package was uninstalled; its build is stale.
    found.set(build.package, { ...build, directory, installed: join(installed, "package.json") });
  }
  return found;
}
