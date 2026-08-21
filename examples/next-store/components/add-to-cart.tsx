"use client";
import { useState } from "react";
import { addToCart } from "../lib/cart-store";
import { Quantity } from "./quantity";

export function AddToCart({ slug, name, price, stock }: { slug: string; name: string; price: number; stock: number }) {
  const [quantity, setQuantity] = useState(1);
  if (stock === 0) return <p className="out-of-stock">Out of stock</p>;
  return (
    <div className="add-to-cart">
      <Quantity value={quantity} onChange={(next) => setQuantity(Math.min(Math.max(next, 1), stock))} />
      <button id="add-to-cart" onClick={() => addToCart({ slug, name, price }, quantity)}>
        Add to cart
      </button>
    </div>
  );
}
