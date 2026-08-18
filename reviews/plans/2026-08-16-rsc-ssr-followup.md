# RSC / SSR follow-up (noted 2026-08-16; stages 1-2 landed 2026-08-17)

Status (2026-08-17): server rendering (`react-fgr/server`), hydration
(`react-fgr/runtime/hydrate`) and the bridge server seam exist, and the seam no
longer needs a wrapper. Streaming does not exist, and `"use client"` export
bridging needs a real framework to build against. Originally: a client DOM
renderer only. Nothing from the 2026-08-16 scheduling/Suspense/Action work blocks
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
4. DONE (2026-08-17) Bridge server seam — `renderBridged` from
   `react-fgr/server`. React's server renderer never runs the layout effect a
   bridge mounts in, so a compiled subtree inside a React tree emitted no HTML;
   inside a `renderBridged` window each bridge now renders its subtree with (2)
   and hands React the markup as raw HTML.

   The client half turned on how React treats a host it does not own. An empty
   host fails hydration outright (React regenerates the tree); a host whose
   `dangerouslySetInnerHTML` React re-applies loses node identity on the next
   re-render, which would dangle every reference the compiled subtree holds.
   What works is a host built once and returned *by reference* every render:
   React bails out of reconciling it and never touches its children, while
   hydration accepts the server markup inside it. The mount then adopts that
   markup through (3) instead of building over it.

   Found on the way: `useCommitHold` took a flush hold released by a layout
   effect, and layout effects never run on a server — so an SSR render leaked a
   permanent hold and suppressed every later flush in that process.
   `test/differential/bridge-server.test.ts`.
5. PARTLY DONE (2026-08-17). Of the four pieces:

   - **Opening the server window without a wrapper — done.** A framework owns
     the call to `react-dom/server`, so it cannot wrap it in `renderBridged`;
     the window now opens by itself when the server entry is loaded and there
     is no document. Testing that with `document` genuinely absent found that
     the bridge had never been server-safe: it built its portal host with a
     bare `document.createElement`, which the DOM-ful test environment hid.
   - **`<form action>` progressive enhancement — done.** Server markup carried
     no `action` attribute, so a submit arriving before the Action was attached
     navigated away and lost the page. It now carries the same kind of inert
     sentinel React writes. Not done: React's replay script, which re-dispatches
     a submission that happened before hydration.
   - **Server actions — already true.** They are plain async functions through
     `useActionState`/`useTransition`, covered differentially in
     `test/differential/hooks.test.ts` including rejection routing.
   - **`"use client"` export bridging — NOT done, and not doable here.** The
     directive survives compilation (`test/compile.test.ts`, "framework
     directives"), so a framework's own transform still sees it. But bridging
     the exports properly means presenting a *different shape per module
     graph*: the client build wants the compiled function, the server build
     wants a client reference. That is a property of the framework's graph, not
     of this module, and there is no framework harness in this repository to
     verify it against. Doing it blind would be speculation. It needs a real
     Next.js integration, which is the honest next step for RSC.
6. Contract: hook islands (useReactHook) client-only in v1.

Follow-ups noticed while landing 1-2:

- `useId` is unique per position, so two roots mounted from the same component
  at the same position produce the same id. React scopes ids per root; if that
  matters, give each root an index and prefix the path with it.
- The compiled runtime writes attribute names as the DOM stores them
  (`readonly`), react-dom keeps the JSX spelling (`readOnly`). Harmless for
  hydration against our own output; noted so the difference is not mistaken for
  a bug when comparing markup with React's.
