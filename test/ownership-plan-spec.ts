export const CONSTRAINT_KINDS = [
  "default-react",
  "include-eligible",
  "explicit-exclude",
  "compiled-unsupported",
  "compiled-required",
] as const;

export type ConstraintKind = (typeof CONSTRAINT_KINDS)[number];
export type ExecutionOwner = "react" | "compiled";
export type OwnerOutcome = { kind: "owned"; owner: ExecutionOwner } | { kind: "refused" };

export interface OwnerConflictRow {
  constraints: [ConstraintKind, ConstraintKind];
  outcome: OwnerOutcome;
  causes: ConstraintKind[];
}

export interface ConstraintFact {
  id: string;
  kind: ConstraintKind;
  subject: string;
  source: string;
}

export interface OwnerDecision {
  decisionId: string;
  outcome: OwnerOutcome;
  causes: string[];
}

const byCodeUnit = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

function resolveConstraintKinds(facts: ReadonlySet<ConstraintKind>): Omit<OwnerConflictRow, "constraints"> {
  if (facts.has("compiled-required") && facts.has("compiled-unsupported")) {
    return { outcome: { kind: "refused" }, causes: ["compiled-required", "compiled-unsupported"] };
  }
  if (facts.has("compiled-required") && facts.has("explicit-exclude")) {
    return { outcome: { kind: "refused" }, causes: ["compiled-required", "explicit-exclude"] };
  }
  if (facts.has("compiled-unsupported")) {
    return { outcome: { kind: "owned", owner: "react" }, causes: ["compiled-unsupported"] };
  }
  if (facts.has("explicit-exclude")) {
    return { outcome: { kind: "owned", owner: "react" }, causes: ["explicit-exclude"] };
  }
  if (facts.has("compiled-required")) {
    return { outcome: { kind: "owned", owner: "compiled" }, causes: ["compiled-required"] };
  }
  if (facts.has("include-eligible")) {
    return { outcome: { kind: "owned", owner: "compiled" }, causes: ["include-eligible"] };
  }
  return { outcome: { kind: "owned", owner: "react" }, causes: ["default-react"] };
}

function ownerResolution(left: ConstraintKind, right: ConstraintKind): Omit<OwnerConflictRow, "constraints"> {
  return resolveConstraintKinds(new Set([left, right]));
}

export const OWNER_CONFLICT_TABLE: OwnerConflictRow[] = CONSTRAINT_KINDS.flatMap((left, leftIndex) =>
  CONSTRAINT_KINDS.slice(leftIndex).map((right) => ({
    constraints: [left, right],
    ...ownerResolution(left, right),
  })),
);

export function resolveConstraintPair(left: ConstraintKind, right: ConstraintKind): OwnerConflictRow {
  const key = [left, right].sort(byCodeUnit).join("+");
  const row = OWNER_CONFLICT_TABLE.find(
    (candidate) => [...candidate.constraints].sort(byCodeUnit).join("+") === key,
  );
  if (!row) throw new Error(`ownership specification has no row for ${left} + ${right}`);
  return row;
}

export function resolveOwnerFacts(input: ConstraintFact[], subject: string): OwnerDecision {
  if (subject.trim() === "") throw new Error("owner decision requires a stable subject identity");
  if (input.length === 0) throw new Error("owner resolution requires at least one fact");
  const facts = [...input].sort((left, right) => byCodeUnit(left.id, right.id));
  if (new Set(facts.map((fact) => fact.id)).size !== facts.length) throw new Error("owner facts contain a duplicate ID");
  for (const fact of facts) {
    if (!fact.id.trim() || !fact.subject.trim() || !fact.source.trim()) throw new Error("owner facts must name stable ID, subject, and source identities");
  }
  const firstId = (kind: ConstraintKind): string => {
    const fact = facts.find((candidate) => candidate.kind === kind);
    if (!fact) throw new Error(`owner resolution is missing a ${kind} fact`);
    return fact.id;
  };
  const kinds = new Set(facts.map((fact) => fact.kind));
  const resolved = resolveConstraintKinds(kinds);
  return {
    decisionId: `${subject}:owner`,
    outcome: resolved.outcome,
    causes: resolved.causes.map(firstId).sort(byCodeUnit),
  };
}

export const OWNER_PAIRS = [
  ["react", "react"],
  ["react", "compiled"],
  ["compiled", "react"],
  ["compiled", "compiled"],
] as const satisfies ReadonlyArray<readonly [ExecutionOwner, ExecutionOwner]>;

export const VALUE_KNOWLEDGE = ["known", "opaque"] as const;
export type ValueKnowledge = (typeof VALUE_KNOWLEDGE)[number];

export const VALUE_ROLES = [
  "plain",
  "reactive",
  "react-renderable",
  "compiled-view",
  "compiled-component",
  "context",
  "render-callback",
  "dom-node",
] as const;
export type ValueRole = (typeof VALUE_ROLES)[number];

export const CROSSING_STRATEGIES = [
  "direct-value",
  "reactive-input",
  "bridge",
  "island",
  "react-owned-slot",
  "context-adapter",
  "callback-adapter",
  "refusal",
] as const;
export type CrossingStrategy = (typeof CROSSING_STRATEGIES)[number];

export const CROSSING_CAUSE_KINDS = [
  "committed-reactive-input",
  "compiled-component-to-react",
  "compiled-component-convention",
  "compiled-reactive-publication",
  "compiled-view-to-react-value",
  "cross-owner-plain-value",
  "explicit-dom-contract",
  "known-react-renderable",
  "missing-compiled-representation",
  "missing-react-representation",
  "opaque-compiled-component",
  "opaque-compiled-contract",
  "opaque-component",
  "opaque-dom-sink",
  "opaque-react-renderable",
  "opaque-react-semantics",
  "opaque-reactive-source",
  "opaque-render-callback",
  "react-renderable-value",
  "react-value-in-compiled-topology",
  "render-callback-contract",
  "shared-context-identity",
] as const;
export type CrossingCauseKind = (typeof CROSSING_CAUSE_KINDS)[number];

export interface CrossingRow {
  sourceOwner: ExecutionOwner;
  sinkOwner: ExecutionOwner;
  knowledge: ValueKnowledge;
  role: ValueRole;
  strategy: CrossingStrategy;
  causes: CrossingCauseKind[];
}

export interface CrossingFact {
  id: string;
  kind: CrossingCauseKind;
  subject: string;
  source: string;
}

export interface CrossingDecision extends Omit<CrossingRow, "causes"> {
  decisionId: string;
  causeIds: string[];
}

function crossingDecision(
  sourceOwner: ExecutionOwner,
  sinkOwner: ExecutionOwner,
  knowledge: ValueKnowledge,
  role: ValueRole,
): Pick<CrossingRow, "strategy" | "causes"> {
  if (role === "compiled-component") {
    if (sinkOwner === "react") {
      return knowledge === "known"
        ? { strategy: "bridge", causes: ["compiled-component-to-react"] }
        : { strategy: "island", causes: ["opaque-component"] };
    }
    return knowledge === "known"
      ? {
          strategy: "direct-value",
          causes: sourceOwner === sinkOwner ? [] : ["compiled-component-convention"],
        }
      : { strategy: "refusal", causes: ["opaque-compiled-component"] };
  }
  if (sourceOwner === "react" && sinkOwner === "react") return { strategy: "direct-value", causes: [] };

  if (sourceOwner === "compiled" && sinkOwner === "compiled") {
    if (knowledge === "known") {
      if (role === "react-renderable") return { strategy: "react-owned-slot", causes: ["react-value-in-compiled-topology"] };
      if (role === "render-callback") return { strategy: "callback-adapter", causes: ["render-callback-contract"] };
      return { strategy: "direct-value", causes: [] };
    }
    if (role === "plain") return { strategy: "direct-value", causes: [] };
    if (role === "reactive" || role === "react-renderable") return { strategy: "island", causes: ["opaque-react-semantics"] };
    if (role === "render-callback") return { strategy: "callback-adapter", causes: ["opaque-render-callback"] };
    return { strategy: "refusal", causes: [role === "dom-node" ? "opaque-dom-sink" : "opaque-compiled-contract"] };
  }

  if (sourceOwner === "react" && sinkOwner === "compiled") {
    if (role === "plain") return { strategy: "direct-value", causes: ["cross-owner-plain-value"] };
    if (role === "reactive") {
      return knowledge === "known"
        ? { strategy: "reactive-input", causes: ["committed-reactive-input"] }
        : { strategy: "island", causes: ["opaque-reactive-source"] };
    }
    if (role === "react-renderable") return { strategy: "react-owned-slot", causes: ["react-renderable-value"] };
    if (role === "context" && knowledge === "known") return { strategy: "context-adapter", causes: ["shared-context-identity"] };
    if (role === "render-callback") return { strategy: "callback-adapter", causes: [knowledge === "known" ? "render-callback-contract" : "opaque-render-callback"] };
    if (role === "dom-node" && knowledge === "known") return { strategy: "direct-value", causes: ["explicit-dom-contract"] };
    return { strategy: "refusal", causes: [role === "dom-node" ? "opaque-dom-sink" : "missing-compiled-representation"] };
  }

  if (role === "plain") return { strategy: "direct-value", causes: ["cross-owner-plain-value"] };
  if (role === "reactive") {
    return knowledge === "known"
      ? { strategy: "bridge", causes: ["compiled-reactive-publication"] }
      : { strategy: "island", causes: ["opaque-reactive-source"] };
  }
  if (role === "react-renderable") {
    return knowledge === "known"
      ? { strategy: "direct-value", causes: ["known-react-renderable"] }
      : { strategy: "island", causes: ["opaque-react-renderable"] };
  }
  if (role === "compiled-view") return { strategy: "callback-adapter", causes: ["compiled-view-to-react-value"] };
  if (role === "context" && knowledge === "known") return { strategy: "context-adapter", causes: ["shared-context-identity"] };
  if (role === "render-callback") return { strategy: "callback-adapter", causes: [knowledge === "known" ? "render-callback-contract" : "opaque-render-callback"] };
  if (role === "dom-node" && knowledge === "known") return { strategy: "direct-value", causes: ["explicit-dom-contract"] };
  return { strategy: "refusal", causes: [role === "dom-node" ? "opaque-dom-sink" : "missing-react-representation"] };
}

export const CROSSING_TABLE: CrossingRow[] = OWNER_PAIRS.flatMap(([sourceOwner, sinkOwner]) =>
  VALUE_KNOWLEDGE.flatMap((knowledge) =>
    VALUE_ROLES.map((role) => ({
      sourceOwner,
      sinkOwner,
      knowledge,
      role,
      ...crossingDecision(sourceOwner, sinkOwner, knowledge, role),
    })),
  ),
);

export function contractForShape(
  sourceOwner: ExecutionOwner,
  sinkOwner: ExecutionOwner,
  knowledge: ValueKnowledge,
  role: ValueRole,
): CrossingRow {
  const row = CROSSING_TABLE.find(
    (candidate) => candidate.sourceOwner === sourceOwner && candidate.sinkOwner === sinkOwner &&
      candidate.knowledge === knowledge && candidate.role === role,
  );
  if (!row) throw new Error(`ownership specification has no crossing row for ${sourceOwner}>${sinkOwner}:${knowledge}:${role}`);
  return row;
}

export function contractForEdge(
  edgeId: string,
  sourceOwner: ExecutionOwner,
  sinkOwner: ExecutionOwner,
  knowledge: ValueKnowledge,
  role: ValueRole,
  facts: CrossingFact[],
): CrossingDecision {
  const lastColon = edgeId.lastIndexOf(":");
  const roleColon = edgeId.lastIndexOf(":", lastColon - 1);
  const arrow = edgeId.indexOf("->");
  const source = arrow >= 0 ? edgeId.slice(0, arrow) : "";
  const sink = arrow >= 0 && roleColon > arrow ? edgeId.slice(arrow + 2, roleColon) : "";
  const edgeRole = roleColon >= 0 ? edgeId.slice(roleColon + 1, lastColon) : "";
  const lexical = lastColon >= 0 ? edgeId.slice(lastColon + 1) : "";
  const declarationParts = (identity: string): [string, string] => {
    const separator = identity.lastIndexOf("#");
    return separator < 0 ? ["", ""] : [identity.slice(0, separator), identity.slice(separator + 1)];
  };
  const [sourceModule, sourceDeclaration] = declarationParts(source);
  const [sinkModule, sinkDeclaration] = declarationParts(sink);
  if (
    [sourceModule, sourceDeclaration, sinkModule, sinkDeclaration, edgeRole, lexical]
      .some((part) => part.trim() === "") ||
    edgeRole !== role ||
    edgeId.indexOf("->", arrow + 2) >= 0
  ) {
    throw new Error(`${edgeId} is not a canonical crossing edge identity for role ${role}`);
  }
  if (new Set(facts.map((fact) => fact.id)).size !== facts.length) throw new Error(`${edgeId} crossing facts contain a duplicate ID`);
  for (const fact of facts) {
    if (!fact.id.trim() || !fact.subject.trim() || !fact.source.trim()) throw new Error("crossing facts must name stable ID, subject, and source identities");
    if (fact.subject !== edgeId) throw new Error(`${fact.id} belongs to ${fact.subject}, not ${edgeId}`);
  }
  const row = contractForShape(sourceOwner, sinkOwner, knowledge, role);
  const causeIds = row.causes.map((kind) => {
    const matches = facts.filter((fact) => fact.kind === kind).sort((left, right) => byCodeUnit(left.id, right.id));
    if (!matches[0]) throw new Error(`${edgeId} is missing crossing cause ${kind}`);
    return matches[0].id;
  }).sort(byCodeUnit);
  const { causes: _causeKinds, ...contract } = row;
  return { ...contract, decisionId: `${edgeId}:contract`, causeIds };
}

export const SCC_EDGE_KINDS = [
  "same-runtime-call",
  "shared-hook-convention",
  "value-crossing",
  "ordinary-import",
] as const;
export type SccEdgeKind = (typeof SCC_EDGE_KINDS)[number];

export function propagatesOwnershipFacts(kind: SccEdgeKind): boolean {
  return kind === "same-runtime-call" || kind === "shared-hook-convention";
}

export interface SccFixture {
  declarations: Array<{ id: string; facts: ConstraintFact[] }>;
  edges: Array<{ from: string; to: string; kind: SccEdgeKind }>;
}

export function canonicalFixturePlan(fixture: SccFixture): string {
  const propagated = propagateSccFacts(fixture);
  const declarations = Object.entries(propagated.facts)
    .map(([id, facts]) => ({
      id,
      decision: resolveOwnerFacts(facts, id),
    }))
    .sort((left, right) => byCodeUnit(left.id, right.id));
  return `${JSON.stringify({ schemaVersion: 1, declarations }, null, 2)}\n`;
}

export function propagateSccFacts(fixture: SccFixture): {
  facts: Record<string, ConstraintFact[]>;
  steps: number;
} {
  if (fixture.declarations.some((declaration) => declaration.id.trim() === "")) {
    throw new Error("SCC declaration identity must be nonblank");
  }
  if (new Set(fixture.declarations.map((declaration) => declaration.id)).size !== fixture.declarations.length) {
    throw new Error("SCC fixture contains a duplicate declaration identity");
  }
  const factRegistry = new Map<string, ConstraintFact>();
  for (const declaration of fixture.declarations) {
    const localIds = new Set<string>();
    for (const fact of declaration.facts) {
      if (!fact.id.trim() || !fact.subject.trim() || !fact.source.trim()) {
        throw new Error("SCC facts must name stable ID, subject, and source identities");
      }
      if (localIds.has(fact.id)) throw new Error(`${declaration.id} contains duplicate fact ID ${fact.id}`);
      localIds.add(fact.id);
      if (fact.subject !== declaration.id) {
        throw new Error(`${fact.id} belongs to ${fact.subject}, not containing declaration ${declaration.id}`);
      }
      const existing = factRegistry.get(fact.id);
      if (existing && (
        existing.kind !== fact.kind || existing.subject !== fact.subject || existing.source !== fact.source
      )) {
        throw new Error(`fact ID ${fact.id} has conflicting provenance`);
      }
      factRegistry.set(fact.id, fact);
    }
  }
  const facts = new Map(fixture.declarations.map((declaration) => [
    declaration.id,
    new Map(declaration.facts.map((fact) => [fact.id, fact])),
  ]));
  const adjacency = new Map(fixture.declarations.map((declaration) => [declaration.id, [] as string[]]));
  for (const edge of fixture.edges) {
    if (!edge.from.trim() || !edge.to.trim()) throw new Error("SCC edge endpoints must be nonblank");
    const neighbors = adjacency.get(edge.from);
    if (!neighbors || !adjacency.has(edge.to)) throw new Error(`SCC edge ${edge.from}>${edge.to} names an unknown declaration`);
    neighbors.push(edge.to);
  }
  const reachable = (start: string): Set<string> => {
    const seen = new Set<string>();
    const queue = [start];
    while (queue.length) {
      const current = queue.pop()!;
      if (seen.has(current)) continue;
      seen.add(current);
      queue.push(...(adjacency.get(current) ?? []));
    }
    return seen;
  };
  const reachability = new Map([...adjacency.keys()].map((id) => [id, reachable(id)]));
  const componentOf = new Map([...adjacency.keys()].map((id) => {
    const members = [...adjacency.keys()].filter(
      (candidate) => reachability.get(id)!.has(candidate) && reachability.get(candidate)!.has(id),
    ).sort(byCodeUnit);
    return [id, members[0]];
  }));
  let steps = 0;
  let changed = true;
  while (changed) {
    changed = false;
    for (const edge of [...fixture.edges].sort((left, right) => byCodeUnit(`${left.from}>${left.to}`, `${right.from}>${right.to}`))) {
      if (!propagatesOwnershipFacts(edge.kind)) continue;
      if (componentOf.get(edge.from) !== componentOf.get(edge.to)) continue;
      const source = facts.get(edge.from);
      const sink = facts.get(edge.to);
      if (!source || !sink) throw new Error(`SCC edge ${edge.from}>${edge.to} names an unknown declaration`);
      for (const [from, to] of [[source, sink], [sink, source]] as const) {
        for (const fact of [...from.values()].sort((left, right) => byCodeUnit(left.id, right.id))) {
          if (to.has(fact.id)) continue;
          to.set(fact.id, fact);
          steps++;
          changed = true;
        }
      }
    }
  }
  return {
    facts: Object.fromEntries(
      [...facts.entries()]
        .sort(([left], [right]) => byCodeUnit(left, right))
        .map(([id, values]) => [id, [...values.values()].sort((left, right) => byCodeUnit(left.id, right.id))]),
    ),
    steps,
  };
}

export function planEdgeLocalCrossing(row: CrossingRow, facts: CrossingFact[]): {
  contract: CrossingDecision;
  owners: Record<string, OwnerDecision>;
} {
  const ownerDecision = (id: string, owner: ExecutionOwner): OwnerDecision => resolveOwnerFacts([{
    id: `${id}:${owner}`,
    kind: owner === "compiled" ? "include-eligible" : "explicit-exclude",
    subject: id,
    source: "edge-local-fixture",
  }], id);
  const owners = {
    Source: ownerDecision("Source", row.sourceOwner),
    Sink: ownerDecision("Sink", row.sinkOwner),
    Unrelated: ownerDecision("Unrelated", "compiled"),
  };
  return {
    contract: contractForEdge(
      `module#Source->module#Sink:${row.role}:0`,
      row.sourceOwner,
      row.sinkOwner,
      row.knowledge,
      row.role,
      facts,
    ),
    owners,
  };
}

export interface ModuleFixture {
  id: string;
  declarations: Array<{ id: string; facts: ConstraintFact[] }>;
  imports: Array<{
    from: string;
    module: string;
    declaration: string;
    lexical: string;
    kind: SccEdgeKind;
    crossing?: {
      sourceOwner: ExecutionOwner;
      sinkOwner: ExecutionOwner;
      knowledge: ValueKnowledge;
      role: ValueRole;
      facts: CrossingFact[];
    };
  }>;
}

export function collectFixturePlan(modules: ModuleFixture[], roots: string[]): string {
  if (roots.some((root) => root.trim() === "")) throw new Error("fixture collector root identity must be nonblank");
  if (modules.some((module) => module.id.trim() === "")) throw new Error("fixture collector module identity must be nonblank");
  if (new Set(modules.map((module) => module.id)).size !== modules.length) {
    throw new Error("fixture collector contains a duplicate module identity");
  }
  for (const module of modules) {
    if (module.declarations.some((declaration) => declaration.id.trim() === "")) {
      throw new Error(`${module.id} declaration identity must be nonblank`);
    }
    if (new Set(module.declarations.map((declaration) => declaration.id)).size !== module.declarations.length) {
      throw new Error(`${module.id} contains a duplicate declaration identity`);
    }
  }
  const byId = new Map(modules.map((module) => [module.id, module]));
  const queue = [...roots];
  const discovered = new Set<string>();
  while (queue.length) {
    const id = queue.shift()!;
    if (discovered.has(id)) continue;
    const module = byId.get(id);
    if (!module) throw new Error(`fixture collector cannot resolve module ${id}`);
    discovered.add(id);
    for (const dependency of module.imports) queue.push(dependency.module);
  }
  const selected = [...discovered].map((id) => byId.get(id)!).sort((left, right) => byCodeUnit(left.id, right.id));
  const declarationId = (module: string, declaration: string): string => `${module}#${declaration}`;
  const edges = selected.flatMap((module) => module.imports.map((dependency) => {
    if (!dependency.from.trim() || !dependency.module.trim() || !dependency.declaration.trim()) {
      throw new Error(`${module.id} import identities must be nonblank`);
    }
    if (!dependency.lexical.trim()) throw new Error(`${module.id} import is missing its lexical discriminator`);
    const from = declarationId(module.id, dependency.from);
    const to = declarationId(dependency.module, dependency.declaration);
    const role = dependency.crossing?.role ?? "dependency";
    return {
      id: `${from}->${to}:${role}:${dependency.lexical}`,
      from,
      to,
      kind: dependency.kind,
      crossing: dependency.crossing,
    };
  })).sort((left, right) => byCodeUnit(left.id, right.id));
  if (new Set(edges.map((edge) => edge.id)).size !== edges.length) throw new Error("fixture collector produced a duplicate edge ID");
  const globalFactIds = new Map<string, { domain: "owner" | "crossing"; subject: string; source: string }>();
  const registerFact = (
    fact: ConstraintFact | CrossingFact,
    domain: "owner" | "crossing",
  ): void => {
    const existing = globalFactIds.get(fact.id);
    if (existing) {
      throw new Error(
        `global fact ID ${fact.id} is reused by ${existing.domain}:${existing.subject} and ${domain}:${fact.subject}`,
      );
    }
    globalFactIds.set(fact.id, { domain, subject: fact.subject, source: fact.source });
  };
  for (const module of selected) {
    for (const declaration of module.declarations) {
      for (const fact of declaration.facts) registerFact(fact, "owner");
    }
  }
  for (const edge of edges) {
    for (const fact of edge.crossing?.facts ?? []) registerFact(fact, "crossing");
  }
  const scc: SccFixture = {
    declarations: selected.flatMap((module) => module.declarations.map((declaration) => ({
      id: declarationId(module.id, declaration.id),
      facts: declaration.facts,
    }))),
    edges: edges.map(({ from, to, kind }) => ({ from, to, kind })),
  };
  const propagated = propagateSccFacts(scc);
  const declarations = Object.entries(propagated.facts).map(([id, facts]) => ({
    id,
    decision: resolveOwnerFacts(facts, id),
  })).sort((left, right) => byCodeUnit(left.id, right.id));
  const ownerOf = (id: string): ExecutionOwner => {
    const outcome = declarations.find((entry) => entry.id === id)?.decision.outcome;
    if (!outcome || outcome.kind === "refused") throw new Error(`${id} has no execution owner`);
    return outcome.owner;
  };
  const dependencies = edges.map(({ id, from, to, kind }) => ({ id, from, to, kind }));
  const contracts = edges.flatMap((edge) => {
    if (!edge.crossing) return [];
    const crossing = edge.crossing;
    if (ownerOf(edge.from) !== crossing.sourceOwner || ownerOf(edge.to) !== crossing.sinkOwner) {
      throw new Error(`${edge.id} crossing owners disagree with declaration decisions`);
    }
    return [contractForEdge(
      edge.id,
      crossing.sourceOwner,
      crossing.sinkOwner,
      crossing.knowledge,
      crossing.role,
      crossing.facts,
    )];
  }).sort((left, right) => byCodeUnit(left.decisionId, right.decisionId));
  const manifests = Object.fromEntries(selected.map((module) => [
    module.id,
    Object.fromEntries(module.declarations.map((declaration) => {
      const id = declarationId(module.id, declaration.id);
      return [declaration.id, declarations.find((entry) => entry.id === id)!.decision.outcome] as [string, OwnerOutcome];
    }).sort(([left], [right]) => byCodeUnit(left, right))),
  ]));
  return `${JSON.stringify({ schemaVersion: 1, declarations, dependencies, contracts, manifests }, null, 2)}\n`;
}

export const SCHEDULING_TABLE = [
  { operation: "react-render-read", phase: "speculative-react-render", publishLive: false, supported: true },
  { operation: "speculative-compiled-write", phase: "speculative-react-render", publishLive: false, supported: false },
  { operation: "abandoned-compiled-write", phase: "discard", publishLive: false, supported: false },
  { operation: "react-commit-input", phase: "post-react-commit", publishLive: true, supported: true },
  { operation: "compiled-local-update", phase: "compiled-batch", publishLive: true, supported: true },
  { operation: "ownership-detach", phase: "ownership-detach", publishLive: false, supported: true },
  { operation: "error-retry-discard", phase: "discard", publishLive: false, supported: true },
  { operation: "retry-install", phase: "react-commit", publishLive: false, supported: true },
  { operation: "react-driven-suspense-retry", phase: "react-render", publishLive: false, supported: true },
] as const;

export type SchedulingOperation = (typeof SCHEDULING_TABLE)[number]["operation"];

export function schedulingDecision(operation: SchedulingOperation): (typeof SCHEDULING_TABLE)[number] {
  const row = SCHEDULING_TABLE.find((candidate) => candidate.operation === operation);
  if (!row) throw new Error(`ownership specification has no scheduling row for ${operation}`);
  return row;
}

const INTEGRATIONS = ["hmr", "turbopack", "vite", "webpack"] as const;

export const EDIT_CLASSES = [
  {
    id: "local-source-fact",
    invalidates: ["edited-declaration", "containing-scc", "dependent-decisions"],
    cacheKeyInputs: ["source-hash", "planner-schema"],
    integrations: INTEGRATIONS,
  },
  {
    id: "import-export-shape",
    invalidates: ["exporter", "importer-closure", "canonical-projections"],
    cacheKeyInputs: ["resolved-export-shape", "dependency-plan-hash"],
    integrations: INTEGRATIONS,
  },
  {
    id: "config-constraint",
    invalidates: ["matched-declarations", "containing-scc", "dependent-decisions"],
    cacheKeyInputs: ["normalized-include-exclude", "planner-schema"],
    integrations: INTEGRATIONS,
  },
  {
    id: "dependency-manifest",
    invalidates: ["package-consumers", "importer-closure", "canonical-projections"],
    cacheKeyInputs: ["manifest-content-hash", "manifest-abi", "dependency-plan-hash"],
    integrations: INTEGRATIONS,
  },
  {
    id: "planner-schema",
    invalidates: ["all-plans", "all-projections"],
    cacheKeyInputs: ["planner-schema-version"],
    integrations: INTEGRATIONS,
  },
] as const;

function ownershipSpec(reverse = false): Record<string, unknown> {
  const maybeReverse = <T>(values: readonly T[]): T[] => reverse ? [...values].reverse() : [...values];
  return {
    schemaVersion: 1,
    domains: {
      executionOwner: ["compiled", "react"],
      valueKnowledge: maybeReverse(VALUE_KNOWLEDGE),
      valueRole: maybeReverse(VALUE_ROLES),
      crossingStrategy: maybeReverse(CROSSING_STRATEGIES),
    },
    joinOperator: null,
    conflictPrecedence: [
      "compiled-required+(explicit-exclude|compiled-unsupported)=>refusal",
      "compiled-unsupported=>react",
      "explicit-exclude=>react",
      "compiled-required=>compiled",
      "include-eligible=>compiled",
      "default-react=>react",
    ],
    ownerConflicts: maybeReverse(OWNER_CONFLICT_TABLE).map((row) => reverse
      ? { ...row, constraints: [...row.constraints].reverse(), causes: [...row.causes].reverse() }
      : row),
    crossings: maybeReverse(CROSSING_TABLE).map((row) => reverse
      ? { ...row, causes: [...row.causes].reverse() }
      : row),
    scheduling: maybeReverse(SCHEDULING_TABLE),
    invalidation: maybeReverse(EDIT_CLASSES).map((entry) => reverse
      ? {
          ...entry,
          invalidates: [...entry.invalidates].reverse(),
          cacheKeyInputs: [...entry.cacheKeyInputs].reverse(),
          integrations: [...entry.integrations].reverse(),
        }
      : entry),
    termination: {
      measure: "each finite fact may be added to each declaration at most once",
      bound: "declaration-count * fact-count",
      sccPolicy: "propagate facts to a fixed point, then resolve once per SCC",
    },
    unsupported: [
      "compiled publication from speculative or abandoned React renders",
      "compiled-local thrown promises entering Suspense",
      "Offscreen or transition work requiring transactional compiled state",
      "exact React stack or recovery timing outside named React-driven phases",
    ],
  };
}

interface NormalizableSpec extends Record<string, unknown> {
  domains: {
    executionOwner: string[];
    valueKnowledge: string[];
    valueRole: string[];
    crossingStrategy: string[];
  };
  ownerConflicts: OwnerConflictRow[];
  crossings: CrossingRow[];
  scheduling: Array<{ operation: string }>;
  invalidation: Array<{
    id: string;
    invalidates: string[];
    cacheKeyInputs: string[];
    integrations: string[];
  }>;
  unsupported: string[];
}

function normalizeSpec(spec: Record<string, unknown>): Record<string, unknown> {
  const normalized = structuredClone(spec) as NormalizableSpec;
  normalized.domains.executionOwner.sort(byCodeUnit);
  normalized.domains.valueKnowledge.sort(byCodeUnit);
  normalized.domains.valueRole.sort(byCodeUnit);
  normalized.domains.crossingStrategy.sort(byCodeUnit);
  for (const row of normalized.ownerConflicts) {
    row.constraints.sort(byCodeUnit);
    row.causes.sort(byCodeUnit);
  }
  normalized.ownerConflicts.sort((left: OwnerConflictRow, right: OwnerConflictRow) =>
    byCodeUnit(left.constraints.join("+"), right.constraints.join("+"))
  );
  normalized.crossings.sort((left: CrossingRow, right: CrossingRow) =>
    byCodeUnit(
      `${left.sourceOwner}>${left.sinkOwner}:${left.knowledge}:${left.role}`,
      `${right.sourceOwner}>${right.sinkOwner}:${right.knowledge}:${right.role}`,
    )
  );
  for (const row of normalized.crossings) row.causes.sort(byCodeUnit);
  normalized.scheduling.sort((left: { operation: string }, right: { operation: string }) => byCodeUnit(left.operation, right.operation));
  normalized.invalidation.sort((left: { id: string }, right: { id: string }) => byCodeUnit(left.id, right.id));
  for (const entry of normalized.invalidation) {
    entry.invalidates.sort(byCodeUnit);
    entry.cacheKeyInputs.sort(byCodeUnit);
    entry.integrations.sort(byCodeUnit);
  }
  normalized.unsupported.sort(byCodeUnit);
  return normalized;
}

export function canonicalOwnershipSpec(options: { reverse?: boolean; fromCanonical?: string } = {}): string {
  const source = options.fromCanonical
    ? JSON.parse(options.fromCanonical) as Record<string, unknown>
    : ownershipSpec(options.reverse ?? false);
  const canonical = `${JSON.stringify(normalizeSpec(source), null, 2)}\n`;
  const repeated = `${JSON.stringify(normalizeSpec(JSON.parse(canonical)), null, 2)}\n`;
  if (canonical !== repeated) throw new Error("ownership specification canonicalization is not idempotent");
  return canonical;
}
