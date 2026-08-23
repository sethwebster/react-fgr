// @vitest-environment node
import * as React from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compile } from "../src/compiler/index.js";
import { useCompiledHook, type CompiledHookShape } from "../src/runtime/react.js";
import { readSource, source, runEvent, writeSource } from "../src/runtime/signal.js";

/**
 * The ninth field crash, exactly: during prerender a React unit destructured
 * a compiled hook's return and `if (!isActive) return null` saw a truthy
 * accessor, walking into `document`. Through the adapter the guard reads the
 * value, the branch returns null, and the server never touches a DOM.
 */

function useFocus() {
  const isActive = source(false);
  return {
    isActive: () => readSource(isActive),
    enter: () => runEvent(() => writeSource(isActive, true)),
  };
}

const SIGNATURE: CompiledHookShape = { shape: "object", fields: { isActive: "accessor", enter: "value" } };

function Overlay() {
  const { isActive } = useCompiledHook(useFocus as never, [], SIGNATURE) as { isActive: boolean };
  if (!isActive) return null;
  return React.createElement("div", { id: "portal-target" }, String(document.body));
}

describe("useCompiledHook on the server", () => {
  it("unwraps to values in one pass, so a false guard stays false", () => {
    const html = renderToString(React.createElement("main", null, React.createElement(Overlay)));
    expect(html).toBe("<main></main>");
  });
});

describe("the bailed-unit rewrite", () => {
  it("routes a sibling-compiled hook call through the adapter, with its manifest shape", () => {
    const result = compile(
      `
      import { useFocus } from "./use-focus";
      export function Panel({ legacy }) {
        const { isActive, enter } = useFocus({ eager: true });
        if (legacy) { void 0; }
        return <div>{isActive ? "on" : "off"}</div>;
      }
      `,
      {
        resolveLocalHook: (name, specifier) =>
          name === "useFocus" && specifier === "./use-focus"
            ? { name, shape: "object", fields: { isActive: "accessor", enter: "value" }, setterOf: {} }
            : null,
      },
    );
    expect(result.code).toContain('import { useCompiledHook } from "react-fgr/runtime/react"');
    expect(result.code).toMatch(/useCompiledHook\(useFocus, \[\{\s*eager: true\s*\}\], \{/);
    expect(result.code).toContain('shape: "object"');
    expect(result.code).toContain('isActive: "accessor"');
  });
});
