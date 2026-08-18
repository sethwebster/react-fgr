import * as React from "react";
import { renderToString as reactRenderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compiler/index.js";
import * as runtime from "../../src/runtime/index.js";
import * as reactCompat from "../../src/runtime/react.js";
import "../../src/runtime/server.js";

/**
 * Stage 5: a framework owns the call to `react-dom/server`, so it cannot wrap
 * that call in `renderBridged`. The window therefore opens by itself when the
 * server entry is loaded and there is no document — which is what a server
 * bundle looks like and what a browser never does.
 *
 * The test removes `document` for the duration, because that absence *is* the
 * condition under test; asserting it any other way would assert the mock.
 */

const injected = { ...runtime, ...reactCompat, React };

function build(source: string) {
  const result = compile(source, { inject: true, hydratable: true });
  const names = result.ir.components.map((c) => c.name);
  return new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`)(injected) as Record<string, any>;
}

/** Runs `fn` in a realm with no `document`, as a server bundle has. */
function withoutDocument<T>(fn: () => T): T {
  const owned = Object.prototype.hasOwnProperty.call(globalThis, "document");
  const saved = (globalThis as { document?: unknown }).document;
  delete (globalThis as { document?: unknown }).document;
  try {
    return fn();
  } finally {
    if (owned) (globalThis as { document?: unknown }).document = saved;
  }
}

describe("a framework that renders without renderBridged", () => {
  const source = `function Leaf({ label }) { return <p id="leaf">{label}</p>; }`;

  it("emits the compiled markup with no wrapper, when there is no document", () => {
    const Bridged = reactCompat.bridge(build(source).Leaf);
    const html = withoutDocument(() =>
      reactRenderToString(React.createElement(Bridged, { label: "auto" })),
    );
    expect(html).toContain('id="leaf"');
    expect(html).toContain("auto");
  });

  it("stays shut in a browser, where a document always exists", () => {
    const Bridged = reactCompat.bridge(build(source).Leaf);
    // Same call, document present: this is the client, and the compiled subtree
    // is mounted by the layout effect rather than serialized.
    const html = reactRenderToString(React.createElement(Bridged, { label: "auto" }));
    expect(html).not.toContain('id="leaf"');
  });
});
