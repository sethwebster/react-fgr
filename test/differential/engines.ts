/**
 * Differential trace harness: runs one fixture source under React 19 and under
 * react-fgr and exposes the same driver surface for both, so a test asserts
 * one expected trace and one expected DOM against both engines.
 *
 * Fixtures are plain React source strings. Hooks and React globals resolve to
 * React in the React engine and to the compiled runtime in the FGR engine.
 * Fixtures record observable events through the global `record(event)`.
 */
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { transformSync } from "esbuild";
import { compile } from "../../src/compiler/index.js";
import { bridge } from "../../src/runtime/react.js";
import { build, mount, tick } from "../harness.js";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

export interface Engine {
  readonly name: "react" | "fgr" | "bridge";
  readonly html: string;
  readonly text: string;
  find(selector: string): HTMLElement;
  query(selector: string): HTMLElement | null;
  /** Dispatches a click and settles all resulting work. */
  click(selector: string): Promise<void>;
  /** Settles queued asynchronous work (resolved thenables, Transitions). */
  settle(): Promise<void>;
  /** Runs `fn` (which may resolve promises) and settles. */
  act(fn: () => void | Promise<void>): Promise<void>;
  unmount(): Promise<void>;
}

const REACT_PREAMBLE = `
const {
  useState, useEffect, useLayoutEffect, useInsertionEffect, useRef, useMemo, useCallback,
  useReducer, useContext, createContext, useTransition, useDeferredValue, useSyncExternalStore,
  useId, useImperativeHandle, use, Suspense, memo, forwardRef, startTransition, lazy, Fragment,
  useOptimistic, useActionState, useEffectEvent,
} = React;
class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error) { if (this.props.onError) this.props.onError(error); }
  render() {
    if (this.state.failed) return this.props.fallback ?? null;
    return this.props.children;
  }
}
`;

/** Names exported by the fixture, taken from the same parse both engines share. */
function fixtureNames(source: string): string[] {
  const result = compile(source, { inject: true });
  return [...result.ir.components.map((c) => c.name), ...result.ir.hooks.map((h) => h.name)];
}

function normalizeHtml(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, "");
}

export interface ReactOptions {
  /** Wrap the root in `<React.StrictMode>`. */
  strict?: boolean;
  /**
   * Component names to replace with `bridge(compiled)` — the React tree then
   * hosts compiled subtrees at those seams. The engine reports as "bridge".
   */
  bridged?: string[];
}

export async function runReact(
  source: string,
  root = "App",
  props: Record<string, unknown> = {},
  options: ReactOptions = {},
): Promise<Engine> {
  const { code } = transformSync(source, {
    loader: "jsx",
    jsx: "transform",
    jsxFactory: "React.createElement",
    jsxFragment: "React.Fragment",
  });
  const names = fixtureNames(source);
  const bridged = options.bridged ?? [];
  // Function declarations are mutable bindings: rebinding after the fixture
  // body makes every reference inside the fixture resolve to the bridge. A
  // `const` unit is loosened to `let` first so the same rebinding works.
  const rebindable = bridged.reduce(
    (text, name) => text.replace(new RegExp(`\\bconst (${name}\\s*=)`), "let $1"),
    code,
  );
  const rebind = bridged.map((name) => `${name} = __bridged[${JSON.stringify(name)}];`).join("\n");
  const factory = new Function(
    "React",
    "__bridged",
    `${REACT_PREAMBLE}\n${rebindable}\n${rebind}\nreturn { ${names.join(", ")} };`,
  );
  let bridgedComponents: Record<string, React.ComponentType<any>> = {};
  if (bridged.length) {
    const compiled = build(source);
    for (const name of bridged) {
      const unit = compiled.report.find((u) => u.name === name);
      if (!unit || unit.mode !== "native") throw new Error(`bridge: ${name} is not a native compiled component`);
      bridgedComponents[name] = bridge(compiled.exports[name]);
    }
  }
  const exports = factory(React, bridgedComponents) as Record<string, React.ComponentType<any>>;
  const container = document.createElement("div");
  document.body.appendChild(container);
  let reactRoot: Root | null = createRoot(container);
  const settle = async () => {
    await React.act(async () => {
      await tick();
    });
  };
  const element = React.createElement(exports[root], props);
  await React.act(async () => {
    reactRoot!.render(options.strict ? React.createElement(React.StrictMode, null, element) : element);
  });
  await settle();
  const find = (selector: string) => {
    const el = container.querySelector(selector);
    if (!el) throw new Error(`react: no element matches ${selector}`);
    return el as HTMLElement;
  };
  return {
    name: bridged.length ? "bridge" : "react",
    get html() {
      return normalizeHtml(container.innerHTML);
    },
    get text() {
      return container.textContent ?? "";
    },
    find,
    query: (selector) => container.querySelector(selector) as HTMLElement | null,
    async click(selector) {
      const el = find(selector);
      await React.act(async () => {
        el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      await settle();
    },
    settle,
    async act(fn) {
      await React.act(async () => {
        await fn();
        await tick();
      });
      await settle();
    },
    async unmount() {
      if (!reactRoot) return;
      const root = reactRoot;
      reactRoot = null;
      await React.act(() => root.unmount());
      container.remove();
    },
  };
}

export async function runFgr(source: string, root = "App", props: Record<string, unknown> = {}): Promise<Engine> {
  const { exports, report } = build(source);
  const foreign = report.filter((unit) => unit.mode !== "native");
  if (foreign.length) {
    throw new Error(`fgr: fixture is not fully native: ${foreign.map((u) => `${u.name}:${u.mode}`).join(", ")}`);
  }
  const view = mount(exports[root], props);
  let unmounted = false;
  return {
    name: "fgr",
    get html() {
      return normalizeHtml(view.container.innerHTML);
    },
    get text() {
      return view.text;
    },
    find: (selector) => view.find(selector),
    query: (selector) => view.container.querySelector(selector) as HTMLElement | null,
    async click(selector) {
      view.find(selector).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await tick();
    },
    settle: () => tick(),
    async act(fn) {
      await fn();
      await tick();
    },
    async unmount() {
      if (unmounted) return;
      unmounted = true;
      view.dispose();
      view.container.remove();
    },
  };
}

export interface Recorder {
  trace: string[];
  reset(): void;
  /** Installs `record` and any fixture globals; returns the engine after mount. */
}

/** Installs the `record` global and clears the trace between engines. */
export function recorder(): { trace: string[]; take(): string[] } {
  const trace: string[] = [];
  (globalThis as any).record = (event: unknown) => trace.push(String(event));
  return {
    trace,
    take() {
      const taken = trace.splice(0);
      return taken;
    },
  };
}

/**
 * Runs `scenario` under both engines with a fresh recorder and fixture
 * globals per run, then returns both results for comparison.
 */
export async function differential<T>(
  source: string,
  scenario: (engine: Engine, trace: { take(): string[] }) => Promise<T>,
  options: { globals?: () => Record<string, unknown>; root?: string; strict?: boolean; bridged?: string[] } = {},
): Promise<{ react: T; fgr: T; bridge?: T }> {
  const run = async (engineFactory: () => Promise<Engine>) => {
    const rec = recorder();
    if (options.globals) Object.assign(globalThis, options.globals());
    const engine = await engineFactory();
    try {
      return await scenario(engine, rec);
    } finally {
      await engine.unmount();
    }
  };
  const react = await run(() => runReact(source, options.root, {}, { strict: options.strict }));
  const fgr = await run(() => runFgr(source, options.root));
  if (!options.bridged?.length) return { react, fgr };
  const bridged = await run(() => runReact(source, options.root, {}, { strict: options.strict, bridged: options.bridged }));
  return { react, fgr, bridge: bridged };
}
