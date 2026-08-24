// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canonicalCorpusRegistry, validateCorpusRegistry } from "./corpus-registry.js";

const text = readFileSync(new URL("./fixtures/corpus.json", import.meta.url), "utf8");
const registry = JSON.parse(text);

describe("the Phase 0 corpus registry", () => {
  it("names every runner and immutable reference while keeping the phase partial", () => {
    const result = validateCorpusRegistry(registry, new URL("../..", import.meta.url));
    expect(result.phase0Foundation).toBe("partial");
    expect(result.consumerGate).toBe("blocked");
    expect(result.entries.map((entry) => entry.id)).toEqual([
      "compiled-shell-control",
      "ecosystem-browser",
      "next-store",
      "react-differentials",
      "reference-context-50",
      "reference-rsc-60",
      "rsc-storefront",
      "vercel-chatbot-weather",
    ]);
    expect(result.requiredGates.filter((gate) => gate.status !== "passed")).toEqual([
      {
        id: "active-candidate-failure-signature",
        class: "foundation",
        status: "pending",
        evidence: "#58 empty SSR signature is diagnosed but not yet a canonical monitored artifact",
      },
      {
        id: "chatbot-runtime-arms",
        class: "consumer",
        status: "blocked",
        blockerIssue: 58,
        evidence: "recording has reserved labels only; candidate server output remains empty",
      },
      {
        id: "frozen-foundation-identities",
        class: "foundation",
        status: "pending",
        evidence: "individual identities are pinned; aggregate foundation digest is not yet frozen",
      },
      {
        id: "production-bundle-byte-attribution",
        class: "foundation",
        status: "pending",
        evidence: "schema exists; no corpus production build partitions runtime and adapter bytes yet",
      },
      {
        id: "runnable-reference-runtime-arms",
        class: "foundation",
        status: "pending",
        evidence: "recorded trace is not yet bound to real React-control/#50/#60 consumer runs",
      },
    ]);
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
    falseFoundation.phase0Foundation = "passed";
    expect(() => validateCorpusRegistry(falseFoundation, new URL("../..", import.meta.url))).toThrow(
      "Phase 0A cannot pass while active-candidate-failure-signature is pending",
    );

    const falseConsumer = structuredClone(registry);
    falseConsumer.consumerGate = "passed";
    expect(() => validateCorpusRegistry(falseConsumer, new URL("../..", import.meta.url))).toThrow(
      "consumer gate cannot pass while chatbot-runtime-arms is blocked",
    );

    for (const gate of falseConsumer.requiredGates) {
      if (gate.class === "consumer") gate.status = "passed";
    }
    expect(() => validateCorpusRegistry(falseConsumer, new URL("../..", import.meta.url))).toThrow(
      "consumer gate cannot pass while Phase 0A foundation is partial",
    );
  });
});
