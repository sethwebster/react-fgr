# keyed-rows benchmark — 2026-08-16T05:39:09.732Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: 03c02e27d1 · React 19.2.8 · samples/cell: 25 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 13.2 KB | 4.5 KB | 632 ms |
| react | 191.5 KB | 51.7 KB | 736 ms |
| react-memo | 194.0 KB | 52.4 KB | 907 ms |
| solid | 11.2 KB | 4.3 KB | 569 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | solid med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 17.9 (26.4) | 20.7 (28.4) | 21.0 (29.5) | 17.3 (25.1) | 0.86 | [-3.7, -2.3] | 5.0e-4 | fgr faster |
| replace-1k | 22.5 (24.9) | 26.1 (29.3) | 25.7 (28.8) | 21.0 (23.6) | 0.86 | [-6.3, -1.5] | 5.0e-4 | fgr faster |
| partial-update | 15.6 (17.8) | 15.8 (17.1) | 16.1 (17.3) | 15.6 (18.7) | 0.98 | [-0.8, 0.6] | 1.0e+0 | not significant |
| select-row | 14.1 (16.4) | 13.8 (16.0) | 14.1 (16.0) | 14.4 (16.4) | 1.02 | [-0.6, 1.4] | 7.2e-1 | not significant |
| swap-rows | 16.4 (17.4) | 22.8 (25.0) | 20.6 (23.4) | 16.0 (18.0) | 0.72 | [-7.6, -3.3] | 5.0e-4 | fgr faster |
| remove-row | 15.2 (16.8) | 14.5 (16.4) | 14.7 (17.0) | 14.4 (17.3) | 1.04 | [-0.6, 1.9] | 9.9e-1 | not significant |
| append-1k | 19.1 (24.9) | 24.6 (29.6) | 26.3 (29.5) | 19.6 (23.3) | 0.78 | [-8.6, -0.7] | 7.5e-4 | fgr faster |
| clear-1k | 15.3 (16.7) | 14.8 (16.7) | 15.1 (17.3) | 15.4 (17.0) | 1.03 | [-0.6, 1.5] | 1.0e+0 | not significant |
| partial-update-10k | 85.5 (87.2) | 98.2 (102) | 97.5 (99.6) | 97.7 (101) | 0.87 | [-14.2, -11.6] | 5.0e-4 | fgr faster |
| select-row-10k | 9.1 (11.0) | 19.8 (20.5) | 8.9 (10.0) | 8.6 (10.7) | 0.46 | [-11.4, -9.5] | 5.0e-4 | fgr faster |

### fgr vs solid (same statistical machinery, own Holm family)

Solid is an idiomatic port implementing the same gate-verified DOM contract — the identical-source control does not apply to this arm.

| op | fgr/solid | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | --- |
| create-1k | 1.04 | [-0.2, 1.2] | 1.6e-1 | not significant |
| replace-1k | 1.07 | [-0.8, 3.5] | 9.1e-1 | not significant |
| partial-update | 1.00 | [-0.9, 0.7] | 1.0e+0 | not significant |
| select-row | 0.98 | [-0.7, 0.9] | 1.0e+0 | not significant |
| swap-rows | 1.03 | [-0.5, 1.1] | 1.0e+0 | not significant |
| remove-row | 1.05 | [-1.0, 2.4] | 1.0e+0 | not significant |
| append-1k | 0.98 | [-1.9, 4.1] | 1.0e+0 | not significant |
| clear-1k | 0.99 | [-1.2, 0.8] | 1.0e+0 | not significant |
| partial-update-10k | 0.88 | [-13.8, -11.6] | 5.0e-4 | fgr faster |
| select-row-10k | 1.06 | [-0.7, 2.1] | 6.5e-1 | not significant |

Timing method: trace Paint end (0 samples fell back to commit/layout/wall — flagged in raw data).

## Mechanism: DOM mutations per gate step (childList / attributes / characterData)

| step | fgr | react | react-memo | solid |
| --- | --- | --- | --- | --- |
| create | 1000 / 0 / 0 | 1000 / 0 / 0 | 1000 / 0 / 0 | 1000 / 0 / 0 |
| update | 0 / 0 / 100 | 0 / 0 / 100 | 0 / 0 / 100 | 200 / 0 / 0 |
| select | 0 / 1 / 0 | 0 / 1 / 0 | 0 / 1 / 0 | 0 / 1 / 0 |
| swap | 4 / 0 / 0 | 1994 / 0 / 0 | 1994 / 0 / 0 | 4 / 0 / 0 |
| remove | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 |
| append | 1000 / 0 / 0 | 1000 / 0 / 0 | 1000 / 0 / 0 | 1000 / 0 / 0 |
| clear | 1999 / 0 / 0 | 1999 / 0 / 0 | 1999 / 0 / 0 | 1999 / 0 / 0 |
| recreate | 1000 / 0 / 0 | 1000 / 0 / 0 | 1000 / 0 / 0 | 1000 / 0 / 0 |
| replace | 2000 / 0 / 0 | 2000 / 0 / 0 | 2000 / 0 / 0 | 2000 / 0 / 0 |
| select-after-replace | 0 / 1 / 0 | 0 / 1 / 0 | 0 / 1 / 0 | 0 / 1 / 0 |

## Memory retention — fresh pages after forced GC

| target | empty used | +1k used | +10k used | bytes/row at 10k | +10k embedder | clear used | unmount used |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| fgr | 0.70 MiB | 1.42 MiB | 10.63 MiB | 1115 | 75.59 MiB | 1.07 MiB | 1.06 MiB |
| react | 1.11 MiB | 2.08 MiB | 16.36 MiB | 1715 | 84.13 MiB | 1.86 MiB | 1.60 MiB |
| react-memo | 1.12 MiB | 2.35 MiB | 18.89 MiB | 1981 | 84.13 MiB | 1.88 MiB | 1.62 MiB |
| solid | 0.69 MiB | 1.36 MiB | 10.54 MiB | 1105 | 75.59 MiB | 1.01 MiB | 1.27 MiB |

### 20-cycle create/clear turnover slope

| target | created heap slope | cleared heap slope | final cleared total heap | final browser RSS |
| --- | ---: | ---: | ---: | ---: |
| fgr | 1.9 KB/cycle | 1.3 KB/cycle | 1.75 MiB | 269.7 MiB |
| react | 6.6 KB/cycle | 5.4 KB/cycle | 2.50 MiB | 270.4 MiB |
| react-memo | 6.4 KB/cycle | 5.0 KB/cycle | 2.50 MiB | 270.4 MiB |
| solid | 1.3 KB/cycle | 1.0 KB/cycle | 1.75 MiB | 270.6 MiB |

FGR graph after the final clear: 3 owned links, 2 dependency edges, 0 promoted edge arrays, 3 cleanups.

## Sampled allocation and GC during operations

| op | target | sampled allocation | minor GC | major GC |
| --- | --- | ---: | ---: | ---: |
| create-1k | fgr | 1524.8 KB | 1.37 ms | 0.00 ms |
| create-1k | react | 1832.5 KB | 1.05 ms | 0.00 ms |
| create-1k | react-memo | 2428.3 KB | 1.57 ms | 0.00 ms |
| create-1k | solid | 1343.3 KB | 1.06 ms | 0.00 ms |
| create-10k | fgr | 10984.7 KB | 5.26 ms | 1.97 ms |
| create-10k | react | 17033.1 KB | 7.02 ms | 1.77 ms |
| create-10k | react-memo | 19207.0 KB | 6.48 ms | 1.79 ms |
| create-10k | solid | 11227.9 KB | 4.62 ms | 1.63 ms |
| replace-1k | fgr | 1178.6 KB | 1.39 ms | 0.00 ms |
| replace-1k | react | 1619.2 KB | 1.25 ms | 0.00 ms |
| replace-1k | react-memo | 1998.2 KB | 1.44 ms | 0.00 ms |
| replace-1k | solid | 1141.3 KB | 0.67 ms | 0.00 ms |
| partial-update-10k | fgr | 478.4 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react | 12672.0 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react-memo | 13072.7 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | solid | 1197.9 KB | 0.00 ms | 0.00 ms |
| clear-1k | fgr | 16.0 KB | 0.00 ms | 0.00 ms |
| clear-1k | react | 0.0 KB | 0.42 ms | 0.00 ms |
| clear-1k | react-memo | 48.3 KB | 1.01 ms | 0.00 ms |
| clear-1k | solid | 0.0 KB | 0.00 ms | 0.00 ms |

## Deviations from PLAN.md in this run

- n=25 per cell (plan target n≥50, auto-extension not yet implemented).
- Native CPU profile only; 4x-throttled pass not included in this run.
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
- The solid arm is an idiomatic Solid port (createSignal/For/createSelector), not the shared React source; it is held to the same equivalence gate but sits outside the identical-source control.
