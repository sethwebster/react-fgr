// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canonicalCorpusRegistry, validateCorpusRegistry } from "./corpus-registry.js";

const text = readFileSync(new URL("./fixtures/corpus.json", import.meta.url), "utf8");
const registry = JSON.parse(text);

describe("the Phase 0 corpus registry", () => {
  it("names every runner and immutable reference while keeping the cumulative consumer gate blocked", () => {
    const result = validateCorpusRegistry(registry, new URL("../..", import.meta.url));
    expect(result.phase0Foundation).toBe("passed");
    expect(result.consumerGate).toBe("blocked");
    expect(result.entries.map((entry) => entry.id)).toEqual([
      "bundle-byte-attribution",
      "compiled-shell-control",
      "ecosystem-browser",
      "foundation-lock",
      "next-store",
      "react-differentials",
      "reference-context-50",
      "reference-rsc-60",
      "rsc-storefront",
      "vercel-chatbot-arms",
      "vercel-chatbot-weather",
    ]);
    expect(result.requiredGates.filter((gate) => gate.status !== "passed")).toEqual([
      {
        id: "chatbot-runtime-arms",
        class: "consumer",
        status: "blocked",
        blockerIssues: [80, 81],
        evidence: "real active-candidate replay server-renders the prompt child, finds an interactive input at the first query after settled navigation, and completes the ordered weather turn; that timing does not prove DOM identity, which minimized Phase 6 tests carry; #80's body-destructured prop source and #81's reserved-key warning remain",
      },
    ]);
    expect(result.requiredGates.find((gate) => gate.id === "chatbot-production-builds")).toEqual({
      id: "chatbot-production-builds",
      class: "consumer",
      status: "passed",
      evidence: "test/corpus/fixtures/chatbot-build-results.json pins Turbopack candidate and REACT_FGR=0 control compile, typecheck, and 18-route passes; webpack candidate and control both compile before the identical consumer-owned getStreamContext route-export rejection",
    });
  });

  it("is canonical across discovery order and normalization passes", () => {
    const reversed = { ...registry, entries: [...registry.entries].reverse(), requiredGates: [...registry.requiredGates].reverse() };
    const canonical = canonicalCorpusRegistry(registry);
    expect(canonicalCorpusRegistry(reversed)).toBe(canonical);
    expect(canonicalCorpusRegistry(JSON.parse(canonical))).toBe(canonical);
  });

  it("rejects duplicate identities, malformed references, missing paths, and false completion", () => {
    const duplicate = structuredClone(registry);
    duplicate.entries[1].id = duplicate.entries[0].id;
    expect(() => validateCorpusRegistry(duplicate, new URL("../..", import.meta.url))).toThrow(
      "duplicate corpus entry compiled-shell-control",
    );

    const badReference = structuredClone(registry);
    badReference.entries.find((entry: any) => entry.kind === "reference").reference.commit = "not-a-commit";
    expect(() => validateCorpusRegistry(badReference, new URL("../..", import.meta.url))).toThrow(
      "reference-context-50 reference commit must be a full Git SHA",
    );

    const missing = structuredClone(registry);
    missing.entries[0].paths = ["test/corpus/does-not-exist.ts"];
    expect(() => validateCorpusRegistry(missing, new URL("../..", import.meta.url))).toThrow(
      "compiled-shell-control path does not exist: test/corpus/does-not-exist.ts",
    );

    const falseFoundation = structuredClone(registry);
    const signatureGate = falseFoundation.requiredGates.find(
      (gate: { id: string }) => gate.id === "active-candidate-failure-signature",
    );
    if (!signatureGate) throw new Error("fixture is missing active-candidate-failure-signature");
    signatureGate.status = "pending";
    expect(() => validateCorpusRegistry(falseFoundation, new URL("../..", import.meta.url))).toThrow(
      "Phase 0A cannot pass while active-candidate-failure-signature is pending",
    );

    const falseConsumer = structuredClone(registry);
    falseConsumer.consumerGate = "passed";
    expect(() => validateCorpusRegistry(falseConsumer, new URL("../..", import.meta.url))).toThrow(
      "consumer gate cannot pass while chatbot-runtime-arms is blocked",
    );

    const duplicateBlocker = structuredClone(registry);
    duplicateBlocker.requiredGates.find((gate: any) => gate.id === "chatbot-runtime-arms").blockerIssues = [80, 80];
    expect(() => validateCorpusRegistry(duplicateBlocker, new URL("../..", import.meta.url))).toThrow(
      "chatbot-runtime-arms.blockerIssues contains a duplicate",
    );

    const obsoleteBlocker = structuredClone(registry);
    obsoleteBlocker.requiredGates.find((gate: any) => gate.id === "chatbot-runtime-arms").blockerIssue = 80;
    expect(() => validateCorpusRegistry(obsoleteBlocker, new URL("../..", import.meta.url))).toThrow(
      "chatbot-runtime-arms.blockerIssue is obsolete; use blockerIssues",
    );

    const blockerOnPending = structuredClone(registry);
    blockerOnPending.requiredGates.find((gate: any) => gate.id === "chatbot-runtime-arms").status = "pending";
    expect(() => validateCorpusRegistry(blockerOnPending, new URL("../..", import.meta.url))).toThrow(
      "chatbot-runtime-arms.blockerIssues is valid only while blocked",
    );

    for (const gate of falseConsumer.requiredGates) {
      if (gate.class === "consumer") {
        gate.status = "passed";
        delete gate.blockerIssues;
      }
    }
    expect(() => validateCorpusRegistry(falseConsumer, new URL("../..", import.meta.url))).not.toThrow();

    falseConsumer.phase0Foundation = "partial";
    expect(() => validateCorpusRegistry(falseConsumer, new URL("../..", import.meta.url))).toThrow(
      "consumer gate cannot pass while Phase 0A foundation is partial",
    );
  });
});
