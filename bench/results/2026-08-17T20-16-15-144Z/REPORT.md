# keyed-rows benchmark — 2026-08-17T20:16:15.048Z

Machine: Apple M4 Pro, 14 cores, 48 GB · macOS 26.5.1 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: b21f377902 · React 19.2.8 · samples/cell: 25 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 18.0 KB | 6.1 KB | 1285 ms |
| react | 191.5 KB | 51.7 KB | 793 ms |
| react-memo | 194.0 KB | 52.4 KB | 973 ms |
| solid | 11.2 KB | 4.3 KB | 583 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | solid med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 22.5 (28.9) | 24.1 (27.1) | 24.1 (27.2) | 19.2 (22.7) | 0.93 | [-2.7, -0.9] | 5.0e-4 | fgr faster |
| replace-1k | 22.2 (27.4) | 26.8 (32.0) | 26.1 (30.1) | 20.3 (26.7) | 0.83 | [-7.2, -1.7] | 5.0e-4 | fgr faster |
| partial-update | 12.6 (21.7) | 14.6 (18.1) | 14.2 (17.4) | 13.3 (22.4) | 0.86 | [-3.1, 0.9] | 5.5e-2 | not significant |
| select-row | 11.5 (15.3) | 9.8 (16.4) | 10.0 (14.6) | 13.0 (17.7) | 1.18 | [-2.8, 3.6] | 1.0e+0 | not significant |
| swap-rows | 8.6 (16.6) | 22.7 (27.7) | 23.0 (27.1) | 10.9 (19.5) | 0.38 | [-18.5, -11.1] | 5.0e-4 | fgr faster |
| remove-row | 10.8 (18.0) | 12.9 (16.7) | 10.4 (17.8) | 11.7 (17.9) | 0.84 | [-3.8, 1.5] | 5.1e-1 | not significant |
| append-1k | 23.6 (28.2) | 26.3 (31.1) | 27.0 (32.1) | 20.3 (25.6) | 0.90 | [-3.9, -1.3] | 5.0e-4 | fgr faster |
| clear-1k | 10.8 (15.7) | 9.8 (15.8) | 10.2 (16.1) | 12.4 (20.6) | 1.10 | [-2.5, 5.6] | 1.0e+0 | not significant |
| partial-update-10k | 104 (110) | 118 (128) | 117 (129) | 120 (130) | 0.88 | [-15.8, -13.4] | 5.0e-4 | fgr faster |
| select-row-10k | 3.6 (11.8) | 22.9 (24.9) | 9.9 (11.5) | 4.7 (13.5) | 0.16 | [-20.0, -16.1] | 5.0e-4 | fgr faster |

### fgr vs solid (same statistical machinery, own Holm family)

Solid is an idiomatic port implementing the same gate-verified DOM contract — the identical-source control does not apply to this arm.

| op | fgr/solid | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | --- |
| create-1k | 1.17 | [2.5, 3.9] | 5.0e-4 | solid faster |
| replace-1k | 1.09 | [0.2, 4.7] | 9.4e-2 | not significant |
| partial-update | 0.94 | [-1.8, 2.1] | 1.0e+0 | not significant |
| select-row | 0.89 | [-4.6, 1.4] | 1.0e+0 | not significant |
| swap-rows | 0.79 | [-4.9, 0.9] | 1.0e+0 | not significant |
| remove-row | 0.93 | [-3.0, 1.7] | 1.0e+0 | not significant |
| append-1k | 1.16 | [1.7, 4.6] | 5.0e-4 | solid faster |
| clear-1k | 0.87 | [-5.2, 2.5] | 1.0e+0 | not significant |
| partial-update-10k | 0.86 | [-17.8, -15.8] | 5.0e-4 | fgr faster |
| select-row-10k | 0.76 | [-2.8, 2.6] | 1.0e+0 | not significant |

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
| fgr | 0.72 MiB | 1.56 MiB | 11.84 MiB | 1241 | 75.59 MiB | 1.13 MiB | 1.12 MiB |
| react | 1.12 MiB | 2.08 MiB | 16.36 MiB | 1715 | 84.13 MiB | 2.07 MiB | 1.61 MiB |
| react-memo | 1.12 MiB | 2.35 MiB | 18.89 MiB | 1981 | 84.13 MiB | 1.89 MiB | 1.63 MiB |
| solid | 0.70 MiB | 1.36 MiB | 10.54 MiB | 1105 | 75.59 MiB | 1.01 MiB | 1.27 MiB |

### 20-cycle create/clear turnover slope

| target | created heap slope | cleared heap slope | final cleared total heap | final browser RSS |
| --- | ---: | ---: | ---: | ---: |
| fgr | 4.2 KB/cycle | 3.0 KB/cycle | 1.75 MiB | 257.9 MiB |
| react | 6.7 KB/cycle | 5.3 KB/cycle | 2.50 MiB | 258.0 MiB |
| react-memo | 6.4 KB/cycle | 4.9 KB/cycle | 2.50 MiB | 258.2 MiB |
| solid | 1.3 KB/cycle | 1.1 KB/cycle | 1.75 MiB | 258.3 MiB |

FGR graph after the final clear: 4 owned links, 2 dependency edges, 0 promoted edge arrays, 3 cleanups.

## Sampled allocation and GC during operations

| op | target | sampled allocation | minor GC | major GC |
| --- | --- | ---: | ---: | ---: |
| create-1k | fgr | 1512.6 KB | 1.05 ms | 0.00 ms |
| create-1k | react | 1997.8 KB | 0.93 ms | 0.00 ms |
| create-1k | react-memo | 2235.7 KB | 1.16 ms | 0.00 ms |
| create-1k | solid | 1489.2 KB | 0.89 ms | 0.00 ms |
| create-10k | fgr | 11878.1 KB | 6.44 ms | 2.66 ms |
| create-10k | react | 17160.3 KB | 5.76 ms | 2.43 ms |
| create-10k | react-memo | 18879.8 KB | 6.59 ms | 2.79 ms |
| create-10k | solid | 10945.3 KB | 3.69 ms | 1.81 ms |
| replace-1k | fgr | 1217.7 KB | 0.99 ms | 0.00 ms |
| replace-1k | react | 1507.1 KB | 1.36 ms | 0.00 ms |
| replace-1k | react-memo | 2019.9 KB | 0.55 ms | 0.00 ms |
| replace-1k | solid | 1073.4 KB | 0.67 ms | 0.00 ms |
| partial-update-10k | fgr | 558.7 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react | 13877.6 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react-memo | 12135.7 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | solid | 1213.8 KB | 0.00 ms | 0.00 ms |
| clear-1k | fgr | 0.0 KB | 0.46 ms | 0.00 ms |
| clear-1k | react | 16.2 KB | 0.34 ms | 0.00 ms |
| clear-1k | react-memo | 16.3 KB | 0.31 ms | 0.00 ms |
| clear-1k | solid | 0.0 KB | 0.00 ms | 0.00 ms |

## Deviations from PLAN.md in this run

- n=25 per cell (plan target n≥50, auto-extension not yet implemented).
- Native CPU profile only; 4x-throttled pass not included in this run.
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
- The solid arm is an idiomatic Solid port (createSignal/For/createSelector), not the shared React source; it is held to the same equivalence gate but sits outside the identical-source control.
