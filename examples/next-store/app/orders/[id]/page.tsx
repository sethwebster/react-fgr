import { notFound } from "next/navigation";
import { getOrder } from "../../../lib/orders";
import { money } from "../../../lib/format";

export const dynamic = "force-dynamic";

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const order = getOrder(id);
  if (!order) notFound();
  return (
    <section id="order">
      <h1>Thanks, {order.name}</h1>
      <p id="order-id">Order {order.id}</p>
      <ul>
        {order.items.map((item) => (
          <li key={item.slug}>
            {item.name} × {item.quantity}
          </li>
        ))}
      </ul>
      <b id="order-total">{money(order.total)}</b>
    </section>
  );
}
