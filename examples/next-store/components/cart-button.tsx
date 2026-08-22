"use client";
import { setOpen } from "../lib/cart-store";
import { useCart } from "@/components/use-cart";

export function CartButton() {
  const { lines, open } = useCart();
  const count = lines.reduce((sum, line) => sum + line.quantity, 0);
  return (
    <button id="cart-button" onClick={() => setOpen(!open)}>
      Cart{count > 0 ? <span id="cart-count" className="badge">{count}</span> : null}
    </button>
  );
}
