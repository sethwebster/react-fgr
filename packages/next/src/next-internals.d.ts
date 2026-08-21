// Loose ambient types for the Next internals the adapter reads. `next` is a
// peer; its own types are not resolvable from this package's isolated build.
declare module "next/dist/shared/lib/app-router-context.shared-runtime.js" {
  export const AppRouterContext: unknown;
}
declare module "next/dist/shared/lib/hooks-client-context.shared-runtime.js" {
  export const PathnameContext: unknown;
  export const SearchParamsContext: unknown;
  export class ReadonlyURLSearchParams extends URLSearchParams {}
}
