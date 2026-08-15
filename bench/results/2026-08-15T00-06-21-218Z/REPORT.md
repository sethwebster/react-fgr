# keyed-rows benchmark — 2026-08-15T00:06:21.148Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: 8668850d38 (dirty tree) · React 19.2.8 · samples/cell: 25 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 8.5 KB | 3.2 KB | 460 ms |
| react | 191.4 KB | 51.6 KB | 643 ms |
| react-memo | 193.9 KB | 52.3 KB | 790 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 18.7 (19.6) | 20.1 (21.4) | 20.2 (22.3) | 0.93 | [-2.0, -1.1] | 5.0e-4 | fgr faster |
| replace-1k | 18.2 (18.7) | 22.0 (23.2) | 21.5 (22.7) | 0.83 | [-4.2, -3.1] | 5.0e-4 | fgr faster |
| partial-update | 15.1 (17.6) | 15.1 (17.8) | 16.5 (17.6) | 1.01 | [-7.3, 2.0] | 3.9e-1 | not significant |
| select-row | 13.3 (16.3) | 14.8 (16.3) | 14.7 (16.1) | 0.90 | [-14.3, 0.1] | 1.0e-1 | not significant |
| swap-rows | 16.2 (17.5) | 19.6 (22.5) | 18.2 (21.3) | 0.83 | [-4.6, -2.4] | 5.0e-4 | fgr faster |
| remove-row | 15.3 (16.7) | 15.3 (16.5) | 14.6 (16.7) | 1.00 | [-1.5, 0.4] | 5.2e-1 | not significant |
| append-1k | 19.7 (23.7) | 23.7 (28.0) | 23.5 (27.5) | 0.83 | [-5.6, -3.3] | 5.0e-4 | fgr faster |
| clear-1k | 15.6 (16.8) | 15.1 (16.9) | 14.9 (16.5) | 1.04 | [-0.1, 1.8] | 2.7e-1 | not significant |
| partial-update-10k | 87.5 (91.4) | 99.5 (101) | 98.6 (102) | 0.88 | [-12.8, -10.3] | 5.0e-4 | fgr faster |
| select-row-10k | 9.2 (11.0) | 19.8 (21.1) | 9.1 (10.5) | 0.47 | [-12.1, -9.4] | 5.0e-4 | fgr faster |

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
