import { defineConfig } from "vite";
import reactFgr from "../../src/vite.ts";
export default defineConfig({
  root: __dirname,
  resolve: { alias: { "/src": new URL("../../src", import.meta.url).pathname } },
  plugins: [reactFgr({ runtimeModule: "/src/runtime/index.ts", reactCompatModule: "/src/runtime/react.ts" })],
  server: { port: 5183 },
  logLevel: "warn",
});
