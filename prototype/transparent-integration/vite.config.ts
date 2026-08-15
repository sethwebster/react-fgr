import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import reactFgr from "../../src/vite.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const repository = path.resolve(here, "../..");
const fineGrainedRoot = /\/prototype\/transparent-integration\/src\/Panel\.tsx$/;

export default defineConfig({
  root: here,
  plugins: [
    reactFgr({
      include: (id) => fineGrainedRoot.test(id),
      experimentalTransparentIntegration: true,
      runtimeModule: "/react-fgr-src/runtime/index.ts",
      reactCompatModule: "/react-fgr-src/runtime/react.ts",
      logGraph: true,
    }),
    react(),
  ],
  resolve: {
    alias: {
      "/react-fgr-src": path.join(repository, "src"),
    },
  },
  build: {
    outDir: ".out",
    emptyOutDir: true,
  },
  logLevel: "warn",
});
