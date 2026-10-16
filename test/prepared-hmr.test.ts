vi.hoisted(async () => {
  const {default: refresh} = await import("react-refresh/runtime");
  refresh.injectIntoGlobalHook(globalThis);
});

import * as React from "react";
import refresh from "react-refresh/runtime";
import { createRoot } from "react-dom/client";
import { transformSync } from "esbuild";
import { expect, it, vi } from "vitest";
import { compile } from "../src/compiler/index.js";
import * as runtime from "../src/runtime/index.js";
import * as compatibility from "../src/runtime/react.js";
import { tick } from "./harness.js";

compatibility.registerPreparedRefresh(refresh);

it("keeps an unchanged compiled child reactive after its parent setup is replaced", async () => {
  const childCode = compile(`export function Child() {
    const [value, setValue] = useState(0);
    return <button onClick={() => setValue(value + 1)}>{value}</button>;
  }`, {inject: true, hmr: {moduleId: "retained-child", runtimeModule: "react-fgr/runtime"}}).code;
  const evaluate = (code: string, child?: Function) => new Function("__rt", "require", "Child", `${transformSync(code, {
    format: "cjs", define: {"import.meta.hot": "undefined"},
  }).code}; return ${child ? 'Parent' : 'Child'};`)({...runtime, ...compatibility, React}, () => runtime, child);
  const Child = evaluate(childCode);
  const parent = (label: string) => evaluate(compile(`
    import {Child} from "./Child";
    export function Parent({children}) { return <section>${label}{children}<Child /></section>; }
  `, {inject: true, resolveLocalComponent: () => "native", hmr: {moduleId: "retained-parent", runtimeModule: "react-fgr/runtime"}}).code, Child);
  const Parent = compatibility.bridge(parent("one"));
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    root.render(React.createElement(Parent)); await tick(5);
    const button = container.querySelector("button")!;
    button.dispatchEvent(new Event("click", {bubbles: true})); await tick(3);
    expect(button.textContent).toBe("1");
    parent("two"); await tick(5);
    expect(container.querySelector("button")).toBe(button);
    button.dispatchEvent(new Event("click", {bubbles: true})); await tick(3);
    expect(container.querySelector("section")?.textContent).toBe("two2");
  } finally {root.unmount(); container.remove(); await tick(3);}
});

it.each([false, true])("preserves opaque React state and DOM across setup replacement (foreign=%s)", async (foreign) => {
  const moduleId = `prepared-opaque-hmr-${foreign}`;
  function useSeed() { return React.useState(94)[0]; }
  const evaluate = (version: string) => {
    const { code } = compile(`
      ${foreign ? 'import { useSeed } from "seed";' : ''}
      export function Leaf({children}) {
        ${version === "two" ? 'const label = "two";' : ''}
        ${foreign ? 'const height = useSeed();' : 'const [height] = useState(94);'}
        useLayoutEffect(() => {}, []);
        return <section data-leaf>${version}:{height}{children}</section>;
      }
    `, { inject: true, hmr: {moduleId, runtimeModule: "react-fgr/runtime"} });
    const executable = transformSync(code, {format: "cjs", define: {"import.meta.hot": "undefined"}}).code;
    return new Function("__rt", "useSeed", "require", `${executable}; return Leaf;`)(
      {...runtime, ...compatibility, React}, useSeed, () => runtime,
    );
  };
  function Slot() {
    const [count, setCount] = React.useState(0);
    return React.createElement("button", {onClick: () => setCount(count + 1)}, `slot=${count}`);
  }
  const Leaf = compatibility.bridge(evaluate("one"));
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    root.render(React.createElement(React.StrictMode, null, React.createElement(Leaf, null, React.createElement(Slot))));
    await tick(5);
    const button = container.querySelector("button")!;
    button.dispatchEvent(new Event("click", {bubbles: true})); await tick(3);
    evaluate("two"); await tick(5);
    expect(container.querySelector("section")?.textContent).toBe("two:94slot=1");
    expect(container.querySelector("button")).toBe(button);
    expect(container.querySelectorAll("section")).toHaveLength(1);
  } finally {root.unmount(); container.remove(); await tick(3);}
});

it("remounts a changed custom-hook signature using React Refresh", async () => {
  const errors = vi.spyOn(console, "error");
  function useSeed() { return React.useState(94)[0]; }
  const evaluate = (extra: boolean) => {
    const {code} = compile(`
      import {useSeed} from "seed";
      function useValue() {
        const value = useSeed();
        ${extra ? 'useLayoutEffect(() => {}, []);' : ''}
        return value;
      }
      export function Leaf({children}) { const value = useValue(); return <section>{value}{children}</section>; }
    `, {inject: true, hmr: {moduleId: "prepared-hook-signature", runtimeModule: "react-fgr/runtime"}});
    const executable = transformSync(code, {format: "cjs", define: {"import.meta.hot": "undefined"}}).code;
    return new Function("__rt", "useSeed", "require", `${executable}; return Leaf;`)(
      {...runtime, ...compatibility, React}, useSeed, () => runtime,
    );
  };
  function Slot() {
    const [count, setCount] = React.useState(0);
    return React.createElement("button", {onClick: () => setCount(count + 1)}, count);
  }
  const Leaf = compatibility.bridge(evaluate(false));
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    root.render(React.createElement(Leaf, null, React.createElement(Slot))); await tick(5);
    container.querySelector("button")!.dispatchEvent(new Event("click", {bubbles: true})); await tick(3);
    evaluate(true); await tick(5);
    expect(container.querySelector("section")?.textContent).toBe("940");
    expect(errors.mock.calls).toEqual([]);
  } finally {root.unmount(); container.remove(); await tick(3); errors.mockRestore();}
});

it("remounts when a hoisted argument changes its prepared memo hook count", async () => {
  const errors = vi.spyOn(console, "error");
  function useSeed() { return React.useState(94)[0]; }
  function useProject(value: number | (() => number), seed: number) { return (typeof value === "function" ? value() : value) + seed; }
  const evaluate = (memoized: boolean) => {
    const {code} = compile(`
      import {useSeed, useProject} from "probe";
      export function Leaf({children}) {
        const value = useProject(${memoized ? "() => 1" : "1"}, useSeed());
        return <section>{value}{children}</section>;
      }
    `, {inject: true, hmr: {moduleId: "prepared-argument-signature", runtimeModule: "react-fgr/runtime"}});
    const executable = transformSync(code, {format: "cjs", define: {"import.meta.hot": "undefined"}}).code;
    return new Function("__rt", "useSeed", "useProject", "require", `${executable}; return Leaf;`)(
      {...runtime, ...compatibility, React}, useSeed, useProject, () => runtime,
    );
  };
  function Slot() {
    const [count, setCount] = React.useState(0);
    return React.createElement("button", {onClick: () => setCount(count + 1)}, count);
  }
  const Leaf = compatibility.bridge(evaluate(true));
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    root.render(React.createElement(Leaf, null, React.createElement(Slot))); await tick(5);
    container.querySelector("button")!.dispatchEvent(new Event("click", {bubbles: true})); await tick(3);
    evaluate(false); await tick(5);
    expect(container.querySelector("section")?.textContent).toBe("950");
    expect(container.querySelectorAll("section")).toHaveLength(1);
    expect(errors.mock.calls).toEqual([]);
  } finally {root.unmount(); container.remove(); await tick(3); errors.mockRestore();}
});

it("remounts when HMR changes native eligibility without changing authored hook slots", async () => {
  const errors = vi.spyOn(console, "error");
  function Foreign() { return React.createElement("em", null, "foreign"); }
  function project(read: () => number) { return read() + 94; }
  const evaluate = (projected: boolean) => {
    const {code} = compile(`
      import {Foreign, project} from "probe";
      function useSeed() { const [seed] = useState(94); return seed; }
      function useProject(read, seed) { const value = project(read, seed); return value; }
      export function Leaf() {
        const [count, setCount] = useState(0);
        const read = () => count;
        const value = useProject(read, useSeed());
        return <section><button onClick={() => setCount(count + 1)}>{value}</button>${projected ? '<Foreign />' : ''}</section>;
      }
    `, {inject: true, hmr: {moduleId: "prepared-backend-signature", runtimeModule: "react-fgr/runtime"}});
    const executable = transformSync(code, {format: "cjs", define: {"import.meta.hot": "undefined"}}).code;
    return new Function("__rt", "Foreign", "project", "require", `${executable}; return Leaf;`)(
      {...runtime, ...compatibility, React}, Foreign, project, () => runtime,
    );
  };
  const Leaf = compatibility.bridge(evaluate(false));
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    root.render(React.createElement(Leaf)); await tick(5);
    expect(container.querySelector("button")?.textContent).toBe("94");
    for (const projected of [true, false]) {
      container.querySelector("button")!.dispatchEvent(new Event("click", {bubbles: true})); await tick(3);
      expect(container.querySelector("button")?.textContent).toBe("95");
      evaluate(projected); await tick(5);
      expect(container.querySelector("button")?.textContent).toBe("94");
      expect(container.querySelectorAll("section")).toHaveLength(1);
      expect(container.querySelector("em")?.textContent ?? null).toBe(projected ? "foreign" : null);
    }
    expect(errors.mock.calls).toEqual([]);
  } finally {root.unmount(); container.remove(); await tick(3); errors.mockRestore();}
});
