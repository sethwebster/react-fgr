import * as React from "react";
import { createRoot } from "react-dom/client";
import { transformSync } from "esbuild";
import { expect, it, vi } from "vitest";
import { compile } from "../src/compiler/index.js";
import * as runtime from "../src/runtime/index.js";
import * as compatibility from "../src/runtime/react.js";
import { tick } from "./harness.js";

it.each([false, true])("silently remounts every instance without a Refresh preamble (peer installed=%s)", async (installed) => {
  vi.resetModules();
  if (installed) vi.doUnmock("react-refresh/runtime");
  else vi.doMock("react-refresh/runtime", () => { throw new Error("Cannot find package 'react-refresh'"); });
  const {default: refresh} = await import("../src/runtime/react-refresh.js");
  expect(refresh).toBeNull();
  compatibility.registerPreparedRefresh(refresh);
  const warn = vi.spyOn(console, "warn");
  const error = vi.spyOn(console, "error");
  const evaluate = (label: string) => {
    const {code} = compile(`export function Leaf({children}) { return <section>${label}{children}</section>; }`, {
      inject: true, hmr: {moduleId: `prepared-refresh-no-preamble-${installed}`, runtimeModule: "react-fgr/runtime"},
    });
    return new Function("__rt", "require", `${transformSync(code, {
      format: "cjs", define: {"import.meta.hot": "undefined"},
    }).code}; return Leaf;`)({...runtime, ...compatibility, React}, () => runtime);
  };
  function Slot() {
    const [count, setCount] = React.useState(0);
    return React.createElement("button", {onClick: () => setCount(count + 1)}, count);
  }
  const Leaf = compatibility.bridge(evaluate("one"));
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    root.render(React.createElement(React.StrictMode, null, ...[0, 1].map(key => React.createElement(Leaf, {key}, React.createElement(Slot)))));
    await tick(5);
    for (const label of ["two", "three"]) {
      const buttons = [...container.querySelectorAll("button")];
      for (const button of buttons) button.dispatchEvent(new Event("click", {bubbles: true}));
      await tick(3);
      expect(buttons.map(button => button.textContent)).toEqual(["1", "1"]);
      evaluate(label); await tick(5);
      expect([...container.querySelectorAll("section")].map(section => section.textContent)).toEqual([`${label}0`, `${label}0`]);
      expect([...container.querySelectorAll("button")].every(button => !buttons.includes(button))).toBe(true);
      expect(container.querySelectorAll("section")).toHaveLength(2);
    }
    expect(warn.mock.calls).toEqual([]);
    expect(error.mock.calls).toEqual([]);
  } finally {root.unmount(); container.remove(); await tick(3); warn.mockRestore(); error.mockRestore();}
});
