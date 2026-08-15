# keyed-rows benchmark — 2026-08-15T00:24:48.194Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: 8668850d38 (dirty tree) · React 19.2.8 · samples/cell: 25 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 8.5 KB | 3.2 KB | 521 ms |
| react | 191.4 KB | 51.6 KB | 603 ms |
| react-memo | 193.9 KB | 52.3 KB | 770 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 19.8 (22.4) | 21.4 (28.8) | 21.1 (23.6) | 0.92 | [-3.3, -0.8] | 5.0e-4 | fgr faster |
| replace-1k | 19.7 (24.1) | 24.4 (28.8) | 22.8 (29.9) | 0.81 | [-7.9, -3.1] | 5.0e-4 | fgr faster |
| partial-update | 16.6 (17.6) | 16.2 (17.5) | 16.0 (17.6) | 1.02 | [-0.3, 1.2] | 8.7e-1 | not significant |
| select-row | 14.8 (16.1) | 14.1 (15.5) | 14.2 (15.9) | 1.05 | [-0.5, 1.6] | 8.7e-1 | not significant |
| swap-rows | 16.2 (17.6) | 21.3 (24.5) | 19.7 (23.6) | 0.76 | [-7.3, -4.1] | 5.0e-4 | fgr faster |
| remove-row | 14.8 (16.4) | 15.1 (16.2) | 15.2 (16.3) | 0.98 | [-2.5, 0.9] | 8.7e-1 | not significant |
| append-1k | 19.0 (24.9) | 23.0 (28.9) | 23.5 (28.6) | 0.83 | [-4.9, -1.7] | 5.0e-4 | fgr faster |
| clear-1k | 15.1 (16.8) | 15.0 (16.1) | 14.9 (16.5) | 1.01 | [-10.9, 1.4] | 8.7e-1 | not significant |
| partial-update-10k | 85.4 (89.0) | 96.2 (99.0) | 96.6 (98.9) | 0.89 | [-12.4, -8.8] | 5.0e-4 | fgr faster |
| select-row-10k | 9.1 (11.2) | 19.9 (22.3) | 9.4 (10.8) | 0.46 | [-12.0, -9.6] | 5.0e-4 | fgr faster |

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
| fgr | 3.36 MB |
| react | 3.20 MB |
| react-memo | 3.47 MB |

## Deviations from PLAN.md in this run

- n=25 per cell (plan target n≥50, auto-extension not yet implemented).
- Native CPU profile only; 4x-throttled pass not included in this run.
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
