"use client";

import { money } from "../lib/money";
import { setupRan } from "../lib/instrument";

/**
 * Compiled, and streamed. Its props arrive already resolved: the Server
 * Component above it awaited the lookup, so this subtree is rendered — and
 * sent — only once there is something to render. Nothing here suspends, which
 * is what makes the streamed markup hydrate against an identical client render.
 */
export function PickPanel({ name, price }: { name: string; price: number }) {
  setupRan("PickPanel");
  return (
    <p className="pick" id="pick">
      Buyers also liked <b id="pick-name">{name}</b> at <b id="pick-price">{money(price)}</b>
    </p>
  );
}
