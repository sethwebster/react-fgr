import { defineConfig } from "vite";
import { writeFileSync } from "node:fs";
import reactFgr from "../../src/vite.ts";
export default defineConfig({
  root: __dirname,
  resolve: { alias: { "/src": new URL("../../src", import.meta.url).pathname } },
  plugins: [
    reactFgr({
      runtimeModule: "/src/runtime/index.ts",
      onManifest: (m) => writeFileSync("/tmp/xmod-manifest.json", JSON.stringify(m, null, 2)),
    }),
  ],
  logLevel: "warn",
});
