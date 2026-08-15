# keyed-rows benchmark — 2026-08-14T23:50:34.401Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 4x
Commit: 1e34f595f0 (dirty tree) · React 19.2.8 · samples/cell: 25 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 8.5 KB | 3.2 KB | 383 ms |
| react | 191.4 KB | 51.6 KB | 584 ms |
| react-memo | 193.9 KB | 52.3 KB | 698 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 78.1 (85.6) | 83.9 (87.5) | 85.2 (90.4) | 0.93 | [-7.6, -3.7] | 5.0e-4 | fgr faster |
| replace-1k | 78.3 (83.2) | 92.6 (99.2) | 94.0 (108) | 0.85 | [-17.2, -11.1] | 5.0e-4 | fgr faster |
| partial-update | 39.1 (42.4) | 47.1 (50.3) | 46.5 (49.4) | 0.83 | [-9.2, -6.9] | 5.0e-4 | fgr faster |
| select-row | 10.3 (11.6) | 14.4 (15.9) | 8.9 (10.2) | 0.72 | [-5.2, -3.5] | 5.0e-4 | fgr faster |
| swap-rows | 14.5 (16.3) | 76.8 (81.0) | 76.4 (80.5) | 0.19 | [-63.3, -60.8] | 5.0e-4 | fgr faster |
| remove-row | 18.8 (21.0) | 31.6 (33.3) | 31.4 (37.5) | 0.59 | [-14.0, -11.3] | 5.0e-4 | fgr faster |
| append-1k | 78.5 (89.7) | 95.1 (106) | 97.2 (109) | 0.83 | [-18.7, -14.6] | 5.0e-4 | fgr faster |
| clear-1k | 13.4 (15.0) | 16.2 (17.6) | 16.9 (18.0) | 0.83 | [-4.0, -2.1] | 5.0e-4 | fgr faster |
| partial-update-10k | 366 (383) | 406 (423) | 407 (436) | 0.90 | [-44.5, -37.3] | 5.0e-4 | fgr faster |
| select-row-10k | 14.8 (17.7) | 77.2 (82.8) | 37.3 (39.6) | 0.19 | [-64.9, -59.6] | 5.0e-4 | fgr faster |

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
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
