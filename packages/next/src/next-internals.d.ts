/**
 * Next's internal modules the Link adapter executes. These are the same
 * functions `next/dist/client/app-dir/link.js` runs; they ship as JS without
 * usable type entries for deep imports, so the surface is declared here,
 * deliberately loose — the runtime contract is Next's, not ours.
 */
declare module "next/dist/shared/lib/router/utils/format-url" {
  export function formatUrl(url: unknown): string;
}
declare module "next/dist/shared/lib/router/utils/is-local-url" {
  export function isLocalURL(url: string): boolean;
}
declare module "next/dist/shared/lib/utils" {
  export function isAbsoluteUrl(url: string): boolean;
}
declare module "next/dist/client/add-base-path" {
  export function addBasePath(path: string, required?: boolean): string;
}
declare module "next/dist/client/components/segment-cache/types" {
  export const FetchStrategy: Record<string, unknown>;
}
declare module "next/dist/client/components/links" {
  export const IDLE_LINK_STATUS: unknown;
  export function mountLinkInstance(
    element: Element,
    href: string,
    router: unknown,
    fetchStrategy: unknown,
    prefetchEnabled: boolean,
    setOptimisticLinkStatus: (status: unknown) => void,
    ownerStack: unknown,
  ): unknown;
  export function unmountLinkForCurrentNavigation(instance: unknown): void;
  export function unmountPrefetchableInstance(element: Element): void;
  export function onNavigationIntent(element: Element, upgradeToDynamicPrefetch: boolean): void;
}
declare module "next/dist/client/components/app-router-instance" {
  export function dispatchNavigateAction(
    href: string,
    navigateType: "push" | "replace",
    shouldScroll: unknown,
    linkInstanceRef: unknown,
    transitionTypes?: unknown,
    prefetchIntent?: string,
  ): void;
}
declare module "next/dist/client/components/router-reducer/router-reducer-types" {
  export const ScrollBehavior: Record<string, unknown>;
}

// --- Pre-existing declares for the navigation adapter ---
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

declare module "next/dist/shared/lib/get-img-props" {
  export function getImgProps(
    props: Record<string, unknown>,
    state: { defaultLoader: unknown; imgConf: unknown; blurComplete: boolean; showAltText: boolean },
  ): { props: Record<string, unknown>; meta: Record<string, unknown> };
}
declare module "next/dist/shared/lib/image-loader" {
  const defaultLoader: unknown;
  export default defaultLoader;
}
declare module "next/dist/shared/lib/image-config" {
  export const imageConfigDefault: Record<string, any>;
}
