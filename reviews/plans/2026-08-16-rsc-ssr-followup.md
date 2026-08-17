# RSC / SSR follow-up (noted 2026-08-16, not started)

Status: react-fgr has a client DOM renderer only — no SSR, hydration, or streaming
entry point. Nothing from the 2026-08-16 scheduling/Suspense/Action work blocks
this; the bridge (compiled export = React component) and Suspense host-slot
markers point the right way.

Gap under RSC: client components are ours, but RSC's SSR pass renders them with
react-dom/server, where the bridge's useLayoutEffect mount never runs → compiled
subtrees emit no HTML (flash, no SEO/streamed HTML). Server Components stay
React's; we never compile them.

Plan (dependency order):
1. `useId` → deterministic tree-path ids (cheap; everything depends on it) and
   `useSyncExternalStore` getServerSnapshot.
2. String renderer for compiled output: server runtime mode where template()
   returns strings, insert/bindText concatenate, sinks evaluate once, Effects/refs
   no-op; Suspense streams fallback + chunk using the host-slot markers.
   Validate differentially against react-dom/server renderToString.
3. Hydration mode of the client runtime: template() claims existing DOM,
   markers found by position/comment id, delegation attached, commit phases run
   as a mount without DOM writes. Validate against React hydrateRoot.
4. Bridge server seam: server renders host with dangerouslySetInnerHTML from (2);
   client hydrates host then runs (3) inside the layout-effect mount.
5. RSC glue: "use client" export bridging in the Vite/Next transform; server
   actions into useTransition/useActionState (already plain async fns);
   `<form action>` progressive enhancement (open item from WP-6).
6. Contract: hook islands (useReactHook) client-only in v1.
