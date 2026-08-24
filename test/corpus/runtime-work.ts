export type Observation<T> =
  | { status: "observed"; value: T }
  | { status: "unavailable" | "unsupported" | "invalid"; reason: string };

export type ExecutionOwner = "react" | "compiled";

export type CrossingStrategy =
  | "direct"
  | "reactive-input"
  | "bridge"
  | "island"
  | "react-slot"
  | "context-adapter"
  | "callback-adapter"
  | "refusal";

export interface DomMutationCounts {
  attributes: number;
  characterData: number;
  childList: number;
}

export interface CompatibilityDecision {
  decision: string;
  edge: string;
  owner: ExecutionOwner;
  strategy: CrossingStrategy;
  causes: string[];
}

export interface RuntimeWorkReport {
  schemaVersion: 1;
  arm: string;
  fixture: string;
  trace: string;
  recordedInputs: string;
  reactComponentEntries: Observation<Record<string, number>>;
  compiledSetupEntries: Observation<Record<string, number>>;
  compiledReactiveRecomputations: Observation<number>;
  domMutations: Observation<Record<ExecutionOwner, DomMutationCounts>>;
  domMutationObserverTotal: Observation<DomMutationCounts>;
  bridges: Observation<number>;
  islands: Observation<number>;
  maximumAlternatingOwnershipDepth: Observation<number>;
  hostOwnershipTransitions: Observation<number>;
  retainedDomNodeIdentity: Observation<{ retained: string[]; replaced: string[] }>;
  hydrationRecoverableErrors: Observation<number>;
  compatibilityDecisions: Observation<CompatibilityDecision[]>;
  shippedBytes: Observation<{
    reactRuntime: number;
    compiledRuntime: number;
    adapters: Record<string, number>;
    application: number;
    total: number;
  }>;
}

export const observed = <T>(value: T): Observation<T> => ({ status: "observed", value });

export const unavailable = <T = never>(reason: string): Observation<T> => ({ status: "unavailable", reason });

export const unsupported = <T = never>(reason: string): Observation<T> => ({ status: "unsupported", reason });

export const invalid = <T = never>(reason: string): Observation<T> => ({ status: "invalid", reason });

const REQUIRED_FIELDS = [
  "schemaVersion",
  "arm",
  "fixture",
  "trace",
  "recordedInputs",
  "reactComponentEntries",
  "compiledSetupEntries",
  "compiledReactiveRecomputations",
  "domMutations",
  "domMutationObserverTotal",
  "bridges",
  "islands",
  "maximumAlternatingOwnershipDepth",
  "hostOwnershipTransitions",
  "retainedDomNodeIdentity",
  "hydrationRecoverableErrors",
  "compatibilityDecisions",
  "shippedBytes",
] as const;

const OBSERVATION_FIELDS = [
  "reactComponentEntries",
  "compiledSetupEntries",
  "compiledReactiveRecomputations",
  "domMutations",
  "domMutationObserverTotal",
  "bridges",
  "islands",
  "maximumAlternatingOwnershipDepth",
  "hostOwnershipTransitions",
  "retainedDomNodeIdentity",
  "hydrationRecoverableErrors",
  "compatibilityDecisions",
  "shippedBytes",
] as const;

export type WorkObservationField = (typeof OBSERVATION_FIELDS)[number];

const byCodeUnit = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function nonBlank(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${label} must be a non-blank string`);
  return value;
}

function count(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`${label} must be a non-negative integer`);
  return value as number;
}

function observation(value: unknown, label: string): Observation<unknown> {
  const candidate = record(value, label);
  if (candidate.status === "observed") {
    if (!("value" in candidate)) throw new Error(`${label} observed observation requires a value`);
    return candidate as { status: "observed"; value: unknown };
  }
  if (candidate.status === "unavailable" || candidate.status === "unsupported" || candidate.status === "invalid") {
    const reason = candidate.reason;
    if (typeof reason !== "string" || reason.trim() === "") {
      throw new Error(`${label} ${candidate.status} observation requires a reason`);
    }
    return { status: candidate.status, reason };
  }
  throw new Error(`${label} has an unknown observation status`);
}

function mapCounts(value: unknown, label: string): Record<string, number> {
  const entries = Object.entries(record(value, label))
    .map(([name, value]) => {
      const checkedName = nonBlank(name, `${label} name`);
      const numeric = Number(checkedName);
      if (
        Number.isInteger(numeric) &&
        numeric >= 0 &&
        numeric < 2 ** 32 - 1 &&
        String(numeric) === checkedName
      ) {
        throw new Error(`${label} key ${checkedName} must not be an integer index`);
      }
      return [checkedName, count(value, `${label}.${checkedName}`)] as const;
    })
    .sort(([left], [right]) => byCodeUnit(left, right));
  return Object.fromEntries(entries);
}

function canonicalObservation<T>(
  value: unknown,
  label: string,
  normalize: (observedValue: unknown) => T,
): Observation<T> {
  const checked = observation(value, label);
  if (checked.status !== "observed") return checked;
  return observed(normalize(checked.value));
}

function mutationCounts(value: unknown, label: string): DomMutationCounts {
  const counts = record(value, label);
  return {
    attributes: count(counts.attributes, `${label}.attributes`),
    characterData: count(counts.characterData, `${label}.characterData`),
    childList: count(counts.childList, `${label}.childList`),
  };
}

function denseArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index)) throw new Error(`${label} must not be sparse`);
  }
  return value;
}

function stringSet(value: unknown, label: string): string[] {
  const values = denseArray(value, label);
  return [...new Set(values.map((item, index) => nonBlank(item, `${label}[${index}]`)))].sort(byCodeUnit);
}

function decisions(value: unknown): CompatibilityDecision[] {
  const values = denseArray(value, "compatibilityDecisions");
  const seen = new Set<string>();
  const normalized = values.map((item, index) => {
    const decision = record(item, `compatibilityDecisions[${index}]`);
    const id = nonBlank(decision.decision, `compatibilityDecisions[${index}].decision`);
    if (seen.has(id)) throw new Error(`duplicate compatibility decision ${id}`);
    seen.add(id);
    const owner = decision.owner;
    if (owner !== "react" && owner !== "compiled") throw new Error(`${id} has an unknown execution owner`);
    const strategy = decision.strategy;
    if (
      strategy !== "direct" &&
      strategy !== "reactive-input" &&
      strategy !== "bridge" &&
      strategy !== "island" &&
      strategy !== "react-slot" &&
      strategy !== "context-adapter" &&
      strategy !== "callback-adapter" &&
      strategy !== "refusal"
    ) {
      throw new Error(`${id} has an unknown crossing strategy`);
    }
    const causes = stringSet(decision.causes, `${id}.causes`);
    if (causes.length === 0) throw new Error(`${id} requires at least one cause`);
    return {
      decision: id,
      edge: nonBlank(decision.edge, `${id}.edge`),
      owner,
      strategy,
      causes,
    } satisfies CompatibilityDecision;
  });
  return normalized.sort((left, right) => byCodeUnit(left.decision, right.decision));
}

function canonicalReport(input: unknown): RuntimeWorkReport {
  const report = record(input, "runtime-work report");
  for (const field of REQUIRED_FIELDS) {
    if (!(field in report)) throw new Error(`runtime-work report is missing ${field}`);
  }
  if (report.schemaVersion !== 1) throw new Error("runtime-work report has an unsupported schemaVersion");

  return {
    schemaVersion: 1,
    arm: nonBlank(report.arm, "arm"),
    fixture: nonBlank(report.fixture, "fixture"),
    trace: nonBlank(report.trace, "trace"),
    recordedInputs: nonBlank(report.recordedInputs, "recordedInputs"),
    reactComponentEntries: canonicalObservation(report.reactComponentEntries, "reactComponentEntries", (value) =>
      mapCounts(value, "reactComponentEntries"),
    ),
    compiledSetupEntries: canonicalObservation(report.compiledSetupEntries, "compiledSetupEntries", (value) =>
      mapCounts(value, "compiledSetupEntries"),
    ),
    compiledReactiveRecomputations: canonicalObservation(
      report.compiledReactiveRecomputations,
      "compiledReactiveRecomputations",
      (value) => count(value, "compiledReactiveRecomputations"),
    ),
    domMutations: canonicalObservation(report.domMutations, "domMutations", (value) => {
      const owners = record(value, "domMutations");
      return {
        react: mutationCounts(owners.react, "domMutations.react"),
        compiled: mutationCounts(owners.compiled, "domMutations.compiled"),
      };
    }),
    domMutationObserverTotal: canonicalObservation(
      report.domMutationObserverTotal,
      "domMutationObserverTotal",
      (value) => mutationCounts(value, "domMutationObserverTotal"),
    ),
    bridges: canonicalObservation(report.bridges, "bridges", (value) => count(value, "bridges")),
    islands: canonicalObservation(report.islands, "islands", (value) => count(value, "islands")),
    maximumAlternatingOwnershipDepth: canonicalObservation(
      report.maximumAlternatingOwnershipDepth,
      "maximumAlternatingOwnershipDepth",
      (value) => count(value, "maximumAlternatingOwnershipDepth"),
    ),
    hostOwnershipTransitions: canonicalObservation(
      report.hostOwnershipTransitions,
      "hostOwnershipTransitions",
      (value) => count(value, "hostOwnershipTransitions"),
    ),
    retainedDomNodeIdentity: canonicalObservation(report.retainedDomNodeIdentity, "retainedDomNodeIdentity", (value) => {
      const identities = record(value, "retainedDomNodeIdentity");
      const retained = stringSet(identities.retained, "retainedDomNodeIdentity.retained");
      const replaced = stringSet(identities.replaced, "retainedDomNodeIdentity.replaced");
      const replacedSet = new Set(replaced);
      const contradiction = retained.find((name) => replacedSet.has(name));
      if (contradiction) throw new Error(`identity probe ${contradiction} is both retained and replaced`);
      return {
        retained,
        replaced,
      };
    }),
    hydrationRecoverableErrors: canonicalObservation(
      report.hydrationRecoverableErrors,
      "hydrationRecoverableErrors",
      (value) => count(value, "hydrationRecoverableErrors"),
    ),
    compatibilityDecisions: canonicalObservation(report.compatibilityDecisions, "compatibilityDecisions", decisions),
    shippedBytes: canonicalObservation(report.shippedBytes, "shippedBytes", (value) => {
      const bytes = record(value, "shippedBytes");
      const reactRuntime = count(bytes.reactRuntime, "shippedBytes.reactRuntime");
      const compiledRuntime = count(bytes.compiledRuntime, "shippedBytes.compiledRuntime");
      const adapters = mapCounts(bytes.adapters, "shippedBytes.adapters");
      const application = count(bytes.application, "shippedBytes.application");
      const total = count(bytes.total, "shippedBytes.total");
      const partitionTotal = reactRuntime + compiledRuntime + application + Object.values(adapters).reduce((sum, size) => sum + size, 0);
      if (total !== partitionTotal) throw new Error("shippedBytes.total must equal its partitions");
      return { reactRuntime, compiledRuntime, adapters, application, total };
    }),
  };
}

/** Produces the byte-stable JSON artifact compared across corpus arms and repeated runs. */
export function canonicalRuntimeWorkReport(input: unknown): string {
  const canonical = stringifyCanonicalReport(canonicalReport(input));
  const repeated = stringifyCanonicalReport(canonicalReport(JSON.parse(canonical)));
  if (canonical !== repeated) throw new Error("runtime-work report canonicalization is not idempotent");
  return canonical;
}

function stringifyCanonicalReport(report: RuntimeWorkReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

export interface RuntimeWorkComparisonOptions {
  /** Fields this fixture's exit gate requires the collector to have observed. */
  requiredObserved: WorkObservationField[];
}

function mutationTotalsMatch(
  attributed: Record<ExecutionOwner, DomMutationCounts>,
  observedTotal: DomMutationCounts,
): boolean {
  for (const field of ["attributes", "characterData", "childList"] as const) {
    if (attributed.react[field] + attributed.compiled[field] !== observedTotal[field]) return false;
  }
  return true;
}

/** Validates the cross-arm and repeat gates that one report cannot establish by itself. */
export function compareRuntimeWorkReports(
  inputs: unknown[],
  options: RuntimeWorkComparisonOptions,
): void {
  if (inputs.length === 0) throw new Error("runtime-work comparison requires at least one report");
  const reports = inputs.map(canonicalReport);
  const [first] = reports;
  const required = new Set(options.requiredObserved);
  if (required.has("domMutations")) required.add("domMutationObserverTotal");

  for (const field of required) {
    if (!OBSERVATION_FIELDS.includes(field)) throw new Error(`unknown required observation ${field}`);
  }

  const repeats = new Map<string, string>();
  for (const report of reports) {
    if (report.fixture !== first.fixture || report.trace !== first.trace) {
      throw new Error("reports do not describe the same fixture and trace");
    }
    if (report.recordedInputs !== first.recordedInputs) {
      throw new Error("reports do not use the same recorded inputs");
    }
    for (const field of required) {
      const value = report[field];
      if (value.status !== "observed") throw new Error(`${report.arm}.${field} is ${value.status}, not observed`);
    }
    if (
      report.domMutations.status === "observed" &&
      report.domMutationObserverTotal.status === "observed" &&
      !mutationTotalsMatch(report.domMutations.value, report.domMutationObserverTotal.value)
    ) {
      throw new Error(`${report.arm} attributed DOM mutations do not match its observer total`);
    }

    const canonical = stringifyCanonicalReport(report);
    const prior = repeats.get(report.arm);
    if (prior !== undefined && prior !== canonical) {
      throw new Error(`repeated ${report.arm} reports are not byte-identical`);
    }
    repeats.set(report.arm, canonical);
  }
}
