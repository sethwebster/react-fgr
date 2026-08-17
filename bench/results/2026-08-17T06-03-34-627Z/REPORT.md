# keyed-rows benchmark — 2026-08-17T06:03:34.573Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: bddd2a597b · React 19.2.8 · samples/cell: 25 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 19.9 KB | 6.8 KB | 432 ms |
| react | 191.5 KB | 51.7 KB | 568 ms |
| react-memo | 194.0 KB | 52.4 KB | 673 ms |
| solid | 11.2 KB | 4.3 KB | 379 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | solid med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 17.9 (25.1) | 19.9 (27.2) | 19.7 (26.6) | 17.3 (23.0) | 0.90 | [-6.5, 0.0] | 3.5e-3 | not significant |
| replace-1k | 17.9 (23.0) | 20.8 (27.5) | 21.0 (26.6) | 17.0 (21.6) | 0.86 | [-8.1, 0.1] | 2.4e-3 | not significant |
| partial-update | 16.8 (18.6) | 15.7 (17.8) | 15.7 (18.7) | 16.4 (18.4) | 1.07 | [0.1, 3.0] | 3.6e-1 | not significant |
| select-row | 14.8 (17.4) | 14.4 (16.9) | 15.0 (16.4) | 15.7 (17.5) | 1.02 | [-1.5, 1.6] | 1.0e+0 | not significant |
| swap-rows | 15.9 (17.7) | 18.2 (22.9) | 19.3 (22.4) | 15.6 (18.4) | 0.87 | [-5.8, -1.4] | 5.0e-4 | fgr faster |
| remove-row | 15.2 (16.9) | 15.5 (17.1) | 14.3 (17.1) | 16.1 (17.6) | 0.98 | [-1.5, 1.5] | 1.0e+0 | not significant |
| append-1k | 18.2 (23.0) | 21.4 (27.4) | 21.9 (27.4) | 17.6 (22.2) | 0.85 | [-6.5, -1.4] | 5.0e-4 | fgr faster |
| clear-1k | 15.1 (17.8) | 15.9 (17.6) | 15.6 (17.9) | 16.1 (17.7) | 0.95 | [-1.8, 0.5] | 1.0e+0 | not significant |
| partial-update-10k | 81.4 (84.3) | 92.2 (95.2) | 91.3 (95.0) | 92.4 (98.3) | 0.88 | [-12.5, -9.6] | 5.0e-4 | fgr faster |
| select-row-10k | 9.5 (11.4) | 17.8 (18.8) | 9.8 (11.1) | 9.8 (12.0) | 0.53 | [-9.2, -7.6] | 5.0e-4 | fgr faster |

### fgr vs solid (same statistical machinery, own Holm family)

Solid is an idiomatic port implementing the same gate-verified DOM contract — the identical-source control does not apply to this arm.

| op | fgr/solid | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | --- |
| create-1k | 1.04 | [-2.7, 2.9] | 5.7e-1 | not significant |
| replace-1k | 1.05 | [-0.3, 3.7] | 6.0e-2 | not significant |
| partial-update | 1.02 | [-0.9, 1.4] | 1.0e+0 | not significant |
| select-row | 0.95 | [-2.6, 0.2] | 4.4e-1 | not significant |
| swap-rows | 1.02 | [-1.5, 12.8] | 1.0e+0 | not significant |
| remove-row | 0.95 | [-1.9, 0.2] | 4.4e-1 | not significant |
| append-1k | 1.03 | [-0.2, 3.2] | 8.0e-2 | not significant |
| clear-1k | 0.94 | [-2.0, 0.5] | 1.0e+0 | not significant |
| partial-update-10k | 0.88 | [-13.3, -9.7] | 5.0e-4 | fgr faster |
| select-row-10k | 0.96 | [-1.3, 0.3] | 9.7e-1 | not significant |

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
| react | 1.12 MiB | 2.08 MiB | 16.36 MiB | 1715 | 84.14 MiB | 1.86 MiB | 1.61 MiB |
| react-memo | 1.12 MiB | 2.35 MiB | 18.89 MiB | 1981 | 84.13 MiB | 1.89 MiB | 1.63 MiB |
| solid | 0.70 MiB | 1.36 MiB | 10.54 MiB | 1105 | 75.59 MiB | 1.01 MiB | 1.27 MiB |

### 20-cycle create/clear turnover slope

| target | created heap slope | cleared heap slope | final cleared total heap | final browser RSS |
| --- | ---: | ---: | ---: | ---: |
| fgr | 3.1 KB/cycle | 2.5 KB/cycle | 1.75 MiB | 268.2 MiB |
| react | 6.6 KB/cycle | 5.3 KB/cycle | 2.50 MiB | 268.3 MiB |
| react-memo | 6.4 KB/cycle | 5.0 KB/cycle | 2.50 MiB | 269.0 MiB |
| solid | 1.3 KB/cycle | 1.0 KB/cycle | 1.75 MiB | 269.1 MiB |

FGR graph after the final clear: 4 owned links, 2 dependency edges, 0 promoted edge arrays, 3 cleanups.

## Sampled allocation and GC during operations

| op | target | sampled allocation | minor GC | major GC |
| --- | --- | ---: | ---: | ---: |
| create-1k | fgr | 1682.5 KB | 0.84 ms | 0.00 ms |
| create-1k | react | 1887.2 KB | 1.02 ms | 0.00 ms |
| create-1k | react-memo | 2440.6 KB | 1.31 ms | 0.00 ms |
| create-1k | solid | 1337.8 KB | 0.93 ms | 0.00 ms |
| create-10k | fgr | 12427.3 KB | 5.64 ms | 1.50 ms |
| create-10k | react | 16970.0 KB | 5.26 ms | 1.64 ms |
| create-10k | react-memo | 19546.6 KB | 6.46 ms | 1.71 ms |
| create-10k | solid | 10569.5 KB | 3.28 ms | 1.51 ms |
| replace-1k | fgr | 1190.1 KB | 1.00 ms | 0.00 ms |
| replace-1k | react | 1692.3 KB | 1.08 ms | 0.00 ms |
| replace-1k | react-memo | 1997.4 KB | 0.51 ms | 0.00 ms |
| replace-1k | solid | 1093.8 KB | 0.45 ms | 0.00 ms |
| partial-update-10k | fgr | 622.9 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react | 13157.4 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react-memo | 11820.7 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | solid | 1085.8 KB | 0.00 ms | 0.00 ms |
| clear-1k | fgr | 16.0 KB | 0.44 ms | 0.00 ms |
| clear-1k | react | 32.0 KB | 0.37 ms | 0.00 ms |
| clear-1k | react-memo | 16.0 KB | 0.36 ms | 0.00 ms |
| clear-1k | solid | 0.0 KB | 0.00 ms | 0.00 ms |

## Deviations from PLAN.md in this run

- n=25 per cell (plan target n≥50, auto-extension not yet implemented).
- Native CPU profile only; 4x-throttled pass not included in this run.
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
- The solid arm is an idiomatic Solid port (createSignal/For/createSelector), not the shared React source; it is held to the same equivalence gate but sits outside the identical-source control.
