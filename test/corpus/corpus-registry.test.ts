// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canonicalCorpusRegistry, validateCorpusRegistry } from "./corpus-registry.js";

const text = readFileSync(new URL("./fixtures/corpus.json", import.meta.url), "utf8");
const registry = JSON.parse(text);

describe("the Phase 0 corpus registry", () => {
  it("names every runner and immutable reference while keeping the phase partial", () => {
    const result = validateCorpusRegistry(registry, new URL("../..", import.meta.url));
    expect(result.phase).toBe("partial");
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
        id: "chatbot-runtime-arms",
        status: "blocked",
        blockerIssue: 58,
        evidence: "recording has reserved labels only; candidate server output remains empty",
      },
      {
        id: "production-bundle-byte-attribution",
        status: "pending",
        evidence: "schema exists; no corpus production build partitions runtime and adapter bytes yet",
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

    const falseCompletion = structuredClone(registry);
    falseCompletion.phase = "complete";
    expect(() => validateCorpusRegistry(falseCompletion, new URL("../..", import.meta.url))).toThrow(
      "Phase 0 cannot be complete while chatbot-runtime-arms is blocked",
    );
  });
});
