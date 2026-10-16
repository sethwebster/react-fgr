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

it("updates a native leaf's effects without another React commit", async () => {
  const seen: number[] = [];
  const {exports} = await buildWithModules(`
    import {seen} from "probe";
    function Row() {
      const [value, setValue] = useState(0);
      useLayoutEffect(() => { seen.push(value); }, [value]);
      return <button onClick={() => setValue(value + 1)}>{value}</button>;
    }
  `, {probe: {seen}});
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  let commits = 0;
  try {
    root.render(React.createElement(React.Profiler, {id: "native-effects", onRender: () => { commits++; }}, React.createElement(bridge(exports.Row)))); await tick(5);
    container.querySelector("button")!.dispatchEvent(new Event("click", {bubbles: true})); await tick(3);
    expect(container.textContent).toBe("1");
    expect(seen).toEqual([0, 1]);
    expect(commits).toBe(1);
  } finally {root.unmount(); container.remove(); await tick(3);}
});

it("keeps a complete native composite subtree out of React updates", async () => {
  const {exports} = await buildWithModules(`
    function Child() { return <p>child</p>; }
    function Parent() {
      const [value, setValue] = useState(0);
      return <section><button onClick={() => setValue(value + 1)}>{value}</button><Child /></section>;
    }
  `, {});
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  let commits = 0;
  try {
    root.render(React.createElement(React.Profiler, {id: "native-tree", onRender: () => { commits++; }}, React.createElement(bridge(exports.Parent)))); await tick(5);
    const child = container.querySelector("p");
    container.querySelector("button")!.dispatchEvent(new Event("click", {bubbles: true})); await tick(3);
    expect(container.textContent).toBe("1child");
    expect(container.querySelector("p")).toBe(child);
    expect(commits).toBe(1);
  } finally {root.unmount(); container.remove(); await tick(3);}
});
