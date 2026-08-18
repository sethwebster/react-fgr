"use client";

import { setupRan } from "../lib/instrument";

/**
 * Server-driven pagination: each button asks for a different page of the
 * catalog, which is a fresh RSC payload and a fresh server render of the grid.
 * The browser is never sent a page it is not showing.
 *
 * The numbered buttons are a keyed list derived from a prop, so changing pages
 * rewrites the one button whose state changed rather than the row.
 */
export function Pager({ category, page, pages }: { category: string; page: number; pages: number }) {
  setupRan("Pager");
  const numbers = Array.from({ length: pages }, (_, index) => index + 1);
  const go = (next: number) => (globalThis as any).__shopNavigate(category, next);

  return (
    <nav className="pager" id="pager">
      <button className="step" id="prev" disabled={page === 1} onClick={() => go(page - 1)}>
        ← Previous
      </button>
      {numbers.map((number) => (
        <button
          key={number}
          data-page={number}
          className={number === page ? "page current" : "page"}
          onClick={() => go(number)}
        >
          {number}
        </button>
      ))}
      <button className="step" id="next" disabled={page === pages} onClick={() => go(page + 1)}>
        Next →
      </button>
    </nav>
  );
}
