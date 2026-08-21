export interface Order {
  id: string;
  name: string;
  email: string;
  items: { slug: string; name: string; quantity: number; price: number }[];
  total: number;
  placedAt: string;
}

/** In-memory order book; a real store would be a database. */
const orders = new Map<string, Order>();
let sequence = 1000;

export function placeOrder(order: Omit<Order, "id" | "placedAt">): Order {
  const id = `NS-${++sequence}`;
  const record = { ...order, id, placedAt: new Date().toISOString() };
  orders.set(id, record);
  return record;
}

export function getOrder(id: string): Order | null {
  return orders.get(id) ?? null;
}
