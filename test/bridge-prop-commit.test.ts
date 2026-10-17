import * as React from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { bridge } from "../src/runtime/react.js";
import { build, tick } from "./harness.js";

it("keeps native bridge handlers on committed props across an abandoned transition", async () => {
  const observed: number[] = [];
  const { exports } = build(`function Row({onReport, height}) { return <button onClick={onReport}>{height}</button>; }`);
  const Row = bridge(exports.Row);
  const pending = new Promise<never>(() => {});
  let update!: React.Dispatch<React.SetStateAction<number>>;
  let attempted = false;
  function Pending({height}: {height: number}) { if (height === 95) { attempted = true; React.use(pending); } return null; }
  function Parent() {
    const [height, setHeight] = React.useState(94); update = setHeight;
    return React.createElement(React.Suspense, {fallback: "loading"},
      React.createElement(Row, {height, onReport: () => observed.push(height)}), React.createElement(Pending, {height}));
  }
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    root.render(React.createElement(Parent)); await tick(5);
    const button = container.querySelector("button")!;
    React.startTransition(() => update(95)); await tick(5);
    expect(attempted).toBe(true); expect(button.textContent).toBe("94");
    button.dispatchEvent(new Event("click", {bubbles: true})); await tick(2);
    expect(observed).toEqual([94]);
    update(96); await tick(5);
    expect(container.querySelector("button")).toBe(button); expect(button.textContent).toBe("96");
    button.dispatchEvent(new Event("click", {bubbles: true})); await tick(2);
    expect(observed).toEqual([94, 96]);
  } finally { root.unmount(); container.remove(); await tick(2); }
});
