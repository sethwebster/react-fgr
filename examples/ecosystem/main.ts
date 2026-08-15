import { render } from "/src/runtime/index.ts";
import { App } from "./App.tsx";

const counts: Record<string, number> = {};
(globalThis as any).renderCount = (name: string) => {
  counts[name] = (counts[name] ?? 0) + 1;
  const el = document.getElementById("counts");
  if (el) el.innerHTML = "compiled component calls since load: " + Object.entries(counts).map(([n, c]) => `${n} <b>${c}</b>`).join(" · ");
};

render(() => App({}), document.getElementById("root")!);
