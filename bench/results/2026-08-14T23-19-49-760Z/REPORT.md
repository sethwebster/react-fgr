# keyed-rows benchmark — 2026-08-14T23:19:49.708Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 4x
Commit: 1e34f595f0 (dirty tree) · React 19.2.8 · samples/cell: 15 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 7.8 KB | 2.8 KB | 334 ms |
| react | 191.4 KB | 51.6 KB | 563 ms |
| react-memo | 193.9 KB | 52.3 KB | 652 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 77.8 (82.4) | 82.7 (85.5) | 84.3 (87.1) | 0.94 | [-5.7, -2.2] | 5.0e-4 | fgr faster |
| replace-1k | 78.6 (81.4) | 89.8 (97.2) | 90.6 (97.9) | 0.88 | [-14.2, -8.7] | 5.0e-4 | fgr faster |
| partial-update | 38.9 (43.7) | 47.0 (52.5) | 48.2 (50.8) | 0.83 | [-10.0, -6.0] | 5.0e-4 | fgr faster |
| select-row | 10.1 (11.1) | 14.2 (16.3) | 8.6 (10.5) | 0.71 | [-5.9, -3.3] | 5.0e-4 | fgr faster |
| swap-rows | 61.6 (68.6) | 77.2 (87.3) | 76.4 (83.3) | 0.80 | [-20.1, -12.5] | 5.0e-4 | fgr faster |
| remove-row | 19.2 (20.3) | 30.5 (33.8) | 32.1 (34.8) | 0.63 | [-12.9, -10.1] | 5.0e-4 | fgr faster |
| append-1k | 78.4 (84.3) | 92.9 (97.1) | 92.9 (95.5) | 0.84 | [-16.5, -10.3] | 5.0e-4 | fgr faster |
| clear-1k | 13.4 (14.4) | 15.9 (17.6) | 15.9 (17.0) | 0.84 | [-2.9, -1.7] | 5.0e-4 | fgr faster |
| partial-update-10k | 356 (362) | 395 (402) | 393 (402) | 0.90 | [-44.7, -33.5] | 5.0e-4 | fgr faster |
| select-row-10k | 37.1 (41.4) | 76.9 (83.6) | 35.3 (38.9) | 0.48 | [-42.7, -34.6] | 5.0e-4 | fgr faster |

Timing method: trace Paint end (0 samples fell back to commit/layout/wall — flagged in raw data).

## Mechanism: DOM mutations per gate step (childList / attributes / characterData)

| step | fgr | react | react-memo |
| --- | --- | --- | --- |
| create | 1000 / 0 / 0 | 1000 / 0 / 0 | 1000 / 0 / 0 |
| update | 0 / 0 / 100 | 0 / 0 / 100 | 0 / 0 / 100 |
| select | 0 / 1 / 0 | 0 / 1 / 0 | 0 / 1 / 0 |
| swap | 1994 / 0 / 0 | 1994 / 0 / 0 | 1994 / 0 / 0 |
| remove | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 |
| append | 1000 / 0 / 0 | 1000 / 0 / 0 | 1000 / 0 / 0 |
| clear | 1999 / 0 / 0 | 1999 / 0 / 0 | 1999 / 0 / 0 |
| recreate | 1000 / 0 / 0 | 1000 / 0 / 0 | 1000 / 0 / 0 |
| replace | 2000 / 0 / 0 | 2000 / 0 / 0 | 2000 / 0 / 0 |
| select-after-replace | 0 / 1 / 0 | 0 / 1 / 0 | 0 / 1 / 0 |

## Memory — JS heap after create-1k + forced GC

| target | median used heap |
| --- | ---: |
| fgr | 3.34 MB |
| react | 3.20 MB |
| react-memo | 3.47 MB |

## Deviations from PLAN.md in this run

- n=15 per cell (plan target n≥50, auto-extension not yet implemented).
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
