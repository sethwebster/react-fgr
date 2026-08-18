import * as React from "react";
import { renderToString as reactRenderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compiler/index.js";
import * as runtime from "../../src/runtime/index.js";
import * as reactCompat from "../../src/runtime/react.js";
import { declareServerEnvironment } from "../../src/runtime/server.js";

/**
 * Which realm a bridge is rendering in is a fact about the build, not something
 * to be inferred at run time.
 *
 * It used to be inferred, from `typeof document === "undefined"`. That is only
 * *sufficient* evidence of a server, never necessary: a server that renders
 * with a DOM implementation loaded — this file, a framework that polyfills one,
 * any in-process SSR next to a test environment — has a `document` and is still
 * a server. There the bridge read "browser", emitted an empty
 * `<fgr-children>` host, and said nothing. A silent hole in the page is the
 * worst shape that failure could take, which is why the build now declares it.
 *
 * This file runs under the suite's default happy-dom, so `document` exists
 * throughout. That is the whole point.
 */

const injected = { ...runtime, ...reactCompat, React };

function build(source: string) {
  const result = compile(source, { inject: true, hydratable: true });
  const names = result.ir.components.map((component) => component.name);
  return new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`)(injected) as Record<string, any>;
}

const COMPILED = `
  function Leaf({ label }) {
    return <p id="compiled">{label}</p>;
  }
`;

describe("a server that has a document", () => {
  it("emits the compiled subtree once the build has declared the realm", () => {
    expect(typeof document).not.toBe("undefined");

    const Bridged = reactCompat.bridge(build(COMPILED).Leaf);
    const render = () =>
      reactRenderToString(React.createElement("main", null, React.createElement(Bridged, { label: "hello" })));

    // Before the declaration the realm is indistinguishable from a browser by
    // the only evidence available at run time, and the host serializes empty.
    // This is the regression, asserted rather than described.
    const inferred = render();
    expect(inferred).toContain("<fgr-children");
    expect(inferred).not.toContain('id="compiled"');

    // The Vite plugin emits this call into every module it builds for a server
    // environment; a hand-assembled server entry calls it itself.
    declareServerEnvironment();

    const declared = render();
    expect(declared).toContain('<p id="compiled">');
    expect(declared).toContain("hello");
  });
});
