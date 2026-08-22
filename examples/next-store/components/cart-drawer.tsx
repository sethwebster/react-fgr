"use client";
import Link from "next/link";
import { cartTotal, setOpen, setQuantity } from "../lib/cart-store";
import { money } from "../lib/format";
import { Quantity } from "@/components/quantity";
import { useCart } from "./use-cart";

export function CartDrawer() {
  const { lines, open } = useCart();
  if (!open) return null;
  return (
    <aside id="cart-drawer">
      <header>
        <h2>Your cart</h2>
        <button id="cart-close" onClick={() => setOpen(false)}>×</button>
      </header>
      {lines.length === 0 ? (
        <p id="cart-empty">Nothing here yet.</p>
      ) : (
        <>
          <ul id="cart-lines">
            {lines.map((line) => (
              <li key={line.slug} data-line={line.slug}>
                <span className="line-name">{line.name}</span>
                <Quantity value={line.quantity} onChange={(next) => setQuantity(line.slug, next)} />
                <span className="line-total">{money(line.price * line.quantity)}</span>
              </li>
            ))}
          </ul>
          <footer>
            <b id="cart-total">{money(cartTotal(lines))}</b>
            <Link id="to-checkout" href="/checkout" onClick={() => setOpen(false)}>
              Checkout
            </Link>
          </footer>
        </>
      )}
    </aside>
  );
}
