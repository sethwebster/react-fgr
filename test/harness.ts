import * as React from "react";
import { compile, describeGraph, type CompileResult } from "../src/compiler/index.js";
import * as runtime from "../src/runtime/index.js";
import * as reactCompat from "../src/runtime/react.js";
import { __flushEventCheckpointForTests } from "../src/runtime/signal.js";

export interface Compiled extends CompileResult {
  exports: Record<string, any>;
  graph: string;
}

const injected = { ...runtime, ...reactCompat, React };

/** Drains #92's pending microtask checkpoint for synchronous legacy tests. */
export function flushEventCheckpoint(): void {
  __flushEventCheckpointForTests();
}

/**
 * Compiles a source string and evaluates it against the real runtime, so tests
 * assert on behavior in a live DOM rather than on generated text.
 */
export function build(source: string, options: { manifests?: import("../src/compiler/index.js").ManifestSet } = {}): Compiled {
  const result = compile(source, { inject: true, manifests: options.manifests });
  const names = topLevelNames(result);
  const factory = new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`);
  return { ...result, exports: factory(injected), graph: describeGraph(result.ir) };
}

/** Compiles as a real module, for assertions about emitted imports. */
export function compileModule(source: string): CompileResult {
  return compile(source);
}

function topLevelNames(result: CompileResult): string[] {
  return [...result.ir.components.map((c) => c.name), ...result.ir.hooks.map((h) => h.name)];
}

export function mount(component: (props: any) => any, props: Record<string, any> = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const dispose = runtime.render(() => component(props), container);
  return {
    container,
    dispose,
    get html() {
      return container.innerHTML.replace(/<!---->/g, "");
    },
    get text() {
      return container.textContent ?? "";
    },
    find(selector: string) {
      const el = container.querySelector(selector);
      if (!el) throw new Error(`no element matches ${selector}`);
      return el as HTMLElement;
    },
    click(selector: string) {
      this.find(selector).dispatchEvent(new Event("click", { bubbles: true }));
      // Most legacy unit tests assert immediately after this convenience call.
      // Real browser/differential tests dispatch directly and observe #92's
      // microtask checkpoint; only this synchronous harness drains it early.
      flushEventCheckpoint();
    },
  };
}

/** Lets React's scheduler flush. React roots render asynchronously. */
export async function tick(times = 2) {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Counts runtime graph work across a block, for asserting fine-grained updates. */
export function measure<T>(fn: () => T): { result: T; computations: number; effects: number } {
  const before = { computations: runtime.stats.computations, effects: runtime.stats.effects };
  const result = fn();
  return {
    result,
    computations: runtime.stats.computations - before.computations,
    effects: runtime.stats.effects - before.effects,
  };
}

/**
 * Compiles a module that imports real npm packages. Import declarations are
 * satisfied from a module map the test supplies (already-imported namespaces),
 * so the compiled code runs against the genuine libraries, not stand-ins.
 */
export async function buildWithModules(
  source: string,
  modules: Record<string, Record<string, any>>,
  options: Pick<
    import("../src/compiler/index.js").CompileOptions,
    "manifests" | "resolveLocalComponent" | "resolveLocalHook" | "resolveExternalImport"
  > = {},
): Promise<Compiled> {
  const result = compile(source, { inject: true, ...options });
  const names = topLevelNames(result);

  // Recover the import bindings the compiler saw and bind them from the module map.
  const { parseModule } = await import("../src/compiler/index.js");
  const program = parseModule(source).program;
  const bindings: string[] = [];
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration") continue;
    const spec = statement.source.value;
    if (spec === "react" || spec === "react-dom") continue;
    const mod = modules[spec];
    if (!mod) throw new Error(`buildWithModules: no module supplied for "${spec}"`);
    for (const s of statement.specifiers) {
      const local = s.local.name;
      if (s.type === "ImportDefaultSpecifier") bindings.push(`const ${local} = __mods[${JSON.stringify(spec)}].default ?? __mods[${JSON.stringify(spec)}];`);
      else if (s.type === "ImportNamespaceSpecifier") bindings.push(`const ${local} = __mods[${JSON.stringify(spec)}];`);
      else {
        const imported = s.imported.type === "Identifier" ? s.imported.name : s.imported.value;
        bindings.push(`const ${local} = __mods[${JSON.stringify(spec)}][${JSON.stringify(imported)}];`);
      }
    }
  }

  const factory = new Function("__rt", "__mods", `${bindings.join("\n")}\n${result.code}\nreturn { ${names.join(", ")} };`);
  return { ...result, exports: factory({ ...injected, externalModules: modules }, modules), graph: describeGraph(result.ir) };
}

/** Group neutral source fixtures using the public, module-keyed manifest API. */
export function sourceManifests(configs: import("../src/compiler/index.js").ExternalSourceConfig[]): import("../src/compiler/index.js").ManifestSet {
  const manifests: import("../src/compiler/index.js").ManifestSet = {};
  for (const { module, ...source } of configs) {
    (manifests[module] ??= {}).sources ??= [];
    manifests[module].sources!.push(source);
  }
  return manifests;
}
