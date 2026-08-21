/**
 * The cart, as a plain external store: subscribe/getSnapshot, no React.
 * Client components read it through useSyncExternalStore via useCart.
 */
export interface CartLine {
  slug: string;
  name: string;
  price: number;
  quantity: number;
}

export interface CartState {
  lines: CartLine[];
  open: boolean;
}

let state: CartState = { lines: [], open: false };
const listeners = new Set<() => void>();

function commit(next: CartState): void {
  state = next;
  for (const listener of listeners) listener();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const getSnapshot = (): CartState => state;

const EMPTY: CartState = { lines: [], open: false };
export const getServerSnapshot = (): CartState => EMPTY;

export function addToCart(line: Omit<CartLine, "quantity">, quantity: number): void {
  const existing = state.lines.find((l) => l.slug === line.slug);
  const lines = existing
    ? state.lines.map((l) => (l.slug === line.slug ? { ...l, quantity: l.quantity + quantity } : l))
    : [...state.lines, { ...line, quantity }];
  commit({ lines, open: true });
}

export function setQuantity(slug: string, quantity: number): void {
  const lines =
    quantity <= 0
      ? state.lines.filter((l) => l.slug !== slug)
      : state.lines.map((l) => (l.slug === slug ? { ...l, quantity } : l));
  commit({ ...state, lines });
}

export function setOpen(open: boolean): void {
  commit({ ...state, open });
}

export function clearCart(): void {
  commit({ lines: [], open: false });
}

export const cartTotal = (lines: CartLine[]): number => lines.reduce((sum, l) => sum + l.price * l.quantity, 0);
