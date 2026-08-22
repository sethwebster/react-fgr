import * as React from "react";
import { renderToString as reactRenderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compiler/index.js";
import * as runtime from "../../src/runtime/index.js";
import * as reactCompat from "../../src/runtime/react.js";
import { renderBridged } from "../../src/runtime/server.js";
import { source } from "../../src/runtime/signal.js";
import { h, insert } from "../../src/runtime/dom.js";
import "../../src/runtime/react-server.js";

/**
 * Values crossing a compiled seam must arrive as values, never as the
 * runtime's internal representation.
 *
 * The shape here is the fourth real-app crash (`letters.map is not a
 * function`): a bridge hands props out as compact sources, and forwarding the
 * whole props object into a local hook makes the compiler emit an accessor
 * *returning* a source — two layers where `readInput` unwrapped one. The raw
 * node became `useState`'s initial value and surfaced as type confusion two
 * frames later. `readInput` now normalizes both layers, and the DOM seams
 * guard against any representation that still escapes.
 */

const injected = { ...runtime, ...reactCompat, React };

function build(sourceText: string, names: string[]) {
  const result = compile(sourceText, { inject: true, hydratable: true });
  return new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`)(injected) as Record<string, any>;
}

describe("a whole props object forwarded through a bridge into a hook", () => {
  it("delivers the value, not the runtime's source record", () => {
    const compiled = build(
      `
      function useLetters({ initial }) {
        const [letters] = useState(initial);
        return { letters };
      }
      function List(props) {
        const { letters } = useLetters(props);
        return <p id="list">{letters.join(",")}</p>;
      }
      `,
      ["List"],
    );
    const Bridged = reactCompat.bridge(compiled.List);
    const html = renderBridged(() =>
      reactRenderToString(React.createElement(Bridged, { initial: ["a", "b", "c"] })),
    );
    expect(html).toContain("a,b,c");
  });
});

describe("a member read off a whole-object hook parameter", () => {
  it("normalizes before `??`, so an absent field takes the fallback instead of a truthy source record", () => {
    // The sixth family, found by the fuzzer: `options.start` off a bridge's
    // props proxy is a compact source even when the value is undefined, and
    // `?? fallback` kept the record. The member read now normalizes.
    const compiled = build(
      `
      function useHeld(options) {
        const [held] = useState(options.start ?? ["s0", "s1"]);
        return { held };
      }
      function List(props) {
        const { held } = useHeld(props);
        return <p id="held">{held.join(",")}</p>;
      }
      `,
      ["List"],
    );
    const Bridged = reactCompat.bridge(compiled.List);
    // No `start` prop: the fallback must win, exactly as React's `??` would.
    const html = renderBridged(() => reactRenderToString(React.createElement(Bridged, {})));
    expect(html).toContain("s0,s1");
    // With the prop present, its value flows through.
    const given = renderBridged(() => reactRenderToString(React.createElement(Bridged, { start: ["x", "y"] })));
    expect(given).toContain("x,y");
  });
});

describe("the DOM seam guards", () => {
  it("names a compact source leaking into a prop instead of writing [object Object]", () => {
    expect(() => h("div", { title: source("x") as never })).toThrow(/internal signal source/);
  });

  it("names a compact source leaking into a text position", () => {
    const el = document.createElement("div");
    expect(() => insert(el, source("x") as never)).toThrow(/internal signal source/);
  });
});
