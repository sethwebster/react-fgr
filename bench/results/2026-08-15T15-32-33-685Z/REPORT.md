# keyed-rows benchmark — 2026-08-15T15:32:33.626Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: 618a187119 · React 19.2.8 · samples/cell: 25 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 8.5 KB | 3.2 KB | 441 ms |
| react | 191.4 KB | 51.6 KB | 599 ms |
| react-memo | 193.9 KB | 52.3 KB | 745 ms |
| solid | 11.1 KB | 4.3 KB | 426 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | solid med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 19.0 (27.4) | 21.2 (28.9) | 20.8 (29.2) | 16.7 (24.9) | 0.90 | [-8.8, -0.8] | 1.5e-3 | fgr faster |
| replace-1k | 17.9 (24.1) | 21.7 (27.5) | 21.6 (29.0) | 17.3 (23.6) | 0.82 | [-5.3, -3.3] | 5.0e-4 | fgr faster |
| partial-update | 16.3 (17.8) | 16.2 (17.4) | 15.9 (17.5) | 16.7 (17.9) | 1.01 | [-0.5, 1.2] | 1.0e+0 | not significant |
| select-row | 15.8 (16.8) | 15.1 (16.5) | 15.0 (16.5) | 14.6 (16.6) | 1.05 | [-0.4, 1.6] | 4.2e-1 | not significant |
| swap-rows | 16.3 (18.3) | 21.0 (24.2) | 21.8 (23.3) | 16.4 (18.0) | 0.77 | [-6.9, -2.6] | 5.0e-4 | fgr faster |
| remove-row | 15.6 (17.2) | 15.2 (17.1) | 15.1 (17.0) | 15.3 (17.7) | 1.02 | [-0.9, 1.1] | 1.0e+0 | not significant |
| append-1k | 21.1 (25.3) | 22.3 (25.1) | 22.7 (28.1) | 21.6 (24.9) | 0.95 | [-3.7, 0.6] | 1.5e-1 | not significant |
| clear-1k | 14.9 (17.1) | 13.9 (16.1) | 14.9 (16.9) | 15.9 (18.1) | 1.07 | [-0.2, 1.7] | 4.2e-1 | not significant |
| partial-update-10k | 84.0 (86.3) | 94.5 (97.0) | 93.9 (95.9) | 94.0 (97.7) | 0.89 | [-11.4, -9.8] | 5.0e-4 | fgr faster |
| select-row-10k | 9.7 (11.8) | 18.9 (19.4) | 9.1 (10.7) | 10.3 (12.4) | 0.51 | [-9.6, -8.4] | 5.0e-4 | fgr faster |

### fgr vs solid (same statistical machinery, own Holm family)

Solid is an idiomatic port implementing the same gate-verified DOM contract — the identical-source control does not apply to this arm.

| op | fgr/solid | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | --- |
| create-1k | 1.14 | [-3.4, 2.9] | 1.7e-2 | not significant |
| replace-1k | 1.03 | [0.1, 1.3] | 1.7e-1 | not significant |
| partial-update | 0.98 | [-1.0, 0.5] | 1.0e+0 | not significant |
| select-row | 1.09 | [0.0, 3.2] | 1.1e-1 | not significant |
| swap-rows | 0.99 | [-1.7, 1.1] | 1.0e+0 | not significant |
| remove-row | 1.02 | [-1.3, 1.0] | 1.0e+0 | not significant |
| append-1k | 0.98 | [-4.4, 4.0] | 1.0e+0 | not significant |
| clear-1k | 0.94 | [-2.3, -0.4] | 9.1e-2 | not significant |
| partial-update-10k | 0.89 | [-12.3, -8.4] | 5.0e-4 | fgr faster |
| select-row-10k | 0.94 | [-1.3, 0.3] | 8.6e-1 | not significant |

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
