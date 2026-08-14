# Adversarial audit & confirmation — 2026-08-14

An adversarial audit of the benchmark harness was performed after the first
published runs; every High/Medium finding was fixed and the fix verified
empirically. This file is the confirmation record. Runs referenced:
native `results/2026-08-14T22-07-26-514Z`, 4×-throttled
`results/2026-08-14T22-25-29-311Z`, A/A control
`results/2026-08-14T22-38-54-394Z-aa`.

| # | Finding | Fix | Evidence |
| --- | --- | --- | --- |
| 1 | No multiple-comparison correction; marginal verdicts overclaimed | Permutation test (seeded, tie-aware, 20k iterations) + Holm step-down across the op family; verdict requires adjusted p<0.01 AND CI excluding zero | Run-1's marginal `clear-1k` "slower" and `append-1k` "faster" verdicts correctly became *not significant* in the fixed native run |
| 2 | No A/A falsification | `--aa` mode: same built target on both arms | **PASS at n=15 × 10 ops: zero significant, all adjusted p = 1.0** |
| 3 | Fixed interleave order (fgr always first) | Arm order rotates every sampling round | `bench.mjs` `rotate()`; A/A pass is the behavioral check |
| 4 | 1k-only scale hid fgr's redundant-write pathology | `partial-update-10k` + `select-row-10k` adversarial controls added | Both ran; prediction falsified in fgr's favor (select-10k 0.50× in both CPU profiles) — either way, the claim is now tested at its weakest point |
| 5 | No artifact provenance | sha256 of measured bundles in build meta | present in both runs' samples.json (tree-dirty flag still recorded; committing bench/ before a tagged publishable run remains recommended) |
| 6 | Demo `__rc` counter asymmetric in React's hot path | Compiled out of bench builds (`define`), kept only in the demo's separate `bench/dist-demo` | app bundles contain zero `__rc` references (the inert overlay file ships but bench pages load without `?stats`, and stripped apps never read it) |
| 7 | Per-frame ready-polling stole main-thread time inside the measured window | 100 ms polling (trace-based timing makes detection latency free) | 1200/1200 samples across both runs timed via trace Paint, zero fallbacks |
| 8 | Unbounded paint-search window in trace parse | `performance.mark` after readiness bounds the window (+250 ms slack) | 1200/1200 samples `bounded: true` |
| 9 | `replace-1k` transition never equivalence-gated | Gate sequence extended (replace, select-after-replace; 10 steps) | Gate PASS on both runs with extended sequence |
| 10 | serve.mjs path-prefix guard bypassable by sibling dir | separator-anchored check | code |

## Still open (documented, not misleading)

- n below the plan's ≥50 auto-extension target (n=25 native / 15 throttled; CIs reported).
- Startup metrics and 10k create/append not yet in the suite.
- Headless (new) Chrome; single-day runs; memory metric is V8 heap only.
- Working tree carried uncommitted src WIP at run time (recorded in manifests).

## Post-fix results (Holm-corrected)

- Native (M5 Max): most 1k ops frame-bound and not significant; fgr faster on
  swap-rows 0.90×, partial-update-10k 0.89×, select-row-10k 0.50×.
- 4× throttled: fgr significantly faster on 9/10 ops (0.50–0.93×); create-1k
  not significant.
- Bundle: 2.8 KB vs 51.7 KB brotli. Correctness gate: PASS everywhere.
