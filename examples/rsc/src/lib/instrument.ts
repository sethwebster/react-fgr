/**
 * Counts how many times each compiled component function has been *called*.
 *
 * Deliberately not rendered anywhere: it counts something the server and the
 * client cannot agree on, and hydration is a promise that they do. Read it from
 * the console — `__fgrSetups` stays at one per mounted component no matter how
 * much the cart changes.
 */
export function setupRan(name: string): void {
  const counts = ((globalThis as any).__fgrSetups ??= {});
  counts[name] = (counts[name] ?? 0) + 1;
}
