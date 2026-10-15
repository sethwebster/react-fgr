import * as React from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { bridge } from "../src/runtime/react.js";
import { buildWithModules, tick } from "./harness.js";

it("does not add a host at a compiled-to-compiled edge", async () => {
  const {exports} = await buildWithModules(`
    function Child() { const [count, setCount] = useState(0); return <button onClick={() => setCount(count + 1)}>{count}</button>; }
    function Parent() { return <section><Child /></section>; }
  `, {});
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  let commits = 0;
  try {
    root.render(React.createElement(React.Profiler, {id: "native", onRender: () => { commits++; }}, React.createElement(bridge(exports.Parent)))); await tick(5);
    expect(container.querySelector("section > button")).not.toBeNull();
    const button = container.querySelector("button")!;
    button.dispatchEvent(new Event("click", {bubbles: true})); await tick(3);
    expect(container.querySelector("button")).toBe(button);
    expect(button.textContent).toBe("1");
    expect(commits).toBe(1);
  } finally {root.unmount(); container.remove(); await tick(3);}
});
