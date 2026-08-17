# keyed-rows benchmark — 2026-08-17T02:03:39.858Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: b4c17075f2 · React 19.2.8 · samples/cell: 25 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 17.6 KB | 5.9 KB | 498 ms |
| react | 191.5 KB | 51.7 KB | 584 ms |
| react-memo | 194.0 KB | 52.4 KB | 683 ms |
| solid | 11.2 KB | 4.3 KB | 399 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | solid med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 17.9 (24.7) | 19.5 (25.5) | 23.5 (27.7) | 18.2 (23.3) | 0.92 | [-2.4, -0.5] | 1.1e-2 | not significant |
| replace-1k | 19.8 (24.0) | 21.8 (24.3) | 22.0 (27.0) | 19.3 (22.5) | 0.91 | [-3.3, -0.1] | 1.1e-2 | not significant |
| partial-update | 16.4 (17.4) | 15.8 (17.5) | 15.9 (17.6) | 15.8 (17.7) | 1.04 | [-0.5, 1.3] | 1.0e+0 | not significant |
| select-row | 15.2 (16.6) | 14.6 (15.8) | 15.0 (16.4) | 14.8 (16.2) | 1.04 | [-0.3, 1.4] | 7.3e-1 | not significant |
| swap-rows | 16.5 (17.9) | 21.4 (25.6) | 20.3 (23.7) | 16.4 (17.8) | 0.77 | [-6.1, -2.4] | 5.0e-4 | fgr faster |
| remove-row | 15.7 (16.8) | 15.7 (16.6) | 15.2 (16.3) | 14.6 (16.9) | 1.00 | [-0.8, 0.8] | 1.0e+0 | not significant |
| append-1k | 22.4 (24.0) | 26.9 (29.5) | 25.2 (28.7) | 20.9 (23.6) | 0.83 | [-7.8, -1.4] | 5.0e-4 | fgr faster |
| clear-1k | 14.9 (18.1) | 14.6 (16.5) | 15.1 (16.7) | 15.6 (17.7) | 1.02 | [-1.0, 1.8] | 1.0e+0 | not significant |
| partial-update-10k | 81.2 (83.9) | 92.5 (96.4) | 92.2 (95.1) | 93.7 (97.2) | 0.88 | [-12.4, -10.4] | 5.0e-4 | fgr faster |
| select-row-10k | 10.1 (11.7) | 19.1 (20.0) | 8.4 (10.2) | 9.6 (11.9) | 0.53 | [-10.3, -8.1] | 5.0e-4 | fgr faster |

### fgr vs solid (same statistical machinery, own Holm family)

Solid is an idiomatic port implementing the same gate-verified DOM contract — the identical-source control does not apply to this arm.

| op | fgr/solid | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | --- |
| create-1k | 0.98 | [-3.5, 1.9] | 1.0e+0 | not significant |
| replace-1k | 1.03 | [-1.5, 2.6] | 1.0e+0 | not significant |
| partial-update | 1.04 | [-0.5, 1.3] | 1.0e+0 | not significant |
| select-row | 1.03 | [-0.6, 1.0] | 1.0e+0 | not significant |
| swap-rows | 1.00 | [-0.7, 1.6] | 1.0e+0 | not significant |
| remove-row | 1.08 | [0.1, 3.2] | 1.0e+0 | not significant |
| append-1k | 1.07 | [-1.4, 3.1] | 1.0e+0 | not significant |
| clear-1k | 0.96 | [-2.1, 0.4] | 1.0e+0 | not significant |
| partial-update-10k | 0.87 | [-13.4, -11.4] | 5.0e-4 | fgr faster |
| select-row-10k | 1.05 | [-1.0, 1.3] | 1.0e+0 | not significant |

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
| fgr | 0.71 MiB | 1.56 MiB | 11.77 MiB | 1234 | 75.59 MiB | 1.13 MiB | 1.11 MiB |
| react | 1.12 MiB | 2.08 MiB | 16.36 MiB | 1715 | 84.13 MiB | 1.86 MiB | 1.61 MiB |
| react-memo | 1.12 MiB | 2.35 MiB | 18.89 MiB | 1981 | 84.13 MiB | 1.89 MiB | 1.63 MiB |
| solid | 0.70 MiB | 1.36 MiB | 10.54 MiB | 1105 | 75.59 MiB | 1.01 MiB | 1.27 MiB |

### 20-cycle create/clear turnover slope

| target | created heap slope | cleared heap slope | final cleared total heap | final browser RSS |
| --- | ---: | ---: | ---: | ---: |
| fgr | 3.2 KB/cycle | 2.5 KB/cycle | 1.75 MiB | 259.5 MiB |
| react | 6.9 KB/cycle | 5.6 KB/cycle | 2.75 MiB | 260.2 MiB |
| react-memo | 6.4 KB/cycle | 5.0 KB/cycle | 2.50 MiB | 260.3 MiB |
| solid | 1.3 KB/cycle | 1.0 KB/cycle | 1.75 MiB | 260.4 MiB |

FGR graph after the final clear: 4 owned links, 2 dependency edges, 0 promoted edge arrays, 3 cleanups.

## Sampled allocation and GC during operations

| op | target | sampled allocation | minor GC | major GC |
| --- | --- | ---: | ---: | ---: |
| create-1k | fgr | 1570.2 KB | 0.91 ms | 0.00 ms |
| create-1k | react | 1941.5 KB | 1.24 ms | 0.00 ms |
| create-1k | react-memo | 2352.3 KB | 1.08 ms | 0.00 ms |
| create-1k | solid | 1417.2 KB | 1.38 ms | 0.00 ms |
| create-10k | fgr | 12061.3 KB | 6.16 ms | 1.54 ms |
| create-10k | react | 16324.3 KB | 6.73 ms | 1.69 ms |
| create-10k | react-memo | 19086.3 KB | 6.86 ms | 1.91 ms |
| create-10k | solid | 10720.8 KB | 4.56 ms | 1.53 ms |
| replace-1k | fgr | 1113.5 KB | 1.50 ms | 0.00 ms |
| replace-1k | react | 1612.3 KB | 1.32 ms | 0.00 ms |
| replace-1k | react-memo | 1923.7 KB | 0.66 ms | 0.00 ms |
| replace-1k | solid | 1089.1 KB | 0.59 ms | 0.00 ms |
| partial-update-10k | fgr | 536.3 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react | 13490.2 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react-memo | 12684.4 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | solid | 1150.0 KB | 0.00 ms | 0.00 ms |
| clear-1k | fgr | 0.0 KB | 0.48 ms | 0.00 ms |
| clear-1k | react | 16.0 KB | 0.44 ms | 0.00 ms |
| clear-1k | react-memo | 20.9 KB | 0.79 ms | 0.00 ms |
| clear-1k | solid | 0.0 KB | 0.00 ms | 0.00 ms |

## Deviations from PLAN.md in this run

- n=25 per cell (plan target n≥50, auto-extension not yet implemented).
- Native CPU profile only; 4x-throttled pass not included in this run.
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
- The solid arm is an idiomatic Solid port (createSignal/For/createSelector), not the shared React source; it is held to the same equivalence gate but sits outside the identical-source control.
