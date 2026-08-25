import * as React from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createRoot, effectOwned, readSource, source, writeSourceValue } from "../src/runtime/signal.js";
import { contractForShape } from "./ownership-plan-spec.js";

/**
 * Phase 3 feasibility proof (#72), intentionally test-only.
 *
 * A slot-bearing host closure belongs wholly to React. Compiled execution owns
 * its state/computation and publishes committed snapshots through the public
 * external-store API; it never mutates the closure's DOM. This preserves the
 * author's element structure and lets opaque children stay in the outer React
 * server/hydration tree without a portal, nested root, or detached render.
 */

interface Snapshot {
  count: number;
  childFirst: boolean;
}

interface SlotCounters {
  compiledSetupEntries: number;
  compiledRecomputations: number;
  compiledDomMutations: number;
  reactCommits: number;
  reactDomMutations: number;
  bridges: number;
  islands: number;
  maxAlternatingDepth: number;
  hostOwnershipTransitions: number;
  retainedChildIdentity: boolean;
  hydrationRecoverableErrors: number;
  bundleBytes: { status: "not-applicable"; reason: string };
}

function compiledSlotModel(initial: Snapshot) {
  let snapshot = initial;
  let mounted = false;
  const input = source(initial, { equals: false });
  const listeners = new Set<() => void>();
  const counters: SlotCounters = {
    compiledSetupEntries: 0,
    compiledRecomputations: 0,
    compiledDomMutations: 0,
    reactCommits: 0,
    reactDomMutations: 0,
    bridges: 1,
    islands: 0,
    maxAlternatingDepth: 1,
    hostOwnershipTransitions: 1,
    retainedChildIdentity: false,
    hydrationRecoverableErrors: 0,
    bundleBytes: { status: "not-applicable", reason: "test-only feasibility spike" },
  };
  return {
    counters,
    getSnapshot: () => snapshot,
    getServerSnapshot: () => initial,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    mount() {
      if (mounted) throw new Error("compiled slot model mounted twice");
      mounted = true;
      counters.compiledSetupEntries++;
      const dispose = createRoot((disposeRoot) => {
        let first = true;
        effectOwned(() => {
          snapshot = readSource(input);
          if (first) first = false;
          else {
            counters.compiledRecomputations++;
            for (const listener of listeners) listener();
          }
        });
        return disposeRoot;
      });
      return () => {
        mounted = false;
        dispose();
      };
    },
    update(next: Snapshot) {
      writeSourceValue(input, next);
    },
  };
}

type SlotModel = ReturnType<typeof compiledSlotModel>;

function ReactOwnedSlotRegion({ model, children }: { model: SlotModel; children: React.ReactElement }) {
  const snapshot = React.useSyncExternalStore(model.subscribe, model.getSnapshot, model.getServerSnapshot);
  React.useLayoutEffect(() => model.mount(), [model]);
  React.useLayoutEffect(() => { model.counters.reactCommits++; }, [model, snapshot]);
  return slotRegion(snapshot, children);
}

function slotRegion(snapshot: Snapshot, children: React.ReactElement) {
  const staticRegion = React.createElement("span", { id: "compiled-value", key: "compiled" }, snapshot.count);
  return React.createElement(
    "section",
    { id: "slot-region", "data-order": snapshot.childFirst ? "child-first" : "child-last" },
    ...(snapshot.childFirst ? [children, staticRegion] : [staticRegion, children]),
  );
}

const SlotContext = React.createContext("missing");
const OpaqueChild = React.forwardRef<HTMLElement>(function OpaqueChild(_props, ref) {
  const value = React.useContext(SlotContext);
  const [identity] = React.useState("retained");
  return React.createElement("strong", { id: "opaque-child", ref, "data-context": value }, identity);
});

const tree = (model: SlotModel, ref: React.RefObject<HTMLElement | null>) =>
  React.createElement(
    SlotContext.Provider,
    { value: "ambient" },
    React.createElement(
      ReactOwnedSlotRegion,
      { model, children: React.createElement(OpaqueChild, { key: "opaque", ref }) },
    ),
  );

const controlTree = (snapshot: Snapshot) =>
  React.createElement(
    SlotContext.Provider,
    { value: "ambient" },
    slotRegion(snapshot, React.createElement(OpaqueChild, { key: "opaque", ref: React.createRef<HTMLElement>() })),
  );

describe("Phase 3 public React-owned slot feasibility", () => {
  it("interleaves on the outer server render and hydrates one owner without losing identity", async () => {
    const initial = { count: 1, childFirst: false };
    expect(contractForShape("react", "compiled", "known", "react-renderable").strategy).toBe("react-owned-slot");
    expect(contractForShape("react", "compiled", "opaque", "react-renderable").strategy).toBe("react-owned-slot");
    const serverModel = compiledSlotModel(initial);
    const html = renderToString(tree(serverModel, React.createRef<HTMLElement>()));
    expect(html).toBe(renderToString(controlTree(initial)));
    expect(html).toContain(
      '<section id="slot-region" data-order="child-last"><span id="compiled-value">1</span><strong id="opaque-child" data-context="ambient">retained</strong></section>',
    );

    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);
    const serverRegion = container.querySelector("#slot-region") as HTMLElement;
    const serverChild = container.querySelector("#opaque-child") as HTMLElement;
    const clientModel = compiledSlotModel(initial);
    const childRef = React.createRef<HTMLElement>();
    const recoverable: unknown[] = [];

    const root = await React.act(async () =>
      hydrateRoot(container, tree(clientModel, childRef), {
        onRecoverableError: (error) => recoverable.push(error),
      }),
    );
    await React.act(async () => {});
    clientModel.counters.hydrationRecoverableErrors = recoverable.length;

    expect(recoverable).toEqual([]);
    expect(container.querySelector("#slot-region")).toBe(serverRegion);
    expect(container.querySelector("#opaque-child")).toBe(serverChild);
    expect(childRef.current).toBe(serverChild);
    expect(serverChild.dataset.context).toBe("ambient");
    expect(clientModel.counters.compiledSetupEntries).toBe(1);

    const mutations: MutationRecord[] = [];
    const observer = new MutationObserver((records) => mutations.push(...records));
    observer.observe(serverRegion, { attributes: true, childList: true, characterData: true, subtree: true });
    await React.act(async () => {
      clientModel.update({ count: 2, childFirst: true });
    });
    await Promise.resolve();
    mutations.push(...observer.takeRecords());
    observer.disconnect();
    clientModel.counters.reactDomMutations = mutations.length;
    clientModel.counters.retainedChildIdentity = container.querySelector("#opaque-child") === serverChild;

    expect(serverRegion.dataset.order).toBe("child-first");
    expect(serverRegion.firstElementChild).toBe(serverChild);
    expect(container.querySelector("#compiled-value")?.textContent).toBe("2");
    expect(serverRegion.outerHTML).toBe(renderToString(controlTree({ count: 2, childFirst: true })));
    expect(childRef.current).toBe(serverChild);
    expect(serverChild.textContent).toBe("retained");
    expect(clientModel.counters).toEqual({
      compiledSetupEntries: 1,
      compiledRecomputations: 1,
      compiledDomMutations: 0,
      reactCommits: 2,
      reactDomMutations: 4,
      bridges: 1,
      islands: 0,
      maxAlternatingDepth: 1,
      hostOwnershipTransitions: 1,
      retainedChildIdentity: true,
      hydrationRecoverableErrors: 0,
      bundleBytes: { status: "not-applicable", reason: "test-only feasibility spike" },
    });
    root.unmount();
    container.remove();
  });
});
