/**
 * External hook resolution.
 *
 * A hook imported from another package is a black box: its return shape's
 * reactivity cannot be seen. Three sources can fill that in, in priority order:
 *
 *   1. a manifest the package ships (`react-fgr` field in package.json, or a
 *      `*.fgr.json` sidecar), or one the application provides for it;
 *   2. the built-in adapter table for the most common ecosystem hooks;
 *   3. nothing — in which case the call is a candidate for a hook island.
 *
 * A manifest entry uses the same signature vocabulary as compiled in-module
 * hooks, so a package that publishes one compiles natively.
 */

import type { HookSignature, Mode } from "./ir.js";
import { parse } from "@babel/parser";
import { externalExportOf, type ExternalSourceConfig, type ExternalImportResolver } from "./external.js";

export type ManifestRole = "accessor" | "setter" | "value";

export interface ManifestEntry {
  shape: "object" | "array" | "value";
  fields: Record<string, ManifestRole>;
  /** Role inherited by object fields introduced through a supported spread. */
  rest?: ManifestRole;
  /** For `[value, setValue]` shapes: setter field -> value field. */
  setterOf?: Record<string, string>;
  /**
   * How the hook executes. `compiled`: built by this compiler — takes and
   * returns accessors, call it directly. `react`: a genuine React hook — it
   * calls React's dispatcher internally and must run inside a hook island; the
   * manifest then describes which result fields are reactive so the island can
   * publish them as separate signals rather than one blob. Defaults to
   * `compiled` for emitted manifests and `react` for the built-in table.
   */
  runtime?: "compiled" | "react";
}

/** Declared hook shapes: export name -> signature. */
export interface HookManifest {
  [exportName: string]: ManifestEntry;
}

/**
 * The calling convention compiled code presents to its caller: props arriving
 * as accessors, the roles a hook's fields carry, the shape of a component call.
 * A published artifact is compiled against one of these, and a compiler that
 * speaks a different one cannot call it — the result would be silent
 * corruption rather than a failure, so the mismatch is refused instead.
 *
 * Bump this when that convention changes. Manifests written before versioning
 * existed carry no `abi` and are, factually, the first one.
 */
export const COMPILED_ABI = 1;

/**
 * What one package (or one compiled module) exposes to whoever imports it:
 * the reactive shape of its hooks, and the execution mode of its components.
 * A component listed as `native` was built by this compiler and is called
 * directly; anything absent or `bailout` is React code and islands.
 */
export interface PackageManifest {
  /** The calling convention this package was compiled against; absent means the first. */
  abi?: number;
  hooks?: HookManifest;
  /** External source factories and value surfaces exported by this module. */
  sources?: SourceManifest[];
  /** Public hook export name to the local declaration name used by `hooks`. */
  hookExports?: Record<string, string>;
  /** Compiled mode per exported component (`default` for the default export). */
  components?: Record<string, Mode>;
  /**
   * For a `"use client"` module: the true compiled mode behind each bridged
   * export, keyed by the public export name. `components` reports these
   * exports as `bailout` because the module's public value is the bridge, but
   * the raw compiled unit is also exported under `rawExportNameOf(name)` — a
   * compiled importer binds that instead of islanding the bridge.
   */
  boundary?: Record<string, Mode>;
}

/**
 * The mangled name a client-boundary module exports its raw compiled unit
 * under, beside the bridged public export. Deterministic, so the importing
 * module's compiler and the exporting module's compiler agree without
 * plumbing a name through the manifest.
 */
export function rawExportNameOf(exportName: string): string {
  return `__fgr$raw$${exportName}`;
}

/** A source policy inherits its module specifier from the containing manifest. */
export type SourceManifest = Omit<ExternalSourceConfig, "module">;

/** Manifests keyed by package specifier. */
export type ManifestSet = Record<string, PackageManifest>;

/**
 * Hooks whose reactive shape is stable and widely relied upon. Keyed by
 * package; the compiler consults this after any user-supplied manifest.
 *
 * Roles follow the hook's documented contract: a field that changes over
 * time is an accessor; a stable function or identity is a value.
 */
export const BUILTIN_MANIFESTS: Record<string, HookManifest> = {
  zustand: {
    // useStore(store, selector?) — the selected slice is reactive.
    useStore: { shape: "value", fields: { value: "accessor" } },
  },
  "@tanstack/react-query": {
    useQuery: {
      shape: "object",
      fields: {
        data: "accessor",
        error: "accessor",
        status: "accessor",
        isPending: "accessor",
        isLoading: "accessor",
        isFetching: "accessor",
        isSuccess: "accessor",
        isError: "accessor",
        refetch: "value",
      },
    },
    useMutation: {
      shape: "object",
      fields: {
        mutate: "value",
        mutateAsync: "value",
        data: "accessor",
        error: "accessor",
        status: "accessor",
        isPending: "accessor",
        isSuccess: "accessor",
        isError: "accessor",
        reset: "value",
      },
    },
  },
  "react-hook-form": {
    useForm: {
      shape: "object",
      fields: {
        register: "value",
        handleSubmit: "value",
        control: "value",
        reset: "value",
        setValue: "value",
        getValues: "value",
        watch: "value",
        formState: "accessor",
      },
    },
  },
  "react-redux": {
    useSelector: { shape: "value", fields: { value: "accessor" } },
    useDispatch: { shape: "value", fields: { value: "value" } },
    useStore: { shape: "value", fields: { value: "value" } },
  },
  jotai: {
    useAtom: { shape: "array", fields: { "0": "accessor", "1": "value" }, setterOf: {} },
    useAtomValue: { shape: "value", fields: { value: "accessor" } },
    useSetAtom: { shape: "value", fields: { value: "value" } },
  },
  "react-use": {
    useToggle: { shape: "array", fields: { "0": "accessor", "1": "value" } },
    useBoolean: { shape: "array", fields: { "0": "accessor", "1": "value" } },
    useCounter: { shape: "array", fields: { "0": "accessor", "1": "value" } },
    useLocalStorage: { shape: "array", fields: { "0": "accessor", "1": "value", "2": "value" } },
    useWindowSize: { shape: "object", fields: { width: "accessor", height: "accessor" } },
    useMedia: { shape: "value", fields: { value: "accessor" } },
    useDebounce: { shape: "array", fields: { "0": "value", "1": "value" } },
    usePrevious: { shape: "value", fields: { value: "accessor" } },
  },
  "react-router-dom": {
    useNavigate: { shape: "value", fields: { value: "value" } },
    useParams: { shape: "value", fields: { value: "accessor" } },
    useLocation: { shape: "value", fields: { value: "accessor" } },
    useSearchParams: { shape: "array", fields: { "0": "accessor", "1": "value" } },
    useMatch: { shape: "value", fields: { value: "accessor" } },
    useLoaderData: { shape: "value", fields: { value: "accessor" } },
    useNavigation: { shape: "value", fields: { value: "accessor" } },
  },
  "react-router": {
    useNavigate: { shape: "value", fields: { value: "value" } },
    useParams: { shape: "value", fields: { value: "accessor" } },
    useLocation: { shape: "value", fields: { value: "accessor" } },
    useSearchParams: { shape: "array", fields: { "0": "accessor", "1": "value" } },
  },
  "react-i18next": {
    // t changes identity when the language changes: it must be a live read.
    useTranslation: { shape: "object", fields: { t: "accessor", i18n: "value", ready: "accessor" } },
  },
  swr: {
    default: {
      shape: "object",
      fields: { data: "accessor", error: "accessor", isLoading: "accessor", isValidating: "accessor", mutate: "value" },
    },
    useSWR: {
      shape: "object",
      fields: { data: "accessor", error: "accessor", isLoading: "accessor", isValidating: "accessor", mutate: "value" },
    },
  },
  "@tanstack/react-table": {
    // The table instance is one reactive object; its methods read live state.
    useReactTable: { shape: "value", fields: { value: "accessor" } },
  },
  "@uidotdev/usehooks": {
    useDebounce: { shape: "value", fields: { value: "accessor" } },
    useLocalStorage: { shape: "array", fields: { "0": "accessor", "1": "value" } },
    useMediaQuery: { shape: "value", fields: { value: "accessor" } },
    useWindowSize: { shape: "object", fields: { width: "accessor", height: "accessor" } },
    useToggle: { shape: "array", fields: { "0": "accessor", "1": "value" } },
    usePrevious: { shape: "value", fields: { value: "accessor" } },
  },
};

/**
 * The message to refuse a package with, or null when its convention is one this
 * compiler can call. Only asked when compiled code is about to be called
 * directly: a manifest that merely describes the shape of a React hook carries
 * no convention and is never rejected.
 */
export function abiMismatch(specifier: string, manifest: PackageManifest | undefined): string | null {
  const abi = manifest?.abi ?? COMPILED_ABI;
  if (abi === COMPILED_ABI) return null;
  const direction = abi > COMPILED_ABI ? "a newer compiler than this one" : "an older compiler";
  return (
    `"${specifier}" ships a compiled build for calling convention ${abi}, and this compiler speaks ${COMPILED_ABI}. ` +
    `It was built by ${direction}; calling it would pass arguments it does not understand. ` +
    `Upgrade whichever of the two is behind, or remove the \`react-fgr\` export condition from that package to island it instead.`
  );
}

export interface ExternalHook {
  signature: HookSignature;
  source: "manifest" | "builtin";
  /** Whether the hook can be called directly (compiled) or must be islanded (react). */
  runtime: "compiled" | "react";
}

/** Resolves an imported hook's shape, or null when nothing declares it. */
export function resolveExternalHook(
  name: string,
  packageSpecifier: string,
  manifests: ManifestSet | undefined,
): ExternalHook | null {
  const fromUser = manifests?.[packageSpecifier]?.hooks?.[name];
  if (fromUser) return { signature: toSignature(name, fromUser), source: "manifest", runtime: fromUser.runtime ?? "compiled" };
  const fromBuiltin = BUILTIN_MANIFESTS[packageSpecifier]?.[name];
  if (fromBuiltin) return { signature: toSignature(name, fromBuiltin), source: "builtin", runtime: "react" };
  return null;
}

function toSignature(name: string, entry: ManifestEntry): HookSignature {
  return { name, shape: entry.shape, fields: entry.fields, rest: entry.rest, setterOf: entry.setterOf ?? {} };
}

/* ------------------------------------------------------------------ */
/* Sibling resolution for build integrations                          */
/* ------------------------------------------------------------------ */

export type LocalHookResolver = (name: string, specifier: string) => HookSignature | null;
export type LocalComponentResolver = (name: string, specifier: string) => Mode | null;

const EXTENSIONS = [".tsx", ".jsx", ".ts", ".js"];

export interface SiblingResolver {
  /** State/factory provenance, including ordinary modules outside compilation. */
  externalsFor(importer: string): ExternalImportResolver;
  /** A resolver bound to one importing file: answers its relative hook imports. */
  forImporter(importer: string): LocalHookResolver;
  /** A resolver bound to one importing file: answers its relative component imports. */
  componentsFor(importer: string): LocalComponentResolver;
  /** A resolver bound to one importing file: the true mode behind a client-boundary export, when its unit compiled. */
  boundaryFor(importer: string): LocalComponentResolver;
  /** The whole manifest of the module a specifier resolves to — for re-export barrels. */
  moduleFor(importer: string, specifier: string): PackageManifest | null;
  /**
   * The file a specifier resolves to, whether or not it is included. Unlike
   * every other resolver here this answers for excluded modules too, because
   * the census's hook graph has to name the module an importer needs but the
   * build does not compile.
   */
  fileFor(importer: string, specifier: string): string | null;
  /** Records a compiled module's manifest (a transform already produced it). */
  register(path: string, manifest: PackageManifest, source?: string): void;
  /** Every module seen, keyed by absolute path. */
  registry: Map<string, PackageManifest>;
}

/**
 * Resolves hooks and components exported by relative imports, backed by
 * on-demand analysis of the sibling file. Shared by the Vite plugin and the
 * CLI, so a single-file `rfx` run resolves `./hooks` exactly as a build would.
 * Cycles terminate: a module is registered (empty) before it is analyzed, so a
 * component reached through a cycle resolves as unknown and its importer bails.
 */
export function createSiblingResolver(deps: {
  readFile: (path: string) => string | null;
  resolvePath: (importer: string, specifier: string) => string;
  /**
   * Base paths a *non-relative* specifier maps to when the application aliases
   * it (tsconfig `paths` in the Next loader), or null when no alias claims it.
   * Absent, every bare specifier stays a foreign package — which also keeps a
   * bare name from ever resolving against the importer's own directory by
   * accident.
   */
  resolveBare?: (importer: string, specifier: string) => string[] | null;
  analyze: (
    source: string,
    path: string,
    resolvers: { hooks: LocalHookResolver; components: LocalComponentResolver; boundary: LocalComponentResolver },
  ) => PackageManifest;
  include?: (path: string) => boolean;
  sources?: ExternalSourceConfig[];
  /** Metadata dependencies to watch without claiming their compilation ownership. */
  onExternalFile?: (path: string) => void;
}): SiblingResolver {
  const registry = new Map<string, PackageManifest>();
  const sources = new Map<string, string>();
  const analyzing = new Set<string>();
  const include = deps.include ?? (() => true);
  const externalPrograms = new Map<string, { source: string; program: ReturnType<typeof parse>["program"] }>();

  const manifestFor = (path: string): PackageManifest | null => {
    if (!include(path)) {
      registry.delete(path);
      sources.delete(path);
      return null;
    }
    const source = deps.readFile(path);
    if (source === null) return null;
    const cached = registry.get(path);
    if (cached && sources.get(path) === source) return cached;
    if (analyzing.has(path)) return cached ?? { hooks: {}, components: {} };
    analyzing.add(path);
    registry.set(path, { hooks: {}, components: {} });
    sources.set(path, source);
    try {
      const manifest = deps.analyze(source, path, {
        hooks: forImporter(path),
        components: componentsFor(path),
        boundary: boundaryFor(path),
      });
      registry.set(path, manifest);
      return manifest;
    } finally {
      analyzing.delete(path);
    }
  };

  const candidatesOf = (importer: string, specifier: string): string[] => {
    const bases =
      specifier.startsWith(".") || specifier.startsWith("/")
        ? [deps.resolvePath(importer, specifier)]
        : (deps.resolveBare?.(importer, specifier) ?? []);
    return bases.flatMap((base) => [base,
      ...(base.endsWith(".js") ? [base.slice(0, -3) + ".ts", base.slice(0, -3) + ".tsx"] : base.endsWith(".jsx") ? [base.slice(0, -4) + ".tsx"] : []),
      ...EXTENSIONS.map((ext) => base + ext), ...EXTENSIONS.map((ext) => `${base}/index${ext}`)]);
  };

  const lookup = <T>(importer: string, specifier: string, pick: (manifest: PackageManifest) => T | undefined): T | null => {
    for (const candidate of candidatesOf(importer, specifier)) {
      const manifest = manifestFor(candidate);
      if (!manifest) continue;
      const found = pick(manifest);
      if (found !== undefined) return found;
    }
    return null;
  };

  const fileFor = (importer: string, specifier: string): string | null => {
    for (const candidate of candidatesOf(importer, specifier)) {
      if (deps.readFile(candidate) !== null) return candidate;
    }
    return null;
  };

  const moduleFor = (importer: string, specifier: string): PackageManifest | null => {
    for (const candidate of candidatesOf(importer, specifier)) {
      const manifest = manifestFor(candidate);
      if (manifest) return manifest;
    }
    return null;
  };

  const externalsFor = (importer: string): ExternalImportResolver => {
    // Cache only parsed source, not resolved answers: an unchanged barrel must
    // reflect changes in any transitive store on the next compilation.
    const visiting = new Set<string>();
    const lookupExternal = (from: string, name: string, specifier: string): ReturnType<ExternalImportResolver> => {
      const path = fileFor(from, specifier);
      if (!path || !/\.[jt]sx?$/.test(path)) return null;
      deps.onExternalFile?.(path);
      const key = JSON.stringify([path, name]);
      if (visiting.has(key)) return null;
      const source = deps.readFile(path);
      if (source === null) { externalPrograms.delete(path); return null; }
      let cached = externalPrograms.get(path);
      if (!cached || cached.source !== source) {
        cached = { source, program: parse(source, { sourceType: "module", plugins: ["jsx", "typescript", "topLevelAwait"] }).program };
        externalPrograms.set(path, cached);
      }
      visiting.add(key);
      try {
        return externalExportOf(cached.program, name, deps.sources ?? [],
          (exported, module) => lookupExternal(path, exported, module), path);
      } finally { visiting.delete(key); }
    };
    return (name, specifier) => lookupExternal(importer, name, specifier);
  };

  const forImporter =
    (importer: string): LocalHookResolver =>
    (name, specifier) => {
      const entry = lookup(importer, specifier, (manifest) => {
        const local = manifest.hookExports ? manifest.hookExports[name] : name;
        return local ? manifest.hooks?.[local] : undefined;
      });
      return entry ? toSignature(name, entry) : null;
    };
  const componentsFor =
    (importer: string): LocalComponentResolver =>
    (name, specifier) => lookup(importer, specifier, (manifest) => manifest.components?.[name]);
  const boundaryFor =
    (importer: string): LocalComponentResolver =>
    (name, specifier) => lookup(importer, specifier, (manifest) => manifest.boundary?.[name]);

  return {
    externalsFor,
    forImporter,
    componentsFor,
    boundaryFor,
    moduleFor,
    fileFor,
    register: (path, manifest, source) => {
      registry.set(path, manifest);
      if (source === undefined) sources.delete(path);
      else sources.set(path, source);
    },
    registry,
  };
}
