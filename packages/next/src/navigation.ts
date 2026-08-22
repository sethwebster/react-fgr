/**
 * `next/navigation` for compiled callers.
 *
 * Next's own `usePathname`, `useSearchParams`, `useRouter`, `useParams` and the
 * segment hooks are `useContext` reads (plus two pure helpers) — nothing else.
 * The compiled versions are the same reads through react-fgr's React-context
 * seam: the bridge seeds each context's current value during React's render
 * (server and client) and keeps it live with a real React consumer.
 *
 * The context *objects* do not come from imports in this file. Next aliases
 * the shared-runtime modules per layer, and a request issued from node_modules
 * does not get the same treatment as one issued from application code — under
 * webpack that produced a second context instance whose value no provider ever
 * set, and the server rendered null while the client rendered the real value.
 * So the loader injects the imports into each adapted application module,
 * where the bundler resolves them exactly as it does for Next's own
 * components, and passes the instances here through `provideNextContexts`.
 */

import { adoptReactContext, useContext } from "react-fgr/runtime";
import type { Accessor, Context } from "react-fgr/runtime";
import { computeSelectedLayoutSegment, getSelectedLayoutSegmentPath } from "next/dist/shared/lib/segment";
import { ReadonlyURLSearchParams as ReadonlyParams } from "next/navigation";

// Everything that is not a hook is Next's own, verbatim: a compiled module
// importing `redirect` next to `useRouter` keeps the whole module adapted.
// These are stateless (redirect signals by digest string, not instance), so
// the per-layer aliasing that split the contexts cannot split them.
export {
  ReadonlyURLSearchParams,
  RedirectType,
  forbidden,
  notFound,
  permanentRedirect,
  redirect,
  unauthorized,
  unstable_rethrow,
} from "next/navigation";

interface NextContexts {
  router: unknown;
  pathname: unknown;
  searchParams: unknown;
  params: unknown;
  layout: unknown;
}

interface Adopted {
  router: Context<unknown>;
  pathname: Context<string | null>;
  searchParams: Context<URLSearchParams | null>;
  params: Context<Record<string, string | string[]> | null>;
  layout: Context<{ parentTree: unknown } | null>;
}

let adopted: Adopted | null = null;

/**
 * Called from the loader-injected preamble of every adapted module, with the
 * context instances that module's own graph resolves. All callers in one
 * bundle resolve the same instances, so first registration wins.
 */
export function provideNextContexts(contexts: NextContexts): void {
  adopted ||= {
    router: adoptReactContext(contexts.router),
    pathname: adoptReactContext(contexts.pathname),
    searchParams: adoptReactContext(contexts.searchParams),
    params: adoptReactContext(contexts.params),
    layout: adoptReactContext(contexts.layout),
  };
}

export function contexts(): Adopted {
  if (!adopted) {
    throw new Error(
      "react-fgr: @react-fgr/next/navigation was called before provideNextContexts ran. " +
        "The loader injects that call into every module it adapts; import this module only through it.",
    );
  }
  return adopted;
}

/**
 * A compiled caller passes arguments in the compiled convention — an accessor
 * where the source had an expression — while a hand-written caller passes the
 * plain string. Both are legal here.
 */
const routeKey = (key: unknown): string => {
  const value = typeof key === "function" ? (key as () => unknown)() : key;
  return value == null ? "children" : String(value);
};

/** Same message Next throws when the router context is absent. */
export function useRouter(): Accessor<unknown> {
  const router = useContext(contexts().router);
  return () => {
    const value = router();
    if (value === null || value === undefined) {
      throw new Error("invariant expected app router to be mounted");
    }
    return value;
  };
}

export function usePathname(): Accessor<string | null> {
  return useContext(contexts().pathname);
}

export function useSearchParams(): Accessor<unknown> {
  const params = useContext(contexts().searchParams);
  return () => {
    const value = params();
    return value == null ? value : new ReadonlyParams(value);
  };
}

export function useParams(): Accessor<Record<string, string | string[]> | null> {
  return useContext(contexts().params);
}

export function useSelectedLayoutSegments(parallelRouteKey?: unknown): Accessor<string[] | null> {
  const layout = useContext(contexts().layout);
  return () => {
    const context = layout();
    if (!context) return null;
    return getSelectedLayoutSegmentPath(context.parentTree, routeKey(parallelRouteKey)) as string[];
  };
}

export function useSelectedLayoutSegment(parallelRouteKey?: unknown): Accessor<string | null> {
  const segments = useSelectedLayoutSegments(parallelRouteKey);
  return () => {
    const value = segments();
    if (value === null) return null;
    return computeSelectedLayoutSegment(value, routeKey(parallelRouteKey)) as string | null;
  };
}
