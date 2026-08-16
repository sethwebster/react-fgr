# keyed-rows benchmark — 2026-08-16T20:32:43.839Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: 65a0fb4291 · React 19.2.8 · samples/cell: 25 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 16.8 KB | 5.6 KB | 421 ms |
| react | 191.5 KB | 51.7 KB | 579 ms |
| react-memo | 194.0 KB | 52.4 KB | 700 ms |
| solid | 11.2 KB | 4.3 KB | 428 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | solid med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 18.6 (20.4) | 20.5 (22.7) | 20.2 (23.5) | 16.7 (18.7) | 0.91 | [-2.7, -1.4] | 5.0e-4 | fgr faster |
| replace-1k | 18.0 (20.1) | 21.7 (22.9) | 21.4 (23.9) | 16.8 (18.3) | 0.83 | [-4.2, -3.0] | 5.0e-4 | fgr faster |
| partial-update | 16.2 (18.0) | 11.5 (17.4) | 12.2 (17.7) | 16.8 (17.9) | 1.42 | [-2.8, 5.6] | 1.0e+0 | not significant |
| select-row | 14.4 (16.3) | 15.0 (16.5) | 13.5 (16.0) | 15.4 (16.3) | 0.96 | [-14.9, 11.2] | 5.4e-1 | not significant |
| swap-rows | 16.8 (17.8) | 18.5 (20.9) | 18.2 (20.7) | 16.4 (17.9) | 0.91 | [-3.1, -1.1] | 5.0e-4 | fgr faster |
| remove-row | 15.8 (16.9) | 15.7 (16.8) | 15.5 (16.9) | 15.8 (17.0) | 1.00 | [-3.7, 7.9] | 1.0e+0 | not significant |
| append-1k | 18.9 (20.2) | 22.4 (23.7) | 21.9 (23.9) | 17.4 (18.3) | 0.84 | [-4.5, -3.1] | 5.0e-4 | fgr faster |
| clear-1k | 15.8 (17.0) | 15.2 (16.8) | 15.3 (16.8) | 2.1 (17.2) | 1.04 | [-11.1, 12.0] | 1.0e+0 | not significant |
| partial-update-10k | 81.6 (83.7) | 93.6 (98.4) | 93.0 (96.5) | 93.0 (96.3) | 0.87 | [-12.6, -11.0] | 5.0e-4 | fgr faster |
| select-row-10k | 2.2 (11.0) | 18.3 (19.0) | 7.7 (10.9) | 10.8 (11.5) | 0.12 | [-16.2, -8.4] | 5.0e-4 | fgr faster |

### fgr vs solid (same statistical machinery, own Holm family)

Solid is an idiomatic port implementing the same gate-verified DOM contract — the identical-source control does not apply to this arm.

| op | fgr/solid | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | --- |
| create-1k | 1.11 | [1.2, 2.3] | 5.0e-4 | solid faster |
| replace-1k | 1.07 | [0.8, 1.9] | 5.0e-4 | solid faster |
| partial-update | 0.97 | [-7.9, 6.5] | 6.4e-1 | not significant |
| select-row | 0.94 | [-14.9, 1.7] | 6.4e-1 | not significant |
| swap-rows | 1.02 | [-0.8, 14.1] | 1.0e+0 | not significant |
| remove-row | 1.00 | [-3.9, 1.5] | 1.0e+0 | not significant |
| append-1k | 1.09 | [0.7, 2.0] | 5.0e-4 | solid faster |
| clear-1k | 7.68 | [-0.7, 14.5] | 3.4e-1 | not significant |
| partial-update-10k | 0.88 | [-12.7, -10.5] | 5.0e-4 | fgr faster |
| select-row-10k | 0.21 | [-8.9, -0.6] | 6.0e-4 | fgr faster |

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
| fgr | 0.71 MiB | 1.56 MiB | 11.76 MiB | 1233 | 75.59 MiB | 1.12 MiB | 1.11 MiB |
| react | 1.12 MiB | 2.08 MiB | 16.36 MiB | 1715 | 84.13 MiB | 1.86 MiB | 1.61 MiB |
| react-memo | 1.12 MiB | 2.35 MiB | 18.89 MiB | 1981 | 84.13 MiB | 1.89 MiB | 1.63 MiB |
| solid | 0.70 MiB | 1.36 MiB | 10.54 MiB | 1105 | 75.59 MiB | 1.01 MiB | 1.27 MiB |

### 20-cycle create/clear turnover slope

| target | created heap slope | cleared heap slope | final cleared total heap | final browser RSS |
| --- | ---: | ---: | ---: | ---: |
| fgr | 3.4 KB/cycle | 2.8 KB/cycle | 1.75 MiB | 260.7 MiB |
| react | 6.8 KB/cycle | 5.6 KB/cycle | 2.50 MiB | 261.4 MiB |
| react-memo | 6.7 KB/cycle | 5.3 KB/cycle | 2.50 MiB | 261.5 MiB |
| solid | 1.3 KB/cycle | 1.0 KB/cycle | 1.75 MiB | 261.6 MiB |

FGR graph after the final clear: 4 owned links, 2 dependency edges, 0 promoted edge arrays, 3 cleanups.

## Sampled allocation and GC during operations

| op | target | sampled allocation | minor GC | major GC |
| --- | --- | ---: | ---: | ---: |
| create-1k | fgr | 1638.9 KB | 0.97 ms | 0.00 ms |
| create-1k | react | 1834.9 KB | 0.99 ms | 0.00 ms |
| create-1k | react-memo | 2198.7 KB | 1.08 ms | 0.00 ms |
| create-1k | solid | 1380.8 KB | 0.86 ms | 0.00 ms |
| create-10k | fgr | 12055.3 KB | 5.74 ms | 1.66 ms |
| create-10k | react | 17169.9 KB | 5.64 ms | 1.66 ms |
| create-10k | react-memo | 18921.6 KB | 5.67 ms | 1.78 ms |
| create-10k | solid | 10472.6 KB | 3.19 ms | 1.47 ms |
| replace-1k | fgr | 1193.6 KB | 1.07 ms | 0.00 ms |
| replace-1k | react | 1949.3 KB | 1.06 ms | 0.00 ms |
| replace-1k | react-memo | 2108.8 KB | 0.54 ms | 0.00 ms |
| replace-1k | solid | 1065.2 KB | 0.48 ms | 0.00 ms |
| partial-update-10k | fgr | 542.7 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react | 13617.3 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react-memo | 12767.8 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | solid | 1143.5 KB | 0.00 ms | 0.00 ms |
| clear-1k | fgr | 16.0 KB | 0.39 ms | 0.00 ms |
| clear-1k | react | 0.0 KB | 0.38 ms | 0.00 ms |
| clear-1k | react-memo | 36.9 KB | 0.32 ms | 0.00 ms |
| clear-1k | solid | 0.0 KB | 0.00 ms | 0.00 ms |

## Deviations from PLAN.md in this run

- n=25 per cell (plan target n≥50, auto-extension not yet implemented).
- Native CPU profile only; 4x-throttled pass not included in this run.
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
- The solid arm is an idiomatic Solid port (createSignal/For/createSelector), not the shared React source; it is held to the same equivalence gate but sits outside the identical-source control.
