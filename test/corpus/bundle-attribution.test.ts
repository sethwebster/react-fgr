// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { build } from "vite";
import {
  attributeProductionJs,
  chunksFromViteOutput,
  type AttributionChunk,
} from "./bundle-attribution.js";

describe("production bundle-byte attribution", () => {
  it("apportions exact emitted bytes deterministically and counts each chunk once", () => {
    const chunks: AttributionChunk[] = [
      {
        fileName: "entry.js",
        codeBytes: 10,
        modules: {
          "/repo/node_modules/react/index.js": 3,
          "/repo/src/runtime/signal.ts": 2,
        },
      },
      {
        fileName: "shared.js",
        codeBytes: 7,
        modules: {
          "/repo/src/runtime/react.ts": 2,
          "/repo/src/App.tsx": 1,
        },
      },
    ];
    const reversed = chunks.map((chunk) => ({
      ...chunk,
      modules: Object.fromEntries(Object.entries(chunk.modules).reverse()),
    })).reverse();

    const report = attributeProductionJs(chunks, { reactFgrRoots: ["/repo"] });
    expect(attributeProductionJs(reversed, { reactFgrRoots: ["/repo"] })).toEqual(report);
    expect(report).toEqual({
      methodVersion: 1,
      method: "proportional-rendered-module-weight",
      reactRuntime: 6,
      compiledRuntime: 4,
      adapters: { "react-interop": 5 },
      application: 2,
      total: 17,
      chunks: 2,
    });
    expect(report.reactRuntime + report.compiledRuntime + Object.values(report.adapters).reduce((a, b) => a + b, 0) + report.application).toBe(report.total);
  });

  it("rejects duplicate chunks and invalid byte or module weights", () => {
    const valid: AttributionChunk = { fileName: "a.js", codeBytes: 1, modules: { "/src/App.ts": 1 } };
    expect(() => attributeProductionJs([valid, valid])).toThrow("duplicate emitted chunk a.js");
    expect(() => attributeProductionJs([{ ...valid, codeBytes: -1 }])).toThrow("a.js codeBytes must be a non-negative integer");
    expect(() => attributeProductionJs([{ ...valid, modules: { "/src/App.ts": Number.NaN } }])).toThrow(
      "a.js module /src/App.ts weight must be a non-negative finite number",
    );
  });

  it("pins largest-remainder ties and scopes runtime paths to react-fgr roots", () => {
    const tie = attributeProductionJs(
      [{
        fileName: "tie.js",
        codeBytes: 1,
        modules: { "/repo/src/runtime/signal.ts": 1, "/repo/src/App.ts": 1 },
      }],
      { reactFgrRoots: ["/repo"] },
    );
    expect(tie).toMatchObject({ compiledRuntime: 0, application: 1, total: 1 });

    const paths = attributeProductionJs(
      [{
        fileName: "paths.js",
        codeBytes: 4,
        modules: {
          "/consumer/src/shared/utils.ts": 1,
          "/consumer/packages/next/page.ts": 1,
          "/consumer/node_modules/react-fgr/dist/runtime/signal.js": 1,
          "/consumer/node_modules/@react-fgr/next/dist/index.js": 1,
        },
      }],
      { reactFgrRoots: ["/repo"] },
    );
    expect(paths).toEqual({
      methodVersion: 1,
      method: "proportional-rendered-module-weight",
      reactRuntime: 0,
      compiledRuntime: 1,
      adapters: { next: 1 },
      application: 2,
      total: 4,
      chunks: 1,
    });
  });
});

describe("real minified Vite arms", () => {
  const repositoryRoot = resolve(import.meta.dirname, "../..");
  const directory = mkdtempSync(resolve(tmpdir(), "fgr-byte-attribution-"));
  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  const buildArm = async (name: string, source: string, aliases: Record<string, string> = {}) => {
    const entry = resolve(directory, `${name}.ts`);
    writeFileSync(entry, source);
    const output = await build({
      root: repositoryRoot,
      configFile: false,
      logLevel: "silent",
      resolve: {
        alias: {
          react: resolve(repositoryRoot, "node_modules/react/index.js"),
          "react-dom/client": resolve(repositoryRoot, "node_modules/react-dom/client.js"),
          ...aliases,
        },
      },
      build: {
        write: false,
        minify: "esbuild",
        rollupOptions: { input: entry },
      },
    });
    return attributeProductionJs(chunksFromViteOutput(output), { reactFgrRoots: [repositoryRoot] });
  };

  it("partitions exact production JS for React and compiled-runtime builds", async () => {
    const react = await buildArm(
      "react-control",
      `import React from "react";
       import { createRoot } from "react-dom/client";
       function App() { return React.createElement("button", null, "react"); }
       createRoot(document.body).render(React.createElement(App));`,
    );
    const compiled = await buildArm(
      "compiled",
      `import { render } from "react-fgr/runtime";
       function App() { const button = document.createElement("button"); button.textContent = "compiled"; return button; }
       render(() => App(), document.body);`,
      { "react-fgr/runtime": resolve(repositoryRoot, "src/runtime/index.ts") },
    );

    expect(react.reactRuntime).toBeGreaterThan(0);
    expect(react.compiledRuntime).toBe(0);
    expect(react.total).toBeGreaterThan(react.application);
    expect(compiled.compiledRuntime).toBeGreaterThan(0);
    expect(compiled.reactRuntime).toBe(0);
    expect(compiled.total).toBeGreaterThan(compiled.application);
    for (const report of [react, compiled]) {
      expect(report.reactRuntime + report.compiledRuntime + Object.values(report.adapters).reduce((a, b) => a + b, 0) + report.application).toBe(report.total);
    }
  });
});
