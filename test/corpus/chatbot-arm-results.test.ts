// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateChatbotArmManifest, validateChatbotArmResults, validateChatbotBuildResults } from "./chatbot-arm-contract.js";
// Typecheck the executable runner so its outcome dispatch must stay exhaustive.
import type {} from "./chatbot-arm-runner.js";
import { canonicalCorpusRegistry } from "./corpus-registry.js";
import { recordedInputsIdentity } from "./recorded-inputs.js";

const rawResults = JSON.parse(readFileSync(new URL("./fixtures/chatbot-arm-results.json", import.meta.url), "utf8"));
const rawManifest = JSON.parse(readFileSync(new URL("./fixtures/chatbot-arm-manifest.json", import.meta.url), "utf8"));
const rawBuildResults = JSON.parse(readFileSync(new URL("./fixtures/chatbot-build-results.json", import.meta.url), "utf8"));
const manifest = validateChatbotArmManifest(rawManifest);
const results = validateChatbotArmResults(rawResults, manifest);
const corpus = JSON.parse(readFileSync(new URL("./fixtures/corpus.json", import.meta.url), "utf8"));
const recording = JSON.parse(readFileSync(new URL("./fixtures/chatbot-weather.json", import.meta.url), "utf8"));
const foundationLock = JSON.parse(readFileSync(new URL("./fixtures/foundation-lock.json", import.meta.url), "utf8"));
const fileSha256 = (path: string) => createHash("sha256").update(readFileSync(new URL(path, import.meta.url))).digest("hex");
const byId = Object.fromEntries(results.arms.map((artifact) => [artifact.run.arm, artifact]));
const buildResults = validateChatbotBuildResults(rawBuildResults, byId["active-candidate"].run);
const inputIdentity = "sha256:4b8b8da22b5926e18f38c118f6bd2ea7aee9fea71a58dcb8eeab592c041910ac";
const scriptError = "Encountered a script tag while rendering React component. Scripts inside React components are never executed when rendering on the client. Consider using template tag instead (https://developer.mozilla.org/en-US/docs/Web/HTML/Element/template).";
const contextError = "Cannot read properties of undefined (reading 'files')";
const keyWarning = "react-warning:key-special-prop:Bridged";
const propSourceError = "react-fgr: an internal signal source reached the `data-type` prop; a value crossed a compiled seam without being read. This is a react-fgr bug — please report it.";
const renderableError = "Objects are not valid as a React child (found: [object HTMLDivElement]). If you meant to render a collection of children, use an array instead.";
const currentInstallRecipeArms = new Set(["active-candidate", "phase6-predecessor-control"]);

describe("the real chatbot arm characterization", () => {
  it("enforces an exact, duplicate-free result schema bound to the construction manifest", () => {
    const unknown = structuredClone(rawResults);
    unknown.arms[0].run.unreviewed = true;
    expect(() => validateChatbotArmResults(unknown, manifest)).toThrow("run keys must be exactly");

    const duplicate = structuredClone(rawResults);
    duplicate.arms[1].run.arm = duplicate.arms[0].run.arm;
    expect(() => validateChatbotArmResults(duplicate, manifest)).toThrow("duplicate arm result react-control");

    const substituted = structuredClone(rawResults);
    substituted.arms[0].run.provenance.packageCommit = "0".repeat(40);
    expect(() => validateChatbotArmResults(substituted, manifest)).toThrow("react-control.provenance does not match");

    const missing = structuredClone(rawResults);
    missing.arms.pop();
    expect(() => validateChatbotArmResults(missing, manifest)).toThrow("arm results arm set does not match");

    const repeatDrift = structuredClone(rawResults);
    repeatDrift.repeatEvidence[0].runs[1].server.inputInServerHtml = true;
    expect(() => validateChatbotArmResults(repeatDrift, manifest)).toThrow("repeatEvidence.runs[1] stable fields does not match");

    const repeatProvenanceDrift = structuredClone(rawResults);
    repeatProvenanceDrift.repeatEvidence[0].runs[1].provenance.packageCommit = "0".repeat(40);
    expect(() => validateChatbotArmResults(repeatProvenanceDrift, manifest)).toThrow("repeatEvidence.runs[1] provenance does not match");

    const canonicalRepeatDrift = structuredClone(rawResults);
    canonicalRepeatDrift.repeatEvidence[1].runs[0].server.bytes += 1;
    expect(() => validateChatbotArmResults(canonicalRepeatDrift, manifest)).toThrow("repeatEvidence canonical observation does not match");

    const missingRepeat = structuredClone(rawResults);
    missingRepeat.repeatEvidence[0].runs.pop();
    expect(() => validateChatbotArmResults(missingRepeat, manifest)).toThrow("repeatEvidence must contain exactly two runs");
  });

  it("uses one pinned consumer, config, recording, and reproducible arm recipe", () => {
    expect(results.consumer).toEqual({
      repo: "vercel/chatbot",
      commit: "c2f8235e1f3ea903ad8b7f61447c4f74164b5c58",
      configSha256: "e7fce44b838821c4483120ed555e06b9a456e0244344b17a20c9c4761455b9d7",
    });
    expect(results.inputIdentity).toBe(inputIdentity);
    expect(recordedInputsIdentity(recording)).toBe(inputIdentity);
    expect(manifest.commands).toEqual({
      consumer: "gh repo clone vercel/chatbot <consumer-root> && git -C <consumer-root> checkout --detach <consumer-commit>",
      config: "cp test/corpus/fixtures/chatbot-next.config.ts.txt <consumer-root>/next.config.ts",
      package: "git worktree add --detach <package-root> <package-commit>",
      overlay: "git -C <package-root> show <source-commit>:<path> > <package-root>/<path>",
      build: "npm ci --prefix <package-root> && npm run build --prefix <package-root>",
      install: "pnpm --dir <consumer-root> add --save-dev react-fgr@file:<package-root> @react-fgr/next@file:<package-root>/packages/next",
      run: "node_modules/.bin/tsx test/corpus/chatbot-arm-runner.ts <consumer-root> <package-root> <arm-id>",
    });
    for (const { run } of results.arms) {
      expect(run.inputIdentity).toBe(inputIdentity);
      expect(`sha256:${run.normalizedInputsSha256}`).toBe(inputIdentity);
      expect(run.server).toMatchObject({ status: 200, path: "/", chatRoute: true });
      expect(run.provenance).toMatchObject({
        consumerPackageSha256: "5cc3190e7bef9f518ba3b444c2ca419c56614ee23b8a6dc764e6e8bc0cf8a548",
        versions: { ai: "7.0.15", next: "16.2.10", react: "19.2.7", "react-dom": "19.2.7" },
      });
      // Fresh pnpm 10.33 installs normalize to 93c79b for both e51c563 and
      // c744187. The older frozen arms retain their historical 13dc2b identity.
      expect(run.provenance.consumerLockSha256).toBe(
        currentInstallRecipeArms.has(run.arm)
          ? "93c79b9bb0da05e39ae317d52551da1f13b085b3f5ce66f00aac321bedc969fc"
          : "13dc2bf65dcd2caf5ef247efb9a1d7513500ba16bd25bf1a2ef306096916b4f8",
      );
      expect(run.browser.weatherInitiallyAbsent).toBe(true);
    }
  });

  it("passes stock React and preserves every reference failure after a clean build", () => {
    expect(byId["react-control"]).toMatchObject({
      kind: "control",
      references: [],
      run: {
        expected: "pass",
        provenance: { reactFgr: "0", packageCommit: "d8a5a777e2806287fe4dd21c7a0ec7fe04847b92", packageOverlays: [] },
        server: { semanticSha256: "d0652b1b3020ed722e5a3918a7ca1e99049b7c6e1c75f82cc83fdd192e2b5d34", emptySlotSignature: [] },
        browser: { input: true, promptSubmitted: true, promptObserved: true, weather: true, promptBeforeWeather: true, errorObserved: false, errorAfterWeather: false, contextFailure: false, errors: [], errorPage: false },
      },
    });
    expect(byId["reference-50"]).toMatchObject({
      kind: "reference",
      references: ["124dfb588be29f6d5604682f1f800768b0075766"],
      run: {
        expected: "empty-ssr",
        provenance: { reactFgr: "1", packageCommit: "124dfb588be29f6d5604682f1f800768b0075766", packageOverlays: [] },
        server: { semanticSha256: "26b139beea75148da6a19ac80f68ec5400c8b77ebef3386b18da1e8c76e405c6", emptySlotSignature: ["fgr-slot:&:/&"] },
        browser: { input: false, promptSubmitted: false, promptObserved: false, weather: false, promptBeforeWeather: false, errorObserved: false, errorAfterWeather: false, contextFailure: false, errors: [scriptError], errorPage: false },
      },
    });
    expect(byId["reference-60"]).toMatchObject({
      kind: "reference",
      references: ["a14d15241c635eedb2b3dbfdc2ecf815f3511a78"],
      run: {
        expected: "context-failure",
        provenance: { reactFgr: "1", packageCommit: "a14d15241c635eedb2b3dbfdc2ecf815f3511a78", packageOverlays: [] },
        server: { semanticSha256: "d0652b1b3020ed722e5a3918a7ca1e99049b7c6e1c75f82cc83fdd192e2b5d34", emptySlotSignature: [] },
        browser: { input: false, promptSubmitted: false, promptObserved: false, weather: false, promptBeforeWeather: false, errorObserved: true, errorAfterWeather: false, contextFailure: true, errors: [contextError], errorPage: true },
      },
    });
    expect(byId["reference-50-plus-60"]).toMatchObject({
      kind: "composed-reference",
      references: ["124dfb588be29f6d5604682f1f800768b0075766", "a14d15241c635eedb2b3dbfdc2ecf815f3511a78"],
      run: {
        expected: "renderable-failure",
        provenance: {
          reactFgr: "1",
          packageCommit: "a14d15241c635eedb2b3dbfdc2ecf815f3511a78",
          packageOverlays: [{
            path: "packages/next/src/index.ts",
            sha256: "004d3a90dfbefcea5ec81345911a65a6a9a376dc36b6950d8e502ab36734f9e2",
            sourceCommit: "124dfb588be29f6d5604682f1f800768b0075766",
          }],
        },
        server: { semanticSha256: "ea6a61afe40628616b12dbf09540179a30f1c7a543aa02eb8c644f9f28284107", emptySlotSignature: [], inputInServerHtml: true },
        browser: { input: true, promptSubmitted: true, promptObserved: true, weather: true, promptBeforeWeather: true, errorObserved: true, errorAfterWeather: true, contextFailure: false, errors: [renderableError], errorPage: true },
      },
    });
  });

  it("pins the matching-resolution Phase 6 predecessor and active candidate", () => {
    expect(byId["phase6-predecessor-control"]).toMatchObject({
      kind: "predecessor",
      references: [],
      run: {
        expected: "prop-source-failure",
        provenance: {
          reactFgr: "1",
          packageCommit: "e51c5634d4f2d6315cbcdbe0e72657435018aaa5",
          consumerLockSha256: "93c79b9bb0da05e39ae317d52551da1f13b085b3f5ce66f00aac321bedc969fc",
          packageOverlays: [],
          coreArtifactsSha256: "2c5a2b3165c6e9bc87b52a96d44610b63574337e0121b3b57d07084ce928954d",
          nextArtifactsSha256: "91de49d793b2f2d06f54ae3239a0dc0fef2c207deef57d3b9aa4c5204520c247",
        },
        server: { status: 200, path: "/", chatRoute: true, semanticSha256: "ee8deb40da13780a382ff0408c27b7967d806d3b5a91cc2b30094c2fe6689397", emptySlotSignature: [], inputInServerHtml: false },
        browser: { input: true, promptSubmitted: true, promptObserved: true, weather: true, weatherInitiallyAbsent: true, promptBeforeWeather: true, errorObserved: false, errorAfterWeather: false, contextFailure: false, errors: [keyWarning, propSourceError], errorPage: false },
      },
    });
    expect(byId["active-candidate"]).toMatchObject({
      kind: "candidate",
      references: ["d8a5a777e2806287fe4dd21c7a0ec7fe04847b92"],
      run: {
        expected: "server-prop-source-failure",
        provenance: {
          reactFgr: "1",
          packageCommit: "c744187c728ac064d8e910bec0d60755a1acd131",
          packageOverlays: [],
          coreArtifactsSha256: "dced29a6880bb4a5d8f09afcfb89df69a63d357aa92188929388afd951e5a027",
          nextArtifactsSha256: "91de49d793b2f2d06f54ae3239a0dc0fef2c207deef57d3b9aa4c5204520c247",
        },
        server: { status: 200, path: "/", chatRoute: true, semanticSha256: "9aea41a9cf06143b1e128fb97ecce45ff56b2614efb34e8617eaadee0a795375", emptySlotSignature: [], inputInServerHtml: true },
        browser: { input: true, promptSubmitted: true, promptObserved: true, weather: true, weatherInitiallyAbsent: true, promptBeforeWeather: true, errorObserved: false, errorAfterWeather: false, contextFailure: false, errors: [keyWarning, propSourceError], errorPage: false },
      },
    });
    const predecessorProvenance = byId["phase6-predecessor-control"].run.provenance;
    const activeProvenance = byId["active-candidate"].run.provenance;
    const { packageCommit: predecessorCommit, coreArtifactsSha256: predecessorCore, ...predecessorShared } = predecessorProvenance;
    const { packageCommit: activeCommit, coreArtifactsSha256: activeCore, ...activeShared } = activeProvenance;
    expect(predecessorShared).toEqual(activeShared);
    expect(predecessorCommit).not.toBe(activeCommit);
    expect(predecessorCore).not.toBe(activeCore);
    expect(results.repeatEvidence.map((evidence) => evidence.arm).sort()).toEqual([
      "active-candidate",
      "phase6-predecessor-control",
    ]);
    expect(results.repeatEvidence.every((evidence) => evidence.runs.length === 2)).toBe(true);
  });

  it("pins every foundation source and artifact identity", () => {
    expect(createHash("sha256").update(canonicalCorpusRegistry(corpus)).digest("hex")).toBe(foundationLock.corpusSha256);
    expect(foundationLock.packageJsonSha256).toBe(fileSha256("../../package.json"));
    expect(foundationLock.packageLockSha256).toBe(fileSha256("../../package-lock.json"));
    expect(foundationLock.recordedInputsSha256).toBe(inputIdentity.slice("sha256:".length));
    expect(foundationLock.integrationConfigSha256).toBe(fileSha256("./fixtures/chatbot-next.config.ts.txt"));
    expect(foundationLock.runtimeWorkSourceSha256).toBe(fileSha256("./runtime-work.ts"));
    expect(foundationLock.normalizerSourceSha256).toBe(fileSha256("./canonical-artifacts.ts"));
    expect(foundationLock.recordedInputsSourceSha256).toBe(fileSha256("./recorded-inputs.ts"));
    expect(foundationLock.bundleAttributionSourceSha256).toBe(fileSha256("./bundle-attribution.ts"));
    expect(foundationLock.corpusRegistrySourceSha256).toBe(fileSha256("./corpus-registry.ts"));
    expect(foundationLock.chatbotArmContractSha256).toBe(fileSha256("./chatbot-arm-contract.ts"));
    expect(foundationLock.chatbotDeterminismSha256).toBe(fileSha256("./chatbot-determinism.cjs"));
    expect(foundationLock.chatbotArmManifestSha256).toBe(fileSha256("./fixtures/chatbot-arm-manifest.json"));
    expect(foundationLock.chatbotArmResultsSha256).toBe(fileSha256("./fixtures/chatbot-arm-results.json"));
    expect(foundationLock.chatbotArmRunnerSha256).toBe(fileSha256("./chatbot-arm-runner.ts"));
    expect(foundationLock.chatbotArmResultsTestSha256).toBe(fileSha256("./chatbot-arm-results.test.ts"));
    expect(foundationLock.chatbotBuildResultsSha256).toBe(fileSha256("./fixtures/chatbot-build-results.json"));
    expect(foundationLock.referenceCommits).toEqual([
      "124dfb588be29f6d5604682f1f800768b0075766",
      "a14d15241c635eedb2b3dbfdc2ecf815f3511a78",
    ]);
  });

  it("pins the production Turbopack pass and matched webpack baseline", () => {
    expect(buildResults.turbopack.candidate).toMatchObject({ reactFgr: "1", compiled: true, typechecked: true, generatedRoutes: 18, outcome: "pass" });
    expect(buildResults.turbopack.control).toMatchObject({ reactFgr: "0", compiled: true, typechecked: true, generatedRoutes: 18, outcome: "pass" });
    expect(buildResults.webpack.candidate).toMatchObject({ reactFgr: "1", compiled: true, typechecked: false, outcome: "baseline-failure" });
    expect(buildResults.webpack.control).toMatchObject({ reactFgr: "0", compiled: true, typechecked: false, outcome: "baseline-failure" });
    expect(buildResults.webpack.candidate.error).toBe(buildResults.webpack.control.error);
    expect(buildResults.coreArtifactsSha256).toBe(byId["active-candidate"].run.provenance.coreArtifactsSha256);
    expect(buildResults.nextArtifactsSha256).toBe(byId["active-candidate"].run.provenance.nextArtifactsSha256);

    const mismatchedControl = structuredClone(rawBuildResults);
    mismatchedControl.webpack.control.error = "different consumer failure";
    expect(() => validateChatbotBuildResults(mismatchedControl, byId["active-candidate"].run)).toThrow("webpack matched error does not match");

    const invalidOutcome = structuredClone(rawBuildResults);
    invalidOutcome.turbopack.candidate.outcome = "maybe";
    expect(() => validateChatbotBuildResults(invalidOutcome, byId["active-candidate"].run)).toThrow("turbopack.candidate.outcome is invalid");

    const turbopackFailure = structuredClone(rawBuildResults);
    for (const arm of Object.values(turbopackFailure.turbopack) as any[]) {
      arm.outcome = "baseline-failure";
      arm.typechecked = false;
      arm.error = "future Turbopack failure";
      delete arm.generatedRoutes;
    }
    expect(() => validateChatbotBuildResults(turbopackFailure, byId["active-candidate"].run)).not.toThrow();

    const turbopackFailureWithoutControl = structuredClone(turbopackFailure);
    turbopackFailureWithoutControl.turbopack.control.outcome = "pass";
    turbopackFailureWithoutControl.turbopack.control.typechecked = true;
    delete turbopackFailureWithoutControl.turbopack.control.error;
    expect(() => validateChatbotBuildResults(turbopackFailureWithoutControl, byId["active-candidate"].run)).toThrow("candidate baseline-failure requires a failing control");

    const turbopackMismatchedControl = structuredClone(turbopackFailure);
    turbopackMismatchedControl.turbopack.control.error = "different Turbopack failure";
    expect(() => validateChatbotBuildResults(turbopackMismatchedControl, byId["active-candidate"].run)).toThrow("turbopack matched error does not match");

    const modeSwappedControl = structuredClone(rawBuildResults);
    modeSwappedControl.webpack.control.reactFgr = "1";
    expect(() => validateChatbotBuildResults(modeSwappedControl, byId["active-candidate"].run)).toThrow("must bind candidate/control to REACT_FGR=1/0");

    const webpackPass = structuredClone(rawBuildResults);
    webpackPass.webpack.candidate.outcome = "pass";
    webpackPass.webpack.candidate.typechecked = true;
    delete webpackPass.webpack.candidate.error;
    expect(() => validateChatbotBuildResults(webpackPass, byId["active-candidate"].run)).not.toThrow();

    const uncompiledPass = structuredClone(webpackPass);
    uncompiledPass.webpack.candidate.compiled = false;
    expect(() => validateChatbotBuildResults(uncompiledPass, byId["active-candidate"].run)).toThrow("cannot pass without compile and typecheck");
  });
});
