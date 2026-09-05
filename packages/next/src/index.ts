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

import { appendFileSync, readFileSync, renameSync, writeFileSync, writeSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join, resolve as resolvePath } from "node:path";
import {
  analyzeModule,
  censusFingerprint,
  type SidechannelEvent,
  censusRegressions,
  compileLean,
  createCensus,
  createSiblingResolver,
  mergeCensusJson,
  summaryLineOf,
  isClientBoundary,
  localHookReferencesOf,
  moduleManifestOf,
  parseModule,
  type ManifestSet,
  type LocalHookReference,
  formatDiagnostic,
  isFatal,
} from "react-fgr/compiler";
import { DIRECTIVE, injectionShift, shiftMap, withHydrationRegistration, withServerRegistration } from "react-fgr/vite";
import { createAliasResolver } from "./tsconfig-paths.js";
import { createDiagnosticsWatcher } from "./diagnostics.js";
import {
  createOwnershipPlan,
  includePolicyFingerprint,
  matchesIncludePolicy,
  moduleOwnership,
  OWNERSHIP_PLAN_SCHEMA,
  serializeIncludePolicy,
  type PlanContract,
  type PlanDecision,
  type SerializedIncludePolicy,
} from "./ownership-plan.js";

export interface NextFgrOptions {
  /**
   * Kill switch for the compiler, so one flag flips the app back to mainline
   * React. Defaults to `process.env.REACT_FGR !== "0"`.
   */
  enabled?: boolean;
  /** Select which client modules compile; excluded modules are still audited for invalid convention edges. */
  include?: RegExp | string | string[];
  /** Print the recovered dependency graph for each compiled file. */
  logGraph?: boolean;
  /**
   * The compilation census (issue #29): counts by mode, islands by import
   * specifier, React-fallback modules with their causing diagnostic. The
   * one-line summary always prints once per build; set a path (or `true` for
   * `react-fgr-census.json`) to also write the JSON artifact.
   */
  census?: boolean | string;
  /**
   * Path to a committed census baseline. When a unit that was native
   * regresses, or a compiled module falls back to React, the summary reports
   * the regressions and the process exit code is set — the CI gate.
   */
  censusBaseline?: string;
  /**
   * How advisory diagnostics reach the terminal (issue #30). `"summary"`
   * (default): loaders emit events to a sidechannel and a watcher in Next's
   * main process prints one grouped block per compile burst, plus a build-end
   * block. `"inline"`: today's per-compile printing.
   */
  diagnostics?: "summary" | "inline";
}

interface LoaderInput {
  filename: string;
  /** Next's module layer: `rsc`, `ssr`, `app-pages-browser`, or null (pages router). */
  layer: string | null;
  isServer: boolean;
  bundler: "webpack" | "turbopack";
  logGraph: boolean;
  census?: boolean | string;
  censusBaseline?: string;
  /**
   * Path of the diagnostics events file (issue #30). When set, advisory
   * diagnostics become structured events on this sidechannel instead of
   * printable warnings — the main-process watcher renders them as one grouped
   * block per compile burst. Fatals still fail inline. Absent, the loader
   * prints inline exactly as before.
   */
  diagnosticsFile?: string;
  /** Serializable include constraint shared by the loader and every sibling resolver. */
  includePolicy?: SerializedIncludePolicy;
}

/**
 * The reactive shapes of `next/navigation`'s hooks, which are context reads of
 * plain values (see `navigation.ts`). With these declared, a module using the
 * router compiles natively instead of falling back to React — and the import
 * is rewritten to the adapter, whose hooks speak the compiled convention.
 */
const NAVIGATION_HOOKS = {
  useRouter: { shape: "value", fields: { value: "accessor" } },
  usePathname: { shape: "value", fields: { value: "accessor" } },
  useSearchParams: { shape: "value", fields: { value: "accessor" } },
  useParams: { shape: "value", fields: { value: "accessor" } },
  useSelectedLayoutSegment: { shape: "value", fields: { value: "accessor" } },
  useSelectedLayoutSegments: { shape: "value", fields: { value: "accessor" } },
} as const;
const MANIFESTS: ManifestSet = {
  "next/navigation": { hooks: NAVIGATION_HOOKS as never, components: {} },
};
/** `next/link`'s default export, backed by the compiled adapter in `./link`. */
const LINK_MANIFEST: ManifestSet = {
  "next/link": { hooks: {}, components: { default: "native" } },
};
/** `next/image`'s default export, backed by the compiled adapter in `./image`. */
const IMAGE_MANIFEST: ManifestSet = {
  "next/image": { hooks: {}, components: { default: "native" } },
};

/** Same rule as `linkFullyAdapted`: default import only (`getImageProps` has no adapter). */
function imageFullyAdapted(source: string): boolean {
  const imports = [...source.matchAll(/import\s+([^;]*?)\s+from\s*(["'])next\/image\2/g)];
  if (!imports.length) return false;
  return imports.every((m) => /^[A-Za-z_$][\w$]*$/.test(m[1].trim()));
}

/**
 * True when this module's only `next/link` binding is the default import. A
 * named import (`useLinkStatus`) has no adapter, so the module keeps the real
 * package — half-rewriting one import would split it across two runtimes.
 */
function linkFullyAdapted(source: string): boolean {
  const imports = [...source.matchAll(/import\s+([^;]*?)\s+from\s*(["'])next\/link\2/g)];
  if (!imports.length) return false;
  return imports.every((m) => /^[A-Za-z_$][\w$]*$/.test(m[1].trim()));
}
/** Hooks with adapters, plus the non-hook exports the adapter re-exports verbatim. */
const ADAPTED = new Set([
  ...Object.keys(NAVIGATION_HOOKS),
  "ReadonlyURLSearchParams",
  "RedirectType",
  "forbidden",
  "notFound",
  "permanentRedirect",
  "redirect",
  "unauthorized",
  "unstable_rethrow",
]);

/**
 * True when every `next/navigation` binding this module imports has an
 * adapter. A module reaching for one we do not cover (`useParams`,
 * `useSelectedLayoutSegment`, …) keeps the real module and the hook-island
 * fallback, whole — half-rewriting one import would split it across two
 * runtimes.
 */
function navigationFullyAdapted(source: string): boolean {
  const imports = [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*(["'])next\/navigation\2/g)];
  if (!imports.length) return false;
  return imports.every((m) =>
    m[1].split(",").every((binding) => {
      const name = binding.split(" as ")[0].trim();
      return name === "" || ADAPTED.has(name);
    }),
  );
}

/** A package's installed version, read off its real package.json — `exports` maps may hide the subpath. */
function packageVersion(name: string): string {
  try {
    const require = createRequire(import.meta.url);
    const entry = require.resolve(name === "react-fgr" ? "react-fgr/compiler" : name);
    let directory = dirname(entry);
    for (let up = 0; up < 6; up++) {
      const manifest = join(directory, "package.json");
      try {
        const parsed = JSON.parse(readFileSync(manifest, "utf8"));
        if (parsed.name === name) return String(parsed.version);
      } catch {
        // keep walking
      }
      directory = dirname(directory);
    }
  } catch {
    // fall through
  }
  return "unknown";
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
let activeIncludePolicy: SerializedIncludePolicy = { kind: "all" };
let activeIncludeFingerprint = includePolicyFingerprint(activeIncludePolicy);

const readSource = (path: string): string | null => {
  try {
    const source = readFileSync(path, "utf8");
    consulted?.add(path);
    return source;
  } catch {
    return null;
  }
};

/** tsconfig `paths` aliases, resolved as Next resolves them; reads go through `readSource` so a config edit re-transforms its dependents. */
const aliases = createAliasResolver(readSource);

const EXTENSIONS = [".tsx", ".jsx", ".ts", ".js"];

/** Base paths a specifier maps to as application code: one for relative, the alias expansion for bare, none for a real package. */
const localBases = (importer: string, specifier: string): string[] => {
  if (specifier.startsWith(".")) return [resolvePath(dirname(importer), specifier.split("?")[0])];
  return aliases.expand(importer, specifier) ?? [];
};

const resolveLocal = (importer: string, specifier: string): string | null => {
  for (const base of localBases(importer, specifier)) {
    const candidates = [base, ...EXTENSIONS.map((ext) => base + ext), ...EXTENSIONS.map((ext) => `${base}/index${ext}`)];
    for (const candidate of candidates) {
      if (isSource(candidate) && readSource(candidate) !== null) return candidate;
    }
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
    return source !== null && isClientSource(source) && matchesIncludePolicy(path, activeIncludePolicy);
  },
  readFile: readSource,
  resolvePath: (importer, specifier) => resolvePath(dirname(importer), specifier),
  resolveBare: (importer, specifier) => aliases.expand(importer, specifier),
  analyze: (source, path, resolvers) => {
    const program = parseModule(source, path).program;
    const analyzed = analyzeModule(program, {
      resolveLocalHook: resolvers.hooks,
      resolveLocalComponent: resolveComponent(path),
      resolveLocalBoundary: resolvers.boundary,
    });
    const manifest = moduleManifestOf(program, analyzed, isClientBoundary(program));
    const diagnostics = [
      ...analyzed.diagnostics,
      ...analyzed.hooks.flatMap((unit) => unit.diagnostics),
      ...analyzed.components.flatMap((unit) => unit.diagnostics),
    ];
    const fallsBack =
      diagnostics.some((diagnostic) => diagnostic.code === "hook-island") ||
      (navigationFullyAdapted(source) && [...analyzed.hooks, ...analyzed.components].some((unit) => unit.mode === "bailout"));
    // On-demand resolution must reach the same module-level decision as the
    // loader even when an importer is transformed first. A React-fallback
    // module emits its public components only: no compiled hooks, no raw
    // client-boundary exports.
    return fallsBack ? { hooks: {}, components: manifest.components } : manifest;
  },
});

/**
 * The local modules a file calls an imported hook from. A compiled hook takes
 * and returns accessors, so ownership travels across one of these edges in both
 * directions — which is why the refusals below talk about a closure rather than
 * a file. The census folds these edges into groups a consumer can include or
 * exclude whole instead of finding the closure one runtime failure at a time
 * (issue #48). Every client module reaches the loader here, so unlike Vite both
 * directions of an edge are recorded.
 */
function hookEdgesOf(importer: string, references: readonly { specifier: string }[]): string[] {
  const files = new Set<string>();
  for (const reference of references) {
    const file = siblings.fileFor(importer, reference.specifier);
    if (file && file !== importer) files.add(file);
  }
  return [...files];
}

/**
 * The census folds every compile in this process — all layers, both graphs —
 * by file, and flushes once things go quiet (and at process exit, which is
 * what a production build sees). Loaders have no build-end hook, least of all
 * under Turbopack; the debounce is the portable substitute.
 */
const census = createCensus();
let censusFlushTimer: NodeJS.Timeout | null = null;
let censusPrinted = "";
let censusExitHooked = false;

function flushCensus(options: { census?: boolean | string; censusBaseline?: string; diagnosticsFile?: string }): void {
  const root = process.cwd();
  let view = census.toJSON(root);

  // The sidechannel's census sidecar: always maintained when the events file
  // is configured, merged across processes, so the watcher's block header is
  // the whole build's summary rather than one worker's slice.
  if (options.diagnosticsFile) {
    const sidecar = `${options.diagnosticsFile}.census.json`;
    let merged = view;
    try {
      merged = mergeCensusJson(JSON.parse(readFileSync(sidecar, "utf8")), view);
    } catch {
      // First writer.
    }
    const temp = `${sidecar}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(merged, null, 2) + "\n");
    renameSync(temp, sidecar);
  }

  // Turbopack can run loaders in more than one process, each holding a subset
  // of the build. The artifact on disk is the merge of every process's view —
  // read, merge, write to a temp file, rename (atomic on POSIX), so two
  // flushes can never interleave into a corrupt file. The fingerprint is
  // stable across key order, so once the views converge the later process
  // sees "nothing new" and stays silent — one summary line per build.
  if (options.census) {
    const file = resolvePath(root, typeof options.census === "string" ? options.census : "react-fgr-census.json");
    let existing: ReturnType<typeof census.toJSON> | null = null;
    try {
      existing = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      // First writer, or an unreadable artifact — start fresh.
    }
    if (existing) view = mergeCensusJson(existing, view);
    const fingerprint = censusFingerprint(view);
    if (existing && censusFingerprint(existing) === fingerprint && fingerprint === censusPrinted) return;
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(view, null, 2) + "\n");
    renameSync(temp, file);
    if (fingerprint === censusPrinted) return;
    censusPrinted = fingerprint;
  } else {
    const fingerprint = censusFingerprint(view);
    if (fingerprint === censusPrinted) return;
    censusPrinted = fingerprint;
  }

  // Summary mode: the sidechannel block carries the summary line and the
  // main-process watcher runs the gate — printing here would double under
  // webpack and be dropped under Turbopack anyway.
  if (options.diagnosticsFile) return;
  // Raw fd write, not console: Turbopack wraps a loader worker's console and
  // forwards it only during a loader call — output from a timer or beforeExit
  // is silently dropped. The inherited stderr fd is the channel that survives;
  // where even that is piped away, the summary still lives in the artifact.
  process.stderr.write(summaryLineOf(view) + "\n");
  if (options.censusBaseline) {
    try {
      const baseline = JSON.parse(readFileSync(resolvePath(root, options.censusBaseline), "utf8"));
      const regressions = censusRegressions(baseline, view);
      if (regressions.length) {
        console.error(
          `react-fgr census gate: ${regressions.length} regression(s) against ${options.censusBaseline}\n  ` +
            regressions.join("\n  "),
        );
        process.exitCode = 1;
      }
    } catch (error) {
      console.error(`react-fgr census gate: could not read baseline ${options.censusBaseline}: ${(error as Error).message}`);
      process.exitCode = 1;
    }
  }
}

/**
 * Routes a file's advisory output: to the sidechannel as structured events
 * when configured (issue #30 — the loader can never print at burst end, so a
 * main-process watcher renders the block), else back to the caller as
 * printable lines. `diagnostics` carries the structured fields; `notes` are
 * synthesized module-level advisories (React fallbacks) with no Diagnostic
 * object of their own. Info-severity advice stays off the sidechannel — it
 * lives in the census only.
 */
function emitAdvisory(
  input: LoaderInput,
  source: string,
  diagnostics: Array<{ severity: string; code: string; message: string; component?: string }>,
  lines: string[],
  notes: Array<{ code: string; message: string }> = [],
): string[] {
  if (!census.shouldReport(input.filename, source)) return [];
  if (!input.diagnosticsFile) return lines;
  const hash = createHash("sha256").update(source).digest("hex").slice(0, 16);
  const events: SidechannelEvent[] = [];
  for (const diagnostic of diagnostics) {
    if (diagnostic.severity === "info") continue;
    events.push({
      type: "diagnostic",
      file: input.filename,
      hash,
      severity: diagnostic.severity,
      code: diagnostic.code,
      line: formatDiagnostic(diagnostic as never, input.filename),
      ...(diagnostic.component ? { unit: diagnostic.component } : {}),
    });
  }
  for (const note of notes) {
    events.push({ type: "diagnostic", file: input.filename, hash, severity: "warning", code: note.code, line: note.message });
  }
  if (events.length) {
    // One append per transform; O_APPEND keeps concurrent writers whole and
    // the reader tolerates a partial trailing line.
    appendFileSync(input.diagnosticsFile, events.map((event) => JSON.stringify(event)).join("\n") + "\n");
  }
  return [];
}

function scheduleCensusFlush(input: LoaderInput): void {
  const options = { census: input.census, censusBaseline: input.censusBaseline, diagnosticsFile: input.diagnosticsFile };
  if (!censusExitHooked) {
    censusExitHooked = true;
    process.once("beforeExit", () => flushCensus(options));
  }
  if (censusFlushTimer) clearTimeout(censusFlushTimer);
  censusFlushTimer = setTimeout(() => flushCensus(options), 1500);
  censusFlushTimer.unref?.();
}

/** A local import — relative or aliased — that is not itself a client module is React code: a bailout. */
const resolveComponent = (importer: string) => (name: string, specifier: string) => {
  const target = resolveLocal(importer, specifier);
  if (!target) return null;
  const source = readSource(target);
  if (source === null || !isClientSource(source) || !matchesIncludePolicy(target, activeIncludePolicy)) return "bailout" as const;
  return siblings.componentsFor(importer)(name, specifier);
};

/**
 * The loader body. Returns null to leave the module to SWC — Server Components,
 * plain utilities, anything without the directive.
 */
interface NextTransformResult {
  code: string | null;
  map: object | null;
  warnings: string[];
  dependencies: string[];
  /** Canonical immutable ownership projection for diagnostics, tests, and relinking. */
  plan: string;
}

export function transformForNext(
  source: string,
  input: LoaderInput,
): NextTransformResult | null {
  if (input.layer === "rsc") return null;
  if (!isClientSource(source)) return null;

  const policy = input.includePolicy ?? { kind: "all" };
  const fingerprint = includePolicyFingerprint(policy);
  if (fingerprint !== activeIncludeFingerprint) {
    siblings.registry.clear();
    activeIncludeFingerprint = fingerprint;
  }
  activeIncludePolicy = policy;

  const reads = new Set<string>();
  consulted = reads;
  try {
    if (!matchesIncludePolicy(input.filename, policy)) {
      const decision = moduleOwnership(input.filename, true, policy);
      const references = localHookReferencesOf(parseModule(source, input.filename).program);
      const hookPlan = localHookPlan(references, input, decision);
      const plan = createOwnershipPlan({
        file: input.filename,
        owner: decision.owner,
        causes: decision.causes,
        units: [],
        contracts: hookPlan.contracts,
        dependencies: [...reads],
        manifest: { hooks: {}, hookExports: {}, components: {} },
      });
      if (hookPlan.compiledTargets.length) {
        throw new Error(
          `react-fgr: ${input.filename} stays on React (explicit-exclude), but it imports a compiled hook from ` +
            `${hookPlan.compiledTargets.join(", ")}. Ordinary React code cannot call a compiled hook. ` +
            "Include or exclude the complete shared-hook closure — the census artifact's `hookGroups` " +
            "names the group this file belongs to, so it does not have to be derived by hand.",
        );
      }
      return { code: null, map: null, warnings: [], dependencies: [...reads], plan: plan.canonical() };
    }
    return compileForNext(source, input, reads);
  } catch (error) {
    if (error instanceof Error) {
      Object.assign(error, { reactFgrDependencies: [...reads] });
    }
    throw error;
  } finally {
    consulted = null;
    scheduleCensusFlush(input);
  }
}

interface LocalHookPlan {
  contracts: PlanContract[];
  compiledTargets: string[];
}

/** Local hook edges resolved through the same include/fallback-aware registry as compilation. */
function localHookPlan(references: LocalHookReference[], input: LoaderInput, importerDecision: PlanDecision): LocalHookPlan {
  const contracts: PlanContract[] = [];
  const compiledTargets: string[] = [];
  const hooks = siblings.forImporter(input.filename);
  for (const reference of references) {
    const target = resolveLocal(input.filename, reference.specifier);
    if (!target) continue;
    const targetSource = readSource(target);
    const compiled = hooks(reference.name, reference.specifier) !== null;
    const targetOwner = compiled ? "compiled" : "react";
    const targetDecision = moduleOwnership(
      target,
      targetSource !== null && isClientSource(targetSource),
      activeIncludePolicy,
      !compiled && targetSource !== null && isClientSource(targetSource) && matchesIncludePolicy(target, activeIncludePolicy)
        ? "react-fallback"
        : undefined,
    );
    const edgeId = `${input.filename}#module->${target}#${reference.name}:reactive:${reference.index}`;
    const refusal = importerDecision.owner === "react" && targetOwner === "compiled";
    contracts.push({
      id: `${edgeId}:contract`,
      source: `${input.filename}#module`,
      sink: `${target}#${reference.name}`,
      role: "reactive",
      knowledge: "known",
      strategy: refusal ? "refusal" : "direct-value",
      causes: refusal
        ? [...importerDecision.causes, ...targetDecision.causes]
        : targetDecision.causes,
    });
    if (refusal) compiledTargets.push(target);
  }
  return { contracts, compiledTargets: [...new Set(compiledTargets)].sort() };
}

function ownershipPlanFor(
  input: LoaderInput,
  result: ReturnType<typeof compileLean>,
  fallbackCause: string | undefined,
  reads: Set<string>,
): { canonical: string; compiledHookTargets: string[] } {
  const moduleDecision = moduleOwnership(input.filename, true, activeIncludePolicy, fallbackCause);
  const hookPlan = localHookPlan(result.localHookReferences, input, moduleDecision);
  const units = result.report.map((unit) => {
    const owner = moduleDecision.owner === "react" || unit.mode === "bailout" ? "react" as const : "compiled" as const;
    return {
      id: `${input.filename}#${unit.kind}:${unit.name}:owner`,
      kind: unit.kind,
      owner,
      causes: owner === "react"
        ? fallbackCause ? moduleDecision.causes : [`${input.filename}#${unit.name}:fact:${unit.mode}`]
        : [`${input.filename}#${unit.name}:fact:${unit.mode}`],
    };
  });
  const manifest = {
    hooks: result.manifest,
    hookExports: result.hookExports,
    components: result.componentModes,
    ...(Object.keys(result.componentBoundary).length ? { boundary: result.componentBoundary } : {}),
  };
  const plan = createOwnershipPlan({
    file: input.filename,
    owner: moduleDecision.owner,
    causes: moduleDecision.causes,
    units,
    contracts: hookPlan.contracts,
    dependencies: [...reads],
    manifest,
  });
  return { canonical: plan.canonical(), compiledHookTargets: hookPlan.compiledTargets };
}

function compileForNext(
  source: string,
  input: LoaderInput,
  reads: Set<string>,
): NextTransformResult {
  const adapted = navigationFullyAdapted(source);
  const linkAdapted = linkFullyAdapted(source);
  const imageAdapted = imageFullyAdapted(source);
  const result = compileLean(source, {
    filename: input.filename,
    runtimeModule: "react-fgr/runtime",
    reactCompatModule: "react-fgr/runtime/react",
    resolveLocalHook: siblings.forImporter(input.filename),
    resolveLocalComponent: resolveComponent(input.filename),
    resolveLocalBoundary: siblings.boundaryFor(input.filename),
    manifests:
      adapted || linkAdapted || imageAdapted
        ? { ...(adapted ? MANIFESTS : {}), ...(linkAdapted ? LINK_MANIFEST : {}), ...(imageAdapted ? IMAGE_MANIFEST : {}) }
        : undefined,
    hydratable: true,
    clientBoundary: true,
    sourceMaps: true,
  });
  siblings.register(input.filename, {
    hooks: result.manifest,
    hookExports: result.hookExports,
    components: result.componentModes,
    ...(Object.keys(result.componentBoundary).length ? { boundary: result.componentBoundary } : {}),
  }, source);

  const fatal = result.diagnostics.filter(isFatal);
  if (fatal.length) throw new Error(fatal.map((diagnostic) => formatDiagnostic(diagnostic, input.filename)).join("\n"));

  const adaptedFallback = adapted && result.report.some((unit) => unit.mode === "bailout");
  const hookIslandFallback = result.diagnostics.some((diagnostic) => diagnostic.code === "hook-island");
  const fallbackCause = adaptedFallback ? "adapted-bailout" : hookIslandFallback ? "hook-island" : undefined;
  const planned = ownershipPlanFor(input, result, fallbackCause, reads);
  if (fallbackCause && planned.compiledHookTargets.length) {
    throw new Error(
      `react-fgr: ${input.filename} stays on React (${fallbackCause}), but it imports a compiled hook from ` +
        `${planned.compiledHookTargets.join(", ")}. Ordinary React code cannot call a compiled hook. ` +
        "Move compatibility to that hook edge, or include/exclude the complete shared-hook closure — the " +
        "census artifact's `hookGroups` names the group this file belongs to.",
    );
  }

  // A module the loader leaves on React exports none of the compiled hooks or
  // raw client-boundary bindings found by the compiler's first analysis. Keep
  // that final decision in the sibling registry. Deleting the entry lets a
  // later importer re-analyze the source without the loader's fallback rules
  // and resurrect exports (`__fgr$raw$X`) that this module never emits.
  const registerReactFallback = () => {
    siblings.register(input.filename, { hooks: {}, components: result.componentModes }, source);
  };

  // A hook island runs in a hidden React root, which needs a DOM — and Next
  // server-renders every client component, so a module holding one cannot run
  // compiled here at all. It stays React's, whole: the decision is derived from
  // the file alone, so the ssr and browser graphs cannot disagree about it, and
  // the observable behavior is exactly the stock app's. `next/navigation` is
  // the common case. A manifest for the hook lifts a module out of this rule.
  // Convention must follow unit truth. A bailout unit runs on React and calls
  // hooks the React way — if this module was adapted, that unit would receive
  // the accessor-convention `next/navigation` and hand React code an accessor
  // where its source had a string. No half-conventions in one module: the
  // whole module stays stock, deterministically, like the hook-island rule.
  if (adaptedFallback) {
    registerReactFallback();
    const cause = {
      code: "adapted-bailout",
      message: "uses next/navigation but a unit in it bails out to React, so the whole module stays on React",
    };
    census.record({
      file: input.filename,
      units: result.report as never,
      diagnostics: result.diagnostics,
      fallback: cause,
      hookEdges: hookEdgesOf(input.filename, result.localHookReferences),
    });
    return {
      code: null,
      map: null,
      dependencies: [...reads],
      plan: planned.canonical,
      warnings: emitAdvisory(
        input,
        source,
        result.diagnostics,
        result.diagnostics
          .map((diagnostic) => formatDiagnostic(diagnostic, input.filename))
          .concat(`react-fgr: ${input.filename} uses next/navigation but a unit in it bails out to React, so the whole module stays on React.`),
        [{ code: "adapted-bailout", message: `react-fgr: ${input.filename} uses next/navigation but a unit in it bails out to React, so the whole module stays on React.` }],
      ),
    };
  }

  if (hookIslandFallback) {
    registerReactFallback();
    const islandDiagnostic = result.diagnostics.find((diagnostic) => diagnostic.code === "hook-island")!;
    census.record({
      file: input.filename,
      units: result.report as never,
      diagnostics: result.diagnostics,
      fallback: { code: "hook-island", message: islandDiagnostic.message },
      hookEdges: hookEdgesOf(input.filename, result.localHookReferences),
    });
    const islandLines = result.diagnostics
      .filter((diagnostic) => diagnostic.code === "hook-island")
      .map((diagnostic) => `${formatDiagnostic(diagnostic, input.filename)} (module left on React)`);
    return {
      code: null,
      map: null,
      dependencies: [...reads],
      plan: planned.canonical,
      warnings: emitAdvisory(
        input,
        source,
        result.diagnostics.filter((diagnostic) => diagnostic.code === "hook-island"),
        islandLines,
      ),
    };
  }
  // 3. The compiled path. Diagnostics print once per file *content* — Next
  // compiles each client module once per layer, and each layer used to
  // reprint identical warnings.
  census.record({
    file: input.filename,
    units: result.report as never,
    diagnostics: result.diagnostics,
    hookEdges: hookEdgesOf(input.filename, result.localHookReferences),
  });
  const warnings = emitAdvisory(
    input,
    source,
    result.diagnostics,
    result.diagnostics.map((diagnostic) => formatDiagnostic(diagnostic, input.filename)),
  );

  // The environment shape `withServerRegistration` reads, synthesized from the
  // layer. Every server-side module gets the island renderer too: Next's server
  // bundle already carries react-dom, so the import costs nothing there, and a
  // foreign component (`next/link` in a compiled module) needs it to serialize.
  const environment = { name: input.isServer ? "ssr" : "client", config: { consumer: input.isServer ? ("server" as const) : ("client" as const) } };
  const report = input.isServer ? [{ mode: "bailout" }] : result.report;
  const options = { hydratable: true };

  // The manifest promised the compiled convention; the adapter is what keeps
  // it. Rewritten in compiled output only — React code in the same application
  // keeps resolving the real `next/navigation` it always did. The preamble
  // imports the context objects *from this module's own position*: Next
  // aliases the shared-runtime modules per layer, and a request issued from
  // node_modules misses that treatment — under webpack the adapter got a
  // second context instance whose value no provider ever set, and the server
  // rendered null against a client that rendered the real value.
  let output = result.code;
  if (imageAdapted) {
    output = output.replace(/(from\s*)(["'])next\/image\2/g, "$1$2@react-fgr/next/image$2");
    // The bundler owns context identity, same as the navigation preamble:
    // webpack's node server resolves the vendored copy, everyone else the
    // shared-runtime module Next's providers write.
    const vendoredImage = input.bundler === "webpack" && input.isServer;
    const imageContextModule = vendoredImage
      ? "next/dist/server/route-modules/app-page/vendored/contexts/image-config-context"
      : "next/dist/shared/lib/image-config-context.shared-runtime";
    const imagePreamble =
      `import { ImageConfigContext as _$fgrImageCtx } from ${JSON.stringify(imageContextModule)};\n` +
      'import { provideNextImageConfig as _$fgrProvideImage } from "@react-fgr/next/image";\n' +
      "_$fgrProvideImage(_$fgrImageCtx);\n";
    const imageDirective = DIRECTIVE.exec(output);
    const imageAt = imageDirective ? imageDirective[0].length : 0;
    output = `${output.slice(0, imageAt)}${imagePreamble}${output.slice(imageAt)}`;
  }
  if (linkAdapted) {
    // Compiled output only — React-mode modules keep the real next/link.
    output = output.replace(/(from\s*)(["'])next\/link\2/g, "$1$2@react-fgr/next/link$2");
  }
  if (adapted) {
    output = output.replace(/(from\s*)(["'])next\/navigation\2/g, "$1$2@react-fgr/next/navigation$2");
    // Which instance of the context modules is "the" instance is the
    // bundler's business, not ours. webpack's node server rewrites Next's own
    // *relative* shared-runtime requests to per-runtime vendored copies
    // (NormalModuleReplacementPlugin in webpack-config), and a bare request
    // from outside next/dist misses that rewrite — so the server preamble asks
    // for the vendored copies by name. Turbopack and every browser graph
    // resolve the plain shared-runtime modules to the same instance Next's
    // providers write.
    const vendored = input.bundler === "webpack" && input.isServer;
    const routerModule = vendored
      ? "next/dist/server/route-modules/app-page/vendored/contexts/app-router-context"
      : "next/dist/shared/lib/app-router-context.shared-runtime";
    const hooksModule = vendored
      ? "next/dist/server/route-modules/app-page/vendored/contexts/hooks-client-context"
      : "next/dist/shared/lib/hooks-client-context.shared-runtime";
    const preamble =
      `import { AppRouterContext as _$fgrNavRouter, LayoutRouterContext as _$fgrNavLayout } from ${JSON.stringify(routerModule)};\n` +
      `import { PathnameContext as _$fgrNavPathname, SearchParamsContext as _$fgrNavSearch, PathParamsContext as _$fgrNavParams } from ${JSON.stringify(hooksModule)};\n` +
      'import { provideNextContexts as _$fgrProvideNav } from "@react-fgr/next/navigation";\n' +
      "_$fgrProvideNav({ router: _$fgrNavRouter, layout: _$fgrNavLayout, pathname: _$fgrNavPathname, searchParams: _$fgrNavSearch, params: _$fgrNavParams });\n";
    const directive = DIRECTIVE.exec(output);
    const at = directive ? directive[0].length : 0;
    output = `${output.slice(0, at)}${preamble}${output.slice(at)}`;
  }

  const registered = withServerRegistration(output, environment, report, options);
  const hydrated = withHydrationRegistration(registered, environment, options);
  const preambleShift = injectionShift(result.code, output);
  const serverShift = injectionShift(output, registered);
  const hydrateShift = injectionShift(registered, hydrated);
  let map = shiftMap(result.map, preambleShift.atLine, preambleShift.lines);
  map = shiftMap(map, serverShift.atLine, serverShift.lines);
  map = shiftMap(map, hydrateShift.atLine, hydrateShift.lines);
  return { code: hydrated, map, warnings, dependencies: [...reads], plan: planned.canonical };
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
/**
 * The sidechannel path — stable per cwd and per phase, outside the repo and
 * `.next` (surviving cache wipes). Per phase, so a build run while the dev
 * server is up gets its own channel and its own printer.
 */
function diagnosticsEventsPath(phase: string): string {
  const key = createHash("sha256").update(process.cwd()).digest("hex").slice(0, 12);
  const kind = phase === "phase-production-build" ? "build" : "dev";
  return join(tmpdir(), `react-fgr-diagnostics-${key}-${kind}.jsonl`);
}

/** Phases that own a terminal worth printing to; Next's documented phase strings. */
const WATCHER_PHASES = new Set(["phase-development-server", "phase-production-build"]);

export function withReactFgr(nextConfig: Record<string, any> = {}, options: NextFgrOptions = {}): Record<string, any> {
  const enabled = options.enabled ?? process.env.REACT_FGR !== "0";
  if (!enabled) return nextConfig;

  // The grouped-diagnostics watcher must live in the process that owns the
  // terminal (a loader can never print at burst end), and only in phases
  // that have one. Next tells a function config which phase is running, so
  // the wrapper returns a function; Next accepts either shape.
  const summaryMode = (options.diagnostics ?? "summary") === "summary";
  const build = (phase: string | undefined, base: Record<string, any>): Record<string, any> => {
    const eventsFile = summaryMode && phase && WATCHER_PHASES.has(phase) ? diagnosticsEventsPath(phase) : undefined;
    if (eventsFile && phase && WATCHER_PHASES.has(phase)) {
      const watcher = createDiagnosticsWatcher({
        eventsFile,
        mode: phase === "phase-production-build" ? "final" : "burst",
        // `next build` leaves through process.exit(), where only synchronous
        // writes still reach a piped stdout — console.log can be dropped.
        ...(phase === "phase-production-build"
          ? {
              print: (block: string) => {
                try {
                  writeSync(1, block + "\n");
                } catch {
                  console.log(block);
                }
              },
            }
          : {}),
      });
      if (phase === "phase-production-build") {
        // The build-end block, from the main process — the one place the
        // Turbopack summary can actually print. The census gate runs here
        // too when configured, over the merged artifact, so its exit code is
        // set in a process whose exit code the build honors. beforeExit for
        // a normal drain, exit for the process.exit() path Next actually
        // takes; flush is idempotent so both firing costs nothing.
        const finish = () => {
          watcher.flush();
          if (options.census && options.censusBaseline) {
            try {
              const artifactPath = resolvePath(process.cwd(), typeof options.census === "string" ? options.census : "react-fgr-census.json");
              const baselinePath = resolvePath(process.cwd(), options.censusBaseline);
              const artifact = JSON.parse(readFileSync(artifactPath, "utf8"));
              const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
              const regressions = censusRegressions(baseline, artifact);
              if (regressions.length) {
                console.error(
                  `react-fgr census gate: ${regressions.length} regression(s) against ${options.censusBaseline}\n  ` +
                    regressions.join("\n  "),
                );
                process.exitCode = 1;
              }
            } catch (error) {
              console.error(`react-fgr census gate: ${(error as Error).message}`);
              process.exitCode = 1;
            }
          }
        };
        process.once("beforeExit", finish);
        process.once("exit", finish);
      }
    }
    return assemble(base, eventsFile);
  };

  const assemble = (base: Record<string, any>, eventsFile?: string): Record<string, any> => {
  const includePolicy = serializeIncludePolicy(options.include);
  // The versions ride in the loader options, which every bundler folds into
  // its transform cache key — so upgrading react-fgr or this package can never
  // serve stale compiled output from a persistent cache. Found the hard way:
  // a fixed compiler behind an unchanged cache key kept crashing an app that
  // had installed the fix.
  const cacheTag = `${packageVersion("react-fgr")}+${packageVersion("@react-fgr/next")}+plan${OWNERSHIP_PLAN_SCHEMA}`;

  // Turbopack: two rules per extension, split by graph. The content condition
  // keeps everything without a `"use client"` directive — Server Components,
  // plain utilities — out of the loader entirely.
  const censusOptions = {
    ...(options.census !== undefined ? { census: options.census } : {}),
    ...(options.censusBaseline ? { censusBaseline: options.censusBaseline } : {}),
    ...(eventsFile ? { diagnosticsFile: eventsFile } : {}),
  };
  const loader = (isServer: boolean) => ({ loader: "@react-fgr/next/loader", options: { isServer, cacheTag, includePolicy, ...censusOptions } });
  const directive = { content: /^['"]use client['"]/ };
  const graphs = [
    { condition: { all: ["browser", directive] }, loaders: [loader(false)] },
    { condition: { all: ["node", directive] }, loaders: [loader(true)] },
  ];

  return {
    ...base,
    turbopack: {
      ...base.turbopack,
      rules: {
        ...base.turbopack?.rules,
        "*.tsx": graphs,
        "*.ts": graphs,
        "*.jsx": graphs,
      },
    },
    webpack(config: any, context: any) {
      const resolved = base.webpack ? base.webpack(config, context) : config;
      resolved.module.rules.unshift({
        test: /\.[jt]sx?$/,
        exclude: /node_modules/,
        // Pre, so the compiler consumes the JSX and SWC receives plain
        // TypeScript — the same handoff the Rollup integration documents.
        enforce: "pre",
        use: [
          {
            loader: "@react-fgr/next/loader",
            options: { isServer: !!context.isServer, cacheTag, includePolicy, logGraph: !!options.logGraph, ...censusOptions },
          },
        ],
      });
      return resolved;
    },
  };
  };

  // A function config receives the phase from Next; an object config is
  // simply assembled. Returning a function keeps both callers working and is
  // what lets the watcher know it has a terminal.
  return ((phase: string, context: unknown) => {
    const resolved = typeof nextConfig === "function" ? (nextConfig as (p: string, c: unknown) => Record<string, any>)(phase, context) : nextConfig;
    return build(phase, resolved);
  }) as unknown as Record<string, any>;
}
