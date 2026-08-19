"use client";

import { money } from "../lib/money";
import { setupRan } from "../lib/instrument";

/**
 * Compiled, and streamed. Its props arrive already resolved: the Server
 * Component above awaited the lookup, so this subtree is sent only once there
 * is something to send, and nothing here suspends on the client.
 *
 * Passing the promise across the seam instead — with the `Suspense` below owned
 * by this module — is the shape Phase 3 is still short of. It hydrates
 * correctly on its own and inside a bridge (`test/differential/hydrate-suspense.test.ts`),
 * but not when React's streaming swap is what delivered the markup.
 */
export function PickPanel({ name, price }: { name: string; price: number }) {
  setupRan("PickPanel");
  return (
    <p className="pick" id="pick">
      Buyers also liked <b id="pick-name">{name}</b> at <b id="pick-price">{money(price)}</b>
    </p>
  );
}
