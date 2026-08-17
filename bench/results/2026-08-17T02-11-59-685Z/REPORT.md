# keyed-rows benchmark — 2026-08-17T02:11:59.613Z

Machine: Apple M4 Pro, 14 cores, 48 GB · macOS 26.5.1 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: b4c17075f2 · React 19.2.8 · samples/cell: 25 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 17.6 KB | 5.9 KB | 672 ms |
| react | 191.5 KB | 51.7 KB | 799 ms |
| react-memo | 194.0 KB | 52.4 KB | 986 ms |
| solid | 11.2 KB | 4.3 KB | 598 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | solid med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 21.3 (23.8) | 23.5 (25.7) | 24.1 (25.9) | 18.8 (22.0) | 0.91 | [-3.6, -1.8] | 5.0e-4 | fgr faster |
| replace-1k | 25.2 (29.0) | 30.5 (32.7) | 30.6 (33.0) | 21.7 (26.5) | 0.83 | [-9.6, -0.2] | 1.0e-3 | fgr faster |
| partial-update | 12.2 (18.1) | 14.1 (18.5) | 14.5 (19.8) | 12.2 (19.4) | 0.86 | [-3.5, -0.7] | 1.0e-2 | fgr faster |
| select-row | 10.0 (17.3) | 11.5 (19.4) | 9.4 (15.8) | 9.4 (18.1) | 0.87 | [-5.5, 0.7] | 3.3e-1 | not significant |
| swap-rows | 11.5 (20.6) | 22.8 (28.4) | 21.1 (27.9) | 11.1 (15.8) | 0.50 | [-14.0, -8.7] | 5.0e-4 | fgr faster |
| remove-row | 11.1 (17.0) | 11.4 (23.8) | 11.6 (19.5) | 11.6 (17.8) | 0.98 | [-3.0, 1.1] | 3.3e-1 | not significant |
| append-1k | 22.2 (25.0) | 26.8 (30.1) | 28.0 (30.9) | 20.2 (25.3) | 0.83 | [-6.4, -3.7] | 5.0e-4 | fgr faster |
| clear-1k | 12.1 (19.7) | 10.0 (16.5) | 10.3 (16.4) | 12.2 (15.9) | 1.21 | [-2.5, 4.9] | 3.3e-1 | not significant |
| partial-update-10k | 103 (111) | 118 (120) | 117 (127) | 119 (127) | 0.87 | [-16.0, -13.4] | 5.0e-4 | fgr faster |
| select-row-10k | 3.1 (13.4) | 22.6 (23.7) | 10.7 (12.9) | 3.7 (12.4) | 0.14 | [-20.4, -17.8] | 5.0e-4 | fgr faster |

### fgr vs solid (same statistical machinery, own Holm family)

Solid is an idiomatic port implementing the same gate-verified DOM contract — the identical-source control does not apply to this arm.

| op | fgr/solid | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | --- |
| create-1k | 1.13 | [1.8, 3.0] | 5.0e-4 | solid faster |
| replace-1k | 1.16 | [-2.6, 6.6] | 1.9e-1 | not significant |
| partial-update | 1.00 | [-1.2, 1.6] | 1.0e+0 | not significant |
| select-row | 1.06 | [-3.9, 2.2] | 1.0e+0 | not significant |
| swap-rows | 1.04 | [-2.5, 4.6] | 1.0e+0 | not significant |
| remove-row | 0.96 | [-4.2, 2.9] | 1.0e+0 | not significant |
| append-1k | 1.10 | [0.5, 2.5] | 1.4e-2 | not significant |
| clear-1k | 0.99 | [-2.7, 2.4] | 1.0e+0 | not significant |
| partial-update-10k | 0.87 | [-16.7, -14.7] | 5.0e-4 | fgr faster |
| select-row-10k | 0.84 | [-1.9, 1.0] | 8.2e-1 | not significant |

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
| react | 1.12 MiB | 2.08 MiB | 16.36 MiB | 1715 | 84.13 MiB | 2.13 MiB | 1.61 MiB |
| react-memo | 1.12 MiB | 2.35 MiB | 18.89 MiB | 1981 | 84.13 MiB | 1.89 MiB | 1.63 MiB |
| solid | 0.70 MiB | 1.36 MiB | 10.54 MiB | 1105 | 75.59 MiB | 1.01 MiB | 1.27 MiB |

### 20-cycle create/clear turnover slope

| target | created heap slope | cleared heap slope | final cleared total heap | final browser RSS |
| --- | ---: | ---: | ---: | ---: |
| fgr | 3.4 KB/cycle | 2.5 KB/cycle | 1.75 MiB | 258.6 MiB |
| react | 6.9 KB/cycle | 5.6 KB/cycle | 2.50 MiB | 258.7 MiB |
| react-memo | 6.2 KB/cycle | 4.8 KB/cycle | 3.00 MiB | 258.8 MiB |
| solid | 1.3 KB/cycle | 1.0 KB/cycle | 1.75 MiB | 258.9 MiB |

FGR graph after the final clear: 4 owned links, 2 dependency edges, 0 promoted edge arrays, 3 cleanups.

## Sampled allocation and GC during operations

| op | target | sampled allocation | minor GC | major GC |
| --- | --- | ---: | ---: | ---: |
| create-1k | fgr | 1477.0 KB | 1.06 ms | 0.00 ms |
| create-1k | react | 2032.3 KB | 1.10 ms | 0.00 ms |
| create-1k | react-memo | 2293.5 KB | 1.78 ms | 0.00 ms |
| create-1k | solid | 1624.2 KB | 1.04 ms | 0.00 ms |
| create-10k | fgr | 12008.6 KB | 5.54 ms | 2.10 ms |
| create-10k | react | 16471.9 KB | 5.95 ms | 2.33 ms |
| create-10k | react-memo | 19907.7 KB | 5.89 ms | 1.89 ms |
| create-10k | solid | 10278.9 KB | 3.28 ms | 1.79 ms |
| replace-1k | fgr | 1194.0 KB | 1.00 ms | 0.00 ms |
| replace-1k | react | 1559.9 KB | 0.99 ms | 0.00 ms |
| replace-1k | react-memo | 2044.7 KB | 1.04 ms | 0.00 ms |
| replace-1k | solid | 1101.4 KB | 0.41 ms | 0.00 ms |
| partial-update-10k | fgr | 590.6 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react | 13489.3 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react-memo | 12096.0 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | solid | 1166.0 KB | 0.00 ms | 0.00 ms |
| clear-1k | fgr | 0.0 KB | 0.44 ms | 0.00 ms |
| clear-1k | react | 32.3 KB | 0.53 ms | 0.00 ms |
| clear-1k | react-memo | 16.0 KB | 0.35 ms | 0.00 ms |
| clear-1k | solid | 0.0 KB | 0.00 ms | 0.00 ms |

## Deviations from PLAN.md in this run

- n=25 per cell (plan target n≥50, auto-extension not yet implemented).
- Native CPU profile only; 4x-throttled pass not included in this run.
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
- The solid arm is an idiomatic Solid port (createSignal/For/createSelector), not the shared React source; it is held to the same equivalence gate but sits outside the identical-source control.
