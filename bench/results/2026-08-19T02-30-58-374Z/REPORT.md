# keyed-rows benchmark — 2026-08-19T02:30:58.285Z

Machine: Apple M4 Pro, 14 cores, 48 GB · macOS 26.5.1 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: 34b35a6a21 · React 19.2.8 · samples/cell: 25 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 18.2 KB | 6.2 KB | 528 ms |
| react | 191.5 KB | 51.7 KB | 686 ms |
| react-memo | 194.0 KB | 52.4 KB | 863 ms |
| solid | 11.2 KB | 4.3 KB | 466 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | solid med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 21.4 (30.0) | 24.6 (30.9) | 25.1 (32.5) | 20.1 (27.6) | 0.87 | [-4.3, -1.8] | 1.0e-2 | fgr faster |
| replace-1k | 21.3 (24.7) | 25.6 (28.8) | 25.6 (28.3) | 19.6 (22.9) | 0.83 | [-5.1, -3.4] | 5.0e-4 | fgr faster |
| partial-update | 12.1 (14.6) | 14.1 (16.5) | 14.1 (19.0) | 13.2 (20.5) | 0.86 | [-3.3, -0.6] | 5.0e-4 | fgr faster |
| select-row | 8.1 (14.9) | 7.1 (15.0) | 7.9 (15.9) | 10.0 (18.9) | 1.14 | [-4.9, 4.8] | 7.3e-1 | not significant |
| swap-rows | 12.6 (20.6) | 22.3 (23.7) | 21.2 (23.9) | 12.4 (17.7) | 0.57 | [-11.8, -8.5] | 5.0e-4 | fgr faster |
| remove-row | 12.2 (17.1) | 10.7 (15.0) | 9.6 (16.6) | 11.6 (18.0) | 1.14 | [-0.3, 2.8] | 1.6e-1 | not significant |
| append-1k | 22.7 (29.6) | 27.3 (33.8) | 28.4 (33.7) | 21.4 (26.6) | 0.83 | [-8.0, 0.0] | 3.2e-3 | not significant |
| clear-1k | 11.4 (20.4) | 10.7 (17.6) | 11.4 (17.4) | 13.3 (19.2) | 1.07 | [-1.2, 4.9] | 7.3e-1 | not significant |
| partial-update-10k | 105 (115) | 119 (130) | 119 (131) | 121 (135) | 0.88 | [-15.4, -12.1] | 5.0e-4 | fgr faster |
| select-row-10k | 3.7 (13.4) | 22.8 (24.8) | 9.5 (11.8) | 4.0 (10.1) | 0.16 | [-20.2, -17.6] | 5.0e-4 | fgr faster |

### fgr vs solid (same statistical machinery, own Holm family)

Solid is an idiomatic port implementing the same gate-verified DOM contract — the identical-source control does not apply to this arm.

| op | fgr/solid | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | --- |
| create-1k | 1.06 | [-0.6, 3.2] | 2.1e-2 | not significant |
| replace-1k | 1.09 | [0.8, 2.6] | 4.9e-3 | solid faster |
| partial-update | 0.92 | [-2.7, 0.8] | 4.0e-1 | not significant |
| select-row | 0.81 | [-7.3, 3.2] | 1.0e+0 | not significant |
| swap-rows | 1.02 | [-2.8, 1.6] | 1.0e+0 | not significant |
| remove-row | 1.04 | [-2.8, 2.5] | 1.0e+0 | not significant |
| append-1k | 1.06 | [-2.1, 5.7] | 1.4e-1 | not significant |
| clear-1k | 0.86 | [-5.0, 1.0] | 8.2e-1 | not significant |
| partial-update-10k | 0.87 | [-19.4, -14.3] | 5.0e-4 | fgr faster |
| select-row-10k | 0.92 | [-1.4, 1.5] | 1.0e+0 | not significant |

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
| fgr | 0.72 MiB | 1.56 MiB | 11.83 MiB | 1241 | 75.59 MiB | 1.13 MiB | 1.12 MiB |
| react | 1.12 MiB | 2.08 MiB | 16.36 MiB | 1715 | 84.13 MiB | 1.87 MiB | 1.61 MiB |
| react-memo | 1.12 MiB | 2.35 MiB | 18.89 MiB | 1981 | 84.13 MiB | 1.89 MiB | 1.63 MiB |
| solid | 0.70 MiB | 1.36 MiB | 10.54 MiB | 1105 | 75.59 MiB | 1.01 MiB | 1.27 MiB |

### 20-cycle create/clear turnover slope

| target | created heap slope | cleared heap slope | final cleared total heap | final browser RSS |
| --- | ---: | ---: | ---: | ---: |
| fgr | 3.6 KB/cycle | 2.4 KB/cycle | 1.75 MiB | 260.2 MiB |
| react | 5.9 KB/cycle | 4.6 KB/cycle | 2.50 MiB | 260.3 MiB |
| react-memo | 5.8 KB/cycle | 4.3 KB/cycle | 2.50 MiB | 260.5 MiB |
| solid | 1.3 KB/cycle | 1.0 KB/cycle | 1.75 MiB | 260.6 MiB |

FGR graph after the final clear: 4 owned links, 2 dependency edges, 0 promoted edge arrays, 3 cleanups.

## Sampled allocation and GC during operations

| op | target | sampled allocation | minor GC | major GC |
| --- | --- | ---: | ---: | ---: |
| create-1k | fgr | 1463.6 KB | 0.97 ms | 0.00 ms |
| create-1k | react | 2045.1 KB | 1.03 ms | 0.00 ms |
| create-1k | react-memo | 2397.9 KB | 1.76 ms | 0.00 ms |
| create-1k | solid | 1285.1 KB | 0.95 ms | 0.00 ms |
| create-10k | fgr | 12605.8 KB | 6.96 ms | 2.30 ms |
| create-10k | react | 16816.6 KB | 6.61 ms | 1.96 ms |
| create-10k | react-memo | 18941.3 KB | 7.19 ms | 1.92 ms |
| create-10k | solid | 11062.1 KB | 3.63 ms | 2.52 ms |
| replace-1k | fgr | 1245.8 KB | 1.33 ms | 0.00 ms |
| replace-1k | react | 1675.6 KB | 1.09 ms | 0.00 ms |
| replace-1k | react-memo | 1832.6 KB | 1.12 ms | 0.00 ms |
| replace-1k | solid | 1069.3 KB | 0.59 ms | 0.00 ms |
| partial-update-10k | fgr | 599.5 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react | 13857.7 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react-memo | 12827.1 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | solid | 1463.5 KB | 0.00 ms | 0.00 ms |
| clear-1k | fgr | 0.0 KB | 0.41 ms | 0.00 ms |
| clear-1k | react | 0.0 KB | 0.38 ms | 0.00 ms |
| clear-1k | react-memo | 48.5 KB | 0.33 ms | 0.00 ms |
| clear-1k | solid | 0.0 KB | 0.00 ms | 0.00 ms |

## Deviations from PLAN.md in this run

- n=25 per cell (plan target n≥50, auto-extension not yet implemented).
- Native CPU profile only; 4x-throttled pass not included in this run.
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
- The solid arm is an idiomatic Solid port (createSignal/For/createSelector), not the shared React source; it is held to the same equivalence gate but sits outside the identical-source control.
- dispatched to claremont-mac-mini (M-series, 14 cores); load at start 9.04 9.99 7.98
