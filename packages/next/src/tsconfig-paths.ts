/**
 * tsconfig `paths` alias resolution for the loader.
 *
 * A Next application's `@/components/Nav` is application code wearing a bare
 * specifier, and without this the compiler reads it as a foreign package —
 * every aliased component runs as a React island and every aliased hook drags
 * its importer back to React. The loader resolves aliases exactly as Next
 * does: the nearest `tsconfig.json` (or `jsconfig.json`) above the importer,
 * `compilerOptions.paths` matched per TypeScript's rules (exact patterns
 * first, then the longest matched prefix), targets resolved against `baseUrl`
 * when set and against the config that declares `paths` otherwise.
 *
 * Deliberately not supported, per the ambiguity doctrine:
 *
 * - a target inside `node_modules` — an alias remapping a package
 *   (`"react": ["./node_modules/preact/compat"]`) must not turn a package
 *   into "application code";
 * - bare imports resolved against `baseUrl` alone, with no `paths` pattern —
 *   TypeScript and the bundlers disagree on whether such a name means the
 *   local directory or the package, and guessing either way converts code
 *   silently.
 *
 * Every config file consulted goes through the caller's `readFile`, which is
 * how each read becomes a bundler dependency of the module being compiled —
 * an edited tsconfig re-transforms its dependents. Parses are cached by
 * content, so the re-read per compile costs one file read.
 */

import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

interface PathsConfig {
  /** Absolute directory non-relative targets resolve against. */
  base: string;
  patterns: Array<{ pattern: string; targets: string[] }>;
}

export interface AliasResolver {
  /** Absolute base paths an aliased specifier maps to, or null when no alias claims it. */
  expand(importer: string, specifier: string): string[] | null;
}

/** Strips `//` and `/* *​/` comments, then trailing commas — tsconfig is JSONC. */
export function stripJsonc(text: string): string {
  let out = "";
  let inString = false;
  let inLine = false;
  let inBlock = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (inLine) {
      if (c === "\n") {
        inLine = false;
        out += c;
      }
      continue;
    }
    if (inBlock) {
      if (c === "*" && n === "/") {
        inBlock = false;
        i++;
      }
      continue;
    }
    if (inString) {
      out += c;
      if (c === "\\") {
        out += n ?? "";
        i++;
      } else if (c === '"') {
        inString = false;
      }
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
      continue;
    }
    if (c === "/" && n === "/") {
      inLine = true;
      continue;
    }
    if (c === "/" && n === "*") {
      inBlock = true;
      i++;
      continue;
    }
    out += c;
  }
  // Trailing commas, outside strings.
  let cleaned = "";
  inString = false;
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    if (inString) {
      cleaned += c;
      if (c === "\\") {
        cleaned += out[i + 1] ?? "";
        i++;
      } else if (c === '"') {
        inString = false;
      }
      continue;
    }
    if (c === '"') {
      inString = true;
      cleaned += c;
      continue;
    }
    if (c === ",") {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (out[j] === "}" || out[j] === "]") continue;
    }
    cleaned += c;
  }
  return cleaned;
}

export function createAliasResolver(readFile: (path: string) => string | null): AliasResolver {
  /** Directory → its nearest config file path, cached; null caches "none above here". */
  const configForDirectory = new Map<string, string | null>();
  /** Config source text → parsed result, so a re-read per compile parses once. */
  const parsedByContent = new Map<string, PathsConfig | null>();

  const findConfig = (fromDirectory: string): string | null => {
    const cached = configForDirectory.get(fromDirectory);
    if (cached !== undefined) return cached;
    let found: string | null = null;
    for (const name of ["tsconfig.json", "jsconfig.json"]) {
      const candidate = resolve(fromDirectory, name);
      if (readFile(candidate) !== null) {
        found = candidate;
        break;
      }
    }
    if (!found) {
      const parent = dirname(fromDirectory);
      found = parent === fromDirectory ? null : findConfig(parent);
    }
    configForDirectory.set(fromDirectory, found);
    return found;
  };

  /**
   * The effective `paths` after the `extends` chain, child overriding parent
   * wholesale per option — TypeScript replaces `paths` as a unit, it does not
   * merge patterns. `base` follows TypeScript's resolution rule: `baseUrl`
   * against the config that declares it, else the config that declares
   * `paths`.
   */
  const load = (configPath: string, seen: Set<string>): { baseUrl?: { value: string; at: string }; paths?: { value: Record<string, string[]>; at: string } } | null => {
    if (seen.has(configPath)) return null;
    seen.add(configPath);
    const text = readFile(configPath);
    if (text === null) return null;
    let json: any;
    try {
      json = JSON.parse(stripJsonc(text));
    } catch {
      return null;
    }
    let merged: { baseUrl?: { value: string; at: string }; paths?: { value: Record<string, string[]>; at: string } } = {};
    const parents = typeof json.extends === "string" ? [json.extends] : Array.isArray(json.extends) ? json.extends : [];
    for (const parent of parents) {
      const parentPath = parent.startsWith(".")
        ? resolve(dirname(configPath), parent.endsWith(".json") ? parent : `${parent}.json`)
        : resolvePackageConfig(configPath, parent);
      if (!parentPath) continue;
      const inherited = load(parentPath, seen);
      if (inherited) merged = { ...merged, ...definedOf(inherited) };
    }
    const options = json.compilerOptions ?? {};
    if (typeof options.baseUrl === "string") merged.baseUrl = { value: options.baseUrl, at: configPath };
    if (options.paths && typeof options.paths === "object") merged.paths = { value: options.paths, at: configPath };
    return merged;
  };

  const definedOf = <T extends Record<string, unknown>>(value: T): Partial<T> => {
    const out: Partial<T> = {};
    for (const key in value) if (value[key] !== undefined) out[key] = value[key];
    return out;
  };

  const resolvePackageConfig = (configPath: string, specifier: string): string | null => {
    // A bare `extends` ("@tsconfig/next/tsconfig.json") lives in node_modules.
    // Its own `paths` would point into packages we refuse anyway, but its
    // `baseUrl` could matter; resolve best-effort, skip on failure.
    try {
      const requireFrom = createRequire(configPath);
      return requireFrom.resolve(specifier.endsWith(".json") ? specifier : `${specifier}/tsconfig.json`);
    } catch {
      return null;
    }
  };

  const parse = (configPath: string): PathsConfig | null => {
    const text = readFile(configPath);
    if (text === null) return null;
    const cached = parsedByContent.get(text);
    if (cached !== undefined) return cached;
    const loaded = load(configPath, new Set());
    let config: PathsConfig | null = null;
    if (loaded?.paths) {
      const base = loaded.baseUrl ? resolve(dirname(loaded.baseUrl.at), loaded.baseUrl.value) : dirname(loaded.paths.at);
      const patterns = Object.entries(loaded.paths.value)
        .filter(([, targets]) => Array.isArray(targets))
        .map(([pattern, targets]) => ({ pattern, targets: (targets as unknown[]).filter((t): t is string => typeof t === "string") }));
      config = { base, patterns };
    }
    parsedByContent.set(text, config);
    return config;
  };

  const expand = (importer: string, specifier: string): string[] | null => {
    const configPath = findConfig(dirname(importer));
    if (!configPath) return null;
    const config = parse(configPath);
    if (!config) return null;

    let matched: string[] | null = null;
    // Exact patterns win outright.
    for (const { pattern, targets } of config.patterns) {
      if (!pattern.includes("*") && pattern === specifier) {
        matched = targets;
        break;
      }
    }
    if (!matched) {
      // Then the wildcard pattern with the longest matched prefix.
      let bestPrefix = -1;
      for (const { pattern, targets } of config.patterns) {
        const star = pattern.indexOf("*");
        if (star < 0) continue;
        const prefix = pattern.slice(0, star);
        const suffix = pattern.slice(star + 1);
        if (
          specifier.length >= prefix.length + suffix.length &&
          specifier.startsWith(prefix) &&
          specifier.endsWith(suffix) &&
          prefix.length > bestPrefix
        ) {
          const captured = specifier.slice(prefix.length, specifier.length - suffix.length);
          matched = targets.map((target) => target.replace("*", captured));
          bestPrefix = prefix.length;
        }
      }
    }
    if (!matched) return null;
    const bases = matched.map((target) => resolve(config.base, target)).filter((path) => !path.includes("node_modules"));
    return bases.length ? bases : null;
  };

  return { expand };
}
