# keyed-rows benchmark — 2026-08-14T23:36:26.408Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 4x
Commit: 1e34f595f0 (dirty tree) · React 19.2.8 · samples/cell: 15 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 8.6 KB | 3.2 KB | 348 ms |
| react | 191.4 KB | 51.6 KB | 559 ms |
| react-memo | 193.9 KB | 52.3 KB | 694 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 80.2 (84.3) | 84.3 (86.6) | 86.8 (89.4) | 0.95 | [-6.6, -1.8] | 5.0e-4 | fgr faster |
| replace-1k | 81.3 (83.3) | 90.3 (94.3) | 91.0 (94.3) | 0.90 | [-11.4, -7.8] | 5.0e-4 | fgr faster |
| partial-update | 39.5 (43.0) | 47.3 (50.5) | 45.7 (49.0) | 0.84 | [-9.9, -5.8] | 5.0e-4 | fgr faster |
| select-row | 9.7 (11.1) | 15.0 (16.1) | 8.5 (9.9) | 0.65 | [-6.4, -4.4] | 5.0e-4 | fgr faster |
| swap-rows | 15.0 (15.8) | 77.2 (81.0) | 76.5 (79.2) | 0.19 | [-64.2, -60.9] | 5.0e-4 | fgr faster |
| remove-row | 18.9 (20.8) | 31.1 (33.3) | 30.9 (33.6) | 0.61 | [-13.7, -10.3] | 5.0e-4 | fgr faster |
| append-1k | 78.6 (85.9) | 92.7 (95.8) | 92.4 (95.7) | 0.85 | [-15.9, -11.8] | 5.0e-4 | fgr faster |
| clear-1k | 13.1 (14.6) | 15.8 (18.0) | 16.8 (18.7) | 0.83 | [-3.7, -1.7] | 5.0e-4 | fgr faster |
| partial-update-10k | 363 (375) | 396 (408) | 394 (407) | 0.92 | [-40.1, -27.5] | 5.0e-4 | fgr faster |
| select-row-10k | 13.1 (16.8) | 77.0 (82.9) | 35.5 (38.4) | 0.17 | [-68.2, -59.9] | 5.0e-4 | fgr faster |

Timing method: trace Paint end (0 samples fell back to commit/layout/wall — flagged in raw data).

## Mechanism: DOM mutations per gate step (childList / attributes / characterData)

| step | fgr | react | react-memo |
| --- | --- | --- | --- |
| create | 1000 / 0 / 0 | 1000 / 0 / 0 | 1000 / 0 / 0 |
| update | 0 / 0 / 100 | 0 / 0 / 100 | 0 / 0 / 100 |
| select | 0 / 1 / 0 | 0 / 1 / 0 | 0 / 1 / 0 |
| swap | 4 / 0 / 0 | 1994 / 0 / 0 | 1994 / 0 / 0 |
| remove | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 |
| append | 1000 / 0 / 0 | 1000 / 0 / 0 | 1000 / 0 / 0 |
| clear | 1999 / 0 / 0 | 1999 / 0 / 0 | 1999 / 0 / 0 |
| recreate | 1000 / 0 / 0 | 1000 / 0 / 0 | 1000 / 0 / 0 |
| replace | 2000 / 0 / 0 | 2000 / 0 / 0 | 2000 / 0 / 0 |
| select-after-replace | 0 / 1 / 0 | 0 / 1 / 0 | 0 / 1 / 0 |

## Memory — JS heap after create-1k + forced GC

| target | median used heap |
| --- | ---: |
| fgr | 3.56 MB |
| react | 3.20 MB |
| react-memo | 3.47 MB |

## Deviations from PLAN.md in this run

- n=15 per cell (plan target n≥50, auto-extension not yet implemented).
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
