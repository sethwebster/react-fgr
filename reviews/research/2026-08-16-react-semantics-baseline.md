# React semantic baseline for the “zombie child / effects / async / Suspense” critique

Date: 2026-08-16

Scope: React’s documented behavior and selected tests from React `main` at commit
[`eb8feb71096eec5c885b2a4c7d8d030d3622f265`](https://github.com/react/react/tree/eb8feb71096eec5c885b2a4c7d8d030d3622f265).
This is a comparison baseline, not an assessment of `react-fgr`.

## Bottom line

The quoted criticism combines four independent claims. React’s baseline makes
the unqualified wording too broad:

- Pure render work may be interrupted, repeated, or discarded. CPU spent on a
  render that never commits is therefore possible by design; an observable
  side effect or stale committed result from that abandoned work would be the
  semantic failure. React requires render to be pure precisely because it may
  pause and re-run it, and flushes Effects only after the commit
  ([purity and phases](https://react.dev/reference/rules/components-and-hooks-must-be-pure#why-does-purity-matter)).
- React documents effect *phases* and per-Effect cleanup/setup sequencing, but
  not a general public parent-versus-child Effect ordering contract. A claim
  that Effects run in the “wrong order” needs to name the violated phase or
  dependency, rather than assume a universal tree order.
- `startTransition` marks rendering as non-blocking and interruptible, but its
  callback is intentionally invoked immediately. React 18 requires a synchronous
  scope; React 19 additionally tracks awaited async Actions, with explicit
  limitations after `await` and for request ordering
  ([React 18.3 `useTransition`](https://18.react.dev/reference/react/useTransition),
  [current `useTransition`](https://react.dev/reference/react/useTransition#perform-non-blocking-updates-with-actions)).
- Suspense explicitly supports re-suspension after mount. Urgent updates may
  replace visible content with a fallback; Transition/deferred updates normally
  retain already revealed content. React’s `use` docs give an after-mount
  refetch example that does exactly this
  ([refetching in Client Components](https://react.dev/reference/react/use#re-fetching-data-in-client-components)).

## 1. Render work, stale children, and unmount races

React separates render from commit. Rendering calculates the next UI without
changing the DOM; commit applies the selected result. Rendering logic can run
multiple times and can be paused, while Effects are flushed after a commit
([render/commit/effect phases](https://react.dev/reference/rules/components-and-hooks-must-be-pure#how-does-react-run-your-code)).
React also tells components not to depend on one another’s rendering sequence
because rendering can happen at any time
([purity recap](https://react.dev/learn/keeping-components-pure#recap)).

Consequently, “expensive work ran for a tree that was later removed” is not by
itself a correctness bug. It may be abandoned pure render work. The stronger,
testable failure would be one of these:

- stale child output commits after the parent has selected a different tree;
- a render-time side effect escapes from work that React abandons;
- an external-store snapshot tears so parent and child commit incompatible
  versions; or
- a previously committed subscription/async operation is not cleaned up or
  guarded and later publishes a stale result.

For external stores, React’s public consistency rule is concrete: during a
Transition, `useSyncExternalStore` rechecks the snapshot immediately before DOM
changes and restarts as a blocking update if it changed, so every component on
screen reflects the same store version
([`useSyncExternalStore` caveats](https://react.dev/reference/react/useSyncExternalStore#caveats)).
React does not automatically cancel arbitrary application async work; its own
Effect-fetching example uses cleanup to ignore a late response and avoid a race
([fetching data with Effects](https://react.dev/reference/react/useEffect#fetching-data-with-effects)).

React’s current test suite also covers a low-priority child update that begins,
then is superseded by a higher-priority parent update that removes the children;
subsequent child updates are ignored and their passive cleanups run
([current reconciler test](https://github.com/react/react/blob/eb8feb71096eec5c885b2a4c7d8d030d3622f265/packages/react-reconciler/src/__tests__/ReactHooksWithNoopRenderer-test.js#L1260-L1343)).
That is implementation evidence, not a separately documented API guarantee.

## 2. Effect timing and ordering

The documented phase-level baseline is:

- `useLayoutEffect` setup runs after the DOM commit and before repaint. On an
  update, old cleanup runs before new setup; its unmount cleanup runs before
  DOM removal. Work and state updates there block paint
  ([`useLayoutEffect` parameters and caveats](https://react.dev/reference/react/useLayoutEffect#parameters)).
- `useEffect` setup runs for a committed component. On dependency change, old
  cleanup runs before new setup; final cleanup runs after the component is
  removed from the DOM. For a non-interaction update React generally lets the
  browser paint first; interaction-driven Effects may run before paint
  ([`useEffect` parameters and caveats](https://react.dev/reference/react/useEffect#parameters)).
- If a state update is scheduled from `useLayoutEffect`, React runs the
  remaining Effects immediately, including `useEffect`
  ([`useLayoutEffect` caveats](https://react.dev/reference/react/useLayoutEffect#caveats)).
- In development Strict Mode, React intentionally performs an extra
  setup/cleanup/setup cycle to expose missing cleanup
  ([`useEffect` caveats](https://react.dev/reference/react/useEffect#caveats)).

The public docs do **not** state a general cross-component parent/child ordering
guarantee for Effect callbacks. Current React tests do assert particular
implementation behavior: passive mount setups are observed child-to-parent,
another test observes child layout setups before the parent, and layout/passive
deletion cleanups are parent-to-child
([passive mount/deletion observation](https://github.com/react/react/blob/eb8feb71096eec5c885b2a4c7d8d030d3622f265/packages/react-reconciler/src/__tests__/Activity-test.js#L1155-L1204),
[layout mount observation](https://github.com/react/react/blob/eb8feb71096eec5c885b2a4c7d8d030d3622f265/packages/react-reconciler/src/__tests__/ReactHooksWithNoopRenderer-test.js#L1260-L1314),
[explicit deletion-order tests](https://github.com/react/react/blob/eb8feb71096eec5c885b2a4c7d8d030d3622f265/packages/react-reconciler/src/__tests__/ReactEffectOrdering-test.js#L37-L88)).
The suite also asserts that, on passive-Effect updates, all old cleanups run
before any new setups, including across siblings
([passive update-order tests](https://github.com/react/react/blob/eb8feb71096eec5c885b2a4c7d8d030d3622f265/packages/react-reconciler/src/__tests__/ReactHooksWithNoopRenderer-test.js#L1940-L2031)).
Compatibility may reasonably test those behaviors, but they should be labeled
current tested behavior rather than a broad documented contract.

## 3. What React means by “async” Transitions

The required semantics are version-dependent:

- In React 18.3, the `startTransition` scope must be synchronous. Only setters
  called during that immediate scope are marked as Transitions; post-`await`
  setters require a later `startTransition`. The marked rendering is still
  non-blocking and interruptible
  ([React 18.3 reference](https://18.react.dev/reference/react/useTransition#starttransition-function)).
- React 19 adds async Transition Actions: React can include awaited work in the
  Transition’s pending lifetime
  ([React 19 announcement](https://react.dev/blog/2024/12/05/react-19#actions)).

In both versions, `startTransition` does not defer invocation of the callback:
React calls it immediately. State updates marked during it are non-blocking;
higher-priority updates may interrupt them, after which React restarts the
Transition render
([`startTransition` caveats](https://react.dev/reference/react/startTransition#caveats)).
The docs promise scheduling and interruptibility, not moving CPU work to a
worker thread. Therefore an immediately executed callback is expected and does
not by itself prove “no async.” The observable concurrent obligations are
interruptibility, preservation of responsive urgent updates, pending-state
tracking appropriate to the React version, and a correct final commit.

For an async Action, React documents that `isPending` remains true until all
Actions complete and the final state is displayed. Awaited async calls are
included, but a state update after an `await` currently needs another
`startTransition` to retain Transition priority
([Actions and pending state](https://react.dev/reference/react/useTransition#perform-non-blocking-updates-with-actions),
[after-`await` limitation](https://react.dev/reference/react/useTransition#react-doesnt-treat-my-state-update-after-await-as-a-transition)).
Bare async Actions also do not guarantee result/execution order when multiple
requests race; React directs users to `useActionState` or form Actions, or to
implement queuing/abort logic
([out-of-order Transitions](https://react.dev/reference/react/useTransition#my-state-updates-in-transitions-are-out-of-order)).

Thus “actual async” must be made specific and tied to the supported React
version. A React 19-compatible implementation could fail by returning
`isPending` to false before an awaited Action settles; either React 18 or 19
compatibility could fail by preventing an urgent update from preempting
Transition rendering or by committing a suspended Transition prematurely.
Merely beginning the callback synchronously is React’s own specified behavior.

## 4. Suspense after mount

Suspense is activated only by supported render-time sources such as `lazy`, a
cached Promise read with `use`, or a Suspense-enabled framework. Fetching in an
Effect or event handler does not itself activate a boundary
([what activates Suspense](https://react.dev/reference/react/Suspense#what-activates-a-suspense-boundary)).

For an already revealed boundary that suspends again:

- an ordinary/urgent update shows the nearest fallback again;
- an update caused by `startTransition` or `useDeferredValue` avoids hiding the
  already revealed content;
- newly introduced nested boundaries may still show their own fallbacks; and
- if React does hide visible content, it cleans up layout Effects and re-runs
  them when the content is revealed again
  ([Suspense caveats](https://react.dev/reference/react/Suspense#caveats),
  [preventing revealed content from hiding](https://react.dev/reference/react/Suspense#preventing-already-revealed-content-from-hiding)).

The public Suspense docs specifically promise the cleanup/recreation behavior
for **layout** Effects; they do not state that passive Effects are disconnected
merely because Suspense temporarily hides a previously mounted tree. Tests
should not silently assume that hiding is equivalent to deleting/unmounting.

React’s `use` reference supplies a direct post-mount scenario: put a new cached
Promise into state inside a Transition; the already mounted consumer suspends
on that Promise, React keeps the old content visible, and the new result replaces
it after resolution
([`use` refetch example](https://react.dev/reference/react/use#re-fetching-data-in-client-components)).
Therefore, “Suspense broken after mount” is a meaningful implementation claim,
but it is contrary to React’s baseline and needs a reproduction covering a
second or later suspension—not just an unsupported Effect-based fetch.

## Minimal conformance cases implied by this baseline

1. Race a child Transition/store update against a parent deletion. Assert no
   stale child DOM or observable abandoned-render side effect commits; allow
   pure speculative render work to have occurred.
2. Assert DOM mutation precedes layout setup; old cleanup precedes new setup;
   passive work has its documented post-commit timing; and deletion cleanup is
   complete.
3. Start an async Transition, interrupt it with an urgent update, and assert
   responsiveness plus `isPending` through awaited completion (including the
   documented nested `startTransition` after `await`).
4. Exercise a boundary that has already revealed content, then suspend it again
   under both an urgent update and a Transition. Verify fallback/stale-content
   behavior, retry on resolution, and layout cleanup/recreation across multiple
   cycles.
