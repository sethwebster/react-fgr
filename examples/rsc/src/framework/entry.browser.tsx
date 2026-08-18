/**
 * The `client` graph. `hydrate` is imported first so the compiled subtrees
 * adopt the server's nodes instead of rebuilding over them — without it a
 * bridged component that finds server markup refuses by name rather than
 * quietly working by accident.
 */
import "/fgr/runtime/hydrate.ts";
import { createFromFetch, createFromReadableStream } from "@vitejs/plugin-rsc/browser";
import { hydrateRoot } from "react-dom/client";
import type { ReactNode } from "react";

/** Where the catalog lives. One page of it, chosen on the server. */
const payload = (category: string, page: number) =>
  `/.rsc?category=${encodeURIComponent(category)}&page=${page}`;

const address = (category: string, page: number) => {
  const params = new URLSearchParams();
  if (category !== "all") params.set("category", category);
  if (page !== 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `/?${query}` : "/";
};

async function main() {
  const url = new URL(window.location.href);
  const category = url.searchParams.get("category") ?? "all";
  const page = Number(url.searchParams.get("page") ?? "1") || 1;

  const response = await fetch(payload(category, page));
  const root = await createFromReadableStream<ReactNode>(response.body!);
  const reactRoot = hydrateRoot(document, root);

  // A fresh server render, applied over the top of the live tree. Everything
  // above the seam is replaced; the cart below it is untouched.
  (globalThis as any).__shopNavigate = async (next: string, nextPage = 1) => {
    history.pushState(null, "", address(next, nextPage));
    reactRoot.render(await createFromFetch<ReactNode>(fetch(payload(next, nextPage))));
  };
}

main();
