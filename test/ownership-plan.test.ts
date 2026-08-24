// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  CONSTRAINT_KINDS,
  CROSSING_TABLE,
  EDIT_CLASSES,
  OWNER_CONFLICT_TABLE,
  OWNER_PAIRS,
  VALUE_KNOWLEDGE,
  VALUE_ROLES,
  canonicalOwnershipSpec,
  collectFixturePlan,
  contractForEdge,
  contractForShape,
  planEdgeLocalCrossing,
  propagateSccFacts,
  resolveConstraintPair,
  resolveOwnerFacts,
  schedulingDecision,
} from "./ownership-plan-spec.js";

const pairKey = (left: string, right: string) => [left, right].sort().join("+");
const ownerFact = (id: string, kind: (typeof CONSTRAINT_KINDS)[number], subject: string) => ({
  id,
  kind,
  subject,
  source: "ownership-plan.test.ts",
});
const crossingFact = (
  id: string,
  kind: (typeof CROSSING_TABLE)[number]["causes"][number],
  subject: string,
) => ({
  id,
  kind,
  subject,
  source: "ownership-plan.test.ts",
});

describe("the Phase 1 ownership and scheduling specification", () => {
  it("gives every owner-constraint pair one result with a finite minimal cause set", () => {
    const expectedPairs = CONSTRAINT_KINDS.flatMap((left, leftIndex) =>
      CONSTRAINT_KINDS.slice(leftIndex).map((right) => pairKey(left, right)),
    ).sort();
    expect(OWNER_CONFLICT_TABLE.map((row) => pairKey(...row.constraints)).sort()).toEqual(expectedPairs);
    expect(new Set(OWNER_CONFLICT_TABLE.map((row) => pairKey(...row.constraints))).size).toBe(expectedPairs.length);
    for (const row of OWNER_CONFLICT_TABLE) {
      expect(row.causes.length).toBeGreaterThan(0);
      expect(new Set(row.causes).size).toBe(row.causes.length);
      expect(row.causes.every((cause) => row.constraints.includes(cause))).toBe(true);
      expect(resolveConstraintPair(...row.constraints)).toEqual(row);
    }
    expect(resolveConstraintPair("include-eligible", "explicit-exclude")).toMatchObject({
      outcome: { kind: "owned", owner: "react" },
      causes: ["explicit-exclude"],
    });
    expect(resolveConstraintPair("compiled-required", "compiled-unsupported")).toMatchObject({
      outcome: { kind: "refused" },
      causes: ["compiled-required", "compiled-unsupported"],
    });
    const completeFacts = [
      ownerFact("z:exclude", "explicit-exclude", "Panel"),
      ownerFact("a:required", "compiled-required", "Panel"),
      ownerFact("m:unsupported", "compiled-unsupported", "Panel"),
    ];
    expect(resolveOwnerFacts(completeFacts, "Panel")).toEqual({
      decisionId: "Panel:owner",
      outcome: { kind: "refused" },
      causes: ["a:required", "m:unsupported"],
    });
    expect(resolveOwnerFacts([...completeFacts].reverse(), "Panel")).toEqual(resolveOwnerFacts(completeFacts, "Panel"));
    expect(() => resolveOwnerFacts([
      ownerFact(" ", "include-eligible", "Panel"),
    ], "Panel")).toThrow("stable ID");
  });

  it("keeps execution owner, value knowledge, and crossing strategy independent and exhaustive", () => {
    const expected = OWNER_PAIRS.flatMap(([sourceOwner, sinkOwner]) =>
      VALUE_KNOWLEDGE.flatMap((knowledge) =>
        VALUE_ROLES.map((role) => `${sourceOwner}>${sinkOwner}:${knowledge}:${role}`),
      ),
    ).sort();
    const actual = CROSSING_TABLE.map(
      (row) => `${row.sourceOwner}>${row.sinkOwner}:${row.knowledge}:${row.role}`,
    ).sort();
    expect(actual).toEqual(expected);
    expect(new Set(actual).size).toBe(expected.length);
    expect(contractForShape("react", "compiled", "known", "react-renderable").strategy).toBe("react-owned-slot");
    expect(contractForShape("compiled", "react", "opaque", "render-callback").strategy).toBe("callback-adapter");
    expect(contractForShape("compiled", "react", "opaque", "dom-node")).toMatchObject({
      strategy: "refusal",
      causes: ["opaque-dom-sink"],
    });
    expect(contractForShape("react", "compiled", "known", "reactive").strategy).toBe("reactive-input");
    expect(contractForShape("compiled", "react", "known", "compiled-component").strategy).toBe("bridge");
    expect(contractForShape("compiled", "react", "known", "compiled-view").strategy).toBe("callback-adapter");

    for (const row of CROSSING_TABLE) {
      if (row.sourceOwner === row.sinkOwner && row.strategy === "direct-value") {
        expect(row.causes).toEqual([]);
        continue;
      }
      expect(row.causes.length).toBeGreaterThan(0);
      const edgeId = `module#Source->module#Sink:${row.role}:0`;
      const facts = row.causes.map((kind, index) => crossingFact(`edge:fact:${index}:${kind}`, kind, edgeId));
      const decision = contractForEdge(
        edgeId,
        row.sourceOwner,
        row.sinkOwner,
        row.knowledge,
        row.role,
        facts,
      );
      expect(decision.causeIds).toEqual(facts.map((fact) => fact.id).sort());
      expect("causes" in decision).toBe(false);
      if (facts.length) {
        expect(() => contractForEdge(
          edgeId,
          row.sourceOwner,
          row.sinkOwner,
          row.knowledge,
          row.role,
          facts.slice(1),
        )).toThrow("missing crossing cause");
      }
      const local = planEdgeLocalCrossing(row, facts);
      expect(local.contract.strategy).toBe(row.strategy);
      expect(local.owners.Source.outcome).toEqual({ kind: "owned", owner: row.sourceOwner });
      expect(local.owners.Sink.outcome).toEqual({ kind: "owned", owner: row.sinkOwner });
      expect(local.owners.Unrelated).toEqual({
        decisionId: "Unrelated:owner",
        outcome: { kind: "owned", owner: "compiled" },
        causes: ["Unrelated:compiled"],
      });
    }
  });

  it("propagates only finite facts through an SCC and is independent of discovery order", () => {
    const fixture = {
      declarations: [
        { id: "Panel", facts: [ownerFact("config:include:Panel", "include-eligible", "Panel")] },
        { id: "usePanel", facts: [
          ownerFact("source:unsupported:usePanel", "compiled-unsupported", "usePanel"),
          ownerFact("config:include:usePanel", "include-eligible", "usePanel"),
        ] },
        { id: "Unrelated", facts: [ownerFact("config:include:Unrelated", "include-eligible", "Unrelated")] },
      ],
      edges: [
        { from: "Panel", to: "usePanel", kind: "shared-hook-convention" as const },
        { from: "usePanel", to: "Panel", kind: "same-runtime-call" as const },
        { from: "Panel", to: "Unrelated", kind: "ordinary-import" as const },
      ],
    };
    const forward = propagateSccFacts(fixture);
    const reverse = propagateSccFacts({
      declarations: [...fixture.declarations].reverse(),
      edges: [...fixture.edges].reverse(),
    });
    expect(forward).toEqual(reverse);
    const factCount = new Set(fixture.declarations.flatMap((declaration) => declaration.facts.map((fact) => fact.id))).size;
    expect(forward.steps).toBeLessThanOrEqual(fixture.declarations.length * factCount);
    expect(forward.facts.Panel).toEqual([
      ownerFact("config:include:Panel", "include-eligible", "Panel"),
      ownerFact("config:include:usePanel", "include-eligible", "usePanel"),
      ownerFact("source:unsupported:usePanel", "compiled-unsupported", "usePanel"),
    ]);
    expect(forward.facts.usePanel).toEqual(forward.facts.Panel);
    expect(forward.facts.Unrelated).toEqual([ownerFact("config:include:Unrelated", "include-eligible", "Unrelated")]);
    const oneWay = propagateSccFacts({
      declarations: [
        { id: "A", facts: [ownerFact("A:unsupported", "compiled-unsupported", "A")] },
        { id: "B", facts: [ownerFact("B:include", "include-eligible", "B")] },
      ],
      edges: [{ from: "A", to: "B", kind: "same-runtime-call" }],
    });
    expect(oneWay.facts.B).toEqual([ownerFact("B:include", "include-eligible", "B")]);
    const mixedCycle = propagateSccFacts({
      declarations: [
        { id: "A", facts: [ownerFact("A:exclude", "explicit-exclude", "A")] },
        { id: "B", facts: [ownerFact("B:include", "include-eligible", "B")] },
      ],
      edges: [
        { from: "A", to: "B", kind: "ordinary-import" },
        { from: "B", to: "A", kind: "same-runtime-call" },
      ],
    });
    expect(mixedCycle.facts.A).toEqual(mixedCycle.facts.B);
    expect(resolveOwnerFacts(mixedCycle.facts.A, "A").outcome).toEqual({ kind: "owned", owner: "react" });
    expect(resolveOwnerFacts(mixedCycle.facts.B, "B").outcome).toEqual({ kind: "owned", owner: "react" });
    expect(() => propagateSccFacts({
      declarations: [
        { id: "A", facts: [ownerFact("duplicate", "compiled-unsupported", "A")] },
        { id: "B", facts: [ownerFact("duplicate", "include-eligible", "B")] },
      ],
      edges: [],
    })).toThrow("conflicting provenance");
    expect(() => propagateSccFacts({
      declarations: [{ id: " ", facts: [] }],
      edges: [],
    })).toThrow("declaration identity must be nonblank");
    const repeated = ownerFact("A:include", "include-eligible", "A");
    expect(() => propagateSccFacts({
      declarations: [{ id: "A", facts: [repeated, repeated] }],
      edges: [],
    })).toThrow("duplicate fact ID");
    expect(() => propagateSccFacts({
      declarations: [{ id: "A", facts: [{ ...repeated, source: " " }] }],
      edges: [],
    })).toThrow("stable ID, subject, and source");
  });

  it("permits live compiled publication only from named committed phases", () => {
    expect(schedulingDecision("react-render-read")).toMatchObject({ publishLive: false, supported: true });
    expect(schedulingDecision("speculative-compiled-write")).toMatchObject({ publishLive: false, supported: false });
    expect(schedulingDecision("abandoned-compiled-write")).toMatchObject({ publishLive: false, supported: false });
    expect(schedulingDecision("react-commit-input")).toEqual({
      operation: "react-commit-input",
      phase: "post-react-commit",
      publishLive: true,
      supported: true,
    });
    expect(schedulingDecision("ownership-detach").phase).toBe("ownership-detach");
    expect(schedulingDecision("error-retry-discard")).toMatchObject({ phase: "discard", publishLive: false });
    expect(schedulingDecision("retry-install")).toMatchObject({ phase: "react-commit", publishLive: false });
  });

  it("names cache invalidation for every edit class under every supported integration", () => {
    expect(EDIT_CLASSES.map((entry) => entry.id).sort()).toEqual([
      "config-constraint",
      "dependency-manifest",
      "import-export-shape",
      "local-source-fact",
      "planner-schema",
    ]);
    for (const edit of EDIT_CLASSES) {
      expect(edit.integrations).toEqual(["hmr", "turbopack", "vite", "webpack"]);
      expect(edit.invalidates.length).toBeGreaterThan(0);
      expect(edit.cacheKeyInputs.length).toBeGreaterThan(0);
    }
  });

  it("canonicalizes independently of discovery order without inventing a policy join", () => {
    const first = canonicalOwnershipSpec();
    const second = canonicalOwnershipSpec({ reverse: true });
    expect(second).toBe(first);
    expect(canonicalOwnershipSpec({ fromCanonical: first })).toBe(first);
    expect(first).toContain('"joinOperator": null');
    const modules = [
      {
        id: "Importer",
        declarations: [
          { id: "Panel", facts: [ownerFact("Importer:Panel:exclude", "explicit-exclude", "Importer#Panel")] },
          { id: "Unrelated", facts: [ownerFact("Importer:Unrelated:include", "include-eligible", "Importer#Unrelated")] },
        ],
        imports: [
          {
            from: "Panel",
            module: "Exporter",
            declaration: "usePanel",
            lexical: "0",
            kind: "value-crossing" as const,
            crossing: {
              sourceOwner: "react" as const,
              sinkOwner: "compiled" as const,
              knowledge: "known" as const,
              role: "reactive" as const,
              facts: [crossingFact(
                "edge:committed",
                "committed-reactive-input",
                "Importer#Panel->Exporter#usePanel:reactive:0",
              )],
            },
          },
          {
            from: "Panel",
            module: "Exporter",
            declaration: "usePanel",
            lexical: "1",
            kind: "value-crossing" as const,
            crossing: {
              sourceOwner: "react" as const,
              sinkOwner: "compiled" as const,
              knowledge: "known" as const,
              role: "plain" as const,
              facts: [crossingFact(
                "edge:plain",
                "cross-owner-plain-value",
                "Importer#Panel->Exporter#usePanel:plain:1",
              )],
            },
          },
        ],
      },
      {
        id: "Exporter",
        declarations: [{ id: "usePanel", facts: [ownerFact("Exporter:usePanel:include", "include-eligible", "Exporter#usePanel")] }],
        imports: [],
      },
    ];
    const importerFirst = collectFixturePlan(modules, ["Importer"]);
    const exporterFirst = collectFixturePlan(
      [...modules].reverse().map((module) => ({ ...module, imports: [...module.imports].reverse() })),
      ["Exporter", "Importer"],
    );
    expect(exporterFirst).toBe(importerFirst);
    const collected = JSON.parse(importerFirst);
    expect(collected.dependencies).toHaveLength(2);
    expect(collected.contracts).toHaveLength(2);
    expect(new Set(collected.contracts.map((contract: { decisionId: string }) => contract.decisionId)).size).toBe(2);
    expect(collected.manifests.Importer.Panel).toEqual({ kind: "owned", owner: "react" });
    expect(collected.manifests.Exporter.usePanel).toEqual({ kind: "owned", owner: "compiled" });
    expect(collected.manifests.Importer.Unrelated).toEqual({ kind: "owned", owner: "compiled" });
    const crossEdgeCollision = structuredClone(modules);
    crossEdgeCollision[0].imports[1].crossing!.facts[0] = {
      ...crossEdgeCollision[0].imports[1].crossing!.facts[0],
      id: "edge:committed",
    };
    expect(() => collectFixturePlan(crossEdgeCollision, ["Importer"])).toThrow("global fact ID edge:committed is reused");
    const ownerEdgeCollision = structuredClone(modules);
    ownerEdgeCollision[0].imports[1].crossing!.facts[0] = {
      ...ownerEdgeCollision[0].imports[1].crossing!.facts[0],
      id: "Importer:Panel:exclude",
    };
    expect(() => collectFixturePlan(ownerEdgeCollision, ["Importer"])).toThrow("global fact ID Importer:Panel:exclude is reused");
    const duplicateModule = [modules[0], { ...modules[0] }];
    expect(() => collectFixturePlan(duplicateModule, ["Importer"])).toThrow("duplicate module identity");
    const duplicateDeclaration = structuredClone(modules);
    duplicateDeclaration[0].declarations.push(structuredClone(duplicateDeclaration[0].declarations[0]));
    expect(() => collectFixturePlan(duplicateDeclaration, ["Importer"])).toThrow("duplicate declaration identity");
    const wrongOwnerSubject = structuredClone(modules);
    wrongOwnerSubject[0].declarations[0].facts[0].subject = "Wrong#subject";
    expect(() => collectFixturePlan(wrongOwnerSubject, ["Importer"])).toThrow("not containing declaration Importer#Panel");
    expect(() => contractForEdge(
      "Module#Source->Module#Sink:plain:0",
      "react",
      "compiled",
      "known",
      "plain",
      [{
        id: " ",
        kind: "cross-owner-plain-value",
        subject: "Module#Source->Module#Sink:plain:0",
        source: "test",
      }],
    )).toThrow("stable ID");
    expect(() => contractForEdge(
      "Module#Source-> :plain:0",
      "react",
      "compiled",
      "known",
      "plain",
      [],
    )).toThrow("canonical crossing edge identity");
    expect(() => collectFixturePlan([{ ...modules[0], id: " " }], [" "])).toThrow("root identity must be nonblank");
    expect(() => collectFixturePlan([{ ...modules[0], id: " " }], ["Importer"])).toThrow("module identity must be nonblank");
    const blankDeclaration = structuredClone(modules);
    blankDeclaration[0].declarations[0].id = " ";
    expect(() => collectFixturePlan(blankDeclaration, ["Importer"])).toThrow("declaration identity must be nonblank");
    const blankLexical = structuredClone(modules);
    blankLexical[0].imports[0].lexical = " ";
    expect(() => collectFixturePlan(blankLexical, ["Importer"])).toThrow("lexical discriminator");
  });
});
