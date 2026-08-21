/**
 * `next/navigation` for compiled callers.
 *
 * Next's own `usePathname`, `useSearchParams` and `useRouter` are `useContext`
 * reads of three plain-valued React contexts — nothing else. So the compiled
 * versions are the same reads through react-fgr's React-context seam: the
 * bridge seeds each context's current value during React's render (server and
 * client) and keeps it live with a real React consumer, so a navigation
 * re-renders exactly the compiled computations that read the router.
 *
 * The loader rewrites `next/navigation` imports to this module in compiled
 * output only, and ships the matching manifest so callers compile natively.
 * React code in the same application keeps resolving the real module — the
 * per-importer discipline the Vite plugin's vendored-dependency redirect set.
 */

import { adoptReactContext, useContext } from "react-fgr/runtime";
import type { Accessor } from "react-fgr/runtime";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import {
  PathnameContext,
  ReadonlyURLSearchParams,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";

const Router = adoptReactContext<unknown>(AppRouterContext);
const Pathname = adoptReactContext<string | null>(PathnameContext);
const Search = adoptReactContext<URLSearchParams | null>(SearchParamsContext);

/** Same message Next throws when the router context is absent. */
export function useRouter(): Accessor<unknown> {
  const router = useContext(Router);
  return () => {
    const value = router();
    if (value === null || value === undefined) {
      throw new Error("invariant expected app router to be mounted");
    }
    return value;
  };
}

export function usePathname(): Accessor<string | null> {
  return useContext(Pathname);
}

export function useSearchParams(): Accessor<unknown> {
  const params = useContext(Search);
  return () => {
    const value = params();
    return value == null ? value : new ReadonlyURLSearchParams(value);
  };
}
