# keyed-rows benchmark — 2026-08-14T22:02:59.841Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: a5b0bf0c60 (dirty tree) · React 19.2.8 · samples/cell: 2 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 7.6 KB | 2.8 KB | 335 ms |
| react | 191.4 KB | 51.6 KB | 499 ms |
| react-memo | 193.9 KB | 52.3 KB | 633 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 22.1 (25.7) | 19.5 (20.4) | 21.9 (24.1) | 1.14 | [-2.4, 7.7] | 1.0e+0 | not significant |
| replace-1k | 23.9 (25.5) | 23.7 (26.0) | 24.8 (27.7) | 1.01 | [-4.1, 4.5] | 1.0e+0 | not significant |
| partial-update | 11.9 (15.4) | 14.2 (17.4) | 14.2 (17.4) | 0.84 | [-9.8, 5.2] | 1.0e+0 | not significant |
| select-row | 14.1 (15.7) | 9.2 (13.9) | 13.3 (14.8) | 1.53 | [-2.1, 11.9] | 1.0e+0 | not significant |
| swap-rows | 15.4 (16.7) | 17.9 (19.4) | 16.5 (16.7) | 0.86 | [-5.6, 0.6] | 1.0e+0 | not significant |
| remove-row | 16.2 (16.7) | 11.4 (14.5) | 15.7 (17.4) | 1.42 | [0.8, 8.8] | 1.0e+0 | not significant |
| append-1k | 22.4 (23.8) | 22.0 (23.5) | 24.2 (26.6) | 1.02 | [-2.8, 3.6] | 1.0e+0 | not significant |
| clear-1k | 10.8 (16.2) | 14.8 (14.8) | 9.2 (14.2) | 0.73 | [-10.0, 2.1] | 1.0e+0 | not significant |
| partial-update-10k | 78.4 (79.2) | 88.9 (89.3) | 90.0 (91.6) | 0.88 | [-11.9, -9.1] | 1.0e+0 | not significant |
| select-row-10k | 9.4 (10.4) | 17.6 (18.1) | 8.8 (9.4) | 0.54 | [-9.8, -6.6] | 1.0e+0 | not significant |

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
| fgr | 3.14 MB |
| react | 3.20 MB |
| react-memo | 3.47 MB |

## Deviations from PLAN.md in this run

- n=2 per cell (plan target n≥50, auto-extension not yet implemented).
- Native CPU profile only; 4x-throttled pass not included in this run.
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
