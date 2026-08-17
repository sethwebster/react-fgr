# RSC / SSR follow-up (noted 2026-08-16; stages 1-2 landed 2026-08-17)

Status (2026-08-17): server rendering (`react-fgr/server`) and hydration
(`react-fgr/runtime/hydrate`) exist; streaming does not, and RSC glue is
untouched. Originally: a client DOM renderer only. Nothing from the 2026-08-16 scheduling/Suspense/Action work blocks
this; the bridge (compiled export = React component) and Suspense host-slot
markers point the right way.

Gap under RSC: client components are ours, but RSC's SSR pass renders them with
react-dom/server, where the bridge's useLayoutEffect mount never runs → compiled
subtrees emit no HTML (flash, no SEO/streamed HTML). Server Components stay
React's; we never compile them.

Plan (dependency order):
1. DONE (2026-08-17) `useId` → deterministic tree-path ids: the id is the
   owner's position in the owner tree, so an unrelated mount no longer shifts
   it. `useSyncExternalStore`'s `getServerSnapshot` is deliberately still
   missing — there is nothing to feed it until a store can be read during a
   server render, and an ignored parameter would be a lie.
2. DONE (2026-08-17) String renderer — `react-fgr/server`. The shape changed
   from the sketch: compiled output *navigates* what `template()` returns
   (`firstChild`/`nextSibling`), so strings cannot back it. Instead
   `server-dom.ts` implements the ~20-call slice of the DOM the runtime uses
   over plain objects, `setDocument` swaps it in, and `setServerRendering`
   makes commit-phase Effects and refs no-ops. Validated differentially against
   `react-dom/server` (`test/differential/server.test.ts`). Streaming is not in
   it; a Suspense boundary renders its fallback. Islands are refused with a
   diagnostic.
3. DONE (2026-08-17) Hydration — `react-fgr/runtime/hydrate`. The shape changed
   from the sketch: generated code pins every node reference *before* any slot
   is filled, walking the pristine clone, so a filled server tree cannot be
   navigated by the same code. Rather than a second codegen for navigation,
   hydration *restores* the pristine shape — `template()` claims the server's
   node and lifts each slot's content out of it, and whatever fills that slot
   claims the same nodes back. Slot anchors are numbered under a new
   `hydratable` compiler option (Vite `hydratable`, `rfx --hydratable`), which
   is what makes a slot's content distinguishable from the markup around it;
   a build without it is refused by name rather than misaligned. Text the parser
   merged across an anchor is split on claim. A mismatch throws.
   `test/differential/hydrate.test.ts` asserts each fixture hydrates to the same
   DOM a fresh client render produces *and* the same DOM React produces, that
   every server element survives by identity, and that keyed reordering
   afterwards moves the server's own rows.
   The machinery is a separate module behind registered hooks, so a client-only
   build carries none of it: +42 bytes brotli, against +889 when it was inline.
4. Bridge server seam: server renders host with dangerouslySetInnerHTML from (2);
   client hydrates host then runs (3) inside the layout-effect mount.
5. RSC glue: "use client" export bridging in the Vite/Next transform; server
   actions into useTransition/useActionState (already plain async fns);
   `<form action>` progressive enhancement (open item from WP-6).
6. Contract: hook islands (useReactHook) client-only in v1.

Follow-ups noticed while landing 1-2:

- `useId` is unique per position, so two roots mounted from the same component
  at the same position produce the same id. React scopes ids per root; if that
  matters, give each root an index and prefix the path with it.
- The compiled runtime writes attribute names as the DOM stores them
  (`readonly`), react-dom keeps the JSX spelling (`readOnly`). Harmless for
  hydration against our own output; noted so the difference is not mistaken for
  a bug when comparing markup with React's.
