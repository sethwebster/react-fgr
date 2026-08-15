# keyed-rows benchmark — 2026-08-15T17:39:49.584Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: 618a187119 (dirty tree) · React 19.2.8 · samples/cell: 25 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 8.5 KB | 3.2 KB | 450 ms |
| react | 191.4 KB | 51.6 KB | 648 ms |
| react-memo | 193.9 KB | 52.3 KB | 737 ms |
| solid | 11.1 KB | 4.3 KB | 481 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | solid med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 19.2 (27.3) | 27.5 (29.1) | 20.9 (28.9) | 16.2 (24.0) | 0.70 | [-9.5, 2.7] | 1.8e-3 | not significant |
| replace-1k | 19.6 (24.2) | 21.5 (26.3) | 22.8 (27.3) | 19.9 (24.5) | 0.91 | [-3.8, -0.6] | 2.0e-3 | fgr faster |
| partial-update | 14.8 (17.4) | 15.9 (17.8) | 16.2 (18.6) | 16.3 (18.0) | 0.93 | [-2.4, -0.2] | 7.3e-2 | not significant |
| select-row | 13.8 (15.8) | 14.1 (17.4) | 15.3 (16.9) | 14.7 (16.6) | 0.98 | [-1.7, 1.2] | 9.7e-1 | not significant |
| swap-rows | 15.9 (17.9) | 18.0 (24.4) | 21.6 (23.2) | 16.2 (17.8) | 0.88 | [-3.8, -0.3] | 5.0e-4 | fgr faster |
| remove-row | 15.7 (16.9) | 14.0 (16.2) | 12.9 (15.9) | 15.2 (16.6) | 1.13 | [-0.3, 2.3] | 4.6e-1 | not significant |
| append-1k | 18.0 (23.9) | 22.8 (29.0) | 21.8 (30.3) | 17.1 (18.4) | 0.79 | [-9.2, -2.5] | 5.0e-4 | fgr faster |
| clear-1k | 15.4 (17.3) | 14.9 (17.0) | 11.3 (16.9) | 16.1 (17.1) | 1.03 | [-11.1, 1.8] | 1.0e+0 | not significant |
| partial-update-10k | 86.4 (89.2) | 98.0 (101) | 96.7 (99.8) | 97.8 (101) | 0.88 | [-13.2, -10.9] | 5.0e-4 | fgr faster |
| select-row-10k | 8.8 (10.5) | 19.8 (21.4) | 9.1 (10.3) | 10.0 (10.9) | 0.44 | [-11.8, -10.2] | 5.0e-4 | fgr faster |

### fgr vs solid (same statistical machinery, own Holm family)

Solid is an idiomatic port implementing the same gate-verified DOM contract — the identical-source control does not apply to this arm.

| op | fgr/solid | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | --- |
| create-1k | 1.19 | [2.0, 10.5] | 5.0e-4 | solid faster |
| replace-1k | 0.99 | [-4.7, 2.3] | 1.0e+0 | not significant |
| partial-update | 0.91 | [-2.9, -0.6] | 5.0e-2 | not significant |
| select-row | 0.94 | [-2.3, 0.7] | 1.9e-1 | not significant |
| swap-rows | 0.98 | [-1.7, 1.6] | 1.0e+0 | not significant |
| remove-row | 1.03 | [-1.5, 3.1] | 1.0e+0 | not significant |
| append-1k | 1.05 | [-0.1, 2.4] | 6.1e-2 | not significant |
| clear-1k | 0.96 | [-12.2, 1.2] | 1.0e+0 | not significant |
| partial-update-10k | 0.88 | [-12.6, -9.6] | 5.0e-4 | fgr faster |
| select-row-10k | 0.88 | [-1.7, -0.2] | 1.4e-2 | not significant |

Timing method: trace Paint end (0 samples fell back to commit/layout/wall — flagged in raw data).

## Mechanism: DOM mutations per gate step (childList / attributes / characterData)

| step | fgr | react | react-memo | solid |
| --- | --- | --- | --- | --- |
| create | 1000 / 0 / 0 | 1000 / 0 / 0 | 1000 / 0 / 0 | 1000 / 0 / 0 |
| update | 0 / 0 / 100 | 0 / 0 / 100 | 0 / 0 / 100 | 200 / 0 / 0 |
| select | 0 / 1 / 0 | 0 / 1 / 0 | 0 / 1 / 0 | 0 / 1 / 0 |
| swap | 4 / 0 / 0 | 1994 / 0 / 0 | 1994 / 0 / 0 | 4 / 0 / 0 |
| remove | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 |
| append | 1000 / 0 / 0 | 1000 / 0 / 0 | 1000 / 0 / 0 | 1000 / 0 / 0 |
| clear | 1999 / 0 / 0 | 1999 / 0 / 0 | 1999 / 0 / 0 | 1999 / 0 / 0 |
| recreate | 1000 / 0 / 0 | 1000 / 0 / 0 | 1000 / 0 / 0 | 1000 / 0 / 0 |
| replace | 2000 / 0 / 0 | 2000 / 0 / 0 | 2000 / 0 / 0 | 2000 / 0 / 0 |
| select-after-replace | 0 / 1 / 0 | 0 / 1 / 0 | 0 / 1 / 0 | 0 / 1 / 0 |

## Memory — JS heap after create-1k + forced GC

| target | median used heap |
| --- | ---: |
| fgr | 3.36 MB |
| react | 3.20 MB |
| react-memo | 3.47 MB |
| solid | 2.05 MB |

## Deviations from PLAN.md in this run

- n=25 per cell (plan target n≥50, auto-extension not yet implemented).
- Native CPU profile only; 4x-throttled pass not included in this run.
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
- The solid arm is an idiomatic Solid port (createSignal/For/createSelector), not the shared React source; it is held to the same equivalence gate but sits outside the identical-source control.
