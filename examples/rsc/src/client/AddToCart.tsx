"use client";

import { cart } from "../store/cart";
import { setupRan } from "../lib/instrument";

/**
 * One of these sits inside every server-rendered product card. It receives
 * exactly the three fields the server chose to send — the catalog itself never
 * leaves the server.
 */
export function AddToCart({ id, name, price }: { id: string; name: string; price: number }) {
  // A constant: reading a reactive prop from a bare statement is a bailout,
  // and the diagnostic that says so is right — it has no place in the graph.
  setupRan("AddToCart");
  return (
    <button className="add" data-add={id} onClick={() => cart.add({ id, name, price })}>
      Add to cart
    </button>
  );
}
