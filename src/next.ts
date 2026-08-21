/**
 * Next.js integration (App Router, webpack).
 *
 * The shape mirrors the proven `@vitejs/plugin-rsc` path exactly: Server
 * Components are React's and are never compiled, and a `"use client"` module is
 * compiled with `clientBoundary` so what it exports is already a bridge under
 * the original name. An application therefore contains no react-fgr imports at
 * all — remove `withReactFgr` from `next.config` and the same source is a stock
 * Next app on mainline React. That property is not a convenience, it is the
 * differential test: the e2e suite runs both ways.
 *
 * Next builds one module graph per layer. The loader reads the layer:
 *
 *   - `rsc` holds Server Components — untouched, SWC's as always. Next's own
 *     flight loader reads the original `"use client"` files there to make
 *     client references, and it must see them unmodified.
 *   - `ssr` holds the client modules as the server renders them — compiled,
 *     plus the server-environment registration so a bridge inside React's SSR
 *     emits its markup instead of an empty host.
 *   - the browser graph — compiled, plus the hydration registration so the
 *     bridge adopts that markup instead of rebuilding it.
 *
 * Under webpack the loader reads the layer directly. Turbopack exposes no
 * layer to a loader — but it does not need to: rule *conditions* split browser
 * from node, a `content` condition limits the rule to `"use client"` files,
 * and the rsc-graph copy of a client module only ever contributes its
 * directive and export names to the client-reference proxy, both of which
 * compiled output preserves. So the node rule compiles the rsc and ssr copies
 * identically, and the rsc one is inert by construction.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import {
  analyzeModule,
  compileLean,
  createSiblingResolver,
  isClientBoundary,
  moduleManifestOf,
  parseModule,
  type ManifestSet,
} from "./compiler/index.js";
import { formatDiagnostic, isFatal } from "./compiler/diagnostics.js";
import { DIRECTIVE, injectionShift, shiftMap, withHydrationRegistration, withServerRegistration } from "./vite.js";

export interface NextFgrOptions {
  /**
   * Kill switch for the compiler, so one flag flips the app back to mainline
   * React. Defaults to `process.env.REACT_FGR !== "0"`.
   */
  enabled?: boolean;
  /** Narrow which files the loader sees; a webpack rule condition. Defaults to app source. */
  include?: RegExp | string | string[] | ((path: string) => boolean);
  /** Print the recovered dependency graph for each compiled file. */
  logGraph?: boolean;
}

interface LoaderInput {
  filename: string;
  /** Next's module layer: `rsc`, `ssr`, `app-pages-browser`, or null (pages router). */
  layer: string | null;
  isServer: boolean;
  logGraph: boolean;
}

const isSource = (id: string) => /\.[jt]sx?$/.test(id) && !id.includes("node_modules");

/** True when the source opens with `"use client"` — the only modules compiled here. */
const isClientSource = (source: string) => {
  const directive = DIRECTIVE.exec(source);
  return directive !== null && directive[0].includes("client");
};

/**
 * Files consulted while compiling the current module. webpack caches loader
 * output by the module's own content, so every sibling read here must be
 * declared as a dependency — without that, editing a hook leaves its callers
 * compiled against the old shape until the cache is deleted. `transformForNext`
 * is synchronous, so one shared set per call is race-free.
 */
let consulted: Set<string> | null = null;

const readSource = (path: string): string | null => {
  try {
    const source = readFileSync(path, "utf8");
    consulted?.add(path);
    return source;
  } catch {
    return null;
  }
};

const resolveLocal = (importer: string, specifier: string): string | null => {
  if (!specifier.startsWith(".")) return null;
  const base = resolvePath(dirname(importer), specifier.split("?")[0]);
  const candidates = [base, ...[".tsx", ".jsx", ".ts", ".js"].map((ext) => base + ext), ...[".tsx", ".jsx", ".ts", ".js"].map((ext) => `${base}/index${ext}`)];
  for (const candidate of candidates) {
    if (isSource(candidate) && readSource(candidate) !== null) return candidate;
  }
  return null;
};

/**
 * Sibling resolution is per process rather than per compilation, which is what
 * lets the server and browser graphs — separate webpack compilations in the
 * same `next` process — agree about every module's manifest without an order
 * dependency. The registry is keyed by absolute path and analysis is
 * deterministic from the file, so the two graphs cannot disagree.
 */
const siblings = createSiblingResolver({
  include: (path) => {
    const source = readSource(path);
    return source !== null && isClientSource(source);
  },
  readFile: readSource,
  resolvePath: (importer, specifier) => resolvePath(dirname(importer), specifier),
  analyze: (source, path, resolvers) => {
    const program = parseModule(source, path).program;
    return moduleManifestOf(
      program,
      analyzeModule(program, {
        resolveLocalHook: resolvers.hooks,
        resolveLocalComponent: resolveComponent(path),
      }),
      isClientBoundary(program),
    );
  },
});

/** A relative import that is not itself a client module is React code: a bailout. */
const resolveComponent = (importer: string) => (name: string, specifier: string) => {
  const target = resolveLocal(importer, specifier);
  if (!target) return null;
  const source = readSource(target);
  if (source === null || !isClientSource(source)) return "bailout" as const;
  return siblings.componentsFor(importer)(name, specifier);
};

/**
 * The loader body. Returns null to leave the module to SWC — Server Components,
 * plain utilities, anything without the directive.
 */
export function transformForNext(
  source: string,
  input: LoaderInput,
): { code: string | null; map: object | null; warnings: string[]; dependencies: string[] } | null {
  if (input.layer === "rsc") return null;
  if (!isClientSource(source)) return null;

  const reads = new Set<string>();
  consulted = reads;
  try {
    return compileForNext(source, input, reads);
  } finally {
    consulted = null;
  }
}

function compileForNext(
  source: string,
  input: LoaderInput,
  reads: Set<string>,
): { code: string | null; map: object | null; warnings: string[]; dependencies: string[] } {
  const result = compileLean(source, {
    filename: input.filename,
    runtimeModule: "react-fgr/runtime",
    reactCompatModule: "react-fgr/runtime/react",
    resolveLocalHook: siblings.forImporter(input.filename),
    resolveLocalComponent: resolveComponent(input.filename),
    hydratable: true,
    clientBoundary: true,
    sourceMaps: true,
  });
  siblings.register(input.filename, { hooks: result.manifest, components: result.componentModes });

  const fatal = result.diagnostics.filter(isFatal);
  if (fatal.length) throw new Error(fatal.map((diagnostic) => formatDiagnostic(diagnostic, input.filename)).join("\n"));

  // A hook island runs in a hidden React root, which needs a DOM — and Next
  // server-renders every client component, so a module holding one cannot run
  // compiled here at all. It stays React's, whole: the decision is derived from
  // the file alone, so the ssr and browser graphs cannot disagree about it, and
  // the observable behavior is exactly the stock app's. `next/navigation` is
  // the common case. A manifest for the hook lifts a module out of this rule.
  if (result.diagnostics.some((diagnostic) => diagnostic.code === "hook-island")) {
    // A module left on React must not consume a compiled sibling's hook — a
    // compiled hook takes and returns accessors, which React code cannot call.
    // Refusing here names the seam; silence would be a value that reads as an
    // accessor object and fails somewhere later.
    for (const line of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*(["'])(\.[^"']*)\2/g)) {
      if (!/\buse[A-Z]/.test(line[1])) continue;
      const target = resolveLocal(input.filename, line[3]);
      const sibling = target && readSource(target);
      if (sibling && isClientSource(sibling)) {
        throw new Error(
          `react-fgr: ${input.filename} stays on React (it holds a hook island), but it imports a hook from ${target}, ` +
            "which compiles. Ordinary React code cannot call a compiled hook. Move the hook island out of this module, " +
            "or exclude the hook's module from compilation.",
        );
      }
    }
    siblings.registry.delete(input.filename);
    return {
      code: null,
      map: null,
      dependencies: [...reads],
      warnings: result.diagnostics
        .filter((diagnostic) => diagnostic.code === "hook-island")
        .map((diagnostic) => `${formatDiagnostic(diagnostic, input.filename)} (module left on React)`),
    };
  }
  const warnings = result.diagnostics.map((diagnostic) => formatDiagnostic(diagnostic, input.filename));

  // The environment shape `withServerRegistration` reads, synthesized from the
  // layer. Every server-side module gets the island renderer too: Next's server
  // bundle already carries react-dom, so the import costs nothing there, and a
  // foreign component (`next/link` in a compiled module) needs it to serialize.
  const environment = { name: input.isServer ? "ssr" : "client", config: { consumer: input.isServer ? ("server" as const) : ("client" as const) } };
  const report = input.isServer ? [{ mode: "bailout" }] : result.report;
  const options = { hydratable: true };

  const registered = withServerRegistration(result.code, environment, report, options);
  const hydrated = withHydrationRegistration(registered, environment, options);
  const serverShift = injectionShift(result.code, registered);
  const hydrateShift = injectionShift(registered, hydrated);
  let map = shiftMap(result.map, serverShift.atLine, serverShift.lines);
  map = shiftMap(map, hydrateShift.atLine, hydrateShift.lines);
  return { code: hydrated, map, warnings, dependencies: [...reads] };
}

/**
 * Wraps a Next config. All wiring lives here; the application imports nothing.
 *
 * ```js
 * // next.config.mjs
 * import { withReactFgr } from "react-fgr/next";
 * export default withReactFgr({});
 * ```
 */
export function withReactFgr(nextConfig: Record<string, any> = {}, options: NextFgrOptions = {}): Record<string, any> {
  const enabled = options.enabled ?? process.env.REACT_FGR !== "0";
  if (!enabled) return nextConfig;

  // Turbopack: two rules per extension, split by graph. The content condition
  // keeps everything without a `"use client"` directive — Server Components,
  // plain utilities — out of the loader entirely.
  const loader = (isServer: boolean) => ({ loader: "react-fgr/next/loader", options: { isServer } });
  const directive = { content: /^['"]use client['"]/ };
  const path = options.include instanceof RegExp ? [{ path: options.include }] : [];
  const graphs = [
    { condition: { all: ["browser", directive, ...path] }, loaders: [loader(false)] },
    { condition: { all: ["node", directive, ...path] }, loaders: [loader(true)] },
  ];

  return {
    ...nextConfig,
    turbopack: {
      ...nextConfig.turbopack,
      rules: {
        ...nextConfig.turbopack?.rules,
        "*.tsx": graphs,
        "*.ts": graphs,
        "*.jsx": graphs,
      },
    },
    webpack(config: any, context: any) {
      const base = nextConfig.webpack ? nextConfig.webpack(config, context) : config;
      base.module.rules.unshift({
        test: /\.[jt]sx?$/,
        exclude: /node_modules/,
        ...(options.include ? { include: options.include } : {}),
        // Pre, so the compiler consumes the JSX and SWC receives plain
        // TypeScript — the same handoff the Rollup integration documents.
        enforce: "pre",
        use: [
          {
            loader: "react-fgr/next/loader",
            options: { isServer: !!context.isServer, logGraph: !!options.logGraph },
          },
        ],
      });
      return base;
    },
  };
}
