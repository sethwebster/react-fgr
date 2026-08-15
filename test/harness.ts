import * as React from "react";
import { compile, describeGraph, type CompileResult } from "../src/compiler/index.js";
import * as runtime from "../src/runtime/index.js";
import * as reactCompat from "../src/runtime/react.js";

export interface Compiled extends CompileResult {
  exports: Record<string, any>;
  graph: string;
}

const injected = { ...runtime, ...reactCompat, React };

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
