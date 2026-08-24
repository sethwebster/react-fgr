# Benchmark Plan: react-fgr vs. modern React

Goal: produce performance claims that are **100% substantiatable** — every number
reproducible from a pinned environment by one command, every comparison
statistically defended, every scenario correctness-gated, and unfavorable
results published alongside favorable ones.

## 0. The core design: one source, N execution models

react-fgr's premise ("keep the React programming model, replace the execution
model") gives us the strongest possible experimental control: **identical
application source**, built through a matrix of toolchains. Nothing else about
the app differs — same Vite version, same minifier, same `index.html`, same
production flags.

Build matrix (targets):

| target | toolchain | role |
| --- | --- | --- |
| `fgr` | Vite + `react-fgr/vite` plugin | system under test |
| `react` | Vite + `@vitejs/plugin-react`, React 19 | primary baseline: modern idiomatic React, no compiler |
| `react-memo` | same + `babel-plugin-react-compiler` | tertiary comparison: React + auto-memoization |

A fourth `solid` target was added on 2026-08-15: an idiomatic SolidJS port of
the same application, held to the same DOM-equivalence gate. It is not an
identical-source arm, so it is analyzed in its own Holm family and reported
separately from the React-family comparison.

Rules:

- App source lives once, in `bench/apps/<name>/src/`. It must be valid
  idiomatic React that compiles `native` under react-fgr (verified by asserting
  zero `bailout` diagnostics at build time — a bailed-out component silently
  running on React would invalidate the comparison).
- The **only** permitted per-target file is a ~5-line entry shim
  (`mount(App, el)` vs `createRoot(el).render(<App/>)`). Shims are checked into
  the repo and their diff is part of the report.
- Production builds only. `NODE_ENV=production`, minified, no dev warnings, no
  StrictMode double-invoke. Dev-mode React numbers are never reported.
- All versions pinned via lockfile; the report embeds a `manifest.json`
  (package versions, commit SHA, Chrome version, CPU model, macOS version,
  power source, CPU throttle factor).

## 1. Correctness gate (prerequisite — no perf number without it)

A speed comparison is meaningless if the two builds don't do the same thing.
Before any timing, every scenario runs an **equivalence pass**:

- Playwright drives the identical interaction script against each target.
- After every step, serialize `document.body`, normalize framework-noise
  (comment anchors, `data-react*` attrs, attribute order, whitespace), and
  diff against the other targets. Byte-identical normalized DOM required.
- Event-order semantics already covered by the unit suite (snapshot semantics,
  `[]`-effect capture) are re-asserted in-browser for each bench app via a
  small assertion overlay that records observable behavior (logged values,
  focus, input state).
- Any divergence marks the scenario **invalid** and it is excluded from the
  report with the diff attached. The gate runs in CI on every PR.

## 2. What we measure

Two classes of evidence, both reported:

**Outcome metrics** (what the user feels):

- `update-latency`: per-operation wall time from dispatched input event to the
  following paint, extracted from a CDP trace (`EventDispatch` →
  `Commit`/`Paint`), not from `performance.now()` bracketing — bracketing
  misses style/layout/paint and is a classic way to flatter VDOM-free
  approaches.
- `scripting-time` / `total-blocking-time` per operation and per session.
- `startup`: time to first paint + time to interactive on cold load, main
  thread work breakdown, from trace.
- `bundle-size`: min and brotli, app code and runtime split out (react-dom vs
  fgr runtime is a headline number).
- `memory`: heap after scenario + forced GC (`Performance.measureUserAgentSpecificMemory`
  and CDP `Runtime.getHeapUsage`), plus retained delta across 10× scenario
  repetitions to catch leaks.
- `gc-pressure`: minor/major GC counts and total GC time per scenario, from
  trace.
- `build-time`: compile cost of the fgr pipeline vs Babel JSX vs React
  Compiler, cold and warm (this is a cost we pay, report it honestly).

**Mechanism metrics** (why — this is what makes the claim substantiated rather
than merely observed):

- Component executions per operation (the demo's component-call counter,
  productionized behind a build flag for both targets: React side counts
  renders via a profiler hook, fgr side counts component function calls).
- DOM mutations per operation via `MutationObserver` (nodes added/removed,
  attributes changed, text changed).
- Allocations per operation (CDP allocation sampling).

For every headline claim ("N× faster partial update") the report must show the
mechanism row that explains it ("1 text mutation vs 1,000 component renders").
If the mechanism doesn't explain the outcome, the result is flagged for
investigation, not published.

## 3. Scenario suites

### 3.1 `keyed-rows` — the public standard

A faithful implementation of the
[js-framework-benchmark](https://github.com/krausest/js-framework-benchmark)
keyed contract, driven by its exact operation set:

create 1k rows · replace all 1k · partial update every 10th of 10k · select
row · swap two rows · remove row · append 1k to 10k · create 10k · clear 10k ·
plus its startup and memory metrics.

Why: it is the community's reference; our numbers become directly comparable
to the published table (React 19 and React+Compiler are both in it), which is
the cheapest external validation available. Upstream submission is explicitly
**deferred** — implement to their contract now so it stays an option later.

### 3.2 `micro` — isolating the fine-grained claims

Each one is a minimal app targeting one mechanism, with a stated hypothesis
and an expected mechanism signature:

| scenario | hypothesis |
| --- | --- |
| deep-tree-leaf-update | update 1 text node under N=100/1k nested components; fgr cost is O(1), React is O(depth) |
| wide-sibling-isolation | 1k sibling counters, tick one; fgr touches 1, React re-renders parent scope |
| keyed-reorder | shuffle 1k keyed rows; both move nodes, compare bookkeeping cost |
| conditional-flip | toggle branch inside stable tree; measure region re-creation cost |
| derived-chain | k-deep chain of inferred derived values; compare vs React re-compute + memo |
| prop-drilling | value through 50 intermediate components; fgr parents shouldn't run |
| many-timers | 500 independent 100 ms tickers; sustained-load frame drops |

The first focused micro workload now exists as `bench/driver/hierarchy.mjs`.
It compares root-dependent derived bindings, ordinary computed equality
projections, inferred immutable-write paths, and authoritative
`useMutableState` paths in four rotated FGR arms. It gates timings on identical
DOM, expensive-call counts, and graph computation counts. Click-to-paint
measures the user-visible outcome; an in-page synchronous loop isolates
reactive execution from the browser's paint floor. A full-replace operation
controls for the case where every projection changes. It is a hierarchy
mechanism prototype, not yet the full React/React Compiler/depth matrix
described above.

`bench/driver/hierarchy-scale.mjs` isolates the runtime scaling question with
128–8,192 observed leaves. It compares flat and balanced 8-way immutable roots
against independent sources, gates selector and sink execution counts, and
measures one write, ten transactional writes, full replacement, setup, heap,
and a secondary paint check. This deliberately separates path shape from total
store size: flat copy-on-write and root selectors are both O(N), while balanced
copy-on-write depends on branching and depth.

### 3.3 `adversarial` — where fgr should be neutral or lose

Published in the bench report (`bench/results/*/REPORT.md`) with the same
prominence as the wins — not in the README. Credibility requires losses on the
page:

- `full-replace`: every visible datum changes every update — fine-grained
  bookkeeping overhead vs one VDOM diff.
- `mount-storm`: initial render of 10k-component tree — signal/graph
  construction cost vs React mount.
- `island-tax`: hot path crossing the React compatibility boundary
  (`island()`/`bridge()`) — measures the escape-hatch cost.
- `tiny-app`: hello-world bundle size + startup, where runtime fixed costs
  dominate.

### 3.4 `macro` — a realistic session

TodoMVC-plus (the shape of `examples/app.tsx`: list, filter, edit, derived
counts, effects) driven by a scripted 60-step "user session" (type, filter,
toggle, edit, reorder). Report the update-latency distribution across the
session (median/p95/p99 per step class) — the closest thing to INP we can get
deterministically.

## 4. Statistical methodology

Non-negotiables, enforced by the harness (adopt
[tachometer](https://github.com/google/tachometer) for the micro suite; the
Playwright/CDP driver replicates its discipline for trace-based suites):

- **Interleaved sampling**: targets alternate A/B/A/B within a run so thermal
  drift, background load, and JIT-state drift hit all targets equally. Never
  "all A then all B".
- **Fresh browser instance per sample** for startup/memory; fresh page,
  n≥5 warmup rounds discarded, for update metrics.
- **n ≥ 50 samples per (scenario, target, metric)**, auto-extended until the
  bootstrap 95% CI half-width of the *difference of medians* is < 2% of the
  baseline median, capped at n=200. If the cap hits first, the result is
  reported as inconclusive.
- Report **distributions** (median, p95, min/max) and the **CI of the
  difference**. A difference is claimed only when the CI excludes zero;
  significance via Mann-Whitney U (p < 0.01) with effect size. No bare
  percentages, ever — every "X% faster" in prose links to its CI.
- **Two CPU profiles per run**: native (M-series) and CDP
  `Emulation.setCPUThrottlingRate(4)` — on fast hardware everything lands
  under 16 ms and differences compress; throttled numbers are the ones that
  predict low-end reality. Both published.
- Environment control recorded in the manifest: AC power, no other user apps,
  screen awake, fixed window size, `--no-sandbox --disable-extensions
  --disable-ipc-flooding-protection`, pinned Chrome for Testing binary
  (downloaded by the harness, version in lockfile).
- Full run repeated on ≥2 distinct days; day-to-day median drift > 5% on any
  metric flags the metric unstable and blocks publication until explained.

## 5. Reporting & reproducibility

- `npm run bench` → builds matrix, runs correctness gate, runs suites, writes
  `bench/results/<timestamp>/` containing raw samples (JSON), CDP traces
  (zipped), manifest, `REPORT.md`, and the interactive `report.html`, then
  rebuilds the local benchmark archive index. Archive generation is part of a
  successful run, not a separate publishing chore.
- `npm run bench:archive -- bench/results/<timestamp>` repairs or imports a
  completed run from its manifest, samples, and Markdown report. Regular runs
  receive an HTML dashboard; A/A controls remain Markdown-only but are indexed.
- `npm run bench -- --scenario keyed-rows --targets fgr,react` for partial
  runs.
- Raw data is committed (or artifact-uploaded in CI) so any published table is
  regenerable from samples without re-running.
- CI (GitHub Actions): every PR runs the correctness gate + a smoke bench
  (n=10, one scenario per suite) and comments a delta vs `main`'s last full
  run — regression tripwire, explicitly labeled non-publishable (shared
  runners are noisy). Full publishable runs happen only on the pinned bench
  machine: this Mac (captured in the manifest; a manifest mismatch marks a run
  non-publishable).
- `REPORT.md` carries a standing **Threats to validity** section: benchmark
  overfitting, harness overhead, JIT warmup policy, Chrome-only scope,
  scenario selection bias, and the fact that the author of the compiler wrote
  the scenarios (mitigated by the upstream js-framework-benchmark submission
  and by publishing the adversarial suite).

## 6. Directory layout

```
bench/
  apps/
    keyed-rows/src/App.tsx      # one source per app, shared by all targets
    micro/<scenario>/src/
    adversarial/<scenario>/src/
    macro-todo/src/
    entries/                    # per-target mount shims (the only divergence)
  toolchain/
    vite.config.mts             # matrix builds: --target fgr|react|react-memo
    manifest.ts                 # env capture
  driver/
    run.ts                      # orchestrator (npm run bench)
    cdp-metrics.ts              # trace extraction: latency, TBT, GC, memory
    counters.ts                 # mechanism metrics injection
    stats.ts                    # bootstrap CIs, Mann-Whitney, horizon logic
  verify/
    equivalence.ts              # DOM-normalization diff gate
    scripts/<scenario>.ts       # shared interaction scripts (gate + bench reuse)
  results/                      # timestamped runs, raw samples + traces
  PLAN.md
```

## 7. Phasing

Phases 1-3 are done, phase 5's memory and mechanism counters landed with the
`keyed-rows` and `market-grid` suites, and `micro` has its first hierarchy A/B
prototype. The complete cross-framework micro matrix, `adversarial` as a
separate suite, `macro`, and CI regression deltas remain future work.

1. **Gate first**: build matrix + entry shims + DOM-equivalence harness on
   `macro-todo`. No timing yet. (Also immediately useful as an integration
   test for the compiler.)
2. **Bundle/build metrics**: cheapest fully-defensible numbers; wires up
   manifest + report generation.
3. **`keyed-rows`** + CDP driver + stats module. First headline numbers.
4. **`micro` + `adversarial`** on tachometer + driver.
5. **`macro` session metrics**, mechanism counters, memory/GC.
6. **CI smoke + regression deltas**. (Upstream js-framework-benchmark PR:
   deferred, out of scope for now.)

## Decisions (resolved 2026-08-14)

1. Targets: React family (React, React Compiler, React-on-FGR) as the
   identical-source comparison; a SolidJS arm was added on 2026-08-15 as a
   fine-grained reference point, reported in its own family.
2. Adversarial losses: bench report only, not README.
3. Pinned bench machine: this Mac.
4. Baseline order: React (no compiler) primary, React + Compiler tertiary,
   both always in the matrix.
5. No upstream js-framework-benchmark submission yet; keep contract-compatible.
