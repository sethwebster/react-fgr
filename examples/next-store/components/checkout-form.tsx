"use client";
import { useActionState } from "react";
import { cartTotal, clearCart } from "../lib/cart-store";
import { money } from "../lib/format";
import { useCart } from "./use-cart";
import type { CheckoutResult } from "../app/checkout/actions";

export function CheckoutForm({ submit }: { submit: (lines: string, data: FormData) => Promise<CheckoutResult> }) {
  const { lines } = useCart();
  const [result, formAction, pending] = useActionState(async (_previous: CheckoutResult | null, data: FormData) => {
    const outcome = await submit(JSON.stringify(lines), data);
    if (outcome.ok) {
      clearCart();
      window.location.assign(`/orders/${outcome.orderId}`);
    }
    return outcome;
  }, null);

  if (lines.length === 0 && !result?.ok) return <p id="checkout-empty">Your cart is empty.</p>;

  return (
    <form id="checkout" action={formAction}>
      <label>
        Name
        <input name="name" required />
      </label>
      <label>
        Email
        <input name="email" type="email" required />
      </label>
      <p id="checkout-total">Total {money(cartTotal(lines))}</p>
      {result && !result.ok ? <p id="checkout-error" role="alert">{result.error}</p> : null}
      <button id="place-order" type="submit" disabled={pending}>
        {pending ? "Placing…" : "Place order"}
      </button>
    </form>
  );
}
