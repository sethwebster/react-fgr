# keyed-rows benchmark — 2026-08-14T21:19:30.519Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 4x
Commit: a5b0bf0c60 (dirty tree) · React 19.2.8 · samples/cell: 15 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 7.5 KB | 2.8 KB | 457 ms |
| react | 191.3 KB | 51.7 KB | 813 ms |
| react-memo | 193.7 KB | 52.3 KB | 847 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when Mann-Whitney p<0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | fgr/react | 95% CI of diff (ms) | p | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 74.9 (78.3) | 78.8 (82.2) | 80.5 (83.1) | 0.95 | [-5.4, -1.9] | 1.1e-4 | fgr faster |
| replace-1k | 78.5 (79.7) | 84.0 (87.3) | 84.7 (86.0) | 0.93 | [-8.1, -4.4] | 3.4e-6 | fgr faster |
| partial-update | 34.6 (36.8) | 43.6 (45.8) | 43.5 (46.6) | 0.79 | [-10.0, -7.2] | 3.4e-6 | fgr faster |
| select-row | 10.1 (12.4) | 13.7 (14.7) | 9.0 (10.5) | 0.74 | [-4.3, -2.3] | 6.2e-6 | fgr faster |
| swap-rows | 56.1 (63.9) | 75.5 (81.1) | 71.9 (81.7) | 0.74 | [-22.7, -13.6] | 3.4e-6 | fgr faster |
| remove-row | 17.7 (20.1) | 29.3 (34.9) | 29.9 (33.8) | 0.60 | [-13.1, -10.6] | 3.4e-6 | fgr faster |
| append-1k | 78.0 (94.3) | 86.9 (101) | 87.7 (105) | 0.90 | [-11.0, -5.2] | 1.6e-4 | fgr faster |
| clear-1k | 14.0 (15.0) | 15.0 (18.5) | 16.0 (18.0) | 0.94 | [-2.7, 0.0] | 2.5e-3 | not significant |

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

## Memory — JS heap after create-1k + forced GC

| target | median used heap |
| --- | ---: |
| fgr | 3.13 MB |
| react | 3.19 MB |
| react-memo | 3.46 MB |

## Deviations from PLAN.md in this run

- n=15 per cell (plan target n≥50, auto-extension not yet implemented).
- Startup metrics and 10k-row variants deferred; headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
