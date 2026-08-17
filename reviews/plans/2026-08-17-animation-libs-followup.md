# Follow-up: animation libraries vs coalesced passive Effects

Date: 2026-08-17. Status: done — fixtures landed, seam fixed.

Question raised: does FGR's coalesced-passive-Effect / synchronous-commit
model change behaviour for Motion (framer-motion) or Reanimated?

Assessment:

- Motion/Reanimated are foreign packages → run under real React via the
  bridge seam with React's own Effect semantics. Coalescing applies only to
  app-authored compiled Effects.
- Per FGR flush the bridged subtree receives one React commit with final prop
  values. `setX(1); setX(2)` in one event → Motion sees `x:2` once — same as
  React's batching. Divergence only when writes land in one FGR flush but
  would be separate React commits (same sync stack / same microtask). Writes
  split by await/timer/event are separate flushes in both.
- Layout animations: layout Effects run after DOM writes, before paint —
  measurements match React.
- Reanimated: N/A, no RN host target.

Risk: "many synchronous setStates as keyframes" pattern animates straight to
last value (already fragile under React; keyframes/`useAnimate` is the fix).

Outcome (2026-08-17): the fixture found two seam defects, both fixed.

1. A conditional in island children never re-evaluated: the compiled children
   accessor was read once, untracked, and its value inserted. `ReactiveChildren`
   now inserts the accessor itself, so structure inside a seam updates.
   (`test/react-island.test.ts` — reactive island children.)
2. Presence changes did not reach React: children whose every branch is a
   foreign component are now marked (`foreignChildren`) and read inside the
   island's own render, so removing one re-renders the island through React.
   `AnimatePresence` therefore holds the exiting child and drops it when the
   exit animation completes.

`test/ecosystem-ui.test.ts` covers both: exit-then-remove-then-return, and one
final animation target per compiled flush (`setScale(2); setScale(3)` → 3).
