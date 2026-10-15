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
import { buildWithModules, tick } from "./harness.js";

compatibility.registerPreparedRefresh(refresh);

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
