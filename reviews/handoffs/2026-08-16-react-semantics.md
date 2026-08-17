# React scheduling, Effects, Transitions, and Suspense investigation handoff

Date: 2026-08-16

Branch: `explore/transparent-react-integration`

Starting commit: `2e7f97976487c3a25b0f0c27af31254d56694af1`

Package: `react-fgr@0.1.1`, React `^19.2.8`

Status: implementation and regression tests were committed in `bb52ba4` and
`445294e`. Follow-up work on 2026-08-16 (uncommitted at time of writing)
closed every P0 and the P1 items below; see "Status after follow-up" for the
matrix and the exact remaining gaps.

## Status after follow-up (2026-08-16)

| Item | Status | Evidence |
| --- | --- | --- |
| P0 RFX-COR-014 queue-safe flush | Done | `test/signal.test.ts` "flush failure safety" (7) |
| P0 React-vs-FGR trace harness | Done | `test/differential/engines.ts`; `lifecycle`, `async`, `zombie` suites (28 fixtures) run each source under React 19.2.8 and react-fgr and assert equal traces + DOM |
| P0 Retained Suspense content | Done | Suspense is a host slot with a retained content owner; urgent hide = `display:none !important` + layout/ref disconnect; state, DOM identity, passive subscriptions survive; `test/semantics.test.ts` retention/nested/teardown, `test/differential/async.test.ts` |
| P0 Async Action errors/cancel/disposal | Done | sync throw + async rejection → caller's nearest boundary; dropped after unmount; overlapping + nested Actions; all differential against React |
| P1 Transition provenance (signal layer) | Done | `test/transition.test.ts` (7), incl. deferred-value coalescing by generation |
| P1 Adversarial zombie fixtures | Done | `test/differential/zombie.test.ts` (nested conditionals + context, cleanup writes, Transition vs urgent deletion) + keyed-row/external-store in `lifecycle` |
| P1 Scheduler cost | Measured | 100k structural sinks 9 ms; 100k layout Effects ~40 ms incl. running them; 50k dirtied sinks under a removed root: 0 runs, 4.7 ms; 2000-deep tree 1.3 ms. Post-order commit traversal (`commitOrder`) is O(Σdepth + marked). No optimisation needed yet. |
| P1 Bridge / Strict Mode | Not extended | existing `test/react-island.test.ts` only; the differential harness has no bridge mode yet |
| P2 "async React" contract | Option 1 kept | README lists synchronous commits and the other deliberate divergences |

Additional defects found and fixed by the harness during this pass:

- commit-phase order was depth-sorted, not React's post-order (refs interleave
  with layout Effects per component; siblings complete in order); the compiler
  now emits `applyRef` after an element's contents and `drainCommitPhase` walks
  the owner tree post-order;
- a layout-Effect write ran passive Effects before the layout phase for the new
  state; the flush wave now re-drains structural/insertion/layout before passive;
- an Effect whose `needsUpdate` pull threw stayed `CHECK` and unreachable
  (RFX-COR-014 class); it is settled to `CLEAN` when its failure is routed;
- a computed that threw kept a stale value; it now stays `DIRTY` and rethrows
  or recomputes on the next read;
- `ErrorBoundary`/`Suspense` evaluated `children` untracked, so a sole
  conditional child (`children: when(...)`) never updated;
- final disposal ended nested batches mid-teardown (a compiled callback ref
  called with `null`), flushing deferred passive cleanup between siblings; final
  disposal is now one batch, and mount paths (`render`, the bridge) are batched;
- `readInput` crashed on plain root props (`render(<App mode="x"/>)` shape);
  source records are now a class so seams can tell them from plain values;
- deletion-cleanup failures were unreachable by the boundary above the deleted
  subtree because owner pointers were severed before cleanups ran.

Browser check (Playwright, real Chromium): `npm run demo` loaded; toggling a
row, adding a todo, and the React island's dismiss button all updated
correctly with no console errors (favicon 404 only). The ecosystem demo and
HMR were not re-exercised in the browser this pass.

### Second follow-up (2026-08-16, later)

- Hidden Suspense subtrees now defer structural updates until reveal (React
  parity; `a05a035`), and async Action writes before the first `await` are
  entangled until the Action settles (`324caa0`).
- `test/differential/engines.ts` gained `bridged: [names]` and `strict`
  options; `test/differential/bridge.test.ts` encodes the seam contract: after
  coalescing bridge mounts per React commit and deferring passive deletion
  cleanup, update/deletion/remount/unmount match React; residuals are the
  parent's mount Effects preceding compiled children (microtask seam) and no
  Strict Mode double-invoke of compiled Effects.
- The correctness sweep was closed through six work packages
  (`reviews/plans/2026-08-16-correctness-workpackages.md`): every finding
  except RFX-COR-007's function-valued-prop residual (thunk contract now in
  place) has a Fixed status line with its validating test, most of them
  React-vs-FGR differential fixtures.

Remaining known divergences are listed in the README (synchronous commits,
coalesced passive Effects, render-count-agnostic fixture requirement, the
bridge seam contract).

The 2026-08-17 pass closed every open item on that list:

- `forwardRef` units compile natively (unwrapped to React 19's ref-as-prop);
  `useImperativeHandle` takes callback refs (`test/differential/forward-ref.test.ts`).
- Packages can publish a compiled build: `rfx build` + the `react-fgr` export
  condition, manifests carrying component modes, and consumer-side discovery in
  the Vite plugin (`test/package-manifest.test.ts`) — see
  `reviews/plans/2026-08-17-ecosystem-compat.md` (WP-A, WP-B done; WP-C
  `compile-deps` and WP-D native context remain).
- Two seam defects found by the animation fixture: island children were read
  once and inserted by value (a conditional inside a seam never re-evaluated),
  and presence changes never reached React. Both fixed; `AnimatePresence` now
  runs its exit animation (`test/ecosystem-ui.test.ts`,
  `reviews/plans/2026-08-17-animation-libs-followup.md`).
- `<form action={fn}>` / `formAction` run as Actions and reset the form on
  settle (`test/semantics.test.ts`); names imported from `react-fgr/runtime`
  resolve to the runtime's own constructs instead of islanding.
- Ecosystem demo browser pass (`test/ecosystem-demo.test.ts`) drives
  `examples/ecosystem` in Chromium; HMR keeps its own browser suite.
- Server rendering exists: `react-fgr/server` renders compiled output through an
  object-tree document, asserted against `react-dom/server`
  (`test/differential/server.test.ts`). `useId` is now owner-tree-derived.

`reviews/STATUS.md` is the standing answer to "what is defensibly ready"; this
handoff records how the 2026-08-17 pass got there.

Open: hydration, streaming and RSC glue (stages 3-5 of
`reviews/plans/2026-08-16-rsc-ssr-followup.md`); `rfx compile-deps`; native
context; happy-dom parses a `<form>`'s following siblings as its children, so
form fixtures keep their assertions inside the form.


## Purpose

This investigation began with the following external criticism:

> You have the zombie child problem, which also means you can end up doing
> expensive work on a tree that’s unmounting at the same time. Effects and
> computations run in the wrong order. No actual async, suspense broken after
> mount.

The follow-up asked for five outcomes:

1. Fix the zombie-child problem.
2. Do no internal derivation work for a conditionally rendered subtree when
   the same update removes that subtree.
3. Do not perform a DOM update that will immediately be made irrelevant by
   removal.
4. Run Effects in the correct order.
5. Make async React behavior work.

The criticism was materially correct against the previous runtime, but some of
its wording is broader than React's actual contract. The current patch closes
the directly reproduced cases and adds a substantial conformance layer. It does
**not** yet justify claiming full React/Fiber concurrency or full Suspense
equivalence.

The primary-source comparison used for the investigation is
[the React semantic baseline](../research/2026-08-16-react-semantics-baseline.md).
Read it before changing scheduler behavior: it separates documented guarantees
from ordering merely observed in React's current tests.

## Executive status

| Concern | Verdict on the feedback | What the working tree now does | What remains |
| --- | --- | --- | --- |
| Zombie child / work during removal | Valid | Structural sinks run ancestor-first. A removing ancestor disposes its owner subtree before a queued descendant derivation, Effect, or DOM sink can execute. | Stress keyed lists, external stores, nested conditionals, transition removal, and error paths. |
| Redundant DOM writes to doomed nodes | Valid in the reproduced same-batch case | The regression retains the removed DOM node and proves its text is not updated before removal. | Do not broaden this to a global “never any redundant DOM operation” claim without DOM-write instrumentation and island coverage. |
| Effect order | Valid for phase timing and cleanup/setup sequencing; too vague as a universal tree-order claim | Insertion, ref, layout, and passive queues now have explicit order. Update cleanup is separated from setup; deletion cleanup follows the tested React order. | Passive Effects still run synchronously after layout rather than through a browser-aware post-paint scheduler. Cross-boundary insertion timing needs definition. |
| “No actual async” | The wording is wrong, but it pointed at real missing behavior | A Transition Action is invoked immediately, as React specifies; its synchronous writes are staged, async Action pending is tracked, overlapping Actions compose, Suspense work retains pending, and urgent work can override held Transition work. | Fine-grained commits are still synchronous and non-interruptible. This is not Fiber-style time slicing. Error, cancellation, nested-transition, and coalescing paths need more coverage. |
| Suspense broken after mount | Valid | A revealed boundary can re-suspend after mount. Urgent work shows fallback and retries; Transition/deferred work preserves revealed content until ready. | Resolution recreates the content scope, resetting local state React would retain. That requires an Offscreen/retained-subtree design, not another local retry tweak. |

The most accurate current product statement is:

> The tested fine-grained scheduler prevents same-batch zombie descendant work,
> implements React-like commit phases, tracks React 19 async Action lifetimes,
> and supports post-mount Suspense with urgent versus Transition behavior. It
> does not yet provide Fiber-style time slicing, exact browser passive-Effect
> scheduling, or Suspense state retention.

## Current implementation map

The relevant execution pipeline is:

```mermaid
flowchart LR
    A[Source writes] --> B[Mark observers stale<br/>and preserve priority]
    B --> C[Structural queue<br/>ancestor first]
    C --> D[Insertion Effects]
    D --> E[Attach refs]
    E --> F[Structural work caused<br/>by insertion/ref callbacks]
    F --> G[Layout Effects]
    G --> H[Structural work caused<br/>by layout Effects]
    H --> I[Deferred passive deletion cleanup]
    I --> J[Passive cleanup, then setup]
```

### Compiler ownership and Effect phases

- [`src/compiler/analyze.ts`](../../src/compiler/analyze.ts) classifies
  `useInsertionEffect`, `useLayoutEffect`, and `useEffect` into insertion,
  layout, and passive phases. `useImperativeHandle` is classified as layout.
- [`src/compiler/ir.ts`](../../src/compiler/ir.ts) carries the phase on
  `EffectIR` instead of treating every Effect as the same reactive sink.
- [`src/compiler/lower.ts`](../../src/compiler/lower.ts) emits
  `insertionEffect`, `layoutEffect`, or `passiveEffect`. It also wraps every
  compiled component in a lifecycle `scope()`. That scope is essential: it
  gives the scheduler a component-level owner to dispose before descendant
  work runs. Compiled custom hooks deliberately share their component's scope.

Key symbols:

- `analyzeEffect()` and `analyzeImperativeHandle()` around analyzer lines
  1325–1415.
- `emitEffect()` around lowerer line 328.
- `componentScope()` and `emitComponent()` around lowerer lines 1012–1034.

### Owner-ordered scheduling and commit queues

[`src/runtime/signal.ts`](../../src/runtime/signal.ts) contains most of the new
mechanics:

- Every owner/computation records tree `depth`.
- Structural Effects are sorted shallow-to-deep for each flush wave. Parent
  conditional DOM sinks therefore run before descendant sinks.
- Disposed nodes remain harmless if they are still present in a queue.
- Separate queues exist for structural, insertion, layout, passive, passive
  disposal, refs, and after-flush callbacks.
- Commit-phase setups are sorted deep-to-shallow, matching the current React
  child-to-parent observations used by the conformance tests.
- Commit-phase updates are prepared in one pass and set up in a second pass.
  This makes all old cleanups complete before any new setup in that phase.
- Final passive cleanup is deferred until after DOM removal; layout cleanup
  occurs during disposal before the renderer removes the DOM.

Start with these symbols:

- `stageWrites()` around line 387.
- `insertionEffect()`, `layoutEffect()`, `passiveEffect()`, and `commitRef()`
  around lines 478–494.
- `mergeEffectTransition()`, `propagateTransitionPriority()`, and `markStale()`
  around lines 890–944.
- `flush()`, `drainStructuralEffects()`, `drainCommitPhase()`, and
  `drainPassiveDisposals()` around lines 1103–1215.

The central zombie-child invariant is not “children never become dirty.” They
may be queued by the same batch. The invariant is that the parent structural
sink runs first, disposes the child owner, and the queued child is then skipped
without pulling its derived graph or touching its DOM.

### DOM/ref commit boundaries

[`src/runtime/dom.ts`](../../src/runtime/dom.ts) now:

- defers callback and object ref attachment through `commitRef()`;
- honors a React 19 callback ref's returned cleanup, otherwise calls the ref
  with `null` on disposal;
- clears object refs on disposal;
- calls `commitEffects()` only after initial DOM insertion; and
- flushes deferred passive deletion cleanup after the DOM is cleared.

The key locations are `applyRef()` around lines 211–226 and `render()` around
lines 662–671.

[`src/runtime/react.ts`](../../src/runtime/react.ts) also calls
`commitEffects()` after an imperative compiled subtree is inserted through a
React bridge and after Strict Mode replay cleanup. The relevant seam is
`ReactiveChildren()` around lines 303–347.

Important limitation: a compiled subtree mounted from a React layout Effect
cannot globally participate in the React parent's earlier insertion phase.
The current ordering is coherent **inside the compiled subtree**, and compiled
layout Effects see attached DOM, but cross-boundary insertion ordering has not
been established as equivalent to a single native React tree.

### Transition priority and async Actions

[`src/runtime/semantics.ts`](../../src/runtime/semantics.ts) implements the
public-facing behavior, with transition provenance carried by
[`src/runtime/signal.ts`](../../src/runtime/signal.ts):

- `startTransition(action)` calls `action` synchronously.
- Synchronous writes made during the Action are collected by `stageWrites()`
  and committed in a microtask.
- `isPending` becomes true immediately and uses an active-count rather than a
  shared boolean, so overlapping async Actions cannot clear it early.
- The pending lifetime includes the Action's returned thenable, thenables
  registered by Suspense, and a renderer-held flush.
- Transition provenance propagates through computed chains to DOM/Effect sinks.
- If urgent and Transition work converge on the same dirty sink, urgency wins.
- `useDeferredValue` also stages its trailing update as Transition work.

The principal entry points are `useTransition()` around semantics lines
90–153, `useDeferredValue()` around lines 155–163, and transition propagation
around signal lines 852–944.

This is intentionally compatible with the React 19 limitation after `await`:
the Action remains pending, but a setter after an `await` is not automatically
marked as Transition work unless it is wrapped in another transition. Do not
“fix” that without first comparing the exact React version's contract.

### Suspense after mount

`Suspense()` around
[`src/runtime/semantics.ts`](../../src/runtime/semantics.ts) lines 271–330 now
routes thenables thrown after initial setup through the owner catcher:

- Initial suspension renders fallback.
- Later urgent suspension increments `pendingCount`, hides/disposes content,
  renders fallback, and retries when the thenable settles.
- Later Transition/deferred suspension records preserved work without changing
  `pendingCount`, leaving the already revealed content visible.
- Suspense thenables retain the originating Transition's pending lifetime.
- A held external renderer does not erase Transition identity.

The known divergence is structural: every successful retry calls
`props.children()` under a fresh scope. React's hidden Offscreen tree retains
state; this runtime recreates it. The README now states that limitation.

## Regression coverage added

The new tests are deliberately observable. They do not merely inspect queue
contents.

### Effects, refs, and zombie descendants

[`test/compile.test.ts`](../../test/compile.test.ts), beginning around line 507:

- layout setup sees the committed DOM ref;
- insertion setup sees null refs, while layout/passive setup sees attached refs;
- mount setup order is child-to-parent within each phase;
- all passive update cleanups run before any new passive setup;
- layout deletion cleanup sees a connected element;
- passive deletion cleanup sees the element removed and ref cleared;
- deletion cleanup is parent-to-child within layout and passive phases; and
- a three-level derived child receives a state update in the same batch that
  removes it. No derivation reruns, no Effect reruns, and the retained old DOM
  node's text remains unchanged.

[`test/react-island.test.ts`](../../test/react-island.test.ts) proves a compiled
layout Effect mounted through the React bridge sees its attached DOM.

### Transition and Suspense behavior

[`test/semantics.test.ts`](../../test/semantics.test.ts), primarily lines
229–679, covers:

- immediate Action invocation with staged state commit;
- React 19 async Action pending lifetime;
- overlapping async Actions;
- deferred-value re-suspension preserving revealed content;
- Transition re-suspension preserving revealed content and pending state;
- Transition identity through `holdFlush()`;
- urgent work overriding held Transition work;
- urgent post-mount re-suspension, fallback, and retry; and
- layout cleanup/recreation when revealed content is hidden and returned.

## Verification already completed

All of the following were run after the source changes:

| Command/check | Result |
| --- | --- |
| `npm test` | PASS — 11 files, 181 tests |
| `npm run typecheck` | PASS |
| `npm run build` | PASS |
| `npm pack --dry-run` | PASS — 39 files, approximately 92.0 kB package; no tarball retained |
| `npx rfx examples/app.tsx --graph` | PASS |
| `git diff --check` | PASS |
| `npm run demo -- --host 127.0.0.1` | Dev server started and page loaded; intended units reported native, with the expected class island |
| `npm run demo:ecosystem -- --host 127.0.0.1` | Dev server started and page loaded; expected hook/foreign-island diagnostics appeared |

The collaborative browser successfully navigated to both demos, but snapshot,
evaluation, and click operations repeatedly timed out. Manual browser behavior
and HMR were therefore **not** completed in this pass. Automated DOM, React
bridge, and HMR tests remained green. Do not rewrite that as “browser verified.”

Existing development-only `flushSync was called from inside a lifecycle
method` warnings still occur in external-hook/ecosystem coverage. They predate
this patch and are documented in the README, but they deserve a separate seam
investigation.

## Working-tree ownership: preserve before staging

The repository was already dirty. Do not use a broad reset, checkout, clean, or
`git add -A`.

Pre-existing user work that is unrelated to this investigation includes:

- `bench/apps/keyed-rows/index.html`
- `bench/apps/keyed-rows/public/stats.js`
- `bench/driver/build.mjs`
- `bench/driver/demo.mjs`
- `bench/toolchain/vite.config.mjs`
- untracked `bench/apps/market-grid/`
- untracked `bench/live/`
- the README's benchmark/live-lab edits
- the large-fanout/cycle work in `src/runtime/signal.ts`, including the
  `MAX_FLUSH_WAVES` direction
- the new >100k-effects and cyclic-flush tests in `test/signal.test.ts`

The semantics investigation changed:

- `src/compiler/analyze.ts`
- `src/compiler/ir.ts`
- `src/compiler/lower.ts`
- `src/runtime/dom.ts`
- `src/runtime/index.ts`
- `src/runtime/react.ts`
- `src/runtime/semantics.ts`
- `src/runtime/signal.ts` (shared with pre-existing work)
- `test/compile.test.ts`
- `test/react-island.test.ts`
- `test/semantics.test.ts`
- semantic sections of `README.md` (shared with pre-existing work)
- `reviews/research/2026-08-16-react-semantics-baseline.md`
- this handoff

The scheduler now uses the pre-existing `MAX_FLUSH_WAVES` constant, so splitting
`signal.ts` into commits is not a simple file-level operation. Use interactive
staging and inspect every hunk. `test/signal.test.ts` and all `bench/**` paths
should be left out of a semantics-only commit unless their owner explicitly asks
to combine them.

## Highest-priority next investigations

### P0 — Make flush failure queue-safe (RFX-COR-014) — DONE 2026-08-16

Resolved. Policy chosen: **continue independent queued work, route each
failure to its nearest boundary, and rethrow after the flush completes**
(matches React's per-Effect `captureCommitPhaseError` behavior). Details:

- every drain (`drainStructuralEffects`, `drainCommitPhase`,
  `drainCommitRefs`, `drainPassiveDisposals`) catches per node and records
  uncaught failures in `flushFailures`;
- `disposeOwned()` runs every child disposal and cleanup before rethrowing the
  first failure, so one throwing cleanup cannot skip its siblings;
- a non-converging structural wave leaves unprocessed dirty nodes queued
  (`pendingEffects.splice(0, index)`) instead of clearing them;
- `afterFlush` callbacks run once the queues have drained, then failures are
  thrown — one error is rethrown as-is, several become an `AggregateError`;
- `useTransition` still settles `isPending` because `commit()` throws after
  the work has run.

Coverage: `test/signal.test.ts` "flush failure safety" (7 tests) including the
original RFX-COR-014 sibling-starvation reproduction.

Original description of the finding, kept for context:

The previous correctness sweep identified
[RFX-COR-014](../correctness/2026-08-14T201542-0400-correctness.md#rfx-cor-014--an-unhandled-effect-can-permanently-starve-sibling-effects):
an unhandled Effect can permanently starve dirty sibling Effects. The new
multi-phase scheduler increases the number of queues that must remain valid
when user code throws.

Current risk points:

- `drainStructuralEffects()` clears the entire queue in `finally`, including
  unprocessed dirty nodes after a throw.
- `drainCommitPhase()` removes the whole phase with `splice(0)` before running
  cleanup/setup. A thrown cleanup or setup can orphan remaining work.
- `drainCommitRefs()` and `drainPassiveDisposals()` similarly remove batches
  before all callbacks complete.
- `pendingAfterFlush` must not run as though a failed commit completed.

First write failing low-level tests for:

1. One structural Effect throws; a dirty sibling remains runnable on the next
   safe flush.
2. A caught boundary handles one Effect error; unrelated queued work still
   completes deterministically.
3. A layout/passive cleanup throws; later cleanups and still-dirty setups are
   not permanently orphaned.
4. A callback ref throws; remaining ref attachments and later phases have a
   defined outcome.
5. A failed transition commit cannot leave `isPending` stuck or clear it before
   preserved work is accounted for.

Decide and document the abort policy before implementation: either continue
safe independent work and surface the first error, or abort the commit but
requeue all unprocessed dirty nodes. The unacceptable state is silently losing
them while their state remains `DIRTY`, because future writes will not enqueue
them again.

Completion criteria: every queue has exception-safe ownership, no dirty live
node becomes unreachable from a queue, and the original RFX-COR-014 reproduction
is permanently covered.

### P0 — Build a React-vs-FGR trace harness

The current tests encode researched React behavior, but the next step should
run the same fixture under React 19.2.8 and react-fgr and compare normalized
event traces. This will prevent future fixes from relying on folklore about
Effect tree order.

Start with a compact matrix:

| Dimension | Cases |
| --- | --- |
| Lifecycle | mount, dependency update, conditional deletion, root deletion |
| Phase | insertion, callback/object refs, layout, passive |
| Tree shape | parent/child, siblings, three levels, keyed row |
| Update source | event batch, layout Effect, passive Effect, external store |
| Failure | setup throws, cleanup throws, ref throws, nearest ErrorBoundary |
| Mode | ordinary root, Strict Mode, React-to-compiled bridge |
| Suspense | initial, urgent re-suspend, Transition re-suspend, repeated reveal |

Record DOM-connectedness, ref values, setup/cleanup sequence, visible text,
pending state, and DOM identity. Normalize only expected Strict Mode replay.
Keep public documented guarantees separate from “matches current React 19
implementation” assertions.

Completion criteria: the harness can add one fixture once and execute it in both
engines, failures show a readable trace diff, and the current phase claims are
backed by differential evidence.

### P0 — Design retained Suspense content instead of recreating it

This is the largest known semantic gap in the investigated area. Add a failing
fixture before designing the runtime:

1. Reveal a boundary containing a counter/subscription and a `use(request)`
   consumer.
2. Change the counter.
3. Urgently switch to a pending request, observe fallback and layout cleanup.
4. Resolve it.
5. Assert the counter state and appropriate DOM/owner identity survive, layout
   setup reconnects, and passive subscription semantics match React.
6. Repeat the hide/reveal cycle and then unmount the boundary.

A likely solution needs an explicit retained/hidden owner state rather than
final disposal:

- active → hidden: disconnect layout Effects and refs as React requires, keep
  state/computed owners and passive lifetime as established by the differential
  tests;
- hidden → active: reattach/reveal DOM and recreate layout Effects without
  rerunning component setup;
- hidden → deleted: perform full cleanup exactly once;
- Transition suspension: keep the active tree visible while preparing/retrying
  the replacement;
- urgent suspension: reveal fallback without destroying retained state.

Do not implement this as another call to `props.children()` on settlement. That
is the current source of state loss. This work may require separating owner
lifetime, DOM visibility, and Effect connectivity—concepts that are currently
all represented by `disposeNode(final)`.

Completion criteria: repeated urgent and Transition re-suspensions preserve
state where React does, layout cleanup/setup matches the trace harness, and a
final deletion releases all owners and subscriptions.

### P0 — Define async Action errors, cancellation, and disposal

`useTransition()` currently rethrows commit errors and rejected Action
thenables from a queued microtask. That is not yet proven to match React 19's
ErrorBoundary/Action behavior.

Differentially test before choosing a policy:

- synchronous throw inside the Action;
- rejection before and after an `await`;
- a Suspense thenable that rejects;
- component unmount before the Action settles;
- overlapping Actions where one rejects;
- nested `startTransition` calls from the same and different components;
- the same thenable observed by more than one Suspense boundary/Transition.

Completion criteria: errors reach the intended boundary or caller without an
uncaught background exception, pending always settles, and unmounted Actions do
not retain live owners or publish obsolete visible state.

## P1 hardening and performance work

### Transition provenance at the signal layer

Add low-level tests in `test/signal.test.ts` or a dedicated scheduler test. The
compiled semantic tests cover end-to-end behavior but not all graph shapes.

Cover:

- two independent `useTransition` instances converging on one sink;
- urgent then Transition writes, and Transition then urgent writes, in one held
  flush;
- provenance through several computed equality cutoffs;
- a disposed sink while its transition thenable is pending;
- nested `stageWrites()` calls;
- multiple writes to one staged source, including functional setters;
- repeated deferred inputs before earlier microtasks commit.

The last case is important: `useDeferredValue` currently schedules every staged
value. React may restart/coalesce and omit intermediate obsolete work. Establish
the desired trace and then either coalesce by generation or document the
observable difference.

### More adversarial zombie-child fixtures

Expand beyond the current single conditional:

- delete a keyed row while that row's local state and parent props update;
- remove an outer branch while two nested conditionals change;
- update context or `useSyncExternalStore` while an ancestor disappears;
- write state from a branch cleanup;
- race Transition work against urgent deletion;
- delete and recreate a keyed child with the same key in one batch;
- instrument every DOM setter/insert/remove to distinguish avoided work from a
  write that merely happened to produce the same final DOM.

For the phrase “doesn’t do any work at all,” keep the guarantee scoped to
**queued, owned fine-grained work that has not begun**. No scheduler can undo
already executing JavaScript, cancel arbitrary external async work, or forbid
React-compatible pure speculative work without additional cancellation APIs.

### Bridge and Strict Mode semantics

The current bridge mounts compiled content from a queued microtask inside a
React layout Effect. Investigate whether a ref callback or another React commit
hook can provide better cross-boundary phase integration without duplicate DOM
or illegal updates.

Required browser fixtures:

- React parent insertion/layout/passive Effects surrounding compiled child
  insertion/layout/passive Effects;
- Strict Mode setup/cleanup replay with callback refs;
- parent state preserved across compiled HMR;
- compiled subtree disposed before its queued mount microtask;
- foreign hook island nested under a suspending compiled subtree.

If exact insertion ordering cannot be represented at the seam, scope the
compatibility contract explicitly instead of implying a single global commit
phase.

### Scheduler cost

Ancestor-first structural waves currently sort by depth, which is `O(n log n)`
per wave. The existing >100k fan-out test passes, but it is not a comparative
performance result.

Measure at least:

- broad independent sinks at 1k, 10k, and 100k;
- deeply nested owners;
- a batch that dirties a large branch and then removes its root;
- mixed structural and commit-phase queues;
- normal updates where only a few depths are present.

If sorting is material, consider depth buckets, monotonic owner IDs plus a
stable heap, or separate structural parent queues. Preserve deterministic
ordering and the zombie invariant. Run `npm run bench` only when a complete
archived benchmark run is intended; repository policy requires its report and
archive index outputs.

## P2 product/architecture decision: what does “async React works” promise?

The phrase bundles distinct capabilities:

| Capability | Current status |
| --- | --- |
| Invoke a Transition Action immediately | Implemented and tested; this is also what React does. |
| Delay/stage non-urgent state publication | Implemented for synchronous Action writes and deferred values. |
| Track an awaited Action as pending | Implemented and tested. |
| Keep revealed Suspense content during non-urgent work | Implemented and tested. |
| Allow urgent work to beat held Transition work | Implemented for tested graph paths. |
| Interrupt an already executing fine-grained commit | Not implemented. |
| Yield by scheduler deadline and resume work | Not implemented. |
| Maintain separate current/work-in-progress trees and atomically commit | Not implemented. |
| Preserve hidden Suspense subtree state | Not implemented. |

If full concurrent React equivalence is a product goal, the likely architecture
is lanes/priorities plus resumable work and an atomic mutation log or
current/work-in-progress graph. That is a major runtime project. Do not bolt
`shouldYield()` into the current in-place graph: yielding after some DOM sinks
have mutated would create tearing, exactly the failure React's render/commit
split avoids.

Before beginning that project, choose one explicit contract:

1. **Fine-grained semantic subset:** commits remain synchronous, but urgent vs
   Transition visibility, pending state, and Suspense behavior match the tested
   React surface. Document the lack of time slicing prominently.
2. **Concurrent renderer:** introduce lanes, resumable work, cancellation, and
   atomic commit semantics. Treat it as a new renderer architecture with its
   own stress and memory testing.

The current README takes option 1. Changing to option 2 should be an explicit
roadmap decision, not an incidental response to the phrase “actual async.”

## Adjacent correctness findings not closed by this work

Do not interpret the green 181-test run as clearing the earlier
[correctness sweep](../correctness/2026-08-14T201542-0400-correctness.md).
This patch directly addresses or materially improves:

- RFX-COR-001 (Effects before DOM/ref commit);
- RFX-COR-020 (refs remain attached after disposal); and
- RFX-COR-024 (overlapping transitions clear pending early).

RFX-COR-014 remains open and is more urgent with multiple queues. Other
critical/high findings in that report—snapshot ownership, cross-file bailout
linking, React binding identity, identifier hygiene, prop roles, SVG namespace,
and more—remain outside this investigation. RFX-COR-023 also remains: native
`useActionState`, `useOptimistic`, and `useEffectEvent` are not implemented.

Update the correctness report or create a follow-up status matrix only after
each original reproduction is rerun. Passing a new nearby test is not enough to
mark an old finding closed.

## Suggested change decomposition

No commit has been created. If this work is accepted, split it by behavior and
use interactive staging because `README.md` and `src/runtime/signal.ts` contain
mixed ownership:

1. React baseline research and conformance regressions.
2. Component lifecycle scopes plus ancestor-first structural scheduling.
3. Compiler Effect phases, runtime commit queues, ref lifecycle, and renderer
   commit boundaries.
4. Transition staging, priority provenance, async pending, and deferred values.
5. Post-mount Suspense urgent/Transition behavior.
6. Semantic README updates and limitations.

Do not include `bench/**` or `test/signal.test.ts` in these commits without
separate review. Run the full verification matrix after the final split, because
moving shared scheduler hunks can create a commit that typechecks but does not
preserve the intended ordering.

## Recommended feedback to the original reviewer

The response should concede the reproduced problems, correct the overbroad
parts, and avoid claiming completion beyond the evidence. A suitable draft is:

> The feedback was materially right. We reproduced the zombie-child case: a
> child update could be queued while its ancestor was being removed, allowing
> avoidable derivation and DOM work. We also confirmed that our Effects lacked
> React's commit-phase separation and that an already mounted Suspense boundary
> did not correctly handle later suspension.
>
> The current patch gives every component an owned lifecycle scope and runs
> structural work ancestor-first, so an ancestor removal disposes queued child
> work before it can derive, run an Effect, or mutate DOM. It adds insertion,
> ref, layout, and passive commit phases; cleanup/setup and deletion-order
> regressions; React 19 async Action pending and overlap tracking; urgent versus
> Transition priority; and post-mount Suspense tests for fallback, stale-content
> preservation, retry, and layout cleanup.
>
> I would qualify “no actual async.” React itself calls the Transition Action
> immediately; the relevant contracts are non-urgent scheduling, pending
> lifetime, interruption by urgent work, and Suspense behavior. We now cover
> those observable cases, but our fine-grained commit is still synchronous—not
> Fiber-style time-sliced—and Suspense currently recreates resolved content,
> resetting state React preserves. So this is a substantial correctness fix,
> not a claim of complete concurrent React equivalence.

If they ask whether the five requested bullets are “done,” answer individually:

- The reproduced zombie/no-work/redundant-DOM case: yes, with a regression.
- Effect phase and tested tree ordering: yes for the native tree; passive
  post-paint scheduling and the React bridge seam remain qualified.
- Async Action/pending and urgent-versus-Transition behavior: yes for the tested
  React 19 surface; no Fiber time slicing.
- Suspense after mount: works for urgent fallback/retry and Transition/deferred
  preservation; state retention is still open.
- Absolute “never redundant DOM” or “no work at all” claims: do not make them
  without the narrower scheduler scope stated above.

## Definition of done for the next milestone

Before presenting this area as resolved rather than improved:

1. RFX-COR-014 and exception safety across every new queue are fixed.
2. React-vs-FGR trace fixtures cover mount, update, deletion, Strict Mode,
   failure, and repeated Suspense cycles.
3. Suspense retains local state across urgent hide/reveal.
4. Async Action rejection, overlap, nested transitions, and unmount-before-
   settle have deterministic tested behavior.
5. The bridge's cross-tree Effect contract is either matched or explicitly
   scoped.
6. A real browser run verifies both demos, the relevant interactions, console
   output, and compiled-leaf HMR without duplicate DOM.
7. Structural depth ordering has benchmark evidence showing acceptable cost.
8. Full test, typecheck, build, package dry-run, CLI graph, and browser checks
   are rerun from the proposed commit split.

Until then, keep the README's two explicit limitations: synchronous
fine-grained commits and Suspense content recreation.
