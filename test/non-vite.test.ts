// @vitest-environment happy-dom
//
// A DOM, because the point of the second test is that the bundle *runs* and
// produces nodes. Server rendering would not do: Rollup inlines its own copy of
// the runtime, so the registration a server render needs would have to be in
// the bundle as well — which is the job the Vite plugin does by injecting it,
// and not what this file is asking about.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as esbuild from "esbuild";
import { transformSync } from "esbuild";
import { rollup } from "rollup";
import { afterEach, describe, expect, it } from "vitest";
import reactFgr from "../src/vite.js";

/**
 * The plugin under a bundler that is not Vite.
 *
 * Nothing about the compiler needs Vite: the sibling resolver reads relative
 * imports off disk rather than asking the bundler's graph, so transform order —
 * the usual reason a plugin is tied to one toolchain — is not a question here.
 * What remains is the hook surface, and Rollup ignores the Vite-only hooks
 * (`config`, `configEnvironment`, `enforce`) rather than rejecting them.
 *
 * The example's client components are the fixture, because they are the set the
 * RSC example actually ships: hooks, keyed lists, an external store, a
 * suspending boundary and `"use client"` seams.
 */

const root = resolve(__dirname, "..");
const clientDir = join(root, "examples/rsc/src/client");
let scratch = "";

afterEach(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  scratch = "";
});

/**
 * Strips TypeScript, after react-fgr has taken the JSX.
 *
 * This is the per-bundler handoff: Vite does this itself, Rollup does not, so a
 * consumer supplies it. Order matters — the compiler consumes JSX from the
 * files it owns, and everything left (its own output, plus the plain modules it
 * never touches) is ordinary TypeScript by the time this runs.
 */
const stripTypeScript = () => ({
  name: "strip-typescript",
  transform(code: string, id: string) {
    if (!/\.[jt]sx?$/.test(id)) return null;
    const { code: js, map } = transformSync(code, {
      loader: id.endsWith("x") ? "tsx" : "ts",
      sourcefile: id,
      sourcemap: true,
    });
    return { code: js, map };
  },
});

/** Resolves the relative, extensionless imports the example writes. */
const resolveRelative = () => ({
  name: "resolve-relative",
  resolveId(source: string, importer: string | undefined) {
    if (!importer || !source.startsWith(".")) return null;
    const base = resolve(join(importer, ".."), source);
    for (const candidate of [base, `${base}.tsx`, `${base}.ts`, `${base}.jsx`, `${base}.js`]) {
      try {
        if (require("node:fs").statSync(candidate).isFile()) return candidate;
      } catch {
        // Try the next extension.
      }
    }
    return null;
  },
});

async function bundleWithRollup(input: string[]) {
  const warnings: string[] = [];
  const bundle = await rollup({
    input,
    plugins: [
      reactFgr({
        include: (id: string) => id.startsWith(clientDir),
        clientBoundary: true,
        // Point at the built runtime so the bundle is self-contained apart from
        // React itself, which the test supplies.
        runtimeModule: join(root, "dist/runtime/index.js"),
        reactCompatModule: join(root, "dist/runtime/react.js"),
      }),
      resolveRelative(),
      stripTypeScript(),
    ],
    external: (id: string) => id === "react" || id === "react-dom" || id.startsWith("react-dom/"),
    onwarn: (warning) => {
      // `"use client"` at the top of a module is exactly what these files are
      // for, and the sourcemap note is Rollup trying to place that same warning:
      // the prologue the compiler prepends maps to nothing in the source,
      // because it corresponds to nothing there. Neither is a defect.
      const expected = warning.code === "MODULE_LEVEL_DIRECTIVE" || warning.code === "SOURCEMAP_ERROR";
      if (!expected) warnings.push(`${warning.code}: ${warning.message}`);
    },
  });
  const { output } = await bundle.generate({ format: "esm", exports: "named" });
  await bundle.close();
  // Several entry points means several chunks; reading only the first would
  // silently miss whichever component landed elsewhere.
  const code = output
    .filter((chunk): chunk is typeof chunk & { code: string } => "code" in chunk)
    .map((chunk) => chunk.code)
    .join("\n");
  return { code, warnings };
}

/**
 * The same plugin driven through esbuild's API, which shares nothing with
 * Rollup's: one `setup` callback registering load handlers, rather than named
 * hooks. This is the adapter an `unplugin` wrapper would generate, written by
 * hand and small enough to show what that wrapper actually has to do.
 */
function esbuildAdapter() {
  const plugin = reactFgr({
    include: (id: string) => id.startsWith(clientDir),
    clientBoundary: true,
    runtimeModule: join(root, "dist/runtime/index.js"),
    reactCompatModule: join(root, "dist/runtime/react.js"),
  });
  const context = {
    warn() {},
    error(message: string): never {
      throw new Error(message);
    },
  };
  return {
    name: "react-fgr",
    setup(build: { onLoad(options: { filter: RegExp }, callback: (args: { path: string }) => unknown): void }) {
      build.onLoad({ filter: /\.[jt]sx?$/ }, ({ path }) => {
        const source = readFileSync(path, "utf8");
        const transform = plugin.transform as (this: unknown, code: string, id: string) => { code: string } | null;
        const result = transform.call(context, source, path);
        // A file the plugin does not claim is left for esbuild's own loader,
        // which is the whole ownership handoff in one line.
        if (!result) return null;
        return { contents: result.code, loader: "tsx" as const };
      });
    },
  };
}

describe("the plugin under esbuild", () => {
  it("compiles and bundles the same component set", async () => {
    const result = await esbuild.build({
      entryPoints: [join(clientDir, "Cart.tsx"), join(clientDir, "Pager.tsx")],
      bundle: true,
      write: false,
      format: "esm",
      outdir: "out",
      external: ["react", "react-dom", "react-dom/*"],
      plugins: [esbuildAdapter() as never],
      logLevel: "silent",
    });

    const code = result.outputFiles.map((file) => file.text).join("\n");
    expect(code).toContain("delegate(");
    expect(code).toContain("bridge(");
    // react-fgr took the JSX, not esbuild's own transform: the markup is a
    // hoisted HTML template, which is the one thing a JSX transform never
    // produces. (Asserting the *absence* of `createElement` would be wrong —
    // the bundled runtime contains it for islands.)
    expect(code).toMatch(/template\(['"]<nav class=\\?["']pager/);
  }, 30_000);
});

describe("the plugin under Rollup", () => {
  it("compiles the example's client components, with no Vite in the build", async () => {
    const { code, warnings } = await bundleWithRollup([
      join(clientDir, "Cart.tsx"),
      join(clientDir, "AddToCart.tsx"),
      join(clientDir, "CategoryTabs.tsx"),
      join(clientDir, "Pager.tsx"),
      join(clientDir, "PickPanel.tsx"),
    ]);

    expect(warnings).toEqual([]);
    // Compiled by react-fgr, not merely bundled — and specifically not handed to
    // the TypeScript/JSX fallback, which would have produced `createElement`
    // calls instead of hoisted templates and event delegation.
    expect(code).toContain("delegate(");
    expect(code).toContain("scope(");
    // The markup became a hoisted HTML template, which is what a JSX transform
    // never produces — so the JSX went to react-fgr, not to the fallback.
    expect(code).toMatch(/template\(['"]<li><span class=/);
    // `"use client"` means every export crosses the seam as a React component.
    expect(code).toContain("bridge(");
  }, 30_000);

  it("produces a bundle that runs and builds DOM", async () => {
    const { code } = await bundleWithRollup([join(clientDir, "AddToCart.tsx")]);

    // Executed, because a bundle that merely *looks* compiled proves nothing.
    scratch = mkdtempSync(join(root, ".rfx-tmp-rollup-"));
    const entry = join(scratch, "bundle.mjs");
    writeFileSync(entry, code);
    const module = (await import(entry)) as Record<string, unknown>;
    expect(typeof module.AddToCart).toBe("function");

    // The export crosses a `"use client"` seam, so it is a React component and
    // React is what mounts it.
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");
    const container = document.createElement("div");
    document.body.appendChild(container);

    await React.act(async () => {
      createRoot(container).render(
        React.createElement(module.AddToCart as React.FC<any>, { id: "lamp", name: "Lamp", price: 8900 }),
      );
    });

    const button = container.querySelector("[data-add='lamp']");
    expect(button).not.toBeNull();
    expect(button?.textContent).toContain("Add to cart");

    // And it is live: the compiled handler writes to the store the example ships.
    await React.act(async () => {
      (button as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    const { cart } = await import(join(root, "examples/rsc/src/store/cart.ts"));
    expect(cart.read().map((line: { id: string }) => line.id)).toEqual([]);
    container.remove();
  }, 30_000);
});
