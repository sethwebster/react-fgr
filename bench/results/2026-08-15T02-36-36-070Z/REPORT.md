# keyed-rows benchmark — 2026-08-15T02:36:36.016Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 4x
Commit: 9c893e0c0a (dirty tree) · React 19.2.8 · samples/cell: 25 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 8.5 KB | 3.2 KB | 461 ms |
| react | 191.4 KB | 51.6 KB | 543 ms |
| react-memo | 193.9 KB | 52.3 KB | 669 ms |
| solid | 11.1 KB | 4.3 KB | 396 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | solid med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 77.0 (82.4) | 83.7 (89.7) | 84.1 (87.9) | 66.9 (72.0) | 0.92 | [-8.3, -4.7] | 5.0e-4 | fgr faster |
| replace-1k | 75.4 (77.4) | 89.0 (102) | 88.2 (95.5) | 67.3 (72.1) | 0.85 | [-16.1, -11.6] | 5.0e-4 | fgr faster |
| partial-update | 36.9 (40.1) | 44.1 (47.0) | 43.6 (46.4) | 40.0 (42.3) | 0.84 | [-8.8, -5.7] | 5.0e-4 | fgr faster |
| select-row | 10.2 (11.9) | 13.3 (14.4) | 8.7 (11.1) | 10.2 (11.6) | 0.76 | [-4.4, -2.2] | 5.0e-4 | fgr faster |
| swap-rows | 14.2 (15.8) | 72.3 (75.9) | 71.3 (74.7) | 14.2 (17.0) | 0.20 | [-59.0, -55.8] | 5.0e-4 | fgr faster |
| remove-row | 16.5 (18.7) | 28.2 (29.8) | 28.9 (33.2) | 16.3 (18.2) | 0.58 | [-12.5, -10.9] | 5.0e-4 | fgr faster |
| append-1k | 72.8 (74.3) | 88.1 (93.4) | 89.2 (92.4) | 68.1 (71.0) | 0.83 | [-16.0, -14.3] | 5.0e-4 | fgr faster |
| clear-1k | 12.6 (14.1) | 14.5 (16.5) | 14.9 (16.2) | 12.4 (14.7) | 0.87 | [-2.4, -1.2] | 5.0e-4 | fgr faster |
| partial-update-10k | 343 (351) | 382 (388) | 379 (384) | 392 (399) | 0.90 | [-43.5, -35.3] | 5.0e-4 | fgr faster |
| select-row-10k | 9.8 (13.2) | 71.3 (75.3) | 31.5 (33.8) | 11.3 (14.4) | 0.14 | [-63.0, -59.2] | 5.0e-4 | fgr faster |

### fgr vs solid (same statistical machinery, own Holm family)

Solid is an idiomatic port implementing the same gate-verified DOM contract — the identical-source control does not apply to this arm.

| op | fgr/solid | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | --- |
| create-1k | 1.15 | [7.4, 11.5] | 5.0e-4 | solid faster |
| replace-1k | 1.12 | [5.7, 8.9] | 5.0e-4 | solid faster |
| partial-update | 0.92 | [-4.1, -1.5] | 5.0e-4 | fgr faster |
| select-row | 1.00 | [-1.4, 1.5] | 1.0e+0 | not significant |
| swap-rows | 0.99 | [-0.7, 1.0] | 1.0e+0 | not significant |
| remove-row | 1.01 | [-0.6, 1.6] | 7.4e-1 | not significant |
| append-1k | 1.07 | [3.5, 5.9] | 5.0e-4 | solid faster |
| clear-1k | 1.01 | [-0.4, 1.2] | 7.4e-1 | not significant |
| partial-update-10k | 0.88 | [-53.0, -42.6] | 5.0e-4 | fgr faster |
| select-row-10k | 0.87 | [-2.9, 0.2] | 8.9e-2 | not significant |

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
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
- The solid arm is an idiomatic Solid port (createSignal/For/createSelector), not the shared React source; it is held to the same equivalence gate but sits outside the identical-source control.
