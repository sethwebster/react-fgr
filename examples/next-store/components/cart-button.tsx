"use client";
import Image from "next/image";
import { setOpen } from "../lib/cart-store";
import { useCart } from "@/components/use-cart";

export function CartButton() {
  const { lines, open } = useCart();
  const count = lines.reduce((sum, line) => sum + line.quantity, 0);
  return (
    <button id="cart-button" onClick={() => setOpen(!open)}>
      <Image src="/mark.png" width={12} height={12} alt="" data-mark unoptimized />
      Cart{count > 0 ? <span id="cart-count" className="badge">{count}</span> : null}
    </button>
  );
}
