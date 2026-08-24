import { createHash } from "node:crypto";
import { dirname } from "node:path";

export type SerializedIncludePolicy =
  | { kind: "all" }
  | { kind: "regex"; source: string; flags: string }
  | { kind: "prefixes"; values: string[] };

export type PlanOwner = "react" | "compiled";
export const OWNERSHIP_PLAN_SCHEMA = 1;
const PLAN_ROLES = new Set(["plain", "reactive", "react-renderable", "compiled-view", "compiled-component", "context", "render-callback", "dom-node"]);
const PLAN_KNOWLEDGE = new Set(["known", "opaque"]);
const PLAN_STRATEGIES = new Set(["direct-value", "react-owned-slot", "context-adapter", "callback-adapter", "refusal"]);

export interface PlanDecision {
  id: string;
  owner: PlanOwner;
  causes: string[];
}

export interface PlanContract {
  id: string;
  source: string;
  sink: string;
  role: "plain" | "reactive" | "react-renderable" | "compiled-view" | "compiled-component" | "context" | "render-callback" | "dom-node";
  knowledge: "known" | "opaque";
  strategy: "direct-value" | "react-owned-slot" | "context-adapter" | "callback-adapter" | "refusal";
  causes: string[];
}

export interface PlanUnit {
  id: string;
  kind: "component" | "hook";
  owner: PlanOwner;
  causes: string[];
}

export interface OwnershipPlanInput {
  root?: string;
  file: string;
  owner: PlanOwner;
  causes: string[];
  units: PlanUnit[];
  contracts: PlanContract[];
  dependencies: string[];
  manifest: unknown;
}

export interface ImmutableOwnershipPlan {
  ownerOf(id: string): PlanOwner;
  contractFor(id: string): PlanContract;
  causesFor(id: string): readonly string[];
  canonical(): string;
  manifestProjection(): unknown;
}

const byCodeUnit = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

const stable = (values: readonly string[]): string[] => [...new Set(values)].sort(byCodeUnit);

export function serializeIncludePolicy(
  include: RegExp | string | string[] | ((path: string) => boolean) | undefined,
): SerializedIncludePolicy {
  if (include === undefined) return { kind: "all" };
  if (typeof include === "function") {
    throw new Error("@react-fgr/next include must be a serializable RegExp, path string, or path string array");
  }
  if (include instanceof RegExp) return { kind: "regex", source: include.source, flags: include.flags };
  const values = (Array.isArray(include) ? include : [include]).map((value) => value.replaceAll("\\", "/"));
  return { kind: "prefixes", values: stable(values) };
}

export function includePolicyFingerprint(policy: SerializedIncludePolicy): string {
  return createHash("sha256").update(JSON.stringify(policy)).digest("hex");
}

export function matchesIncludePolicy(path: string, policy: SerializedIncludePolicy): boolean {
  const normalized = path.replaceAll("\\", "/");
  if (policy.kind === "all") return true;
  if (policy.kind === "regex") {
    const expression = new RegExp(policy.source, policy.flags.replaceAll("g", "").replaceAll("y", ""));
    return expression.test(normalized);
  }
  return policy.values.some((value) => normalized.startsWith(value));
}

export function moduleOwnership(
  file: string,
  clientSource: boolean,
  policy: SerializedIncludePolicy,
  fallbackCause?: string,
): PlanDecision {
  if (!clientSource) return { id: `${file}:owner`, owner: "react", causes: [`${file}:fact:not-client`] };
  if (!matchesIncludePolicy(file, policy)) {
    return { id: `${file}:owner`, owner: "react", causes: [`${file}:fact:explicit-exclude`] };
  }
  if (fallbackCause) {
    return { id: `${file}:owner`, owner: "react", causes: [`${file}:fact:${fallbackCause}`] };
  }
  return { id: `${file}:owner`, owner: "compiled", causes: [`${file}:fact:include-eligible`] };
}

export function createOwnershipPlan(input: OwnershipPlanInput): ImmutableOwnershipPlan {
  if (!input.file.trim()) throw new Error("ownership plan file identity must be nonblank");
  const allIds = [`${input.file}:owner`, ...input.units.map((unit) => unit.id), ...input.contracts.map((contract) => contract.id)];
  if (allIds.some((id) => !id.trim()) || new Set(allIds).size !== allIds.length) {
    throw new Error("ownership plan decision identities must be nonblank and unique");
  }
  if (!input.causes.length || input.units.some((unit) => !unit.causes.length) || input.contracts.some((contract) => !contract.causes.length)) {
    throw new Error("ownership plan decisions require finite non-empty cause sets");
  }
  const causeIds = [input.causes, ...input.units.map((unit) => unit.causes), ...input.contracts.map((contract) => contract.causes)].flat();
  if (causeIds.some((id) => !id.trim())) throw new Error("ownership plan cause identities must be nonblank");
  if (input.contracts.some((contract) => !contract.source.trim() || !contract.sink.trim())) {
    throw new Error("ownership plan contract source and sink identities must be nonblank");
  }
  if (input.contracts.some((contract) =>
    !PLAN_ROLES.has(contract.role) || !PLAN_KNOWLEDGE.has(contract.knowledge) || !PLAN_STRATEGIES.has(contract.strategy)
  )) {
    throw new Error("ownership plan contract has an unknown role, knowledge, or strategy");
  }
  if (input.contracts.some((contract) =>
    (contract.strategy === "context-adapter" && (contract.role !== "context" || contract.knowledge !== "known")) ||
    (contract.strategy === "react-owned-slot" && contract.role !== "react-renderable") ||
    (contract.strategy === "callback-adapter" && contract.role !== "render-callback" && contract.role !== "compiled-view")
  )) {
    throw new Error("ownership plan crossing strategy does not match its value role and knowledge");
  }
  if (input.dependencies.some((dependency) => !dependency.trim())) {
    throw new Error("ownership plan dependency identities must be nonblank");
  }
  const decisions = new Map<string, { owner: PlanOwner; causes: string[] }>();
  decisions.set(`${input.file}:owner`, { owner: input.owner, causes: stable(input.causes) });
  for (const unit of input.units) decisions.set(unit.id, { owner: unit.owner, causes: stable(unit.causes) });
  const contracts = new Map(input.contracts.map((contract) => [contract.id, { ...contract, causes: stable(contract.causes) }]));
  const manifest = structuredClone(input.manifest);
  const directories = [input.file, ...input.dependencies].map((path) => dirname(path).replaceAll("\\", "/"));
  const segments = directories[0]?.split("/") ?? [];
  let common = segments.length;
  for (const directory of directories.slice(1)) {
    const candidate = directory.split("/");
    let index = 0;
    while (index < common && segments[index] === candidate[index]) index++;
    common = index;
  }
  const canonicalRoot = (input.root?.replaceAll("\\", "/").replace(/\/$/, "") || segments.slice(0, common).join("/")) || "/";
  const normalizeString = (value: string): string => {
    const normalized = value.replaceAll("\\", "/");
    const escaped = canonicalRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return normalized.replace(new RegExp(`${escaped}(?=[/#:]|$)`, "g"), "<root>");
  };
  const normalizeValue = (value: unknown): unknown => {
    if (typeof value === "string") return normalizeString(value);
    if (Array.isArray(value)) return value.map(normalizeValue);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalizeValue(item)]));
  };
  const canonicalObject = normalizeValue({
    schemaVersion: OWNERSHIP_PLAN_SCHEMA,
    module: {
      id: input.file,
      owner: input.owner,
      causes: stable(input.causes),
    },
    units: [...input.units]
      .map((unit) => ({ ...unit, causes: stable(unit.causes) }))
      .sort((left, right) => byCodeUnit(left.id, right.id)),
    contracts: [...contracts.values()].sort((left, right) => byCodeUnit(left.id, right.id)),
    dependencies: stable(input.dependencies),
    manifest,
    diagnostics: [...contracts.values()]
      .filter((contract) => contract.strategy === "refusal")
      .map((contract) => ({ decisionId: contract.id, code: "ownership-refusal", causes: stable(contract.causes) }))
      .sort((left, right) => byCodeUnit(left.decisionId, right.decisionId)),
  });
  const canonical = `${JSON.stringify(canonicalObject, null, 2)}\n`;
  return Object.freeze({
    ownerOf(id: string): PlanOwner {
      const decision = decisions.get(id);
      if (!decision) throw new Error(`ownership plan has no decision ${id}`);
      return decision.owner;
    },
    contractFor(id: string): PlanContract {
      const contract = contracts.get(id);
      if (!contract) throw new Error(`ownership plan has no contract ${id}`);
      return { ...contract, causes: [...contract.causes] };
    },
    causesFor(id: string): readonly string[] {
      const decision = decisions.get(id) ?? contracts.get(id);
      if (!decision) throw new Error(`ownership plan has no causes ${id}`);
      return Object.freeze([...decision.causes]);
    },
    canonical: () => canonical,
    manifestProjection: () => structuredClone(manifest),
  });
}
