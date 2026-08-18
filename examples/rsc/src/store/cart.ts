/**
 * The cart. A plain module — no React, no compiler — read through
 * `useSyncExternalStore` by the compiled components that show it.
 *
 * It lives in the client graph because only `"use client"` modules import it,
 * and it survives a fresh RSC payload for the same reason: the server never
 * knew about it.
 */
export interface Line {
  id: string;
  name: string;
  price: number;
  qty: number;
}

let lines: Line[] = [];
const listeners = new Set<() => void>();

function commit(next: Line[]): void {
  lines = next;
  for (const listener of listeners) listener();
}

export const cart = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },

  // Stable between changes, which is what `useSyncExternalStore` requires, and
  // the same value on the server, where the cart is always empty.
  read: (): Line[] => lines,

  add(item: { id: string; name: string; price: number }): void {
    const held = lines.find((line) => line.id === item.id);
    commit(
      held
        ? lines.map((line) => (line.id === item.id ? { ...line, qty: line.qty + 1 } : line))
        : [...lines, { ...item, qty: 1 }],
    );
  },

  setQuantity(id: string, qty: number): void {
    commit(qty <= 0 ? lines.filter((line) => line.id !== id) : lines.map((line) => (line.id === id ? { ...line, qty } : line)));
  },
};
