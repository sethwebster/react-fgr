# Plan: Phase 10, Next.js

Date: 2026-08-21. Status: first slice done the same day — production App Router
with RSC, end to end, on Next 16.3.2 under webpack. Written after the work
rather than before it; Seth redirected the phase from "unplugin, HMR outside
Vite" to "pull down the latest production Next.js and get this working there",
with one constraint that decided the whole architecture: the application must be
idiomatic React only, so the compiler can be swapped out for mainline React and
everything still works.

## The shape

Everything mirrors the proven `@vitejs/plugin-rsc` path:

- Server Components are React's and are never compiled. The loader leaves
  Next's `rsc` layer completely alone — Next's flight loader reads the original
  `"use client"` files there and must see them unmodified.
- A `"use client"` module is compiled with `clientBoundary`, so its exports are
  bridges under the original names. Nothing in application code imports
  react-fgr; the only wiring is `withReactFgr` in `next.config.mjs`, and
  `REACT_FGR=0` removes it.
- The `ssr` layer gets the server-environment registration (bridges emit markup
  inside React's SSR); the browser layer gets the hydration registration
  (bridges adopt that markup).

Files, after the same-day extraction Seth ordered: the whole integration lives
in `packages/next` as `@react-fgr/next` — `src/index.ts` (wrapper + transform)
and `loader.cjs` (CJS shim webpack requires; the ESM implementation is reached
with a dynamic import), exports `.` and `./loader`, with `react-fgr` and `next`
as peers. It consumes only public react-fgr surface (`react-fgr/compiler`,
`react-fgr/vite`); `formatDiagnostic`/`isFatal` became public for it. Separate
now, upstreamed to Next later — the decision is that this package is what an
upstream absorbs, once react-fgr ships as a default. The Vite plugin's
injection helpers are exported from `src/vite.ts` and shared.

The proof is `examples/next-store` — an ecommerce store using App Router,
Server Components, a server action, `next/link`, `next/navigation`, Suspense,
dynamic routes and search params — and `test/next-store.test.ts`, which builds
the app twice (compiled and `REACT_FGR=0`), drives one purchase flow through
both in Chromium, and requires every observable to agree while requiring the
machinery to differ (bridge hosts present in one arm, absent in the other, and
hydration adopting the server's own DOM nodes).

## Decisions the work forced

- **A module holding a hook island stays on React, whole.** A hook island runs
  in a hidden React root, which needs a DOM, and Next server-renders every
  client component — so such a module cannot run compiled there at all. The
  loader falls back automatically, per module, derived from the file alone so
  the ssr and browser graphs cannot disagree. `next/navigation` hooks are the
  common case.
- **The React-fallback module must not import a compiled sibling's hook.** That
  is the doctrine's forbidden seam, and the loader now refuses it by name
  instead of letting an accessor-shaped value fail somewhere later.
- **Sibling reads are webpack dependencies.** The loader consults sibling files
  for hook manifests; webpack's filesystem cache knows nothing about them, and
  the miss produced a stale-manifest bailout that only a cache delete cured.
  `transformForNext` now reports every file it read and the shim declares each
  with `addDependency`.

## Found underneath, not Next-specific

`renderToStringPending` restored `globalThis.document` on exit — undefined on a
browserless server — so a *nested* server render (a bridge inside a React
island inside a bridged subtree) unbound the outer render's document mid-pass,
and `delegate` blew up with an invalid WeakMap key. Same latent bug for the
`serverRendering` flag. Both now save and restore the current binding
(`currentDocument()` in `src/runtime/dom.ts`). Next was merely the first
integration to nest that deeply.

## Turbopack, resolved the same day

The first version of this plan called Turbopack out of scope because its loader
interface exposes no module layer. The investigation Seth ordered dissolved the
premise in three steps, each measured with a probe loader:

1. Turbopack rules take **conditions** — `browser`/`node` builtins plus `path`
   and `content` regexes, composable — so browser-vs-server is expressible in
   the rule, and a `content: /^["']use client/` condition keeps everything else
   out of the loader entirely.
2. The `node` condition fires twice per client module: the rsc copy and the
   ssr copy, indistinguishable from inside the loader. That is the layer gap,
   confirmed real.
3. It does not matter. The rsc copy only ever contributes its directive and
   export names to the client-reference proxy, and compiled output preserves
   both — so compiling it identically to the ssr copy is inert by construction.
   Verified by running the real loader under `next build` (no flags) and
   driving the full purchase flow.

`withReactFgr` now emits both halves — the webpack function and the Turbopack
rules — and whichever bundler runs uses its own. `test/next-store.test.ts` has
three arms: compiled-Turbopack, compiled-webpack, mainline React, all equal.

One found along the way: `npm init -y` writes `"type": "commonjs"`, which
Turbopack honors for `.ts` sources where webpack does not, and every module in
the app fails with a format mismatch. The example's package.json drops the
field.

## Explicitly out of this slice
- ~~Dev-mode HMR semantics~~ — resolved, and the measurement corrected the
  premise first: there was no full reload. Fast Refresh accepted the update and
  re-rendered the bridge fiber, but the memoized accessor still closed over the
  old compiled function, so the edit **silently never applied** — stale UI,
  worse than a reload. Turbopack exposes no hot API to module code at all
  (`module.hot`, `import.meta.webpackHot`, `import.meta.hot` all absent,
  probed), so the fix lives at the bridge: `Bridged` treats a changed
  `Compiled` identity as the hot signal, re-memoizes the accessor on it, and
  keys `ReactiveChildren` with the swap generation so the compiled subtree
  remounts. Measured on both bundlers' dev servers: a leaf edit and a
  shared-child edit both apply without a reload, sibling compiled state and
  React state survive, edited-component local state resets — the same
  semantics the Vite HMR path documents. Production is untouched (the identity
  never changes there) and the Vite path is untouched (its `hotExport`
  forwarder keeps identity stable; the registry bump drives the same key).
- **Pages router and the edge runtime.** Untested, undocumented, unclaimed.
- ~~Manifests for `next/navigation`~~ — done the same day, and the investigation
  dissolved the framing again: these hooks were never hook islands. Next's own
  `usePathname`/`useSearchParams`/`useRouter` are `useContext` reads of three
  plain-valued contexts, so `@react-fgr/next/navigation` adopts those context
  objects (`adoptReactContext`) and reads them through the existing React
  context seam. The loader ships the manifest and rewrites the import in
  compiled output only — and only when every imported binding has an adapter;
  `useParams` et al. still take the fallback. Two runtime bugs surfaced on the
  way, both pre-existing:

  Extended the same day to `useParams`, `useSelectedLayoutSegment` and
  `useSelectedLayoutSegments` (Next's segment helpers are importable pure
  functions), plus verbatim re-exports of the non-hook surface (`redirect`,
  `notFound`, …) so a mixed import stays adapted. The extension found the
  integration's subtlest fact so far: **which instance of a context module is
  "the" instance is the bundler's business.** webpack's node server rewrites
  Next's own *relative* shared-runtime requests to per-runtime vendored copies
  (`NormalModuleReplacementPlugin`, `webpack-config.js`), and a bare request
  from outside next/dist misses the rewrite — so the adapter's own imports, and
  even imports injected into app modules, landed on a second context instance
  whose value no provider ever set, and the webpack server rendered null
  against a client rendering the real value. The loader now injects a
  layer-aware preamble into each adapted module — vendored context paths on
  webpack's server, plain shared-runtime everywhere else — and passes the
  instances to the adapter through `provideNextContexts`; the adapter imports
  no context objects at all. The e2e's breadcrumb observables
  (`useSelectedLayoutSegment` + `useParams`, server-rendered and re-read after
  a client navigation) hold all three arms equal.

  1. **The server bridge pass had no context seam at all** — a compiled
     `useContext` of a React-provided context server-rendered the default while
     the client rendered the real value. The seam is now installed and captured
     for the server render too, which is what makes the search box
     server-render `value="dac"` from the URL.
  Seth then asked whether RSC's context rules undermine this, and the check
  sharpened the claim into evidence worth keeping. The rule is exact:
  `createContext` and `useContext` are literally `undefined` in the
  react-server build (`node --conditions=react-server`). It does not touch the
  adapter because context never crosses into Server Components anywhere in
  this design: Next's own context modules open with `'use client'` — in the
  rsc graph they are client references, which is the "passthrough" — and the
  adapter exists only in the ssr layer, verified in the built output (every
  chunk carrying its marker string sits under `.next/server/chunks/ssr/`;
  under webpack the rsc layer holds original source with no adapter import at
  all). The providers are Next's client-side app-router shell, rendered by
  Fizz during SSR, which is why `_currentValue` is live when the seam captures.

  2. **A React render discarded by Suspense leaked the bridge's commit hold**,
     freezing every compiled write in the application permanently — the store's
     layout cart died the moment a bridge first rendered inside a suspending
     navigation. The hold now expires at the task boundary; a synchronous
     commit's layout effect always beats the timer, so only thrown-away renders
     are affected. `test/react-island.test.ts` holds the shape, proven failing
     on the old behavior.
