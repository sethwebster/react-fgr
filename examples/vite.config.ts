import { defineConfig } from "vite";
import reactFgr from "../src/vite.ts";

export default defineConfig({
  root: __dirname,
  plugins: [
    reactFgr({
      runtimeModule: "/src/runtime/index.ts",
      reactCompatModule: "/src/runtime/react.ts",
      logGraph: true,
    }),
  ],
  resolve: { alias: { "/src": new URL("../src", import.meta.url).pathname } },
  server: { port: 5180 },
});
