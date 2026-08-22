# keyed-rows benchmark — 2026-08-22T21:43:39.761Z

Machine: Apple M4 Pro, 14 cores, 48 GB · macOS 26.5.1 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: 45e8424db4 · React 19.2.8 · samples/cell: 25 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 19.7 KB | 6.8 KB | 877 ms |
| react | 191.5 KB | 51.7 KB | 592 ms |
| react-memo | 194.0 KB | 52.4 KB | 728 ms |
| solid | 11.2 KB | 4.3 KB | 444 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | solid med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 22.7 (28.5) | 23.5 (30.5) | 22.9 (31.4) | 18.8 (26.1) | 0.97 | [-7.9, 4.2] | 5.7e-2 | not significant |
| replace-1k | 20.2 (28.1) | 27.7 (33.9) | 24.9 (33.7) | 19.1 (27.3) | 0.73 | [-10.3, -2.5] | 5.0e-4 | fgr faster |
| partial-update | 14.2 (23.1) | 17.2 (22.6) | 17.2 (18.5) | 15.4 (18.7) | 0.82 | [-4.9, -1.1] | 5.7e-2 | not significant |
| select-row | 7.3 (19.8) | 7.9 (18.2) | 8.8 (20.8) | 10.3 (19.1) | 0.91 | [-3.7, 3.1] | 9.2e-1 | not significant |
| swap-rows | 12.3 (22.3) | 24.0 (29.1) | 22.7 (27.2) | 10.1 (15.7) | 0.51 | [-17.9, -5.0] | 5.0e-4 | fgr faster |
| remove-row | 7.1 (14.8) | 12.3 (19.5) | 11.0 (20.9) | 12.2 (17.8) | 0.58 | [-6.1, -1.7] | 6.9e-3 | fgr faster |
| append-1k | 23.3 (28.5) | 27.3 (33.6) | 26.0 (33.1) | 19.0 (27.0) | 0.85 | [-9.4, 0.7] | 6.9e-3 | not significant |
| clear-1k | 10.4 (19.2) | 10.4 (19.7) | 6.7 (17.4) | 8.8 (17.1) | 1.01 | [-2.9, 4.5] | 9.2e-1 | not significant |
| partial-update-10k | 93.0 (95.1) | 106 (110) | 106 (109) | 106 (109) | 0.88 | [-13.9, -11.9] | 5.0e-4 | fgr faster |
| select-row-10k | 2.1 (6.0) | 20.6 (21.4) | 8.6 (12.4) | 2.7 (4.6) | 0.10 | [-18.8, -18.2] | 5.0e-4 | fgr faster |

### fgr vs solid (same statistical machinery, own Holm family)

Solid is an idiomatic port implementing the same gate-verified DOM contract — the identical-source control does not apply to this arm.

| op | fgr/solid | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | --- |
| create-1k | 1.21 | [0.7, 9.0] | 1.2e-3 | solid faster |
| replace-1k | 1.06 | [-0.2, 4.3] | 1.0e-1 | not significant |
| partial-update | 0.92 | [-2.8, 1.2] | 8.2e-1 | not significant |
| select-row | 0.70 | [-6.5, 0.4] | 1.8e-1 | not significant |
| swap-rows | 1.21 | [-2.2, 8.3] | 2.8e-1 | not significant |
| remove-row | 0.58 | [-7.0, 0.1] | 1.7e-1 | not significant |
| append-1k | 1.22 | [1.0, 7.7] | 1.2e-3 | solid faster |
| clear-1k | 1.19 | [-2.2, 6.2] | 5.8e-1 | not significant |
| partial-update-10k | 0.88 | [-14.7, -10.9] | 5.0e-4 | fgr faster |
| select-row-10k | 0.76 | [-1.0, -0.4] | 9.0e-4 | fgr faster |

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
| fgr | 0.72 MiB | 1.57 MiB | 11.77 MiB | 1235 | 75.59 MiB | 1.15 MiB | 1.13 MiB |
| react | 1.12 MiB | 2.08 MiB | 16.36 MiB | 1715 | 84.13 MiB | 1.86 MiB | 1.61 MiB |
| react-memo | 1.12 MiB | 2.35 MiB | 18.89 MiB | 1981 | 84.13 MiB | 1.89 MiB | 1.63 MiB |
| solid | 0.70 MiB | 1.36 MiB | 10.54 MiB | 1105 | 75.59 MiB | 1.01 MiB | 1.27 MiB |

### 20-cycle create/clear turnover slope

| target | created heap slope | cleared heap slope | final cleared total heap | final browser RSS |
| --- | ---: | ---: | ---: | ---: |
| fgr | 3.3 KB/cycle | 2.9 KB/cycle | 1.75 MiB | 256.0 MiB |
| react | 6.5 KB/cycle | 5.3 KB/cycle | 2.50 MiB | 256.1 MiB |
| react-memo | 6.7 KB/cycle | 5.3 KB/cycle | 2.75 MiB | 256.2 MiB |
| solid | 1.3 KB/cycle | 1.1 KB/cycle | 1.75 MiB | 256.3 MiB |

FGR graph after the final clear: 4 owned links, 2 dependency edges, 0 promoted edge arrays, 3 cleanups.

## Sampled allocation and GC during operations

| op | target | sampled allocation | minor GC | major GC |
| --- | --- | ---: | ---: | ---: |
| create-1k | fgr | 1518.2 KB | 1.28 ms | 0.00 ms |
| create-1k | react | 2154.3 KB | 1.43 ms | 0.00 ms |
| create-1k | react-memo | 2349.2 KB | 0.91 ms | 0.00 ms |
| create-1k | solid | 1365.3 KB | 1.23 ms | 0.00 ms |
| create-10k | fgr | 12360.1 KB | 5.73 ms | 1.92 ms |
| create-10k | react | 16256.8 KB | 6.46 ms | 1.94 ms |
| create-10k | react-memo | 19565.8 KB | 6.70 ms | 2.09 ms |
| create-10k | solid | 10576.6 KB | 4.20 ms | 1.70 ms |
| replace-1k | fgr | 1221.6 KB | 0.83 ms | 0.00 ms |
| replace-1k | react | 1668.4 KB | 1.01 ms | 0.00 ms |
| replace-1k | react-memo | 2036.7 KB | 0.84 ms | 0.00 ms |
| replace-1k | solid | 1041.3 KB | 0.60 ms | 0.00 ms |
| partial-update-10k | fgr | 558.6 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react | 14130.6 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react-memo | 12655.6 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | solid | 1142.6 KB | 0.00 ms | 0.00 ms |
| clear-1k | fgr | 0.0 KB | 0.31 ms | 0.00 ms |
| clear-1k | react | 20.9 KB | 0.33 ms | 0.00 ms |
| clear-1k | react-memo | 16.2 KB | 0.53 ms | 0.00 ms |
| clear-1k | solid | 0.0 KB | 0.00 ms | 0.00 ms |

## Deviations from PLAN.md in this run

- n=25 per cell (plan target n≥50, auto-extension not yet implemented).
- Native CPU profile only; 4x-throttled pass not included in this run.
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
- The solid arm is an idiomatic Solid port (createSignal/For/createSelector), not the shared React source; it is held to the same equivalence gate but sits outside the identical-source control.
