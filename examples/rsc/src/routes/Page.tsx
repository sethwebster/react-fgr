/**
 * A Server Component. Ordinary React, owned by `@vitejs/plugin-react`, and it
 * never reaches the browser — only the markup it produced and the props it
 * passed across the `"use client"` seam do. `process.versions.node` is here to
 * make that concrete: it can only have been read where there is a Node.
 */
import { Counter } from "../client/Counter";
import { RefreshButton } from "../client/RefreshButton";

export function Page({ seed }: { seed: number }) {
  const labels = ["fine-grained", "no re-render", "one setup"];
  return (
    <main>
      <h1>react-fgr in a React Server Components graph</h1>
      <p>
        server component ran on node <b id="server-runtime">{process.versions.node}</b>, seed{" "}
        <b id="seed">{seed}</b>
      </p>
      <Counter label={labels[(seed - 1) % labels.length]} initial={seed * 3} />
      <RefreshButton seed={seed} />
    </main>
  );
}
