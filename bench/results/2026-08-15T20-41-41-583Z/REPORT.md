# keyed-rows benchmark — 2026-08-15T20:41:41.526Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: 4ecff6ac30 (dirty tree) · React 19.2.8 · samples/cell: 5 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 13.2 KB | 4.5 KB | 481 ms |
| react | 191.5 KB | 51.7 KB | 696 ms |
| react-memo | 194.0 KB | 52.4 KB | 816 ms |
| solid | 11.2 KB | 4.3 KB | 513 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | solid med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 18.1 (19.3) | 20.5 (21.4) | 20.8 (21.5) | 16.9 (19.1) | 0.88 | [-3.3, -0.9] | 8.7e-2 | not significant |
| replace-1k | 18.1 (18.9) | 23.1 (24.9) | 22.0 (22.4) | 18.2 (18.9) | 0.78 | [-7.0, -3.6] | 8.7e-2 | not significant |
| partial-update | 16.5 (17.9) | 15.3 (17.3) | 12.0 (12.1) | 10.8 (17.6) | 1.07 | [-7.6, 4.3] | 1.0e+0 | not significant |
| select-row | 15.5 (16.4) | 14.0 (16.3) | 15.3 (16.1) | 15.7 (16.4) | 1.11 | [-14.9, 11.5] | 1.0e+0 | not significant |
| swap-rows | 16.7 (17.2) | 19.2 (19.5) | 18.1 (19.4) | 16.9 (17.9) | 0.87 | [-16.5, -1.5] | 8.7e-2 | not significant |
| remove-row | 15.3 (16.1) | 15.5 (16.7) | 15.9 (16.2) | 15.4 (16.5) | 0.99 | [-2.0, 6.1] | 1.0e+0 | not significant |
| append-1k | 19.1 (20.2) | 23.7 (24.2) | 23.3 (24.5) | 17.3 (18.6) | 0.81 | [-5.8, -3.2] | 8.7e-2 | not significant |
| clear-1k | 14.3 (16.5) | 4.4 (15.9) | 15.7 (16.2) | 16.5 (17.0) | 3.26 | [-12.7, 12.4] | 1.0e+0 | not significant |
| partial-update-10k | 85.7 (88.4) | 97.7 (99.2) | 96.2 (100.0) | 99.9 (104) | 0.88 | [-15.8, -9.1] | 8.7e-2 | not significant |
| select-row-10k | 2.5 (10.9) | 19.8 (20.0) | 8.6 (10.0) | 3.7 (10.0) | 0.13 | [-17.8, -8.5] | 8.7e-2 | not significant |

### fgr vs solid (same statistical machinery, own Holm family)

Solid is an idiomatic port implementing the same gate-verified DOM contract — the identical-source control does not apply to this arm.

| op | fgr/solid | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | --- |
| create-1k | 1.07 | [-1.4, 2.7] | 6.6e-1 | not significant |
| replace-1k | 1.00 | [-1.3, 1.7] | 1.0e+0 | not significant |
| partial-update | 1.52 | [-7.0, 7.9] | 1.0e+0 | not significant |
| select-row | 0.99 | [-15.0, 14.5] | 1.0e+0 | not significant |
| swap-rows | 0.99 | [-14.8, 14.3] | 1.0e+0 | not significant |
| remove-row | 0.99 | [-1.8, 11.9] | 1.0e+0 | not significant |
| append-1k | 1.11 | [0.3, 3.2] | 2.8e-1 | not significant |
| clear-1k | 0.86 | [-14.1, 0.2] | 4.6e-1 | not significant |
| partial-update-10k | 0.86 | [-18.5, -10.8] | 8.7e-2 | not significant |
| select-row-10k | 0.68 | [-7.7, 7.4] | 1.0e+0 | not significant |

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
| react-memo | 1.12 MiB | 2.35 MiB | 18.89 MiB | 1981 | 84.13 MiB | 1.89 MiB | 1.62 MiB |
| solid | 0.69 MiB | 1.36 MiB | 10.54 MiB | 1105 | 75.59 MiB | 1.01 MiB | 1.27 MiB |

### 20-cycle create/clear turnover slope

| target | created heap slope | cleared heap slope | final cleared total heap | final browser RSS |
| --- | ---: | ---: | ---: | ---: |
| fgr | 1.9 KB/cycle | 1.3 KB/cycle | 1.75 MiB | 253.6 MiB |
| react | 6.3 KB/cycle | 5.0 KB/cycle | 3.00 MiB | 253.8 MiB |
| react-memo | 6.2 KB/cycle | 4.7 KB/cycle | 2.50 MiB | 247.5 MiB |
| solid | 1.3 KB/cycle | 1.0 KB/cycle | 1.75 MiB | 247.7 MiB |

FGR graph after the final clear: 3 owned links, 2 dependency edges, 0 promoted edge arrays, 3 cleanups.

## Sampled allocation and GC during operations

| op | target | sampled allocation | minor GC | major GC |
| --- | --- | ---: | ---: | ---: |
| create-1k | fgr | 1372.0 KB | 1.12 ms | 0.00 ms |
| create-1k | react | 1908.0 KB | 0.95 ms | 0.00 ms |
| create-1k | react-memo | 2071.1 KB | 1.81 ms | 0.00 ms |
| create-1k | solid | 1528.9 KB | 0.99 ms | 0.00 ms |
| create-10k | fgr | 11129.2 KB | 5.89 ms | 1.91 ms |
| create-10k | react | 16802.5 KB | 6.40 ms | 1.79 ms |
| create-10k | react-memo | 18795.5 KB | 7.00 ms | 2.26 ms |
| create-10k | solid | 10946.8 KB | 4.00 ms | 1.79 ms |
| replace-1k | fgr | 1126.9 KB | 1.28 ms | 0.00 ms |
| replace-1k | react | 1563.5 KB | 1.10 ms | 0.00 ms |
| replace-1k | react-memo | 1932.5 KB | 0.60 ms | 0.00 ms |
| replace-1k | solid | 945.1 KB | 0.63 ms | 0.00 ms |
| partial-update-10k | fgr | 686.8 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react | 13570.4 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react-memo | 12545.5 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | solid | 1287.1 KB | 0.00 ms | 0.00 ms |
| clear-1k | fgr | 0.0 KB | 0.00 ms | 0.00 ms |
| clear-1k | react | 32.1 KB | 0.40 ms | 0.00 ms |
| clear-1k | react-memo | 37.0 KB | 0.35 ms | 0.00 ms |
| clear-1k | solid | 0.0 KB | 0.00 ms | 0.00 ms |

## Deviations from PLAN.md in this run

- n=5 per cell (plan target n≥50, auto-extension not yet implemented).
- Native CPU profile only; 4x-throttled pass not included in this run.
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
- The solid arm is an idiomatic Solid port (createSignal/For/createSelector), not the shared React source; it is held to the same equivalence gate but sits outside the identical-source control.
