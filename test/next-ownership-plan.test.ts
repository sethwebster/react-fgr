// @vitest-environment node
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const built = existsSync(join(root, "packages/next/dist/ownership-plan.js"));
const load = () => import(join(root, "packages/next/dist/ownership-plan.js"));
const loadIntegration = () => import(join(root, "packages/next/dist/index.js"));
interface WebpackConfig {
  module: { rules: Array<{ include?: unknown; use?: Array<{ options?: { includePolicy?: unknown } }> }> };
}
interface WrappedConfig {
  turbopack: { rules: Record<string, Array<{ condition: { all: unknown[] }; loaders: Array<{ options: { includePolicy?: unknown } }> }>> };
  webpack(config: WebpackConfig, context: { isServer: boolean }): WebpackConfig;
}

describe.skipIf(!built)("the production ownership-plan interface", () => {
  it("serializes include constraints identically for sibling and loader decisions", async () => {
    const { matchesIncludePolicy, serializeIncludePolicy } = await load();
    const regex = serializeIncludePolicy(/^(?!.*legacy\.tsx$).*$/);
    expect(matchesIncludePolicy("/app/fast.tsx", regex)).toBe(true);
    expect(matchesIncludePolicy("/app/legacy.tsx", regex)).toBe(false);
    const prefixes = serializeIncludePolicy(["/app/fast", "/app/shared"]);
    expect(matchesIncludePolicy("/app/shared/hook.ts", prefixes)).toBe(true);
    expect(matchesIncludePolicy("/app/other.ts", prefixes)).toBe(false);
    expect(matchesIncludePolicy("/app/fast.tsx", serializeIncludePolicy([]))).toBe(false);
    expect(() => serializeIncludePolicy((() => true) as never)).toThrow("serializable");

    const { withReactFgr } = await loadIntegration();
    const wrapped = withReactFgr({}, { include: ["/app/fast", "/app/shared"] }) as unknown as (
      phase: string,
      context: unknown,
    ) => WrappedConfig;
    const config = wrapped("phase-development-server", {});
    const loaderOptions = config.turbopack.rules["*.tsx"][0].loaders[0].options;
    expect(loaderOptions.includePolicy).toEqual(prefixes);
    expect(config.turbopack.rules["*.tsx"][0].condition.all).toEqual(["browser", { content: /^['"]use client['"]/ }]);
    const webpack = config.webpack({ module: { rules: [] } }, { isServer: true });
    expect(webpack.module.rules[0].use?.[0].options?.includePolicy).toEqual(prefixes);
    expect(webpack.module.rules[0].include).toBeUndefined();
  });

  it("exposes only immutable queries and canonical projections", async () => {
    const { createOwnershipPlan } = await load();
    const plan = createOwnershipPlan({
      file: "/app/importer.tsx",
      owner: "react",
      causes: ["z", "a", "a"],
      units: [
        { id: "/app/importer.tsx#component:Unrelated:owner", kind: "component", owner: "compiled", causes: ["native"] },
        { id: "/app/importer.tsx#component:Mixed:owner", kind: "component", owner: "react", causes: ["fallback"] },
      ],
      contracts: [{
        id: "/app/importer.tsx#module->/app/hook.ts#useThing:reactive:0:contract",
        source: "/app/importer.tsx#module",
        sink: "/app/hook.ts#useThing",
        role: "reactive",
        knowledge: "known",
        strategy: "refusal",
        causes: ["compiled-hook", "react-fallback"],
      }],
      dependencies: ["/app/hook.ts", "/app/hook.ts"],
      manifest: { hooks: {}, components: { Mixed: "bailout", Unrelated: "native" } },
    });
    expect(plan.ownerOf("/app/importer.tsx:owner")).toBe("react");
    expect(plan.ownerOf("/app/importer.tsx#component:Unrelated:owner")).toBe("compiled");
    expect(plan.contractFor("/app/importer.tsx#module->/app/hook.ts#useThing:reactive:0:contract").strategy).toBe("refusal");
    expect(plan.causesFor("/app/importer.tsx:owner")).toEqual(["a", "z"]);
    expect(plan.canonical()).toBe(plan.canonical());
    const moved = createOwnershipPlan({
      file: "/checkout/importer.tsx",
      owner: "react",
      causes: ["z", "a", "a"],
      units: [
        { id: "/checkout/importer.tsx#component:Unrelated:owner", kind: "component", owner: "compiled", causes: ["native"] },
        { id: "/checkout/importer.tsx#component:Mixed:owner", kind: "component", owner: "react", causes: ["fallback"] },
      ],
      contracts: [{
        id: "/checkout/importer.tsx#module->/checkout/hook.ts#useThing:reactive:0:contract",
        source: "/checkout/importer.tsx#module",
        sink: "/checkout/hook.ts#useThing",
        role: "reactive",
        knowledge: "known",
        strategy: "refusal",
        causes: ["compiled-hook", "react-fallback"],
      }],
      dependencies: ["/checkout/hook.ts", "/checkout/hook.ts"],
      manifest: { hooks: {}, components: { Mixed: "bailout", Unrelated: "native" } },
    });
    expect(moved.canonical()).toBe(plan.canonical());
    expect(JSON.parse(plan.canonical()).diagnostics).toEqual([{
      decisionId: "<root>/importer.tsx#module-><root>/hook.ts#useThing:reactive:0:contract",
      code: "ownership-refusal",
      causes: ["compiled-hook", "react-fallback"],
    }]);
    expect(plan.manifestProjection()).toEqual({ hooks: {}, components: { Mixed: "bailout", Unrelated: "native" } });
    expect(() => plan.ownerOf("missing")).toThrow("no decision");
  });

  it("rejects blank provenance and contract identities", async () => {
    const { createOwnershipPlan } = await load();
    const valid = {
      file: "/app/importer.tsx",
      owner: "react" as const,
      causes: ["/app/importer.tsx:fact:fallback"],
      units: [],
      contracts: [{
        id: "/app/importer.tsx#module->/app/hook.ts#useThing:reactive:0:contract",
        source: "/app/importer.tsx#module",
        sink: "/app/hook.ts#useThing",
        role: "reactive" as const,
        knowledge: "known" as const,
        strategy: "refusal" as const,
        causes: ["/app/importer.tsx:fact:fallback"],
      }],
      dependencies: ["/app/hook.ts"],
      manifest: {},
    };
    expect(() => createOwnershipPlan({ ...valid, causes: ["   "] })).toThrow(/cause identities.*nonblank/);
    expect(() => createOwnershipPlan({
      ...valid,
      contracts: [{ ...valid.contracts[0], source: "" }],
    })).toThrow(/contract source and sink identities.*nonblank/);
    expect(() => createOwnershipPlan({ ...valid, dependencies: [""] })).toThrow(/dependency identities.*nonblank/);
  });

  it("represents a known shared context as a context-adapter edge", async () => {
    const { createOwnershipPlan } = await load();
    const id = "/app/provider.tsx#Ctx->/app/consumer.tsx#useContext:context:0:contract";
    const plan = createOwnershipPlan({
      file: "/app/provider.tsx",
      owner: "compiled",
      causes: ["/app/provider.tsx:fact:include-eligible"],
      units: [],
      contracts: [{
        id,
        source: "/app/provider.tsx#Ctx",
        sink: "/app/consumer.tsx#useContext",
        role: "context",
        knowledge: "known",
        strategy: "context-adapter",
        causes: ["/app/provider.tsx#Ctx:fact:shared-context-identity"],
      }],
      dependencies: ["/app/consumer.tsx"],
      manifest: {},
    });
    expect(plan.contractFor(id)).toMatchObject({
      role: "context",
      knowledge: "known",
      strategy: "context-adapter",
    });
    expect(() => createOwnershipPlan({
      file: "/app/provider.tsx",
      owner: "compiled",
      causes: ["/app/provider.tsx:fact:include-eligible"],
      units: [],
      contracts: [{
        id,
        source: "/app/provider.tsx#Ctx",
        sink: "/app/consumer.tsx#useContext",
        role: "context",
        knowledge: "opaque",
        strategy: "context-adapter",
        causes: ["/app/provider.tsx#Ctx:fact:opaque-context"],
      }],
      dependencies: ["/app/consumer.tsx"],
      manifest: {},
    })).toThrow(/strategy does not match/);
    expect(() => createOwnershipPlan({
      file: "/app/provider.tsx",
      owner: "compiled",
      causes: ["/app/provider.tsx:fact:include-eligible"],
      units: [],
      contracts: [{
        id,
        source: "/app/provider.tsx#Ctx",
        sink: "/app/consumer.tsx#useContext",
        role: "mystery",
        knowledge: "known",
        strategy: "context-adapter",
        causes: ["/app/provider.tsx#Ctx:fact:shared-context-identity"],
      }],
      dependencies: ["/app/consumer.tsx"],
      manifest: {},
    } as never)).toThrow(/unknown role/);
  });

  it("represents an escaping render callback at the callback edge", async () => {
    const { createOwnershipPlan } = await load();
    const id = "/app/toast.tsx#callback->sonner#custom:render-callback:0:contract";
    const plan = createOwnershipPlan({
      file: "/app/toast.tsx",
      owner: "compiled",
      causes: ["/app/toast.tsx:fact:include-eligible"],
      units: [],
      contracts: [{
        id,
        source: "/app/toast.tsx#callback",
        sink: "sonner#custom",
        role: "render-callback",
        knowledge: "opaque",
        strategy: "callback-adapter",
        causes: ["/app/toast.tsx#callback:fact:opaque-render-callback"],
      }],
      dependencies: [],
      manifest: {},
    });
    expect(plan.contractFor(id)).toMatchObject({
      role: "render-callback",
      knowledge: "opaque",
      strategy: "callback-adapter",
    });
    const viewId = "/app/panel.tsx#renderBadge->/app/panel.tsx#child:compiled-view:0:contract";
    const viewPlan = createOwnershipPlan({
      file: "/app/panel.tsx",
      owner: "compiled",
      causes: ["/app/panel.tsx:fact:include-eligible"],
      units: [],
      contracts: [{
        id: viewId,
        source: "/app/panel.tsx#renderBadge",
        sink: "/app/panel.tsx#child",
        role: "compiled-view",
        knowledge: "known",
        strategy: "callback-adapter",
        causes: ["/app/panel.tsx#renderBadge:fact:compiled-view-to-react-value"],
      }],
      dependencies: [],
      manifest: {},
    });
    expect(viewPlan.contractFor(viewId).strategy).toBe("callback-adapter");
    expect(() => createOwnershipPlan({
      file: "/app/toast.tsx",
      owner: "compiled",
      causes: ["/app/toast.tsx:fact:include-eligible"],
      units: [],
      contracts: [{
        id,
        source: "/app/toast.tsx#callback",
        sink: "sonner#custom",
        role: "context",
        knowledge: "opaque",
        strategy: "callback-adapter",
        causes: ["/app/toast.tsx#callback:fact:opaque-render-callback"],
      }],
      dependencies: [],
      manifest: {},
    })).toThrow(/strategy does not match/);
  });
});
