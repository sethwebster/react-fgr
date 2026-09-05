/**
 * The compilation census: every deopt in a build, counted (issue #29).
 *
 * Every unit's mode and every deopt's diagnostic is computed on every compile
 * and then discarded after the per-file warning prints — so a deopt
 * *regression* is silent by design: turning a native component into a bailout
 * preserves behavior, fails no test, and quietly shrinks the fine-grained
 * win. The census folds the facts the integrations already hold into one
 * artifact per build, a one-line summary for humans, and a comparison against
 * a committed baseline for CI.
 *
 * Folding is by file, and the last record for a file wins. That is also the
 * console-noise fix: Next compiles each client module once per layer and a
 * multi-environment Vite build compiles it once per environment, so the same
 * facts arrive two or three times — the census keeps one copy, and the
 * integrations use `shouldReport` to print each file's diagnostics once per
 * source content instead of once per compile.
 */

import { createHash } from "node:crypto";
import type { Diagnostic } from "./ir.js";

export interface CensusUnit {
  name: string;
  kind: "component" | "hook";
  mode: string;
}

export interface CensusRecord {
  /** Absolute or root-relative file path; the census relativizes with `root`. */
  file: string;
  units: CensusUnit[];
  diagnostics: Diagnostic[];
  /**
   * Files this module calls an imported hook from, already resolved to paths.
   * A specifier that resolves to no local file (a bare package) is not an
   * edge: ownership only travels across hooks the pipeline could compile.
   */
  hookEdges?: string[];
  /**
   * Set when the whole module was left on React (hook-island rule, adapted
   * module holding a bailout). Without this the fallback would read as
   * "no deopts" — the opposite of the truth.
   */
  fallback?: { code: string; message: string };
}

interface ModuleEntry {
  units: Record<string, { kind: "component" | "hook"; mode: string }>;
  islands: Record<string, string[]>;
  hookEdges?: string[];
  fallback?: { code: string; message: string };
  deopts: Array<{ code: string; unit?: string; message: string }>;
}

export interface CensusJson {
  version: 1;
  totals: { native: number; compat: number; bailout: number; plain: number; fallbackModules: number };
  islands: Record<string, string[]>;
  /** Modules a hook edge binds together; see `hookGroupsOf`. Singletons omitted. */
  hookGroups: string[][];
  modules: Record<string, ModuleEntry>;
}

/** Diagnostic codes that are advice or accepted structure, not deopts. */
const NOT_DEOPTS = new Set(["hook-adapter"]);

/** `` `Tag` comes from "specifier" `` — our own foreign-component format. */
function islandOf(diagnostic: Diagnostic): { tag: string; specifier: string } | null {
  if (diagnostic.code !== "foreign-component") return null;
  const tag = /`([^`]+)`/.exec(diagnostic.message)?.[1];
  const specifier = /comes from "([^"]+)"/.exec(diagnostic.message)?.[1];
  return tag && specifier ? { tag, specifier } : null;
}

export interface Census {
  record(input: CensusRecord): void;
  /**
   * True the first time this file+content is seen — the integration's cue to
   * print the file's diagnostics. A recompile of identical content (another
   * layer, another environment, a watch rebuild) returns false; an edit
   * changes the content hash and prints fresh.
   */
  shouldReport(file: string, source: string): boolean;
  toJSON(root?: string): CensusJson;
  /** `react-fgr: 41 native, 3 compat, 2 bailout · 4 islands · 2 modules on React` */
  summaryLine(): string;
  /** Regression messages against a committed baseline; empty means the gate passes. */
  regressions(baseline: CensusJson, root?: string): string[];
  /** Cheap change detection so a flush can skip printing an unchanged summary. */
  fingerprint(): string;
}

/**
 * Modules a hook import binds together, as connected components (issue #48).
 *
 * A compiled hook takes and returns accessors, so ordinary React code cannot
 * call one and compiled code cannot call React's. Ownership therefore travels
 * across a hook edge in *both* directions: the unit a consumer can include or
 * exclude is a connected component of this graph, not a file. In `vercel/chatbot`
 * one component covered 21 of 57 client modules. Deriving that by hand costs one
 * silent runtime failure per edge, so the census states it. A module no hook
 * edge touches moves alone and is left out.
 */
function hookGroupsOf(modules: Record<string, ModuleEntry>): string[][] {
  const parent = new Map<string, string>();
  const find = (node: string): string => {
    const seen = parent.get(node);
    if (seen === undefined || seen === node) {
      parent.set(node, node);
      return node;
    }
    const root = find(seen);
    parent.set(node, root);
    return root;
  };
  for (const [file, entry] of Object.entries(modules)) {
    // An edge target the build never recorded is still a node — that is the
    // excluded module a compiled importer needs, which is the whole question.
    for (const target of entry.hookEdges ?? []) parent.set(find(file), find(target));
  }
  const groups = new Map<string, string[]>();
  for (const node of [...parent.keys()].sort()) {
    const root = find(node);
    const group = groups.get(root) ?? [];
    group.push(node);
    groups.set(root, group);
  }
  return [...groups.values()].filter((group) => group.length > 1).sort((a, b) => a[0].localeCompare(b[0]));
}

/** Totals, islands and hook groups recomputed from a modules map — shared by `toJSON` and cross-process merges. */
function foldModules(modules: Record<string, ModuleEntry>): Pick<CensusJson, "totals" | "islands" | "hookGroups"> {
  const totals = { native: 0, compat: 0, bailout: 0, plain: 0, fallbackModules: 0 };
  const islands: Record<string, string[]> = {};
  for (const entry of Object.values(modules)) {
    if (entry.fallback) totals.fallbackModules++;
    for (const unit of Object.values(entry.units)) {
      if (unit.mode in totals) (totals as Record<string, number>)[unit.mode]++;
    }
    for (const [specifier, tags] of Object.entries(entry.islands)) {
      for (const tag of tags) {
        (islands[specifier] ??= []).includes(tag) || islands[specifier].push(tag);
      }
    }
  }
  return { totals, islands, hookGroups: hookGroupsOf(modules) };
}

/**
 * Union of two census artifacts, by module file, `b` winning. Turbopack can
 * run loaders in more than one process, each seeing a subset of the build;
 * the artifact on disk is the merge of every process's view.
 */
export function mergeCensusJson(a: CensusJson, b: CensusJson): CensusJson {
  const modules: Record<string, ModuleEntry> = {};
  for (const file of [...new Set([...Object.keys(a.modules), ...Object.keys(b.modules)])].sort()) {
    modules[file] = b.modules[file] ?? a.modules[file];
  }
  return { version: 1, ...foldModules(modules), modules };
}

/** Stable across key order, so two processes agree on whether anything changed. */
export function censusFingerprint(json: CensusJson): string {
  const stable = Object.keys(json.modules)
    .sort()
    .map((file) => `${file}=${JSON.stringify(json.modules[file])}`)
    .join(";");
  return createHash("sha256").update(stable).digest("hex").slice(0, 16);
}

/** The one-line summary for any census artifact, merged or local. */
export function summaryLineOf(json: CensusJson): string {
  const { totals, islands } = json;
  const modes = [
    `${totals.native} native`,
    totals.compat ? `${totals.compat} compat` : null,
    totals.bailout ? `${totals.bailout} bailout` : null,
    totals.plain ? `${totals.plain} plain` : null,
  ].filter(Boolean);
  const islandCount = Object.values(islands).reduce((n, tags) => n + tags.length, 0);
  const parts = [modes.join(", ")];
  if (islandCount) parts.push(`${islandCount} island${islandCount === 1 ? "" : "s"}`);
  if (totals.fallbackModules) parts.push(`${totals.fallbackModules} module${totals.fallbackModules === 1 ? "" : "s"} on React`);
  return `react-fgr: ${parts.join(" · ")}`;
}

/** Regression check between two artifacts — the CI gate over merged views. */
export function censusRegressions(baseline: CensusJson, current: CensusJson): string[] {
  const messages: string[] = [];
  for (const [file, was] of Object.entries(baseline.modules)) {
    const now = current.modules[file];
    if (!now) continue; // a removed file is not a deopt
    if (now.fallback && !was.fallback) {
      messages.push(`${file}: module fell back to React (${now.fallback.code}) — it was compiled in the baseline`);
    }
    for (const [name, unit] of Object.entries(was.units)) {
      const nowUnit = now.units[name];
      if (!nowUnit) continue; // a removed unit is not a deopt
      if (unit.mode === "native" && nowUnit.mode !== "native") {
        messages.push(`${file}: ${name} regressed from native to ${nowUnit.mode}`);
      }
    }
  }
  return messages;
}

export function createCensus(): Census {
  const modules = new Map<string, ModuleEntry>();
  const reported = new Map<string, string>();

  const relativize = (file: string, root?: string): string => {
    if (!root) return file;
    const prefix = root.endsWith("/") ? root : `${root}/`;
    return file.startsWith(prefix) ? file.slice(prefix.length) : file;
  };

  return {
    record({ file, units, diagnostics, fallback, hookEdges }) {
      const entry: ModuleEntry = { units: {}, islands: {}, deopts: [] };
      if (hookEdges?.length) entry.hookEdges = [...hookEdges];
      for (const unit of units) {
        // A fallback module's units run as plain React regardless of what
        // they would have compiled to.
        entry.units[unit.name] = { kind: unit.kind, mode: fallback ? "react-fallback" : unit.mode };
      }
      if (fallback) entry.fallback = fallback;
      for (const diagnostic of diagnostics) {
        const island = islandOf(diagnostic);
        if (island) {
          (entry.islands[island.specifier] ??= []).includes(island.tag) || entry.islands[island.specifier].push(island.tag);
          continue;
        }
        if (diagnostic.severity === "info" || NOT_DEOPTS.has(diagnostic.code)) continue;
        entry.deopts.push({ code: diagnostic.code, unit: diagnostic.component, message: diagnostic.message });
      }
      modules.set(file, entry);
    },

    shouldReport(file, source) {
      const hash = createHash("sha256").update(source).digest("hex").slice(0, 16);
      if (reported.get(file) === hash) return false;
      reported.set(file, hash);
      return true;
    },

    toJSON(root) {
      const out: Record<string, ModuleEntry> = {};
      for (const [file, entry] of [...modules].sort(([a], [b]) => a.localeCompare(b))) {
        out[relativize(file, root)] = entry.hookEdges
          ? { ...entry, hookEdges: entry.hookEdges.map((edge) => relativize(edge, root)).sort() }
          : entry;
      }
      return { version: 1, ...foldModules(out), modules: out };
    },

    summaryLine() {
      return summaryLineOf(this.toJSON());
    },

    regressions(baseline, root) {
      return censusRegressions(baseline, this.toJSON(root));
    },

    fingerprint() {
      return censusFingerprint(this.toJSON());
    },
  };
}

/* ------------------------------------------------------------------ */
/* Diagnostics block rendering (issue #30)                             */
/* ------------------------------------------------------------------ */

/** One advisory diagnostic event on the sidechannel (issue #30's contract). */
export interface DiagnosticEvent {
  type: "diagnostic";
  file: string;
  /** Content hash of the source that produced it, for delta accounting. */
  hash: string;
  severity: string;
  code: string;
  /** The formatted compact line (`formatDiagnostic` output). */
  line: string;
  unit?: string;
}

/** A census summary snapshot event; the latest one heads the rendered block. */
export interface SummaryEvent {
  type: "summary";
  line: string;
  fingerprint: string;
}

export type SidechannelEvent = DiagnosticEvent | SummaryEvent;

/**
 * One grouped block for a burst of events, rendered as a section: the latest
 * census summary line heads it, then a subsection per file — the path once,
 * each diagnostic under it reduced to what the header does not already say
 * (severity, code, location, message). Returns null when there is nothing to
 * say — an empty delta must render nothing at all.
 */
export function renderDiagnosticsBlock(events: SidechannelEvent[], root?: string): string | null {
  const summary = [...events].reverse().find((event): event is SummaryEvent => event.type === "summary");
  const byFile = new Map<string, DiagnosticEvent[]>();
  for (const event of events) {
    if (event.type !== "diagnostic") continue;
    (byFile.get(event.file) ?? byFile.set(event.file, []).get(event.file)!).push(event);
  }
  if (!byFile.size && !summary) return null;
  const lines: string[] = [summary ? summary.line : "react-fgr"];
  // Several loader processes compile the same file (layers, workers) and each
  // appends its own copy of an advisory; identical lines fold to one here.
  const seen = new Set<string>();
  for (const [file, fileEvents] of [...byFile].sort(([a], [b]) => a.localeCompare(b))) {
    const shown = fileEvents.filter((event) => !seen.has(event.line) && (seen.add(event.line), true));
    if (!shown.length) continue;
    const header = root && file.startsWith(root) ? file.slice(root.length).replace(/^\//, "") : file;
    lines.push(`  ${header}`);
    for (const event of shown) {
      // The file header carries the path; strip it (and the standalone prefix
      // a module-level advisory carries) from the line itself.
      const line = event.line
        .replace(/^react-fgr:?\s*/, "")
        .split(`${event.file}:`)
        .join("")
        .split(event.file)
        .join("")
        .replace(/\s{2,}/g, " ")
        .trim();
      lines.push(`    ${line}`);
    }
  }
  if (lines.length < 2 && !summary) return null;
  return lines.join("\n");
}
