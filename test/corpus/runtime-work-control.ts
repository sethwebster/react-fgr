import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { stats } from "../../src/runtime/index.js";
import { buildWithModules, mount, tick } from "../harness.js";
import {
  observed,
  unavailable,
  type DomMutationCounts,
  type ExecutionOwner,
  type RuntimeWorkReport,
} from "./runtime-work.js";

const FIXTURE = "compiled-shell-react-app";
const TRACE = "mount-update";
const RECORDED_INPUTS = "fixture:compiled-shell-mount-update-v1";
const ENTRY_RECORDER = "__fgrRecordRuntimeWorkEntry";
const ACT_ENVIRONMENT = "IS_REACT_ACT_ENVIRONMENT";

const CANDIDATE_SOURCE = `
  import { ReactApp } from "react-owned-app";
  function CompiledShell() {
    ${ENTRY_RECORDER}("CompiledShell");
    return <main id="compiled-shell"><ReactApp /></main>;
  }
`;

type Entries = Record<string, number>;

function increment(entries: Entries, name: string): void {
  entries[name] = (entries[name] ?? 0) + 1;
}

function emptyMutations(): DomMutationCounts {
  return { attributes: 0, characterData: 0, childList: 0 };
}

function addMutation(target: DomMutationCounts, record: MutationRecord): void {
  if (record.type === "attributes") target.attributes++;
  else if (record.type === "characterData") target.characterData++;
  else target.childList += record.addedNodes.length + record.removedNodes.length;
}

function mutationOwner(record: MutationRecord): ExecutionOwner {
  const element = record.target.nodeType === Node.ELEMENT_NODE
    ? record.target as Element
    : record.target.parentElement;
  return element?.closest("fgr-island") ? "react" : "compiled";
}

function hostOwner(node: Node, arm: "candidate" | "react-control"): ExecutionOwner {
  if (arm === "react-control") return "react";
  const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
  if (!element) throw new Error("compiled-shell control found a detached host node");
  if (element.tagName.toLowerCase() === "fgr-island") return "compiled";
  return element.closest("fgr-island") ? "react" : "compiled";
}

function hostNodes(root: HTMLElement): Node[] {
  const nodes: Node[] = [root];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) nodes.push(walker.currentNode);
  return nodes;
}

function maximumIslandDepth(root: HTMLElement): number {
  let maximum = 0;
  const visit = (element: Element, depth: number) => {
    const nextDepth = depth + (element.tagName.toLowerCase() === "fgr-island" ? 1 : 0);
    maximum = Math.max(maximum, nextDepth);
    for (const child of element.children) visit(child, nextDepth);
  };
  visit(root, 0);
  return maximum;
}

function ReactApp(): React.ReactElement {
  (globalThis as any)[ENTRY_RECORDER]("ReactApp");
  const [count, setCount] = React.useState(0);
  return React.createElement(
    "button",
    { id: "react-app-output", onClick: () => setCount((value) => value + 1) },
    String(count),
  );
}

function ReactControlShell(): React.ReactElement {
  (globalThis as any)[ENTRY_RECORDER]("CompiledShell");
  return React.createElement("main", { id: "compiled-shell" }, React.createElement(ReactApp));
}

interface MountedArm {
  shell: HTMLElement;
  output: HTMLElement;
  click(): Promise<void>;
  unmount(): Promise<void>;
  islandCount: number;
  compatibilityDecisions: RuntimeWorkReport["compatibilityDecisions"];
}

async function mountCandidate(faults: RuntimeWorkControlFaults): Promise<MountedArm> {
  const compiled = await buildWithModules(CANDIDATE_SOURCE, { "react-owned-app": { ReactApp } });
  const shell = compiled.report.find((unit) => unit.name === "CompiledShell");
  const foreign = compiled.diagnostics.find(
    (diagnostic) => diagnostic.component === "CompiledShell" && diagnostic.code === "foreign-component",
  );
  if (shell?.mode !== "compat" || !foreign) {
    throw new Error("compiled-shell control must keep CompiledShell compiled around one foreign ReactApp island");
  }
  if (!foreign.message.includes("`ReactApp`") || !foreign.message.includes('"react-owned-app"')) {
    throw new Error("compiled-shell control must derive its island causes from the ReactApp package diagnostic");
  }

  let view!: ReturnType<typeof mount>;
  await React.act(async () => {
    view = mount(compiled.exports.CompiledShell);
  });
  try {
    await tick();
    const root = view.find("#compiled-shell");
    const output = view.find("#react-app-output");
    faults.afterCandidateMount?.();
    return {
      shell: root,
      output,
      islandCount: root.querySelectorAll("fgr-island").length,
      compatibilityDecisions: observed([
        {
          decision: "foreign:ReactApp",
          edge: "CompiledShell.children -> ReactApp",
          owner: "react",
          strategy: "island",
          causes: ["bare-package-import", "opaque-react-component"],
        },
      ]),
      async click() {
        await React.act(async () => {
          output.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        await tick();
      },
      async unmount() {
        try {
          await React.act(async () => {
            view.dispose();
            faults.duringCandidateUnmount?.();
          });
        } finally {
          view.container.remove();
        }
      },
    };
  } catch (error) {
    try {
      await React.act(async () => view.dispose());
    } finally {
      view.container.remove();
    }
    throw error;
  }
}

async function mountReactControl(faults: RuntimeWorkControlFaults): Promise<MountedArm> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  let root: Root | null = createRoot(container);
  try {
    await React.act(async () => {
      root!.render(React.createElement(ReactControlShell));
    });
    await tick();
    const shell = container.querySelector("#compiled-shell") as HTMLElement | null;
    const output = container.querySelector("#react-app-output") as HTMLElement | null;
    if (!shell || !output) throw new Error("React control did not mount the compiled-shell fixture");
    faults.afterReactControlMount?.();
    return {
      shell,
      output,
      islandCount: 0,
      compatibilityDecisions: observed([]),
      async click() {
        await React.act(async () => {
          output.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        await tick();
      },
      async unmount() {
        if (!root) return;
        const mounted = root;
        root = null;
        try {
          await React.act(async () => mounted.unmount());
        } finally {
          container.remove();
        }
      },
    };
  } catch (error) {
    try {
      if (root) await React.act(async () => root!.unmount());
    } finally {
      root = null;
      container.remove();
    }
    throw error;
  }
}

export interface RuntimeWorkControlFaults {
  /** Fault-injection hooks used only to prove cleanup paths. */
  afterReactControlMount?: () => void;
  afterCandidateMount?: () => void;
  afterCandidateClick?: () => void;
  duringCandidateUnmount?: () => void;
}

async function collectArm(
  arm: "candidate" | "react-control",
  faults: RuntimeWorkControlFaults = {},
): Promise<RuntimeWorkReport> {
  const reactEntries: Entries = {};
  const compiledEntries: Entries = {};
  const hadRecorder = Object.hasOwn(globalThis, ENTRY_RECORDER);
  const previousRecorder = (globalThis as any)[ENTRY_RECORDER];
  (globalThis as any)[ENTRY_RECORDER] = (name: string) => {
    if (arm === "candidate" && name === "CompiledShell") increment(compiledEntries, name);
    else increment(reactEntries, name);
  };

  let mounted: MountedArm | null = null;
  try {
    mounted = arm === "candidate" ? await mountCandidate(faults) : await mountReactControl(faults);
    const retained = mounted.output;
    const ownersBefore = new Map(hostNodes(mounted.shell).map((node) => [node, hostOwner(node, arm)]));
    const before = { computations: stats.computations, effects: stats.effects };
    const byOwner: Record<ExecutionOwner, DomMutationCounts> = {
      react: emptyMutations(),
      compiled: emptyMutations(),
    };
    const observerTotal = emptyMutations();
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        addMutation(observerTotal, record);
        addMutation(byOwner[arm === "candidate" ? mutationOwner(record) : "react"], record);
      }
    });
    observer.observe(mounted.shell, { subtree: true, childList: true, attributes: true, characterData: true });

    const outputText = () => mounted!.output.textContent;
    try {
      if (outputText() !== "0") throw new Error(`${arm} did not start the recorded trace at 0`);
      await mounted.click();
      if (arm === "candidate") faults.afterCandidateClick?.();
      await Promise.resolve();
      for (const record of observer.takeRecords()) {
        addMutation(observerTotal, record);
        addMutation(byOwner[arm === "candidate" ? mutationOwner(record) : "react"], record);
      }
    } finally {
      observer.disconnect();
    }
    if (outputText() !== "1") throw new Error(`${arm} did not finish the recorded trace at 1`);

    const replaced = mounted.shell.querySelector("#react-app-output") !== retained;
    const ownerTransitions = [...ownersBefore].filter(
      ([node, owner]) => node.isConnected && hostOwner(node, arm) !== owner,
    ).length;
    const islandDepth = maximumIslandDepth(mounted.shell);
    const bridgeCount = mounted.shell.querySelectorAll("fgr-children").length;
    return {
      schemaVersion: 1,
      arm,
      fixture: FIXTURE,
      trace: TRACE,
      recordedInputs: RECORDED_INPUTS,
      reactComponentEntries: observed(reactEntries),
      compiledSetupEntries: observed(compiledEntries),
      compiledReactiveRecomputations: observed(
        stats.computations - before.computations + stats.effects - before.effects,
      ),
      domMutations: observed(byOwner),
      domMutationObserverTotal: observed(observerTotal),
      bridges: observed(bridgeCount),
      islands: observed(mounted.islandCount),
      maximumAlternatingOwnershipDepth: observed(islandDepth),
      hostOwnershipTransitions: observed(ownerTransitions),
      retainedDomNodeIdentity: observed({
        retained: replaced ? [] : ["react-app-output"],
        replaced: replaced ? ["react-app-output"] : [],
      }),
      hydrationRecoverableErrors: unavailable("client-mount control does not execute hydration"),
      compatibilityDecisions: mounted.compatibilityDecisions,
      shippedBytes: unavailable("fixture is evaluated from source without a production bundle"),
    };
  } finally {
    try {
      if (mounted) {
        await mounted.unmount();
      }
    } finally {
      if (hadRecorder) (globalThis as any)[ENTRY_RECORDER] = previousRecorder;
      else delete (globalThis as any)[ENTRY_RECORDER];
    }
  }
}

export async function collectCompiledShellControl(faults: RuntimeWorkControlFaults = {}): Promise<{
  candidate: RuntimeWorkReport;
  reactControl: RuntimeWorkReport;
}> {
  const hadActEnvironment = Object.hasOwn(globalThis, ACT_ENVIRONMENT);
  const previousActEnvironment = (globalThis as any)[ACT_ENVIRONMENT];
  (globalThis as any)[ACT_ENVIRONMENT] = true;
  try {
    const reactControl = await collectArm("react-control", faults);
    const candidate = await collectArm("candidate", faults);
    return { candidate, reactControl };
  } finally {
    if (hadActEnvironment) (globalThis as any)[ACT_ENVIRONMENT] = previousActEnvironment;
    else delete (globalThis as any)[ACT_ENVIRONMENT];
  }
}
