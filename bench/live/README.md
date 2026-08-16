# Live framework stress lab

`npm run bench:demo` builds the four market-grid targets with demo-only
instrumentation and opens one target at a time inside a framework-neutral
controller. The controller itself is not included in any measured framework
bundle.

## What the browser view is for

- Start from a quiet, 500-row market grid, then watch a multi-column market tape
  under churn, a 1k → 10k → 50k fan-out sweep, or repeated mount/teardown.
- Run the immutable-snapshot tax: replace every row object while changing only
  1% of quote values. This contrasts FGR's JSX-keyed/equality-cutoff path with
  the Solid signal-array arm's object-identity churn. A normalized Solid store
  remains an explicit future escape-hatch variant.
- Add 4, 8, or 12 ms of deterministic main-thread pressure per animation frame.
- Switch targets manually, or use randomized all-target blocks.
- Inspect event-timestamp → next-paint estimates, DOM writes, component calls,
  Long Animation Frame blocking, rolling frame health, retained in-page
  samples, p50/p75/p95/p99, and a per-operation ECDF.
- Read a plain-language decision view that ranks matching operations by p95,
  shows absolute gaps, and refuses to name a leader when evidence is missing or
  the observed tails are too close. Raw telemetry stays available on demand.

Long Animation Frames are the primary attribution source in browsers that
support the API. The lab explicitly labels the RAF fallback when they are not
available.

## What it cannot establish

This view is an exploratory instrument, not evidence of a framework effect.
It currently has one implementation per target, runs on an uncontrolled local
machine, and is easy to influence with foreground activity, display refresh,
thermal state, and JIT history. FGR, React, and React Compiler share one React
source; Solid uses an equivalent idiomatic port.

A peer-reviewable framework comparison additionally needs independently written
implementation variants treated as a random effect, preregistered analysis and
held-out workload variants, randomized blocks on pinned hardware, full raw
distributions, and device/runtime tiers. SSR, streaming, and hydration workloads
are intentionally absent because react-fgr does not expose those integrations
today.

Use `npm run bench` for the repository's correctness-gated automated evidence
path. The live controller and `?stats` instrumentation are never activated by
those benchmark pages.
