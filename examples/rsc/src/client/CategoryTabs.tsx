"use client";

import { setupRan } from "../lib/instrument";

/**
 * Asks the server for a different slice of the catalog, from its first page.
 * React then re-renders the entire tree above the seam from a fresh RSC
 * payload — and the cart below it does not notice.
 */
export function CategoryTabs({ categories, active }: { categories: readonly string[]; active: string }) {
  setupRan("CategoryTabs");
  return (
    <nav className="tabs" id="tabs">
      {categories.map((category) => (
        <button
          key={category}
          data-tab={category}
          className={category === active ? "tab current" : "tab"}
          onClick={() => (globalThis as any).__shopNavigate(category, 1)}
        >
          {category}
        </button>
      ))}
    </nav>
  );
}
