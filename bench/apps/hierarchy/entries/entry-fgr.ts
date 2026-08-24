import { render, stats } from "react-fgr/runtime";
import { App } from "#bench-app";

(globalThis as any).__benchGraphStats = stats;
(globalThis as any).__benchUnmount = render(
  () => (App as unknown as (props: object) => unknown)({}),
  document.getElementById("main")!,
);
