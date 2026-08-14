import { render } from "/src/runtime/index.ts";
import { App } from "./app.tsx";

// Instrumentation the demo components call, so the page can show how many times
// each component function actually ran.
const counts: Record<string, number> = {};
(globalThis as any).renderCount = (name: string) => {
  counts[name] = (counts[name] ?? 0) + 1;
  const el = document.getElementById("counts");
  if (el) {
    el.innerHTML =
      "component function calls since load: " +
      Object.entries(counts)
        .map(([name, n]) => `${name} <b>${n}</b>`)
        .join(" · ");
  }
};

render(() => App({}), document.getElementById("root")!);
