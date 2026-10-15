import * as React from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { bridge } from "../src/runtime/react.js";
import { buildWithModules, tick } from "./harness.js";

it("uses React DOM prop names in a prepared view", async () => {
  const errors = vi.spyOn(console, "error");
  const {exports} = await buildWithModules(`
    function Row({children}) { return <label class="row" htmlFor="input">{children}<input id="input" /></label>; }
  `, {});
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    root.render(React.createElement(bridge(exports.Row), null, "row")); await tick(5);
    expect(container.querySelector("label")?.className).toBe("row");
    expect(container.querySelector("label")?.htmlFor).toBe("input");
    expect(errors.mock.calls).toEqual([]);
  } finally {root.unmount(); container.remove(); await tick(3); errors.mockRestore();}
});
