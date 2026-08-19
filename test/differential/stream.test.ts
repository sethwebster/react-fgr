// @vitest-environment node
//
// No DOM: this is a server render, and the bridge decides it is one from the
// build's declaration. Chromium's DOM is exercised by `test/rsc.test.ts`.
import * as React from "react";
import { renderToReadableStream } from "react-dom/server.edge";
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compiler/index.js";
import * as runtime from "../../src/runtime/index.js";
import * as reactCompat from "../../src/runtime/react.js";
import { declareServerEnvironment } from "../../src/runtime/server.js";

/**
 * A compiled subtree that is not ready yet, inside React's streaming renderer.
 *
 * A server render is one synchronous pass, so a compiled boundary can only emit
 * its fallback there: nothing reveals it later. The bridge therefore reports
 * what the pass was waiting on and suspends to React's nearest boundary, which
 * does have the machinery — it ships its fallback with the shell and streams
 * the compiled markup in once the thenables settle.
 *
 * Deliberately no boundary of the bridge's own making. React hydration matches
 * the element tree, and the client cannot know whether a given subtree waited,
 * so a boundary present on one side only is a mismatch.
 */

declareServerEnvironment();
const injected = { ...runtime, ...reactCompat, React };

function build(source: string) {
  const result = compile(source, { inject: true, hydratable: true });
  const names = result.ir.components.map((component) => component.name);
  return new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`)(injected) as Record<string, any>;
}

async function chunksOf(element: React.ReactElement): Promise<string[]> {
  const stream = await renderToReadableStream(element);
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
    chunks.push(decoder.decode(chunk, { stream: true }));
  }
  return chunks;
}

describe("a compiled subtree that suspends on the server", () => {
  it("ships React's fallback with the shell, then streams the compiled markup in", async () => {
    let settle: (value: string) => void = () => {};
    (globalThis as any).slow = new Promise<string>((resolve) => {
      settle = resolve;
    });

    const compiled = build(`function Late() { const value = use(slow); return <p id="late">{value}</p>; }`);
    const Bridged = reactCompat.bridge(compiled.Late);
    const tree = React.createElement(
      "main",
      null,
      React.createElement(
        React.Suspense,
        { fallback: React.createElement("span", { id: "fallback" }, "loading") },
        React.createElement(Bridged, null),
      ),
    );

    setTimeout(() => settle("arrived"), 20);
    const chunks = await chunksOf(tree);

    // More than one chunk is the whole point: the shell did not wait.
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0]).toContain('<span id="fallback">loading</span>');
    expect(chunks[0]).not.toContain('id="late"');

    const rest = chunks.slice(1).join("");
    expect(rest).toContain('<p id="late">arrived</p>');
  }, 15_000);

  it("resolves a chain, not just the first wave", async () => {
    // The second thenable is only created once the first has settled, so a
    // single pass over the pending set would stop short of it.
    let settleFirst: (value: string) => void = () => {};
    const first = new Promise<string>((resolve) => {
      settleFirst = resolve;
    });
    (globalThis as any).first = first;
    (globalThis as any).second = first.then(() => new Promise((resolve) => setTimeout(() => resolve("both"), 10)));

    const compiled = build(`
      function Chained() {
        const a = use(first);
        const b = use(second);
        return <p id="chain">{a}-{b}</p>;
      }
    `);
    const Bridged = reactCompat.bridge(compiled.Chained);
    const tree = React.createElement(
      React.Suspense,
      { fallback: React.createElement("span", null, "waiting") },
      React.createElement(Bridged, null),
    );

    setTimeout(() => settleFirst("one"), 10);
    const html = (await chunksOf(tree)).join("");
    // Both waves are present, so the loop went round twice. The comments are
    // this build's hydration anchors, not separators.
    expect(html).toMatch(/<p id="chain">one<!--\d+-->-both<!--\d+--><\/p>/);
  }, 15_000);

  it("emits in one pass when nothing suspends", async () => {
    const compiled = build(`function Plain() { return <p id="plain">ready</p>; }`);
    const Bridged = reactCompat.bridge(compiled.Plain);
    const chunks = await chunksOf(React.createElement("main", null, React.createElement(Bridged, null)));
    // No boundary, no second chunk: a subtree that is ready must cost nothing.
    expect(chunks.join("")).toContain('<p id="plain">ready</p>');
    expect(chunks.join("")).not.toContain("<!--$?-->");
  }, 15_000);
});
