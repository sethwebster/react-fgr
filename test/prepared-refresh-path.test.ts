import {expect, it} from "vitest";
import reactFgr from "../src/vite.js";

it("matches Windows runtime override paths against Vite's normalized module ids", () => {
  const plugin = reactFgr({reactCompatModule: String.raw`C:\runtime\react.ts`});
  plugin.config({}, {command: "serve", mode: "development"});
  plugin.configResolved({
    plugins: [{name: "vite:react-refresh"}], optimizeDeps: {}, environments: {},
  } as any);
  const transformed = plugin.transform.call({environment: {config: {consumer: "client"}}} as any,
    "export function registerPreparedRefresh() {}", "C:/runtime/react.ts");
  expect(transformed?.code).toContain("registerPreparedRefresh(_$preparedRefresh)");
});
