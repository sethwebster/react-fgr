# Follow-up: animation libraries vs coalesced passive Effects

Date: 2026-08-17. Status: note only, not started.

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

TODO: add bridge differential fixture — `AnimatePresence` + rapid prop updates
through the bridge (exit animation on React-side unmount, final target per
flush). Coverage today: bridge suite covers mount/unmount + prop flow, not
AnimatePresence specifically.
