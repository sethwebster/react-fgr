# keyed-rows benchmark — 2026-08-14T22:07:26.465Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: a5b0bf0c60 (dirty tree) · React 19.2.8 · samples/cell: 25 (+1 warmup discarded)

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
| create-1k | 18.4 (27.8) | 19.0 (28.0) | 19.0 (27.2) | 0.97 | [-1.2, -0.1] | 3.6e-2 | not significant |
| replace-1k | 19.6 (27.3) | 20.4 (27.2) | 21.5 (28.3) | 0.96 | [-1.5, 0.7] | 4.0e-1 | not significant |
| partial-update | 16.6 (18.6) | 16.2 (17.7) | 15.9 (18.0) | 1.03 | [-1.0, 1.7] | 1.0e+0 | not significant |
| select-row | 14.4 (17.2) | 14.0 (16.7) | 13.6 (17.4) | 1.02 | [-1.7, 2.3] | 1.0e+0 | not significant |
| swap-rows | 17.0 (18.8) | 18.9 (23.8) | 17.6 (22.8) | 0.90 | [-4.5, -0.4] | 1.6e-3 | fgr faster |
| remove-row | 15.3 (17.2) | 14.7 (16.6) | 14.0 (16.9) | 1.03 | [-1.6, 1.2] | 1.0e+0 | not significant |
| append-1k | 20.1 (25.8) | 21.0 (27.5) | 22.3 (29.7) | 0.96 | [-2.5, 1.6] | 4.0e-1 | not significant |
| clear-1k | 15.1 (17.3) | 15.0 (17.3) | 15.3 (17.6) | 1.01 | [-2.0, 1.6] | 1.0e+0 | not significant |
| partial-update-10k | 78.7 (82.6) | 88.6 (94.0) | 88.2 (92.7) | 0.89 | [-11.1, -8.4] | 5.0e-4 | fgr faster |
| select-row-10k | 9.0 (12.1) | 17.9 (19.4) | 9.8 (11.3) | 0.50 | [-9.5, -7.5] | 5.0e-4 | fgr faster |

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

- n=25 per cell (plan target n≥50, auto-extension not yet implemented).
- Native CPU profile only; 4x-throttled pass not included in this run.
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
