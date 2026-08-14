# keyed-rows benchmark — 2026-08-14T23:05:33.063Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 4x
Commit: 1e34f595f0 (dirty tree) · React 19.2.8 · samples/cell: 15 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 7.6 KB | 2.8 KB | 391 ms |
| react | 191.4 KB | 51.6 KB | 572 ms |
| react-memo | 193.9 KB | 52.3 KB | 714 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 81.2 (85.6) | 83.8 (87.3) | 85.2 (90.7) | 0.97 | [-4.3, 1.0] | 1.6e-1 | not significant |
| replace-1k | 86.8 (97.2) | 92.5 (99.6) | 93.5 (98.1) | 0.94 | [-9.9, -2.2] | 1.2e-2 | not significant |
| partial-update | 39.4 (43.7) | 48.8 (51.4) | 47.5 (50.6) | 0.81 | [-10.6, -7.1] | 5.0e-4 | fgr faster |
| select-row | 10.1 (12.0) | 14.9 (16.2) | 8.6 (9.8) | 0.68 | [-5.7, -3.2] | 5.0e-4 | fgr faster |
| swap-rows | 58.5 (62.6) | 75.9 (82.0) | 77.4 (81.3) | 0.77 | [-20.0, -15.5] | 5.0e-4 | fgr faster |
| remove-row | 18.8 (21.9) | 32.8 (37.9) | 32.6 (36.6) | 0.57 | [-16.4, -10.8] | 5.0e-4 | fgr faster |
| append-1k | 83.7 (87.6) | 92.5 (98.1) | 93.3 (98.4) | 0.90 | [-11.2, -6.7] | 5.0e-4 | fgr faster |
| clear-1k | 14.0 (16.0) | 15.7 (17.9) | 15.9 (17.2) | 0.89 | [-2.9, -0.9] | 7.5e-4 | fgr faster |
| partial-update-10k | 362 (367) | 396 (403) | 394 (404) | 0.91 | [-39.1, -29.1] | 5.0e-4 | fgr faster |
| select-row-10k | 37.3 (41.1) | 76.6 (80.8) | 35.0 (39.2) | 0.49 | [-41.0, -35.8] | 5.0e-4 | fgr faster |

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
