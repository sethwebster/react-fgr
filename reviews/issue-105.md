# Issue #105 verification

A bailed-out component keeps React's `Suspense` while its `lazy` child is the
runtime's. The bridge between them now suspends through React's boundary
instead of throwing the loader promise out of the mount microtask.

## Failure and repair

Before the fix, `test/vite-bridge-suspense.test.ts` built the issue's exact
shape: `App` bails on `cross-module-hook` (`useThing` outside the include
predicate) and renders `<Suspense fallback><Dialog /></Suspense>` with
`Dialog = lazy(...)`. In a production Chromium build the click threw
`Uncaught [object Promise]`, the host stayed empty, and no fallback appeared.
The bridge mounts the compiled subtree in a microtask after React's commit;
the runtime's `lazy` suspends by throwing from `use(promise)`, and nothing on
either side of the seam could catch it.

`src/runtime/react.ts` now installs a thenable catcher on the compiled root a
bridge creates. It runs the same register/settle protocol as the runtime's own
`Suspense`, holds one gate promise per episode in React state, and re-throws it
from render with `React.use`. React shows its fallback and hides the host, which
tears the bridge's layout effect down and disposes the attempt. The gate settles
once every pending sink has, React reveals, and the replayed effect rebuilds
the subtree with the thenables resolved. Retries stay on the compiled side only
for a Transition after reveal, as under a compiled boundary.

## Browser behavior

The production regression runs under Strict Mode. Clicking `#open` shows
React's `#loading` fallback with no page errors; releasing the chunk mounts
exactly one `.dialog`, removes the fallback, and leaves the host visible with
`display: contents`. Without the fix the same test times out waiting for the
fallback.

`test/react-island.test.ts` covers the same shape in happy-dom, plus a
compiled `use(promise)` component bridged directly under React's `Suspense`
in Strict Mode, committed once.

## Verification

- `npm run typecheck`
- `npm test`: 1,175 passed, one optional Next-store suite skipped
- `npm run build`
- `npm pack --dry-run`
- `node bin/rfx.js examples/app.tsx --graph`

The release is `react-fgr` 0.2.33. `@react-fgr/next` stays at 0.1.14.
