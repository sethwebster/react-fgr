import { describe, expect, it } from "vitest";
import {
  canonicalRuntimeWorkReport,
  compareRuntimeWorkReports,
  invalid,
  observed,
  unsupported,
  unavailable,
  type RuntimeWorkReport,
} from "./runtime-work.js";

const compiledShellReport = (): RuntimeWorkReport => ({
  schemaVersion: 1,
  arm: "candidate",
  fixture: "compiled-shell-react-app",
  trace: "mount-update",
  recordedInputs: "fixture:compiled-shell-mount-update-v1",
  reactComponentEntries: observed({ ReactApp: 2 }),
  compiledSetupEntries: observed({ CompiledShell: 1 }),
  compiledReactiveRecomputations: observed(0),
  domMutations: observed({
    react: { attributes: 0, characterData: 1, childList: 0 },
    compiled: { attributes: 0, characterData: 0, childList: 0 },
  }),
  domMutationObserverTotal: observed({ attributes: 0, characterData: 1, childList: 0 }),
  bridges: observed(0),
  islands: observed(1),
  maximumAlternatingOwnershipDepth: observed(1),
  hostOwnershipTransitions: observed(0),
  retainedDomNodeIdentity: observed({ retained: ["react-app-output"], replaced: [] }),
  hydrationRecoverableErrors: unavailable("client-mount control does not execute hydration"),
  compatibilityDecisions: observed([
    {
      decision: "foreign:ReactApp",
      edge: "CompiledShell.children -> ReactApp",
      owner: "react",
      strategy: "island",
      causes: ["bare-package-import", "opaque-react-component", "bare-package-import"],
    },
  ]),
  shippedBytes: unavailable("fixture is evaluated from source without a production bundle"),
});

describe("the runtime-work report contract", () => {
  it("keeps an observed zero distinct from a missing observation", () => {
    expect(observed(0)).toEqual({ status: "observed", value: 0 });
    expect(unavailable("not collected")).toEqual({ status: "unavailable", reason: "not collected" });
    expect(observed(0)).not.toEqual(unavailable("not collected"));
    expect(unsupported("not representable")).toEqual({ status: "unsupported", reason: "not representable" });
    expect(invalid("attribution mismatch")).toEqual({ status: "invalid", reason: "attribution mismatch" });
  });

  it("canonicalizes maps and cause sets without reordering the trace identity", () => {
    const report = compiledShellReport();
    const reversed: RuntimeWorkReport = {
      ...report,
      compiledSetupEntries: observed({ Zed: 0, CompiledShell: 1 }),
      reactComponentEntries: observed({ Widget: 0, ReactApp: 2 }),
      compatibilityDecisions: observed([
        {
          decision: "foreign:ReactApp",
          edge: "CompiledShell.children -> ReactApp",
          owner: "react",
          strategy: "island",
          causes: ["opaque-react-component", "bare-package-import"],
        },
      ]),
    };
    const forward: RuntimeWorkReport = {
      ...report,
      compiledSetupEntries: observed({ CompiledShell: 1, Zed: 0 }),
      reactComponentEntries: observed({ ReactApp: 2, Widget: 0 }),
    };

    expect(canonicalRuntimeWorkReport(reversed)).toBe(canonicalRuntimeWorkReport(forward));
    expect(JSON.parse(canonicalRuntimeWorkReport(forward)).trace).toBe("mount-update");
  });

  it("is byte-stable and idempotent", () => {
    const once = canonicalRuntimeWorkReport(compiledShellReport());
    const twice = canonicalRuntimeWorkReport(JSON.parse(once));
    expect(twice).toBe(once);
    expect(once.endsWith("}\n")).toBe(true);
    expect(once.endsWith("}\n\n")).toBe(false);
  });

  it("pins every value in the compiled-shell falsification control", () => {
    expect(JSON.parse(canonicalRuntimeWorkReport(compiledShellReport()))).toEqual({
      schemaVersion: 1,
      arm: "candidate",
      fixture: "compiled-shell-react-app",
      trace: "mount-update",
      recordedInputs: "fixture:compiled-shell-mount-update-v1",
      reactComponentEntries: { status: "observed", value: { ReactApp: 2 } },
      compiledSetupEntries: { status: "observed", value: { CompiledShell: 1 } },
      compiledReactiveRecomputations: { status: "observed", value: 0 },
      domMutations: {
        status: "observed",
        value: {
          react: { attributes: 0, characterData: 1, childList: 0 },
          compiled: { attributes: 0, characterData: 0, childList: 0 },
        },
      },
      domMutationObserverTotal: {
        status: "observed",
        value: { attributes: 0, characterData: 1, childList: 0 },
      },
      bridges: { status: "observed", value: 0 },
      islands: { status: "observed", value: 1 },
      maximumAlternatingOwnershipDepth: { status: "observed", value: 1 },
      hostOwnershipTransitions: { status: "observed", value: 0 },
      retainedDomNodeIdentity: {
        status: "observed",
        value: { retained: ["react-app-output"], replaced: [] },
      },
      hydrationRecoverableErrors: {
        status: "unavailable",
        reason: "client-mount control does not execute hydration",
      },
      compatibilityDecisions: {
        status: "observed",
        value: [
          {
            decision: "foreign:ReactApp",
            edge: "CompiledShell.children -> ReactApp",
            owner: "react",
            strategy: "island",
            causes: ["bare-package-import", "opaque-react-component"],
          },
        ],
      },
      shippedBytes: {
        status: "unavailable",
        reason: "fixture is evaluated from source without a production bundle",
      },
    });
  });

  it("uses environment-independent code-unit ordering", () => {
    const report = compiledShellReport();
    report.reactComponentEntries = observed({ foo: 1, "éclair": 1, Foo_bar: 1, Foobar: 1 });
    const parsed = JSON.parse(canonicalRuntimeWorkReport(report));
    expect(Object.keys(parsed.reactComponentEntries.value)).toEqual(["Foo_bar", "Foobar", "foo", "éclair"]);
  });

  it("rejects integer-index map keys that JSON would reorder after canonical sorting", () => {
    const report = compiledShellReport();
    report.reactComponentEntries = observed({ "10": 1, "2": 1 });
    expect(() => canonicalRuntimeWorkReport(report)).toThrow(
      "reactComponentEntries key 2 must not be an integer index",
    );
  });

  it("rejects a missing required counter instead of reading it as zero", () => {
    const incomplete = compiledShellReport() as unknown as Record<string, unknown>;
    delete incomplete.compiledReactiveRecomputations;
    expect(() => canonicalRuntimeWorkReport(incomplete)).toThrow(
      "runtime-work report is missing compiledReactiveRecomputations",
    );
  });

  it("rejects duplicate decision identifiers and blank unavailable reasons", () => {
    const duplicate = compiledShellReport();
    const [decision] = duplicate.compatibilityDecisions.status === "observed"
      ? duplicate.compatibilityDecisions.value
      : [];
    duplicate.compatibilityDecisions = observed([decision, decision]);
    expect(() => canonicalRuntimeWorkReport(duplicate)).toThrow("duplicate compatibility decision foreign:ReactApp");

    duplicate.compatibilityDecisions = observed([decision]);
    duplicate.shippedBytes = unavailable(" ");
    expect(() => canonicalRuntimeWorkReport(duplicate)).toThrow("shippedBytes unavailable observation requires a reason");
  });

  it("rejects contradictory identity probes, empty causes, and byte totals that do not balance", () => {
    const contradictory = compiledShellReport();
    contradictory.retainedDomNodeIdentity = observed({
      retained: ["react-app-output"],
      replaced: ["react-app-output"],
    });
    expect(() => canonicalRuntimeWorkReport(contradictory)).toThrow(
      "identity probe react-app-output is both retained and replaced",
    );

    const noCause = compiledShellReport();
    if (noCause.compatibilityDecisions.status === "observed") {
      noCause.compatibilityDecisions.value[0].causes = [];
    }
    expect(() => canonicalRuntimeWorkReport(noCause)).toThrow("foreign:ReactApp requires at least one cause");

    const unbalanced = compiledShellReport();
    unbalanced.shippedBytes = observed({
      reactRuntime: 10,
      compiledRuntime: 20,
      adapters: { island: 5 },
      application: 100,
      total: 134,
    });
    expect(() => canonicalRuntimeWorkReport(unbalanced)).toThrow("shippedBytes.total must equal its partitions");
  });

  it("rejects sparse arrays before JSON can turn their holes into null", () => {
    const sparseCauses = compiledShellReport();
    if (sparseCauses.compatibilityDecisions.status === "observed") {
      sparseCauses.compatibilityDecisions.value[0].causes = Array(1);
    }
    expect(() => canonicalRuntimeWorkReport(sparseCauses)).toThrow("foreign:ReactApp.causes must not be sparse");

    const sparseIdentities = compiledShellReport();
    sparseIdentities.retainedDomNodeIdentity = observed({ retained: Array(1), replaced: [] });
    expect(() => canonicalRuntimeWorkReport(sparseIdentities)).toThrow(
      "retainedDomNodeIdentity.retained must not be sparse",
    );

    const sparseDecisions = compiledShellReport();
    sparseDecisions.compatibilityDecisions = observed(Array(1));
    expect(() => canonicalRuntimeWorkReport(sparseDecisions)).toThrow("compatibilityDecisions must not be sparse");
  });

  it("compares repeated runs and arms against one recorded input", () => {
    const first = compiledShellReport();
    const repeated = compiledShellReport();
    const reactControl = compiledShellReport();
    reactControl.arm = "react-control";
    reactControl.compiledSetupEntries = observed({});
    reactControl.islands = observed(0);
    reactControl.maximumAlternatingOwnershipDepth = observed(0);
    reactControl.compatibilityDecisions = observed([]);

    expect(() =>
      compareRuntimeWorkReports([first, repeated, reactControl], {
        requiredObserved: [
          "reactComponentEntries",
          "compiledSetupEntries",
          "compiledReactiveRecomputations",
          "domMutations",
          "domMutationObserverTotal",
        ],
      }),
    ).not.toThrow();
  });

  it("rejects required missing observations, changed replay inputs, divergent repeats, and mutation disagreement", () => {
    const missing = compiledShellReport();
    expect(() =>
      compareRuntimeWorkReports([missing], { requiredObserved: ["shippedBytes"] }),
    ).toThrow("candidate.shippedBytes is unavailable, not observed");

    const changedInput = compiledShellReport();
    changedInput.arm = "react-control";
    changedInput.recordedInputs = "fixture:different-inputs";
    expect(() => compareRuntimeWorkReports([compiledShellReport(), changedInput], { requiredObserved: [] })).toThrow(
      "reports do not use the same recorded inputs",
    );

    const divergentRepeat = compiledShellReport();
    divergentRepeat.reactComponentEntries = observed({ ReactApp: 3 });
    expect(() => compareRuntimeWorkReports([compiledShellReport(), divergentRepeat], { requiredObserved: [] })).toThrow(
      "repeated candidate reports are not byte-identical",
    );

    const mutationMismatch = compiledShellReport();
    mutationMismatch.domMutationObserverTotal = observed({ attributes: 0, characterData: 2, childList: 0 });
    expect(() => compareRuntimeWorkReports([mutationMismatch], { requiredObserved: [] })).toThrow(
      "candidate attributed DOM mutations do not match its observer total",
    );

    const missingObserver = compiledShellReport();
    missingObserver.domMutationObserverTotal = unavailable("observer not installed");
    expect(() =>
      compareRuntimeWorkReports([missingObserver], { requiredObserved: ["domMutations"] }),
    ).toThrow("candidate.domMutationObserverTotal is unavailable, not observed");
  });
});
