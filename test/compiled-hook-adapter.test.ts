import * as React from "react";
import { createRoot as createReactRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { useCompiledHook, type CompiledHookShape } from "../src/runtime/react.js";
import { readSource, source, writeSource, runEvent } from "../src/runtime/signal.js";
import { tick } from "./harness.js";

/**
 * The React side of the hook seam (the ninth field crash): a React unit
 * calling a sibling-compiled hook goes through `useCompiledHook`, which owns
 * the convention translation — the compiled hook takes and returns accessors;
 * the React caller sees plain values and re-renders when they change.
 */

// A hand-built hook in the compiled convention: accessor in, accessors out.
function useToggle(labelAccessor: () => string) {
  const on = source(false);
  return {
    on: () => readSource(on),
    label: () => `${labelAccessor()}:${readSource(on) ? "on" : "off"}`,
    toggle: () => runEvent(() => writeSource(on, (previous: boolean) => !previous)),
  };
}

const SIGNATURE: CompiledHookShape = {
  shape: "object",
  fields: { on: "accessor", label: "accessor", toggle: "value" },
};

function Caller({ label }: { label: string }) {
  const { on, label: text, toggle } = useCompiledHook(useToggle as never, [label], SIGNATURE) as {
    on: boolean;
    label: string;
    toggle: () => void;
  };
  if (!on) {
    return React.createElement("button", { id: "t", onClick: toggle }, `closed ${text}`);
  }
  return React.createElement("button", { id: "t", onClick: toggle }, `open ${text}`);
}

describe("useCompiledHook under a React caller", () => {
  it("unwraps values, re-renders on hook state change, and follows argument changes", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = await React.act(async () => createReactRoot(container));
    const render = (label: string) =>
      React.act(async () => root.render(React.createElement(Caller, { label })));

    await render("a");
    const button = container.querySelector("#t") as HTMLButtonElement;
    // Accessors unwrapped: the guard read a value, not a truthy function.
    expect(button.textContent).toBe("closed a:off");

    // Compiled state change re-renders the React caller.
    await React.act(async () => {
      button.click();
      await tick();
    });
    expect(container.querySelector("#t")!.textContent).toBe("open a:on");

    // A changed React argument reaches the compiled graph after commit.
    await render("b");
    await React.act(async () => {
      await tick();
    });
    expect(container.querySelector("#t")!.textContent).toBe("open b:on");

    await React.act(async () => root.unmount());
  });

  it("survives Strict Mode's unmount/remount replay", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = await React.act(async () => createReactRoot(container));
    await React.act(async () =>
      root.render(React.createElement(React.StrictMode, null, React.createElement(Caller, { label: "s" }))),
    );
    await React.act(async () => {
      await tick();
    });
    const button = container.querySelector("#t") as HTMLButtonElement;
    expect(button.textContent).toBe("closed s:off");
    await React.act(async () => {
      button.click();
      await tick();
    });
    expect(container.querySelector("#t")!.textContent).toBe("open s:on");
    await React.act(async () => root.unmount());
  });
});
