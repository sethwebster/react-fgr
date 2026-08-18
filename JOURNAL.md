# Journal

Running diary for react-fgr. Newest entries first. See "Keep a running journal"
in AGENTS.md for what belongs here.

## 2026-08-18 — compile-deps: the plumbing was easy, the coverage is not

- Learned: `rfx compile-deps` works on what packages actually ship. A
  transpiled ESM bundle parses and compiles fine; no package source is needed.
  The doubt going in was whether dist code would be readable at all, and for
  hook libraries it plainly is.
- Learned: the numbers are the real result. `usehooks-ts` compiles 7 of 32
  units, `@uidotdev/usehooks` 26 of 45. Two diagnostics are nearly all of the
  remainder: `hook-params`, from a default value (`options = {}`) or a
  destructured object parameter, and `reactive-statement`, from a locally
  aliased effect hook — `const useIsomorphicLayoutEffect = typeof window !==
  "undefined" ? useLayoutEffect : useEffect` is the idiom, and the call then
  reads as a bare expression statement. Neither is exotic; both are how hook
  libraries are written.
- Decided: the redirect is per importer, not per build. A compiled hook takes
  and returns accessors, so React code in the same application must keep
  resolving the package it always did. The `react-fgr` export condition cannot
  say this — a condition is a property of the graph, not of who is asking — so
  the plugin does it in `resolveId` against `isCompiled(importer)`. This is a
  real difference from WP-B, where a package shipping its own compiled build is
  resolved compiled for everyone.
- Decided: a vendored module's bare imports resolve from where the *package* is
  installed, not from the directory we invented. Under npm's hoisting the two
  agree and nothing would have shown the difference; under pnpm they do not.
  The specifiers the compiler injected are the stated exception.
- Decided: a package with any fatal diagnostic is not written at all. A partial
  write resolves for compiled importers and fails at run time, which is worse
  than the React package it replaced.
- Learned (test harness): a vendored build has to live inside the project root
  for a test to `import()` it. Outside it, Vite refuses to serve the file
  (`Failed to load url … Does the file exist?`, which it does); inside
  `node_modules`, vitest externalizes it and Node then cannot resolve the
  runtime's `.js`-suffixed TypeScript specifiers. `.rfx-tmp-*` at the root is
  the one place that works, hence the .gitignore entry.
- Deferred: subpath imports (`pkg/sub`) are not vendored. They resolve to the
  installed package and island, which is consistent — the manifest key is
  absent — but it does mean a package that publishes through subpaths gets
  nothing from this.

## 2026-08-18 — `"use client"` is the seam, and only in an RSC build

- Learned: the directive cannot be read as a boundary unconditionally. A plain
  client build may carry `"use client"` in a file for a sibling app or out of
  habit, and bridging its exports there would change the shape of a graph that
  has no server side at all. The plugin turns it on exactly when some
  environment resolves with the `react-server` condition — React's own name for
  that graph, so it holds for any RSC integration and not just
  `@vitejs/plugin-rsc`'s environment naming.
- Learned: `componentModesOf` has to read the exports *before* `lowerModule`
  runs. Lowering republishes them through bridges, so the statement shapes it
  matches on are gone by the time it would otherwise be called.
- Learned: the raw compiled function keeps its own name and stays in scope, so
  the seam is the export and not every reference — a compiled component in the
  same module still calls its compiled sibling directly.
- Decided: `configEnvironment` replaces the `config`/`configResolved` pair. An
  RSC build is several graphs at once and the plugin belongs to only some of
  them; a single `config` hook cannot say that. `consumer` is not always
  resolved when the hook runs, hence the fall back to the environment name.
- Decided: the plugin sets `resolve.dedupe` rather than documenting it. It is
  our requirement — the bridge reads React's dispatcher — not the application's
  taste, and the failure it prevents names neither React nor the cause.
- Deferred: `"use server"` declared inside a compiled module (plain async
  functions work through `useActionState`; the directive-in-a-compiled-module
  case is untested), and a compiled module that re-exports a component across
  the boundary — a re-export has no local value to bridge, so it is reported as
  React's and islanded by a compiled importer.

## 2026-08-18 — Plugin-side server registration; both RSC harnesses work

- Learned: injecting the registration from `src/vite.ts` makes waku work with
  no edit to its entries at all — `dist/public/index.html` now carries
  `id="fgr-counter"` where it previously shipped an empty host. The
  `@vitejs/plugin-rsc` app works with its manual imports *removed*, so the
  plugin genuinely replaces the app-level step rather than duplicating it.
- Learned: the injected import must go *after* a leading `"use client"`. An
  import above it stops the directive being the first statement, and the module
  silently joins the server graph instead of becoming a client reference —
  covered by "keeps a leading directive first" in `test/package-manifest.test.ts`.
- Decided: import the island renderer (`react-dom/server`, heavy) only for a
  module whose report contains a bailout, rather than into every compiled server
  module.
- Supersedes the previous entry's decision item: that fix is now done. The two
  deferred items there stand — automatic `"use client"` bridging, and whether the
  plugin should set `resolve.dedupe`.

## 2026-08-18 — RSC harnesses: @vitejs/plugin-rsc and waku

- Learned: both compose with react-fgr at the bundler level. In
  `@vitejs/plugin-rsc`, a compiled `"use client"` module becomes
  `registerClientReference(...)` exactly as the plugin's own client component
  does, and no compiled code reaches the `rsc` build. The RSC boundary was never
  the hard part.
- Learned: both frameworks fail identically without `resolve.dedupe:
  ['react','react-dom']` — `Cannot read properties of null (reading
  'useSyncExternalStore')` inside `Bridged`, because two React copies land in
  the server bundle and ours reads the one whose dispatcher is null. Reproducing
  in both is what showed this is our requirement rather than a framework quirk.
  A first look blamed a `react-server`-condition build; that was our own island
  refusal message matching the grep, not evidence.
- Learned: server rendering needs *two* registrations, and nothing says so.
  `react-fgr/runtime/react-server` registers the island renderer;
  `react-fgr/server` registers the bridge renderer. With only the first, a
  bridged subtree serializes as an empty `<fgr-children>` host — a silent hole,
  not an error.
- Learned: that is the whole difference between the two harnesses.
  `@vitejs/plugin-rsc` lets the app own `entry.ssr.tsx`, so both imports are
  possible and the full chain works — verified in a browser: server HTML
  `fgr: 0`, two clicks give `fgr: 2`, no hydration errors. waku owns its SSR
  entry, so there is nowhere to register, and its `index.html` ships the empty
  host.
- Decided: the fix belongs in `src/vite.ts` — inject the server registrations
  into the server environments rather than requiring an app-level import.
  Rejected documenting the two imports as a requirement: it cannot work at all
  on a framework that owns its entries, and a silent empty host is the worst
  failure shape available.
- Deferred: automatic `"use client"` bridging, so a compiled module need not
  hand-write `export const X = bridge(Impl)`. The probes used the manual bridge
  and it worked, so this is ergonomics rather than capability.
- Deferred: React dedupe is currently the integrating app's job. Worth checking
  whether the Vite plugin should set it, since both harnesses needed it.

## 2026-08-18 — Journal established

- Decided: keep a per-repository journal instead of relying on commit messages
  and `reviews/STATUS.md`. STATUS.md records what is proven; this file records
  the reasoning, dead ends, and deferred work that otherwise leaves no trace.
