"use client";

import { useState } from "react";

/**
 * Idiomatic React, compiled. It is a client reference in the rsc graph, a
 * bridge in the ssr and client graphs, and fine-grained underneath both.
 *
 * `__fgrSetups` counts how many times this function has been *called*. It is
 * deliberately not rendered: it counts something the server and the client
 * cannot agree on, and hydration is a promise that they do. Read it from the
 * console — it stays at 1 no matter how many times the count changes.
 */
export function Counter({ label, initial }: { label: string; initial: number }) {
  (globalThis as any).__fgrSetups = ((globalThis as any).__fgrSetups ?? 0) + 1;
  const [count, setCount] = useState(initial);
  const doubled = count * 2;

  return (
    <section id="counter">
      <p id="label">{label}</p>
      <button id="bump" onClick={() => setCount(count + 1)}>
        bump
      </button>
      <span id="count">{count}</span>
      <span id="doubled">{doubled}</span>
    </section>
  );
}
