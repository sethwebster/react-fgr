"use server";
import { placeOrder } from "../../lib/orders";
import type { CartLine } from "../../lib/cart-store";

export type CheckoutResult = { ok: true; orderId: string } | { ok: false; error: string };

export async function submitOrder(lines: string, data: FormData): Promise<CheckoutResult> {
  const name = String(data.get("name") ?? "").trim();
  const email = String(data.get("email") ?? "").trim();
  if (!name || !email.includes("@")) return { ok: false, error: "A name and a real email are required." };
  const parsed = JSON.parse(lines) as CartLine[];
  if (parsed.length === 0) return { ok: false, error: "The cart is empty." };
  const order = placeOrder({
    name,
    email,
    items: parsed.map(({ slug, name: itemName, quantity, price }) => ({ slug, name: itemName, quantity, price })),
    total: parsed.reduce((sum, line) => sum + line.price * line.quantity, 0),
  });
  return { ok: true, orderId: order.id };
}
