"use client";

/**
 * Asks the server for a new RSC payload. React then re-renders the whole tree
 * above the seam, and the compiled counter below keeps both its DOM and its
 * state — which is the thing worth watching in this example.
 */
export function RefreshButton({ seed }: { seed: number }) {
  return (
    <button id="refresh" onClick={() => (globalThis as any).__rscRefresh(seed + 1)}>
      re-render the server (seed {seed} to {seed + 1})
    </button>
  );
}
