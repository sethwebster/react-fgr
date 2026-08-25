type ArmKind = "control" | "candidate" | "predecessor" | "reference" | "composed-reference";
export const EXPECTED_OUTCOMES = [
  "pass",
  "empty-ssr",
  "context-failure",
  "context-failure-uncaught",
  "prop-source-failure", // e51c563: ordered client-only turn with #80/#81.
  "server-prop-source-failure", // c744187: the same turn after server rendering and hydration.
  "renderable-failure",
] as const;

export type ExpectedOutcome = (typeof EXPECTED_OUTCOMES)[number];

export interface PackageOverlay {
  path: string;
  sha256: string;
  sourceCommit: string;
}

export interface ChatbotArm {
  id: string;
  kind: ArmKind;
  expected: ExpectedOutcome;
  reactFgr: "0" | "1";
  /** Immutable comparison/baseline commits; `packageCommit` is the checkout this arm executes. */
  references: string[];
  consumerPackageSha256: string;
  consumerLockSha256: string;
  packageCommit: string;
  packageOverlays: PackageOverlay[];
}

export interface ChatbotArmManifest {
  schemaVersion: 1;
  consumer: {
    repo: string;
    commit: string;
    configPath: string;
    configSha256: string;
    versions: { ai: string; next: string; react: string; "react-dom": string };
    allowedChanges: string[];
  };
  determinism: { path: string; sha256: string };
  commands: {
    consumer: string;
    config: string;
    package: string;
    overlay: string;
    build: string;
    install: string;
    run: string;
  };
  arms: ChatbotArm[];
}

export interface ChatbotRunResult {
  schemaVersion: 1;
  arm: string;
  expected: ExpectedOutcome;
  inputIdentity: string;
  normalizedInputsSha256: string;
  provenance: {
    consumerCommit: string;
    configSha256: string;
    consumerPackageSha256: string;
    consumerLockSha256: string;
    versions: { ai: string; next: string; react: string; "react-dom": string };
    determinismSha256: string;
    reactFgr: "0" | "1";
    packageCommit: string;
    packageOverlays: PackageOverlay[];
    coreArtifactsSha256: string;
    nextArtifactsSha256: string;
  };
  server: {
    status: number;
    path: string;
    chatRoute: boolean;
    bytes: number;
    canonicalSha256: string;
    semanticSha256: string;
    emptySlotSignature: string[];
    inputInServerHtml: boolean;
  };
  browser: {
    input: boolean;
    promptSubmitted: boolean;
    promptObserved: boolean;
    weather: boolean;
    weatherInitiallyAbsent: boolean;
    promptBeforeWeather: boolean;
    errorObserved: boolean;
    errorAfterWeather: boolean;
    contextFailure: boolean;
    errors: string[];
    errorPage: boolean;
  };
}

export interface ChatbotArmResults {
  schemaVersion: 1;
  consumer: { repo: string; commit: string; configSha256: string };
  inputIdentity: string;
  arms: Array<{ kind: ArmKind; references: string[]; run: ChatbotRunResult }>;
  repeatEvidence: Array<{
    arm: string;
    runs: Array<{
      provenance: Pick<ChatbotRunResult["provenance"], "consumerLockSha256" | "packageCommit" | "coreArtifactsSha256" | "nextArtifactsSha256">;
      server: ChatbotRunResult["server"];
      browser: ChatbotRunResult["browser"];
    }>;
  }>;
}

interface ChatbotBuildArm {
  reactFgr: "0" | "1";
  compiled: boolean;
  typechecked: boolean;
  outcome: "pass" | "baseline-failure";
  generatedRoutes?: number;
  error?: string;
}

export interface ChatbotBuildResults {
  schemaVersion: 1;
  consumerCommit: string;
  packageCommit: string;
  configSha256: string;
  consumerLockSha256: string;
  coreArtifactsSha256: string;
  nextArtifactsSha256: string;
  turbopack: { candidate: ChatbotBuildArm; control: ChatbotBuildArm };
  webpack: { candidate: ChatbotBuildArm; control: ChatbotBuildArm };
}

const byCodeUnit = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

function record(value: unknown, keys: string[], label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  const actual = Object.keys(value).sort(byCodeUnit);
  const expected = [...keys].sort(byCodeUnit);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label} keys must be exactly ${expected.join(", ")}`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${label} must be a non-empty string`);
  return value;
}

function sha(value: unknown, length: 40 | 64, label: string): string {
  const result = text(value, label);
  if (!new RegExp(`^[0-9a-f]{${length}}$`).test(result)) throw new Error(`${label} must be a ${length}-digit lowercase hex digest`);
  return result;
}

function bool(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${label} must be boolean`);
  return value;
}

function integer(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`${label} must be a non-negative safe integer`);
  return value as number;
}

function reactFgr(value: unknown, label: string): "0" | "1" {
  if (value !== "0" && value !== "1") throw new Error(`${label} must be 0 or 1`);
  return value;
}

function strings(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  return value.map((item, index) => text(item, `${label}[${index}]`));
}

function overlay(value: unknown, label: string): PackageOverlay {
  const item = record(value, ["path", "sha256", "sourceCommit"], label);
  return {
    path: text(item.path, `${label}.path`),
    sha256: sha(item.sha256, 64, `${label}.sha256`),
    sourceCommit: sha(item.sourceCommit, 40, `${label}.sourceCommit`),
  };
}

function overlays(value: unknown, label: string): PackageOverlay[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  return value.map((item, index) => overlay(item, `${label}[${index}]`));
}

function same(left: unknown, right: unknown, label: string): void {
  if (JSON.stringify(left) !== JSON.stringify(right)) throw new Error(`${label} does not match the arm manifest`);
}

export function validateChatbotArmManifest(value: unknown): ChatbotArmManifest {
  const root = record(value, ["schemaVersion", "consumer", "determinism", "commands", "arms"], "arm manifest");
  if (root.schemaVersion !== 1) throw new Error("arm manifest schemaVersion must be 1");
  const consumer = record(root.consumer, ["repo", "commit", "configPath", "configSha256", "versions", "allowedChanges"], "arm manifest consumer");
  const versions = record(consumer.versions, ["ai", "next", "react", "react-dom"], "arm manifest consumer versions");
  const determinism = record(root.determinism, ["path", "sha256"], "arm manifest determinism");
  const commands = record(root.commands, ["consumer", "config", "package", "overlay", "build", "install", "run"], "arm manifest commands");
  if (!Array.isArray(root.arms)) throw new Error("arm manifest arms must be an array");
  const ids = new Set<string>();
  const arms = root.arms.map((value, index) => {
    const item = record(value, ["id", "kind", "expected", "reactFgr", "references", "consumerPackageSha256", "consumerLockSha256", "packageCommit", "packageOverlays"], `arm manifest arms[${index}]`);
    const id = text(item.id, `arm manifest arms[${index}].id`);
    if (ids.has(id)) throw new Error(`duplicate arm ${id}`);
    ids.add(id);
    if (!(["control", "candidate", "predecessor", "reference", "composed-reference"] as unknown[]).includes(item.kind)) throw new Error(`${id} has unknown kind`);
    if (!(EXPECTED_OUTCOMES as readonly unknown[]).includes(item.expected)) throw new Error(`${id} has unknown expected outcome`);
    if (item.reactFgr !== "0" && item.reactFgr !== "1") throw new Error(`${id} has unknown REACT_FGR mode`);
    return {
      id,
      kind: item.kind as ArmKind,
      expected: item.expected as ExpectedOutcome,
      reactFgr: item.reactFgr as "0" | "1",
      references: strings(item.references, `${id}.references`),
      consumerPackageSha256: sha(item.consumerPackageSha256, 64, `${id}.consumerPackageSha256`),
      consumerLockSha256: sha(item.consumerLockSha256, 64, `${id}.consumerLockSha256`),
      packageCommit: sha(item.packageCommit, 40, `${id}.packageCommit`),
      packageOverlays: overlays(item.packageOverlays, `${id}.packageOverlays`),
    };
  });
  const requiredIds = ["active-candidate", "phase6-predecessor-control", "react-control", "reference-50", "reference-50-plus-60", "reference-60"];
  same([...ids].sort(byCodeUnit), requiredIds, "arm manifest arm set");
  return {
    schemaVersion: 1,
    consumer: {
      repo: text(consumer.repo, "arm manifest consumer.repo"),
      commit: sha(consumer.commit, 40, "arm manifest consumer.commit"),
      configPath: text(consumer.configPath, "arm manifest consumer.configPath"),
      configSha256: sha(consumer.configSha256, 64, "arm manifest consumer.configSha256"),
      versions: {
        ai: text(versions.ai, "arm manifest consumer versions.ai"),
        next: text(versions.next, "arm manifest consumer versions.next"),
        react: text(versions.react, "arm manifest consumer versions.react"),
        "react-dom": text(versions["react-dom"], "arm manifest consumer versions.react-dom"),
      },
      allowedChanges: strings(consumer.allowedChanges, "arm manifest consumer.allowedChanges"),
    },
    determinism: {
      path: text(determinism.path, "arm manifest determinism.path"),
      sha256: sha(determinism.sha256, 64, "arm manifest determinism.sha256"),
    },
    commands: {
      consumer: text(commands.consumer, "arm manifest commands.consumer"),
      config: text(commands.config, "arm manifest commands.config"),
      package: text(commands.package, "arm manifest commands.package"),
      overlay: text(commands.overlay, "arm manifest commands.overlay"),
      build: text(commands.build, "arm manifest commands.build"),
      install: text(commands.install, "arm manifest commands.install"),
      run: text(commands.run, "arm manifest commands.run"),
    },
    arms,
  };
}

function buildArm(value: unknown, label: string): ChatbotBuildArm {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  const raw = value as Record<string, unknown>;
  const outcome = raw.outcome;
  if (outcome !== "pass" && outcome !== "baseline-failure") {
    throw new Error(`${label}.outcome is invalid`);
  }
  const hasRoutes = "generatedRoutes" in raw;
  const keys = [
    "reactFgr",
    "compiled",
    "typechecked",
    "outcome",
    ...(hasRoutes ? ["generatedRoutes"] : []),
    ...(outcome === "baseline-failure" ? ["error"] : []),
  ];
  const item = record(value, keys, label);
  const result: ChatbotBuildArm = {
    reactFgr: reactFgr(item.reactFgr, `${label}.reactFgr`),
    compiled: bool(item.compiled, `${label}.compiled`),
    typechecked: bool(item.typechecked, `${label}.typechecked`),
    outcome,
    ...(hasRoutes ? { generatedRoutes: integer(item.generatedRoutes, `${label}.generatedRoutes`) } : {}),
    ...(outcome === "baseline-failure" ? { error: text(item.error, `${label}.error`) } : {}),
  };
  if (outcome === "pass" && (!result.compiled || !result.typechecked)) {
    throw new Error(`${label} cannot pass without compile and typecheck`);
  }
  return result;
}

export function validateChatbotBuildResults(value: unknown, active: ChatbotRunResult): ChatbotBuildResults {
  const root = record(value, [
    "schemaVersion",
    "consumerCommit",
    "packageCommit",
    "configSha256",
    "consumerLockSha256",
    "coreArtifactsSha256",
    "nextArtifactsSha256",
    "turbopack",
    "webpack",
  ], "chatbot build results");
  if (root.schemaVersion !== 1) throw new Error("chatbot build results schemaVersion must be 1");
  const turbopackArms = record(root.turbopack, ["candidate", "control"], "chatbot build results turbopack");
  const webpackArms = record(root.webpack, ["candidate", "control"], "chatbot build results webpack");
  const turbopack = {
    candidate: buildArm(turbopackArms.candidate, "chatbot build results turbopack.candidate"),
    control: buildArm(turbopackArms.control, "chatbot build results turbopack.control"),
  };
  const webpack = {
    candidate: buildArm(webpackArms.candidate, "chatbot build results webpack.candidate"),
    control: buildArm(webpackArms.control, "chatbot build results webpack.control"),
  };
  const result: ChatbotBuildResults = {
    schemaVersion: 1,
    consumerCommit: sha(root.consumerCommit, 40, "chatbot build results consumerCommit"),
    packageCommit: sha(root.packageCommit, 40, "chatbot build results packageCommit"),
    configSha256: sha(root.configSha256, 64, "chatbot build results configSha256"),
    consumerLockSha256: sha(root.consumerLockSha256, 64, "chatbot build results consumerLockSha256"),
    coreArtifactsSha256: sha(root.coreArtifactsSha256, 64, "chatbot build results coreArtifactsSha256"),
    nextArtifactsSha256: sha(root.nextArtifactsSha256, 64, "chatbot build results nextArtifactsSha256"),
    turbopack,
    webpack,
  };
  same({
    consumerCommit: result.consumerCommit,
    packageCommit: result.packageCommit,
    configSha256: result.configSha256,
    consumerLockSha256: result.consumerLockSha256,
    coreArtifactsSha256: result.coreArtifactsSha256,
    nextArtifactsSha256: result.nextArtifactsSha256,
  }, {
    consumerCommit: active.provenance.consumerCommit,
    packageCommit: active.provenance.packageCommit,
    configSha256: active.provenance.configSha256,
    consumerLockSha256: active.provenance.consumerLockSha256,
    coreArtifactsSha256: active.provenance.coreArtifactsSha256,
    nextArtifactsSha256: active.provenance.nextArtifactsSha256,
  }, "chatbot build results active artifacts");
  for (const [bundler, arms] of Object.entries({ turbopack, webpack })) {
    if (arms.candidate.reactFgr !== "1" || arms.control.reactFgr !== "0") {
      throw new Error(`chatbot build results ${bundler} must bind candidate/control to REACT_FGR=1/0`);
    }
    if (arms.candidate.outcome !== "baseline-failure") continue;
    if (arms.control.outcome !== "baseline-failure") {
      throw new Error(`chatbot build results ${bundler} candidate baseline-failure requires a failing control`);
    }
    same(arms.candidate.error, arms.control.error, `chatbot build results ${bundler} matched error`);
  }
  return result;
}

export function validateChatbotArmResults(value: unknown, manifest: ChatbotArmManifest): ChatbotArmResults {
  const root = record(value, ["schemaVersion", "consumer", "inputIdentity", "arms", "repeatEvidence"], "arm results");
  if (root.schemaVersion !== 1) throw new Error("arm results schemaVersion must be 1");
  const consumer = record(root.consumer, ["repo", "commit", "configSha256"], "arm results consumer");
  const normalizedConsumer = {
    repo: text(consumer.repo, "arm results consumer.repo"),
    commit: sha(consumer.commit, 40, "arm results consumer.commit"),
    configSha256: sha(consumer.configSha256, 64, "arm results consumer.configSha256"),
  };
  same(normalizedConsumer, {
    repo: manifest.consumer.repo,
    commit: manifest.consumer.commit,
    configSha256: manifest.consumer.configSha256,
  }, "arm results consumer");
  const inputIdentity = text(root.inputIdentity, "arm results inputIdentity");
  if (!/^sha256:[0-9a-f]{64}$/.test(inputIdentity)) throw new Error("arm results inputIdentity must be a SHA-256 identity");
  if (!Array.isArray(root.arms)) throw new Error("arm results arms must be an array");
  const ids = new Set<string>();
  const arms = root.arms.map((value, index) => {
    const artifact = record(value, ["kind", "references", "run"], `arm results arms[${index}]`);
    const run = record(artifact.run, ["schemaVersion", "arm", "expected", "inputIdentity", "normalizedInputsSha256", "provenance", "server", "browser"], `arm results arms[${index}].run`);
    if (run.schemaVersion !== 1) throw new Error(`arm results arms[${index}].run schemaVersion must be 1`);
    const id = text(run.arm, `arm results arms[${index}].run.arm`);
    if (ids.has(id)) throw new Error(`duplicate arm result ${id}`);
    ids.add(id);
    const expectedArm = manifest.arms.find((arm) => arm.id === id);
    if (!expectedArm) throw new Error(`unknown arm result ${id}`);
    const provenance = record(run.provenance, ["consumerCommit", "configSha256", "consumerPackageSha256", "consumerLockSha256", "versions", "determinismSha256", "reactFgr", "packageCommit", "packageOverlays", "coreArtifactsSha256", "nextArtifactsSha256"], `${id}.provenance`);
    const provenanceVersions = record(provenance.versions, ["ai", "next", "react", "react-dom"], `${id}.provenance.versions`);
    const server = record(run.server, ["status", "path", "chatRoute", "bytes", "canonicalSha256", "semanticSha256", "emptySlotSignature", "inputInServerHtml"], `${id}.server`);
    const browser = record(run.browser, ["input", "promptSubmitted", "promptObserved", "weather", "weatherInitiallyAbsent", "promptBeforeWeather", "errorObserved", "errorAfterWeather", "contextFailure", "errors", "errorPage"], `${id}.browser`);
    const result: ChatbotRunResult = {
      schemaVersion: 1,
      arm: id,
      expected: text(run.expected, `${id}.expected`) as ExpectedOutcome,
      inputIdentity: text(run.inputIdentity, `${id}.inputIdentity`),
      normalizedInputsSha256: sha(run.normalizedInputsSha256, 64, `${id}.normalizedInputsSha256`),
      provenance: {
        consumerCommit: sha(provenance.consumerCommit, 40, `${id}.provenance.consumerCommit`),
        configSha256: sha(provenance.configSha256, 64, `${id}.provenance.configSha256`),
        consumerPackageSha256: sha(provenance.consumerPackageSha256, 64, `${id}.provenance.consumerPackageSha256`),
        consumerLockSha256: sha(provenance.consumerLockSha256, 64, `${id}.provenance.consumerLockSha256`),
        versions: {
          ai: text(provenanceVersions.ai, `${id}.provenance.versions.ai`),
          next: text(provenanceVersions.next, `${id}.provenance.versions.next`),
          react: text(provenanceVersions.react, `${id}.provenance.versions.react`),
          "react-dom": text(provenanceVersions["react-dom"], `${id}.provenance.versions.react-dom`),
        },
        determinismSha256: sha(provenance.determinismSha256, 64, `${id}.provenance.determinismSha256`),
        reactFgr: provenance.reactFgr === "0" || provenance.reactFgr === "1" ? provenance.reactFgr : (() => { throw new Error(`${id}.provenance.reactFgr is invalid`); })(),
        packageCommit: sha(provenance.packageCommit, 40, `${id}.provenance.packageCommit`),
        packageOverlays: overlays(provenance.packageOverlays, `${id}.provenance.packageOverlays`),
        coreArtifactsSha256: sha(provenance.coreArtifactsSha256, 64, `${id}.provenance.coreArtifactsSha256`),
        nextArtifactsSha256: sha(provenance.nextArtifactsSha256, 64, `${id}.provenance.nextArtifactsSha256`),
      },
      server: {
        status: integer(server.status, `${id}.server.status`),
        path: text(server.path, `${id}.server.path`),
        chatRoute: bool(server.chatRoute, `${id}.server.chatRoute`),
        bytes: integer(server.bytes, `${id}.server.bytes`),
        canonicalSha256: sha(server.canonicalSha256, 64, `${id}.server.canonicalSha256`),
        semanticSha256: sha(server.semanticSha256, 64, `${id}.server.semanticSha256`),
        emptySlotSignature: strings(server.emptySlotSignature, `${id}.server.emptySlotSignature`),
        inputInServerHtml: bool(server.inputInServerHtml, `${id}.server.inputInServerHtml`),
      },
      browser: {
        input: bool(browser.input, `${id}.browser.input`),
        promptSubmitted: bool(browser.promptSubmitted, `${id}.browser.promptSubmitted`),
        promptObserved: bool(browser.promptObserved, `${id}.browser.promptObserved`),
        weather: bool(browser.weather, `${id}.browser.weather`),
        weatherInitiallyAbsent: bool(browser.weatherInitiallyAbsent, `${id}.browser.weatherInitiallyAbsent`),
        promptBeforeWeather: bool(browser.promptBeforeWeather, `${id}.browser.promptBeforeWeather`),
        errorObserved: bool(browser.errorObserved, `${id}.browser.errorObserved`),
        errorAfterWeather: bool(browser.errorAfterWeather, `${id}.browser.errorAfterWeather`),
        contextFailure: bool(browser.contextFailure, `${id}.browser.contextFailure`),
        errors: strings(browser.errors, `${id}.browser.errors`),
        errorPage: bool(browser.errorPage, `${id}.browser.errorPage`),
      },
    };
    same(artifact.kind, expectedArm.kind, `${id}.kind`);
    same(strings(artifact.references, `${id}.references`), expectedArm.references, `${id}.references`);
    same(result.expected, expectedArm.expected, `${id}.expected`);
    same(result.inputIdentity, inputIdentity, `${id}.inputIdentity`);
    same(result.provenance, {
      consumerCommit: manifest.consumer.commit,
      configSha256: manifest.consumer.configSha256,
      consumerPackageSha256: expectedArm.consumerPackageSha256,
      consumerLockSha256: expectedArm.consumerLockSha256,
      versions: manifest.consumer.versions,
      determinismSha256: manifest.determinism.sha256,
      reactFgr: expectedArm.reactFgr,
      packageCommit: expectedArm.packageCommit,
      packageOverlays: expectedArm.packageOverlays,
      coreArtifactsSha256: result.provenance.coreArtifactsSha256,
      nextArtifactsSha256: result.provenance.nextArtifactsSha256,
    }, `${id}.provenance`);
    return { kind: expectedArm.kind, references: expectedArm.references, run: result };
  });
  same([...ids].sort(byCodeUnit), manifest.arms.map((arm) => arm.id).sort(byCodeUnit), "arm results arm set");
  if (!Array.isArray(root.repeatEvidence)) throw new Error("arm results repeatEvidence must be an array");
  const repeatIds = new Set<string>();
  const repeatEvidence = root.repeatEvidence.map((value, index) => {
    const item = record(value, ["arm", "runs"], `arm results repeatEvidence[${index}]`);
    const id = text(item.arm, `arm results repeatEvidence[${index}].arm`);
    if (repeatIds.has(id)) throw new Error(`duplicate repeat evidence ${id}`);
    repeatIds.add(id);
    const canonical = arms.find((artifact) => artifact.run.arm === id)?.run;
    if (!canonical) throw new Error(`unknown repeat evidence ${id}`);
    if (!Array.isArray(item.runs) || item.runs.length !== 2) throw new Error(`${id}.repeatEvidence must contain exactly two runs`);
    const runs = item.runs.map((value, runIndex) => {
      const observation = record(value, ["provenance", "server", "browser"], `${id}.repeatEvidence.runs[${runIndex}]`);
      const provenance = record(observation.provenance, ["consumerLockSha256", "packageCommit", "coreArtifactsSha256", "nextArtifactsSha256"], `${id}.repeatEvidence.runs[${runIndex}].provenance`);
      const canonicalProvenance = {
        consumerLockSha256: canonical.provenance.consumerLockSha256,
        packageCommit: canonical.provenance.packageCommit,
        coreArtifactsSha256: canonical.provenance.coreArtifactsSha256,
        nextArtifactsSha256: canonical.provenance.nextArtifactsSha256,
      };
      const observedProvenance = {
        consumerLockSha256: sha(provenance.consumerLockSha256, 64, `${id}.repeatEvidence.runs[${runIndex}].provenance.consumerLockSha256`),
        packageCommit: sha(provenance.packageCommit, 40, `${id}.repeatEvidence.runs[${runIndex}].provenance.packageCommit`),
        coreArtifactsSha256: sha(provenance.coreArtifactsSha256, 64, `${id}.repeatEvidence.runs[${runIndex}].provenance.coreArtifactsSha256`),
        nextArtifactsSha256: sha(provenance.nextArtifactsSha256, 64, `${id}.repeatEvidence.runs[${runIndex}].provenance.nextArtifactsSha256`),
      };
      same(observedProvenance, canonicalProvenance, `${id}.repeatEvidence.runs[${runIndex}] provenance`);
      const server = record(observation.server, ["status", "path", "chatRoute", "bytes", "canonicalSha256", "semanticSha256", "emptySlotSignature", "inputInServerHtml"], `${id}.repeatEvidence.runs[${runIndex}].server`);
      const browser = record(observation.browser, ["input", "promptSubmitted", "promptObserved", "weather", "weatherInitiallyAbsent", "promptBeforeWeather", "errorObserved", "errorAfterWeather", "contextFailure", "errors", "errorPage"], `${id}.repeatEvidence.runs[${runIndex}].browser`);
      const run = {
        provenance: observedProvenance,
        server: {
          status: integer(server.status, `${id}.repeatEvidence.runs[${runIndex}].server.status`),
          path: text(server.path, `${id}.repeatEvidence.runs[${runIndex}].server.path`),
          chatRoute: bool(server.chatRoute, `${id}.repeatEvidence.runs[${runIndex}].server.chatRoute`),
          bytes: integer(server.bytes, `${id}.repeatEvidence.runs[${runIndex}].server.bytes`),
          canonicalSha256: sha(server.canonicalSha256, 64, `${id}.repeatEvidence.runs[${runIndex}].server.canonicalSha256`),
          semanticSha256: sha(server.semanticSha256, 64, `${id}.repeatEvidence.runs[${runIndex}].server.semanticSha256`),
          emptySlotSignature: strings(server.emptySlotSignature, `${id}.repeatEvidence.runs[${runIndex}].server.emptySlotSignature`),
          inputInServerHtml: bool(server.inputInServerHtml, `${id}.repeatEvidence.runs[${runIndex}].server.inputInServerHtml`),
        },
        browser: {
          input: bool(browser.input, `${id}.repeatEvidence.runs[${runIndex}].browser.input`),
          promptSubmitted: bool(browser.promptSubmitted, `${id}.repeatEvidence.runs[${runIndex}].browser.promptSubmitted`),
          promptObserved: bool(browser.promptObserved, `${id}.repeatEvidence.runs[${runIndex}].browser.promptObserved`),
          weather: bool(browser.weather, `${id}.repeatEvidence.runs[${runIndex}].browser.weather`),
          weatherInitiallyAbsent: bool(browser.weatherInitiallyAbsent, `${id}.repeatEvidence.runs[${runIndex}].browser.weatherInitiallyAbsent`),
          promptBeforeWeather: bool(browser.promptBeforeWeather, `${id}.repeatEvidence.runs[${runIndex}].browser.promptBeforeWeather`),
          errorObserved: bool(browser.errorObserved, `${id}.repeatEvidence.runs[${runIndex}].browser.errorObserved`),
          errorAfterWeather: bool(browser.errorAfterWeather, `${id}.repeatEvidence.runs[${runIndex}].browser.errorAfterWeather`),
          contextFailure: bool(browser.contextFailure, `${id}.repeatEvidence.runs[${runIndex}].browser.contextFailure`),
          errors: strings(browser.errors, `${id}.repeatEvidence.runs[${runIndex}].browser.errors`),
          errorPage: bool(browser.errorPage, `${id}.repeatEvidence.runs[${runIndex}].browser.errorPage`),
        },
      };
      const { bytes: _canonicalBytes, canonicalSha256: _canonicalHash, ...canonicalStableServer } = canonical.server;
      const { bytes: _observedBytes, canonicalSha256: _observedHash, ...observedStableServer } = run.server;
      same(
        { server: observedStableServer, browser: run.browser },
        { server: canonicalStableServer, browser: canonical.browser },
        `${id}.repeatEvidence.runs[${runIndex}] stable fields`,
      );
      return run;
    });
    same(runs[0], {
      provenance: {
        consumerLockSha256: canonical.provenance.consumerLockSha256,
        packageCommit: canonical.provenance.packageCommit,
        coreArtifactsSha256: canonical.provenance.coreArtifactsSha256,
        nextArtifactsSha256: canonical.provenance.nextArtifactsSha256,
      },
      server: canonical.server,
      browser: canonical.browser,
    }, `${id}.repeatEvidence canonical observation`);
    return { arm: id, runs };
  });
  same([...repeatIds].sort(byCodeUnit), ["active-candidate", "phase6-predecessor-control"], "arm results repeat evidence set");
  return { schemaVersion: 1, consumer: normalizedConsumer, inputIdentity, arms, repeatEvidence };
}
