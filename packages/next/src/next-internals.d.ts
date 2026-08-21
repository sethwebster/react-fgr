// Loose ambient types for the Next internals the adapter reads. `next` is a
// peer; its own types are not resolvable from this package's isolated build.
declare module "next/dist/shared/lib/segment" {
  export function getSelectedLayoutSegmentPath(tree: unknown, parallelRouteKey: string): unknown;
  export function computeSelectedLayoutSegment(segments: unknown, parallelRouteKey: string): unknown;
}
declare module "next/navigation" {
  export class ReadonlyURLSearchParams extends URLSearchParams {}
  export const RedirectType: unknown;
  export function forbidden(): never;
  export function notFound(): never;
  export function permanentRedirect(url: string, type?: unknown): never;
  export function redirect(url: string, type?: unknown): never;
  export function unauthorized(): never;
  export function unstable_rethrow(error: unknown): void;
}
