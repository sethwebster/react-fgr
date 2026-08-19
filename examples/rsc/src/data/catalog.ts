/**
 * The catalog, and the point of a Server Component: `server-only` means this
 * module cannot be imported into a client build, so the price list and every
 * byte of it stays on the server. A product reaches the browser only as the
 * props a Server Component chose to pass across the `"use client"` seam.
 *
 * Pagination lives here for the same reason. The browser is sent one page of
 * products, never the catalog plus instructions for slicing it.
 */
import "server-only";

export interface Product {
  id: string;
  name: string;
  blurb: string;
  price: number;
  category: Category;
  swatch: string;
  glyph: string;
}

export const CATEGORIES = ["all", "desk", "paper", "tools"] as const;
export type Category = (typeof CATEGORIES)[number];

export const PER_PAGE = 4;

const PRODUCTS: Product[] = [
  { id: "lamp", name: "Reactive Desk Lamp", blurb: "Updates only the photons that changed.", price: 8900, category: "desk", swatch: "#f4e2c8", glyph: "🕯" },
  { id: "mat", name: "Signal Desk Mat", blurb: "Felt, wool, and one owner per file.", price: 4200, category: "desk", swatch: "#dfe6df", glyph: "▦" },
  { id: "tray", name: "Batched Paper Tray", blurb: "Everything lands in one flush.", price: 3100, category: "desk", swatch: "#f0e7d8", glyph: "🗃" },
  { id: "riser", name: "Scope Monitor Riser", blurb: "Ash, dovetailed, disposes cleanly.", price: 12400, category: "desk", swatch: "#e7ded1", glyph: "▤" },
  { id: "clock", name: "Untracked Desk Clock", blurb: "Reads the time without subscribing to it.", price: 5600, category: "desk", swatch: "#eae3f0", glyph: "🕰" },
  { id: "notebook", name: "Dependency Graph Notebook", blurb: "Dot grid. Every page an acyclic promise.", price: 1800, category: "paper", swatch: "#e9e4f2", glyph: "📓" },
  { id: "cards", name: "Template Index Cards", blurb: "Parsed once, cloned forever.", price: 900, category: "paper", swatch: "#fdeae2", glyph: "🗂" },
  { id: "legal", name: "Memo Pad, Ruled", blurb: "For the notes a commit message cannot hold.", price: 1200, category: "paper", swatch: "#fbf3d9", glyph: "📝" },
  { id: "tape", name: "Boundary Tape", blurb: "Marks where one owner ends and the next begins.", price: 700, category: "paper", swatch: "#fde8e8", glyph: "🎞" },
  { id: "labels", name: "Keyed Label Sheets", blurb: "Reordering moves the row, not the paper.", price: 1100, category: "paper", swatch: "#e6f0e8", glyph: "🏷" },
  { id: "driver", name: "Fine-Grained Screwdriver", blurb: "Turns exactly one screw at a time.", price: 3400, category: "tools", swatch: "#dce7f0", glyph: "🪛" },
  { id: "calipers", name: "Bailout Calipers", blurb: "Measures the boundary before you cross it.", price: 6700, category: "tools", swatch: "#e4ecdd", glyph: "📐" },
  { id: "level", name: "Commit Phase Level", blurb: "Insertion, refs, layout, passive. In that order.", price: 4400, category: "tools", swatch: "#dfe9ef", glyph: "📏" },
  { id: "tweezers", name: "Slot Anchor Tweezers", blurb: "For claiming one text node without disturbing its neighbours.", price: 2300, category: "tools", swatch: "#eef0e0", glyph: "🔬" },
  { id: "loupe", name: "Diagnostic Loupe", blurb: "Reads the mode a component compiled to.", price: 5200, category: "tools", swatch: "#f2e6e0", glyph: "🔎" },
];

export interface CatalogPage {
  items: Product[];
  page: number;
  pages: number;
  total: number;
  from: number;
  to: number;
}

export function isCategory(value: string | null): value is Category {
  return value !== null && (CATEGORIES as readonly string[]).includes(value);
}

/**
 * A recommendation, deliberately slow. The promise crosses the `"use client"`
 * seam unresolved — which is the point: the page's first chunk can be sent
 * before this settles, and the compiled boundary's fallback goes with it.
 */
export function recommendationFor(category: Category, delayMs = 120): Promise<Product> {
  const pool = category === "all" ? PRODUCTS : PRODUCTS.filter((product) => product.category === category);
  const pick = pool[pool.length - 1] ?? PRODUCTS[0];
  return new Promise((resolve) => setTimeout(() => resolve(pick), delayMs));
}

/** One page of a category, with the page number clamped into range. */
export function pageOf(category: Category, requested: number): CatalogPage {
  const matching = category === "all" ? PRODUCTS : PRODUCTS.filter((product) => product.category === category);
  const pages = Math.max(1, Math.ceil(matching.length / PER_PAGE));
  const page = Math.min(Math.max(1, Math.trunc(requested) || 1), pages);
  const from = (page - 1) * PER_PAGE;
  const items = matching.slice(from, from + PER_PAGE);
  return { items, page, pages, total: matching.length, from: from + 1, to: from + items.length };
}
