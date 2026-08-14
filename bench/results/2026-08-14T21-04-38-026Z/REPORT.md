# keyed-rows benchmark — 2026-08-14T21:02:41.863Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: a5b0bf0c60 (dirty tree) · React 19.2.8 · samples/cell: 2 (+1 warmup discarded)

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
| create-1k | 18.7 (19.0) | 19.5 (19.7) | 23.6 (27.5) | 0.96 | [-1.5, -0.2] | 2.5e-1 | not significant |
| replace-1k | 23.5 (23.6) | 23.1 (25.6) | 19.9 (20.0) | 1.02 | [-2.5, 3.3] | 7.0e-1 | not significant |
| partial-update | 15.9 (17.5) | 16.3 (16.7) | 16.3 (16.7) | 0.98 | [-2.6, 1.9] | 7.0e-1 | not significant |
| select-row | 8.9 (15.7) | 9.8 (15.0) | 8.8 (15.5) | 0.90 | [-14.3, 12.4] | 7.0e-1 | not significant |
| swap-rows | 18.8 (19.3) | 17.1 (17.5) | 21.2 (22.3) | 1.10 | [0.8, 2.6] | 2.5e-1 | not significant |
| remove-row | 10.3 (15.6) | 7.2 (7.3) | 10.9 (14.0) | 1.44 | [-2.9, 9.2] | 7.0e-1 | not significant |
| append-1k | 21.6 (22.8) | 24.0 (24.9) | 21.1 (21.3) | 0.90 | [-4.7, -0.0] | 2.5e-1 | not significant |
| clear-1k | 15.6 (15.7) | 15.7 (16.5) | 3.8 (4.1) | 0.99 | [-1.3, 1.1] | 7.0e-1 | not significant |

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
| fgr | 3.14 MB |
| react | 3.19 MB |
| react-memo | 3.46 MB |

## Deviations from PLAN.md in this run

- n=2 per cell (plan target n≥50, auto-extension not yet implemented).
- Native CPU profile only; 4x-throttled pass not included in this run.
- Startup metrics and 10k-row variants deferred; headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
