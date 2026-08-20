import { join } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import rsc from "@vitejs/plugin-rsc";
import reactFgr from "../../src/vite.ts";

/**
 * react-fgr inside a React Server Components graph.
 *
 * Three module graphs, three owners:
 *
 *   rsc     Server Components. React's, always — `reactFgr` is inert in any
 *           environment that resolves with the `react-server` condition, so a
 *           Server Component is never compiled and never asked to be.
 *   ssr     the same client modules React renders to HTML.
 *   client  the same client modules again, in the browser.
 *
 * `"use client"` is the seam between them. `@vitejs/plugin-rsc` turns such a
 * module into client references for the rsc graph; `reactFgr` compiles it for
 * the other two and publishes its components through `bridge`, so what React
 * resolves on either side is a React component and what runs underneath is
 * fine-grained.
 */
const compiled = /\/src\/client\/.*\.[jt]sx?$/;

export default defineConfig({
  root: __dirname,
  plugins: [
    reactFgr({
      include: (id) => compiled.test(id),
      // This repository is the package, so the emitted imports point at source.
      runtimeModule: "/fgr/runtime/index.ts",
      reactCompatModule: "/fgr/runtime/react.ts",
      serverModule: "/fgr/runtime/server.ts",
      reactServerModule: "/fgr/runtime/react-server.ts",
      // SSR means the client has markup to adopt rather than rebuild.
      hydratable: true,
      // Flip on to see what the compiler recovered from each client component.
      logGraph: false,
    }),
    // One JSX owner per file: everything outside the compiled set is React's.
    react({ exclude: compiled }),
    rsc({
      // Absolute, because Rollup resolves an input against `process.cwd()`
      // rather than against `root`. A relative path here builds only when the
      // command runs from this directory, and `npm run demo:rsc:build` runs
      // from the repository root.
      entries: {
        rsc: join(__dirname, "src/framework/entry.rsc.tsx"),
        ssr: join(__dirname, "src/framework/entry.ssr.tsx"),
        client: join(__dirname, "src/framework/entry.browser.tsx"),
      },
    }),
  ],
  resolve: { alias: { "/fgr": new URL("../../src", import.meta.url).pathname } },
});
