import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

type CorpusKind = "runner" | "upstream" | "reference";
type GateStatus = "passed" | "pending" | "blocked";
type GateClass = "foundation" | "consumer";

export interface CorpusEntry {
  id: string;
  kind: CorpusKind;
  paths: string[];
  artifacts: string[];
  upstream?: { repo: string; commit: string; blob: string; path: string };
  reference?: { issue: number; branch: string; commit: string };
}

export interface CorpusGate {
  id: string;
  class: GateClass;
  status: GateStatus;
  evidence: string;
  blockerIssues?: number[];
}

export interface CorpusRegistry {
  schemaVersion: 1;
  phase0Foundation: "partial" | "passed";
  consumerGate: "blocked" | "pending" | "passed";
  entries: CorpusEntry[];
  requiredGates: CorpusGate[];
}

const byCodeUnit = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function nonBlank(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${label} must be a non-blank string`);
  return value;
}

function strings(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  const result = value.map((item, index) => nonBlank(item, `${label}[${index}]`));
  if (new Set(result).size !== result.length) throw new Error(`${label} contains a duplicate`);
  return result.sort(byCodeUnit);
}

function fullSha(value: unknown, label: string): string {
  const sha = nonBlank(value, label);
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`${label} must be a full Git SHA`);
  return sha;
}

function positiveInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) throw new Error(`${label} must be a positive integer`);
  return value as number;
}

function positiveIntegers(value: unknown, label: string): number[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${label} must be a non-empty array`);
  const result = value.map((item, index) => positiveInteger(item, `${label}[${index}]`));
  if (new Set(result).size !== result.length) throw new Error(`${label} contains a duplicate`);
  return result.sort((left, right) => left - right);
}

function normalizeRegistry(input: unknown): CorpusRegistry {
  const registry = record(input, "corpus registry");
  if (registry.schemaVersion !== 1) throw new Error("corpus registry has an unsupported schemaVersion");
  if (registry.phase0Foundation !== "partial" && registry.phase0Foundation !== "passed") {
    throw new Error("corpus registry has an unknown phase0Foundation state");
  }
  if (registry.consumerGate !== "blocked" && registry.consumerGate !== "pending" && registry.consumerGate !== "passed") {
    throw new Error("corpus registry has an unknown consumerGate state");
  }
  if (!Array.isArray(registry.entries)) throw new Error("corpus entries must be an array");
  if (!Array.isArray(registry.requiredGates)) throw new Error("corpus requiredGates must be an array");

  const entryIds = new Set<string>();
  const entries = registry.entries.map((value, index) => {
    const entry = record(value, `entries[${index}]`);
    const id = nonBlank(entry.id, `entries[${index}].id`);
    if (entryIds.has(id)) throw new Error(`duplicate corpus entry ${id}`);
    entryIds.add(id);
    if (entry.kind !== "runner" && entry.kind !== "upstream" && entry.kind !== "reference") {
      throw new Error(`${id} has an unknown corpus kind`);
    }
    const kind = entry.kind as CorpusKind;
    const paths = strings(entry.paths, `${id}.paths`);
    const artifacts = strings(entry.artifacts, `${id}.artifacts`);
    if (kind !== "reference" && paths.length === 0) throw new Error(`${id} must name at least one local path`);
    if (artifacts.length === 0) throw new Error(`${id} must name at least one artifact`);

    let upstream: CorpusEntry["upstream"];
    if (kind === "upstream") {
      const source = record(entry.upstream, `${id}.upstream`);
      upstream = {
        repo: nonBlank(source.repo, `${id} upstream repo`),
        commit: fullSha(source.commit, `${id} upstream commit`),
        blob: fullSha(source.blob, `${id} upstream blob`),
        path: nonBlank(source.path, `${id} upstream path`),
      };
    }

    let reference: CorpusEntry["reference"];
    if (kind === "reference") {
      const source = record(entry.reference, `${id}.reference`);
      reference = {
        issue: positiveInteger(source.issue, `${id} reference issue`),
        branch: nonBlank(source.branch, `${id} reference branch`),
        commit: fullSha(source.commit, `${id} reference commit`),
      };
    }
    return { id, kind, paths, artifacts, ...(upstream ? { upstream } : {}), ...(reference ? { reference } : {}) };
  });
  entries.sort((left, right) => byCodeUnit(left.id, right.id));

  const gateIds = new Set<string>();
  const requiredGates = registry.requiredGates.map((value, index) => {
    const gate = record(value, `requiredGates[${index}]`);
    const id = nonBlank(gate.id, `requiredGates[${index}].id`);
    if (gateIds.has(id)) throw new Error(`duplicate corpus gate ${id}`);
    gateIds.add(id);
    if (gate.class !== "foundation" && gate.class !== "consumer") throw new Error(`${id} has an unknown gate class`);
    const gateClass = gate.class as GateClass;
    if (gate.status !== "passed" && gate.status !== "pending" && gate.status !== "blocked") {
      throw new Error(`${id} has an unknown gate status`);
    }
    const status = gate.status as GateStatus;
    const evidence = nonBlank(gate.evidence, `${id}.evidence`);
    if ("blockerIssue" in gate) throw new Error(`${id}.blockerIssue is obsolete; use blockerIssues`);
    const blockerIssues = status === "blocked"
      ? positiveIntegers(gate.blockerIssues, `${id}.blockerIssues`)
      : undefined;
    if (status !== "blocked" && gate.blockerIssues !== undefined) {
      throw new Error(`${id}.blockerIssues is valid only while blocked`);
    }
    return { id, class: gateClass, status, ...(blockerIssues ? { blockerIssues } : {}), evidence };
  });
  requiredGates.sort((left, right) => byCodeUnit(left.id, right.id));

  if (!requiredGates.some((gate) => gate.class === "foundation")) throw new Error("corpus registry has no foundation gates");
  if (!requiredGates.some((gate) => gate.class === "consumer")) throw new Error("corpus registry has no consumer gates");
  if (registry.phase0Foundation === "passed") {
    const open = requiredGates.find((gate) => gate.class === "foundation" && gate.status !== "passed");
    if (open) throw new Error(`Phase 0A cannot pass while ${open.id} is ${open.status}`);
  }
  if (registry.consumerGate === "passed") {
    const open = requiredGates.find((gate) => gate.class === "consumer" && gate.status !== "passed");
    if (open) throw new Error(`consumer gate cannot pass while ${open.id} is ${open.status}`);
    if (registry.phase0Foundation !== "passed") {
      throw new Error("consumer gate cannot pass while Phase 0A foundation is partial");
    }
  }
  return {
    schemaVersion: 1,
    phase0Foundation: registry.phase0Foundation,
    consumerGate: registry.consumerGate,
    entries,
    requiredGates,
  };
}

export function validateCorpusRegistry(input: unknown, repositoryRoot: URL): CorpusRegistry {
  const registry = normalizeRegistry(input);
  const root = fileURLToPath(repositoryRoot);
  for (const entry of registry.entries) {
    for (const path of entry.paths) {
      if (path.startsWith("/") || path.split("/").includes("..") || !existsSync(resolve(root, path))) {
        throw new Error(`${entry.id} path does not exist: ${path}`);
      }
    }
  }
  return registry;
}

export function canonicalCorpusRegistry(input: unknown): string {
  const canonical = `${JSON.stringify(normalizeRegistry(input), null, 2)}\n`;
  const repeated = `${JSON.stringify(normalizeRegistry(JSON.parse(canonical)), null, 2)}\n`;
  if (canonical !== repeated) throw new Error("corpus registry canonicalization is not idempotent");
  return canonical;
}
