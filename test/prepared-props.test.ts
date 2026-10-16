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

it("preserves function-valued data in prepared expression and rest spreads", async () => {
  const format = vi.fn(() => "formatted");
  function Formatter({ format }: { format: () => string }) {
    return React.createElement("p", null, format());
  }
  const {exports} = await buildWithModules(`
    import { Formatter, format } from "formatter";
    function Forward({label, ...rest}) { return <Formatter {...rest} />; }
    function Row() { return <section><Formatter {...{format}} /><Forward label="row" {...{format}} /></section>; }
  `, {formatter: {Formatter, format}});
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    root.render(React.createElement(bridge(exports.Row))); await tick(5);
    expect(container.textContent).toBe("formattedformatted");
    expect(format).toHaveBeenCalledTimes(2);
  } finally {root.unmount(); container.remove(); await tick(3);}
});

it.each([false, true])("keeps JSX and render props React-owned through compiled edges (forward=%s)", async (forward) => {
  function useSeed() { return React.useState(94)[0]; }
  const {exports} = await buildWithModules(`
    import {useSeed} from "seed";
    function Header({header}) { return <div>{header}</div>; }
    function Render({render}) { return <section>{render()}</section>; }
    function Forward({header}) { return <Header header={header} />; }
    function ForwardRender({render}) { return <Render render={render} />; }
    function Row({height}) {
      const value = useSeed();
      return <main><${forward ? 'Forward' : 'Header'} header={<b>{value + height}</b>} /><${forward ? 'ForwardRender' : 'Render'} render={() => <i>{value + height}</i>} /></main>;
    }
  `, {seed: {useSeed}});
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    const Row = bridge(exports.Row);
    for (const height of [0, 1]) {
      root.render(React.createElement(Row, {height})); await tick(5);
      expect(container.querySelector("div > b")?.textContent).toBe(String(94 + height));
      expect(container.querySelector("section > i")?.textContent).toBe(String(94 + height));
    }
  } finally {root.unmount(); container.remove(); await tick(3);}
});

it("keeps value and checked controlled in prepared DOM", async () => {
  const {exports} = await buildWithModules(`
    function Row({children}) {
      const [value, setValue] = useState("first");
      return <section>{children}<input value={value} onChange={() => {}} />
        <input type="checkbox" checked={value === "next"} onChange={() => {}} />
        <button onClick={() => setValue("next")}>next</button></section>;
    }
  `, {});
  const container = document.createElement("div"); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    root.render(React.createElement(bridge(exports.Row), null, "row")); await tick(5);
    const [text, checkbox] = container.querySelectorAll("input");
    text.value = "typed";
    checkbox.checked = false;
    container.querySelector("button")!.dispatchEvent(new Event("click", {bubbles: true})); await tick(3);
    expect(text.value).toBe("next");
    expect(checkbox.checked).toBe(true);
  } finally {root.unmount(); container.remove(); await tick(3);}
});
