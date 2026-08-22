/**
 * A compiled-convention `next/link`.
 *
 * `Link` is the most common island in any compiled Next app — every nav bar
 * and list row pays an island's machinery for what is an `<a>` plus router
 * behaviors. Like the navigation adapter, this does not reimplement policy:
 * the prefetch scheduling (`mountLinkInstance`, `onNavigationIntent`) and the
 * navigation dispatch (`dispatchNavigateAction`) are Next's own internals,
 * imported and executed unchanged. What this module owns is only the shell:
 * a template-built anchor, reactive props, and handlers wired through the
 * compiled runtime — the same emission idioms the compiler produces, so the
 * anchor server-renders and hydrates exactly like compiled markup.
 *
 * `linkClicked` is replicated from `next/dist/client/app-dir/link.js` (it is
 * module-local there); everything it calls is imported.
 *
 * Stated limits: `legacyBehavior` throws — it is deprecated in Next and its
 * child-cloning contract has no compiled equivalent. `useLinkStatus` is not
 * re-exported; a module importing it keeps the real `next/link` (the loader
 * only rewrites default-import modules).
 */

import { startTransition } from "react";
import { formatUrl } from "next/dist/shared/lib/router/utils/format-url";
import { isLocalURL } from "next/dist/shared/lib/router/utils/is-local-url";
import { isAbsoluteUrl } from "next/dist/shared/lib/utils";
import { addBasePath } from "next/dist/client/add-base-path";
import { FetchStrategy } from "next/dist/client/components/segment-cache/types";
import {
  IDLE_LINK_STATUS,
  mountLinkInstance,
  onNavigationIntent,
  unmountLinkForCurrentNavigation,
  unmountPrefetchableInstance,
} from "next/dist/client/components/links";
import { dispatchNavigateAction } from "next/dist/client/components/app-router-instance";
import { ScrollBehavior } from "next/dist/client/components/router-reducer/router-reducer-types";
import { applyRef, bindProp, delegate, effect, insert, onCleanup, readInput, runEvent, scope, template, untrack, useContext } from "react-fgr/runtime";
import { contexts } from "./navigation.js";

const anchor = template("<a></a>");

/** Props the shell consumes; everything else forwards to the anchor. */
const HANDLED = new Set([
  "href",
  "as",
  "children",
  "prefetch",
  "replace",
  "scroll",
  "shallow",
  "passHref",
  "onClick",
  "onMouseEnter",
  "onTouchStart",
  "onNavigate",
  "transitionTypes",
  "legacyBehavior",
  "unstable_dynamicOnHover",
  "locale",
  "ref",
]);

const formatStringOrUrl = (value: unknown): string => (typeof value === "string" ? value : formatUrl(value as never));

const noopLinkStatus = () => void IDLE_LINK_STATUS;

/** Replicated from next/dist/client/app-dir/link.js — `event.which === 2` is a middle click. */
function isModifiedEvent(event: MouseEvent): boolean {
  const eventTarget = event.currentTarget as HTMLAnchorElement;
  const target = eventTarget.getAttribute("target");
  return Boolean(
    (target && target !== "_self") ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      ("which" in event && (event as MouseEvent & { which?: number }).which === 2),
  );
}

/** Replicated from next/dist/client/app-dir/link.js, where it is module-local. */
function linkClicked(
  event: MouseEvent,
  href: string,
  instance: unknown,
  replace: unknown,
  scroll: unknown,
  onNavigate: unknown,
  transitionTypes: unknown,
  prefetchIntent: string,
): void {
  if (typeof window === "undefined") return;
  const nodeName = (event.currentTarget as Element).nodeName;
  const isAnchorNodeName = nodeName.toUpperCase() === "A";
  if ((isAnchorNodeName && isModifiedEvent(event)) || (event.currentTarget as Element).hasAttribute("download")) {
    return; // browser default behavior
  }
  if (!isLocalURL(href)) {
    if (replace) {
      event.preventDefault();
      location.replace(href);
    }
    return; // browser default behavior
  }
  event.preventDefault();
  if (typeof onNavigate === "function") {
    let prevented = false;
    onNavigate({ preventDefault: () => (prevented = true) });
    if (prevented) return;
  }
  startTransition(() => {
    dispatchNavigateAction(
      href,
      replace ? "replace" : "push",
      scroll === false ? ScrollBehavior.NoScroll : ScrollBehavior.Default,
      instance,
      transitionTypes,
      prefetchIntent,
    );
  });
}

export default function Link(props: Record<string, unknown>) {
  return scope(() =>
    untrack(() => {
      if (readInput(props.legacyBehavior)) {
        throw new Error(
          "react-fgr: `legacyBehavior` is not supported by the compiled next/link adapter (it is deprecated in Next). " +
            "Remove the prop, or keep this module on the real next/link.",
        );
      }

      const element = anchor() as HTMLAnchorElement;
      const router = useContext(contexts().router);

      const formatted = (): string => formatStringOrUrl(readInput(props.as) ?? readInput(props.href));
      const hrefAttribute = (): string => {
        const value = formatted();
        return isAbsoluteUrl(value) ? value : addBasePath(value);
      };
      const prefetchIntent = (): "none" | "full" | "auto" => {
        const prefetch = readInput(props.prefetch) ?? null;
        return prefetch === false ? "none" : prefetch === true ? "full" : "auto";
      };
      const prefetchEnabled = (): boolean => readInput(props.prefetch) !== false;
      const fetchStrategy = (): unknown => {
        const intent = prefetchIntent();
        if (intent === "none") return FetchStrategy.PPR;
        // Mirrors getFetchStrategyFromPrefetchIntent, including the env split.
        if (process.env.__NEXT_CACHE_COMPONENTS) {
          return intent === "full" ? FetchStrategy.Full : FetchStrategy.PPR;
        }
        return intent === "auto" ? FetchStrategy.PPR : FetchStrategy.Full;
      };

      bindProp(element, "href", hrefAttribute);
      for (const key in props) {
        if (HANDLED.has(key)) continue;
        const value = props[key];
        if (/^on[A-Z]/.test(key) && typeof value === "function") {
          element.addEventListener(key.slice(2).toLowerCase(), (event) => runEvent(() => (value as (e: Event) => void)(event)));
          continue;
        }
        bindProp(element, key, () => readInput(value));
      }

      // The IntersectionObserver registration Next's Link performs in a
      // callback ref, with the same dependency semantics: any of these
      // changing remounts the instance, and the cleanup mirrors the ref's.
      let currentInstance: unknown = null;
      effect(() => {
        const currentRouter = router();
        if (currentRouter === null || currentRouter === undefined) return;
        currentInstance = mountLinkInstance(
          element,
          hrefAttribute(),
          currentRouter,
          fetchStrategy(),
          prefetchEnabled(),
          noopLinkStatus,
          null,
        );
        onCleanup(() => {
          if (currentInstance) {
            unmountLinkForCurrentNavigation(currentInstance);
            currentInstance = null;
          }
          unmountPrefetchableInstance(element);
        });
      });

      delegate(element, "click", (event: MouseEvent) =>
        runEvent(() => {
          const onClick = props.onClick;
          if (typeof onClick === "function") onClick(event);
          if (router() === null || router() === undefined) return;
          if (event.defaultPrevented) return;
          linkClicked(
            event,
            hrefAttribute(),
            currentInstance,
            readInput(props.replace),
            readInput(props.scroll),
            props.onNavigate,
            readInput(props.transitionTypes),
            prefetchIntent(),
          );
        }),
      );
      // mouseenter does not bubble; the compiler's own emission listens directly.
      element.addEventListener("mouseenter", (event) =>
        runEvent(() => {
          const onMouseEnter = props.onMouseEnter;
          if (typeof onMouseEnter === "function") onMouseEnter(event);
          if (router() === null || router() === undefined) return;
          // Next skips hover prefetch in development builds.
          if (!prefetchEnabled() || process.env.NODE_ENV === "development") return;
          onNavigationIntent(event.currentTarget as HTMLAnchorElement, readInput(props.unstable_dynamicOnHover) === true);
        }),
      );
      delegate(element, "touchstart", (event: Event) =>
        runEvent(() => {
          const onTouchStart = props.onTouchStart;
          if (typeof onTouchStart === "function") onTouchStart(event);
          if (router() === null || router() === undefined) return;
          if (!prefetchEnabled()) return;
          onNavigationIntent(event.currentTarget as HTMLAnchorElement, readInput(props.unstable_dynamicOnHover) === true);
        }),
      );

      if (props.ref !== undefined) applyRef(element, props.ref);
      insert(element, (() => readInput(props.children)) as never);
      return element;
    }),
  );
}
