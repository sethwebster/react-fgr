"use client";

import { useSyncExternalStore } from "react";
import { cart } from "../store/cart";
import { money } from "../lib/money";
import { setupRan } from "../lib/instrument";

/**
 * The cart. Everything visible here is derived from one external store, and
 * every derivation updates on its own: changing a quantity writes two text
 * nodes and a total, and does not re-run this function.
 *
 * It is also the thing that survives. A category change re-renders the whole
 * server tree above this component; the cart keeps its contents and its DOM.
 */
export function Cart() {
  setupRan("Cart");
  const lines = useSyncExternalStore(cart.subscribe, cart.read, cart.read);

  const count = lines.reduce((total, line) => total + line.qty, 0);
  const subtotal = lines.reduce((total, line) => total + line.price * line.qty, 0);
  const shipping = count === 0 || subtotal >= 7500 ? 0 : 595;

  return (
    <aside className="cart" id="cart">
      <h2>
        Cart <span id="cart-count">{count}</span>
      </h2>

      {count === 0 ? (
        <p className="empty" id="cart-empty">
          Nothing in it yet.
        </p>
      ) : (
        <ul className="lines" id="cart-lines">
          {lines.map((line) => (
            <li key={line.id} data-line={line.id}>
              <span className="line-name">{line.name}</span>
              <span className="qty">
                <button aria-label={`one fewer ${line.name}`} onClick={() => cart.setQuantity(line.id, line.qty - 1)}>
                  −
                </button>
                <b data-qty={line.id}>{line.qty}</b>
                <button aria-label={`one more ${line.name}`} onClick={() => cart.setQuantity(line.id, line.qty + 1)}>
                  +
                </button>
              </span>
              <span className="line-total">{money(line.price * line.qty)}</span>
            </li>
          ))}
        </ul>
      )}

      <dl className="totals">
        <dt>Subtotal</dt>
        <dd id="subtotal">{money(subtotal)}</dd>
        <dt>Shipping</dt>
        <dd id="shipping">{shipping === 0 ? "free" : money(shipping)}</dd>
        <dt className="grand">Total</dt>
        <dd className="grand" id="total">
          {money(subtotal + shipping)}
        </dd>
      </dl>
    </aside>
  );
}
