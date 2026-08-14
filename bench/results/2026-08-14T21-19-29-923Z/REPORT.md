# keyed-rows benchmark — 2026-08-14T21:05:29.265Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: a5b0bf0c60 (dirty tree) · React 19.2.8 · samples/cell: 25 (+1 warmup discarded)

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
| create-1k | 19.1 (27.1) | 19.4 (28.2) | 19.5 (25.5) | 0.98 | [-7.3, 0.1] | 2.7e-2 | not significant |
| replace-1k | 20.0 (26.0) | 20.6 (22.7) | 20.4 (27.9) | 0.97 | [-1.3, 0.3] | 9.1e-2 | not significant |
| partial-update | 15.6 (18.1) | 11.9 (17.2) | 16.3 (17.6) | 1.31 | [-5.7, 5.6] | 8.8e-1 | not significant |
| select-row | 15.3 (16.4) | 13.8 (16.1) | 13.7 (16.0) | 1.11 | [0.9, 10.0] | 1.5e-2 | not significant |
| swap-rows | 16.8 (18.3) | 19.5 (24.1) | 19.8 (23.8) | 0.86 | [-4.4, -1.2] | 6.8e-7 | fgr faster |
| remove-row | 16.1 (17.0) | 15.3 (16.7) | 15.2 (16.3) | 1.05 | [0.1, 7.1] | 1.7e-1 | not significant |
| append-1k | 22.1 (24.2) | 25.3 (27.0) | 24.4 (27.3) | 0.88 | [-4.5, -1.1] | 3.3e-4 | fgr faster |
| clear-1k | 16.3 (17.1) | 15.9 (17.1) | 15.2 (16.4) | 1.03 | [0.1, 1.3] | 5.7e-3 | fgr slower |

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

- n=25 per cell (plan target n≥50, auto-extension not yet implemented).
- Native CPU profile only; 4x-throttled pass not included in this run.
- Startup metrics and 10k-row variants deferred; headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
