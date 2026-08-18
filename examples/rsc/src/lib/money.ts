/** Cents to a display string. Plain, so both graphs may hold a copy. */
export function money(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}
