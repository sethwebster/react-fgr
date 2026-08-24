import { describe, expect, it } from "vitest";
import {
  canonicalRuntimeWorkReport,
  compareRuntimeWorkReports,
  type WorkObservationField,
} from "./runtime-work.js";
import { collectCompiledShellControl } from "./runtime-work-control.js";

const required: WorkObservationField[] = [
  "reactComponentEntries",
  "compiledSetupEntries",
  "compiledReactiveRecomputations",
  "domMutations",
  "bridges",
  "islands",
  "maximumAlternatingOwnershipDepth",
  "hostOwnershipTransitions",
  "retainedDomNodeIdentity",
  "compatibilityDecisions",
];

describe("the compiled-shell runtime-work control", () => {
  it("reports the useful update under its React owner, not under the compiled shell", async () => {
    const { candidate, reactControl } = await collectCompiledShellControl();

    expect(candidate.reactComponentEntries).toEqual({ status: "observed", value: { ReactApp: 2 } });
    expect(candidate.compiledSetupEntries).toEqual({ status: "observed", value: { CompiledShell: 1 } });
    expect(candidate.compiledReactiveRecomputations).toEqual({ status: "observed", value: 0 });
    expect(candidate.domMutations).toEqual({
      status: "observed",
      value: {
        react: { attributes: 0, characterData: 1, childList: 0 },
        compiled: { attributes: 0, characterData: 0, childList: 0 },
      },
    });
    expect(candidate.domMutationObserverTotal).toEqual({
      status: "observed",
      value: { attributes: 0, characterData: 1, childList: 0 },
    });
    expect(candidate.bridges).toEqual({ status: "observed", value: 0 });
    expect(candidate.islands).toEqual({ status: "observed", value: 1 });
    expect(candidate.maximumAlternatingOwnershipDepth).toEqual({ status: "observed", value: 1 });
    expect(candidate.hostOwnershipTransitions).toEqual({ status: "observed", value: 0 });
    expect(candidate.retainedDomNodeIdentity).toEqual({
      status: "observed",
      value: { retained: ["react-app-output"], replaced: [] },
    });
    expect(candidate.hydrationRecoverableErrors).toEqual({
      status: "unavailable",
      reason: "client-mount control does not execute hydration",
    });
    expect(candidate.compatibilityDecisions).toEqual({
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
    });
    expect(candidate.shippedBytes.status).toBe("unavailable");

    expect(reactControl.reactComponentEntries).toEqual({
      status: "observed",
      value: { CompiledShell: 1, ReactApp: 2 },
    });
    expect(reactControl.compiledSetupEntries).toEqual({ status: "observed", value: {} });
    expect(reactControl.compiledReactiveRecomputations).toEqual({ status: "observed", value: 0 });
    expect(reactControl.islands).toEqual({ status: "observed", value: 0 });
    expect(reactControl.maximumAlternatingOwnershipDepth).toEqual({ status: "observed", value: 0 });

    expect(() => compareRuntimeWorkReports([candidate, reactControl], { requiredObserved: required })).not.toThrow();
  });

  it("produces byte-identical candidate counters on a repeated run", async () => {
    const first = await collectCompiledShellControl();
    const second = await collectCompiledShellControl();
    expect(canonicalRuntimeWorkReport(second.candidate)).toBe(canonicalRuntimeWorkReport(first.candidate));
    expect(() => compareRuntimeWorkReports([first.candidate, second.candidate], { requiredObserved: required })).not.toThrow();
  });

  it("rejects deliberate counter and mutation-attribution mutants", async () => {
    const { candidate } = await collectCompiledShellControl();

    const recomputationMutant = structuredClone(candidate);
    recomputationMutant.compiledReactiveRecomputations = { status: "observed", value: 1 };
    expect(() =>
      compareRuntimeWorkReports([candidate, recomputationMutant], { requiredObserved: required }),
    ).toThrow("repeated candidate reports are not byte-identical");

    const attributionMutant = structuredClone(candidate);
    if (attributionMutant.domMutations.status === "observed") {
      attributionMutant.domMutations.value.compiled.characterData = 1;
    }
    expect(() => compareRuntimeWorkReports([attributionMutant], { requiredObserved: required })).toThrow(
      "candidate attributed DOM mutations do not match its observer total",
    );
  });

  it("restores both globals and unmounts when collection or cleanup throws", async () => {
    const recorder = () => undefined;
    const globals = globalThis as any;
    const priorRecorder = globals.__fgrRecordRuntimeWorkEntry;
    const priorActEnvironment = globals.IS_REACT_ACT_ENVIRONMENT;
    const hadRecorder = Object.hasOwn(globalThis, "__fgrRecordRuntimeWorkEntry");
    const hadActEnvironment = Object.hasOwn(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    globals.__fgrRecordRuntimeWorkEntry = recorder;
    globals.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      await expect(
        collectCompiledShellControl({ afterCandidateClick: () => { throw new Error("click-fault"); } }),
      ).rejects.toThrow("click-fault");
      expect(globals.__fgrRecordRuntimeWorkEntry).toBe(recorder);
      expect(globals.IS_REACT_ACT_ENVIRONMENT).toBe(false);
      expect(document.querySelector("#compiled-shell")).toBeNull();

      await expect(
        collectCompiledShellControl({ duringCandidateUnmount: () => { throw new Error("unmount-fault"); } }),
      ).rejects.toThrow("unmount-fault");
      expect(globals.__fgrRecordRuntimeWorkEntry).toBe(recorder);
      expect(globals.IS_REACT_ACT_ENVIRONMENT).toBe(false);
      expect(document.querySelector("#compiled-shell")).toBeNull();

      await expect(
        collectCompiledShellControl({ afterReactControlMount: () => { throw new Error("control-mount-fault"); } }),
      ).rejects.toThrow("control-mount-fault");
      expect(document.querySelector("#compiled-shell")).toBeNull();

      await expect(
        collectCompiledShellControl({ afterCandidateMount: () => { throw new Error("candidate-mount-fault"); } }),
      ).rejects.toThrow("candidate-mount-fault");
      expect(document.querySelector("#compiled-shell")).toBeNull();
    } finally {
      if (hadRecorder) globals.__fgrRecordRuntimeWorkEntry = priorRecorder;
      else delete globals.__fgrRecordRuntimeWorkEntry;
      if (hadActEnvironment) globals.IS_REACT_ACT_ENVIRONMENT = priorActEnvironment;
      else delete globals.IS_REACT_ACT_ENVIRONMENT;
    }
  });
});
