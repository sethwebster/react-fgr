# keyed-rows benchmark — 2026-08-14T22:25:29.258Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 4x
Commit: a5b0bf0c60 (dirty tree) · React 19.2.8 · samples/cell: 15 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 7.6 KB | 2.8 KB | 328 ms |
| react | 191.4 KB | 51.6 KB | 556 ms |
| react-memo | 193.9 KB | 52.3 KB | 674 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 73.2 (75.9) | 75.2 (78.5) | 77.4 (80.1) | 0.97 | [-5.6, 0.3] | 1.2e-2 | not significant |
| replace-1k | 77.9 (82.6) | 84.2 (89.8) | 85.3 (89.7) | 0.93 | [-11.7, -2.6] | 5.0e-4 | fgr faster |
| partial-update | 34.0 (36.5) | 41.0 (45.6) | 40.6 (43.3) | 0.83 | [-9.5, -4.7] | 5.0e-4 | fgr faster |
| select-row | 10.3 (12.4) | 13.1 (14.2) | 10.3 (12.1) | 0.78 | [-4.2, -1.4] | 5.0e-4 | fgr faster |
| swap-rows | 52.5 (60.7) | 69.6 (75.5) | 67.1 (71.3) | 0.75 | [-18.6, -13.5] | 5.0e-4 | fgr faster |
| remove-row | 17.1 (19.3) | 28.9 (31.6) | 29.2 (32.4) | 0.59 | [-13.0, -10.5] | 5.0e-4 | fgr faster |
| append-1k | 85.1 (98.2) | 93.2 (99.7) | 94.4 (110) | 0.91 | [-10.9, -5.3] | 2.8e-3 | fgr faster |
| clear-1k | 13.9 (14.8) | 16.1 (17.8) | 16.2 (17.4) | 0.86 | [-2.8, -1.7] | 5.0e-4 | fgr faster |
| partial-update-10k | 342 (363) | 381 (389) | 379 (396) | 0.90 | [-47.0, -30.1] | 5.0e-4 | fgr faster |
| select-row-10k | 37.3 (39.7) | 74.5 (80.7) | 36.0 (38.7) | 0.50 | [-41.2, -35.0] | 5.0e-4 | fgr faster |

Timing method: trace Paint end (0 samples fell back to commit/layout/wall — flagged in raw data).

## Mechanism: DOM mutations per gate step (childList / attributes / characterData)

| step | fgr | react | react-memo |
| --- | --- | --- | --- |
| create | 1000 / 0 / 0 | 1000 / 0 / 0 | 1000 / 0 / 0 |
| update | 0 / 100 / 200 | 0 / 0 / 100 | 0 / 0 / 100 |
| select | 0 / 1000 / 0 | 0 / 1 / 0 | 0 / 1 / 0 |
| swap | 1994 / 0 / 0 | 1994 / 0 / 0 | 1994 / 0 / 0 |
| remove | 3 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 |
| append | 1000 / 0 / 0 | 1000 / 0 / 0 | 1000 / 0 / 0 |
| clear | 5997 / 0 / 0 | 1999 / 0 / 0 | 1999 / 0 / 0 |
| recreate | 1000 / 0 / 0 | 1000 / 0 / 0 | 1000 / 0 / 0 |
| replace | 4000 / 0 / 0 | 2000 / 0 / 0 | 2000 / 0 / 0 |
| select-after-replace | 0 / 1000 / 0 | 0 / 1 / 0 | 0 / 1 / 0 |

## Memory — JS heap after create-1k + forced GC

| target | median used heap |
| --- | ---: |
| fgr | 3.13 MB |
| react | 3.20 MB |
| react-memo | 3.47 MB |

## Deviations from PLAN.md in this run

- n=15 per cell (plan target n≥50, auto-extension not yet implemented).
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
