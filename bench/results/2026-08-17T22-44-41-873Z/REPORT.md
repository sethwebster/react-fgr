# keyed-rows benchmark — 2026-08-17T22:44:41.813Z

Machine: Apple M4 Pro, 14 cores, 48 GB · macOS 26.5.1 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: 6e4f04a6a5 · React 19.2.8 · samples/cell: 25 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 18.1 KB | 6.2 KB | 490 ms |
| react | 191.5 KB | 51.7 KB | 742 ms |
| react-memo | 194.0 KB | 52.4 KB | 839 ms |
| solid | 11.2 KB | 4.3 KB | 485 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | solid med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 21.4 (23.2) | 23.3 (26.0) | 23.8 (25.9) | 19.4 (21.3) | 0.92 | [-2.8, -1.3] | 5.0e-4 | fgr faster |
| replace-1k | 21.9 (25.9) | 25.9 (28.7) | 25.5 (29.8) | 20.4 (24.8) | 0.84 | [-4.8, -2.7] | 5.0e-4 | fgr faster |
| partial-update | 12.1 (16.3) | 15.0 (17.0) | 13.9 (17.6) | 12.2 (16.1) | 0.81 | [-3.6, -0.8] | 5.0e-4 | fgr faster |
| select-row | 9.3 (14.2) | 10.8 (14.8) | 8.5 (14.6) | 9.4 (17.8) | 0.86 | [-4.7, 2.6] | 4.4e-1 | not significant |
| swap-rows | 11.9 (18.8) | 21.8 (23.9) | 21.0 (22.7) | 12.1 (19.4) | 0.55 | [-12.7, -6.9] | 5.0e-4 | fgr faster |
| remove-row | 11.2 (18.6) | 10.6 (15.2) | 10.0 (15.0) | 12.3 (19.3) | 1.06 | [-0.4, 4.2] | 4.4e-1 | not significant |
| append-1k | 23.2 (27.7) | 27.2 (30.7) | 27.5 (31.2) | 20.4 (26.2) | 0.85 | [-5.5, -2.8] | 5.0e-4 | fgr faster |
| clear-1k | 10.1 (16.7) | 9.4 (17.4) | 9.8 (16.7) | 14.1 (17.7) | 1.08 | [-1.3, 4.1] | 4.4e-1 | not significant |
| partial-update-10k | 103 (107) | 118 (129) | 117 (129) | 120 (134) | 0.87 | [-16.8, -13.2] | 5.0e-4 | fgr faster |
| select-row-10k | 3.4 (13.0) | 22.8 (25.9) | 10.5 (11.7) | 3.5 (10.8) | 0.15 | [-20.1, -18.1] | 5.0e-4 | fgr faster |

### fgr vs solid (same statistical machinery, own Holm family)

Solid is an idiomatic port implementing the same gate-verified DOM contract — the identical-source control does not apply to this arm.

| op | fgr/solid | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | --- |
| create-1k | 1.10 | [1.2, 2.8] | 5.0e-4 | solid faster |
| replace-1k | 1.07 | [0.5, 3.1] | 1.8e-2 | not significant |
| partial-update | 0.99 | [-1.4, 1.7] | 1.0e+0 | not significant |
| select-row | 0.99 | [-5.3, 2.0] | 1.0e+0 | not significant |
| swap-rows | 0.99 | [-3.9, 3.7] | 1.0e+0 | not significant |
| remove-row | 0.91 | [-2.5, 3.2] | 1.0e+0 | not significant |
| append-1k | 1.13 | [-0.7, 3.2] | 6.8e-2 | not significant |
| clear-1k | 0.72 | [-5.9, 0.9] | 6.8e-1 | not significant |
| partial-update-10k | 0.86 | [-18.6, -14.5] | 5.0e-4 | fgr faster |
| select-row-10k | 0.97 | [-1.1, 0.8] | 1.0e+0 | not significant |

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
| react | 1.12 MiB | 2.08 MiB | 16.36 MiB | 1715 | 84.14 MiB | 1.86 MiB | 1.61 MiB |
| react-memo | 1.12 MiB | 2.35 MiB | 18.89 MiB | 1981 | 84.13 MiB | 2.12 MiB | 1.63 MiB |
| solid | 0.70 MiB | 1.36 MiB | 10.54 MiB | 1105 | 75.59 MiB | 1.01 MiB | 1.27 MiB |

### 20-cycle create/clear turnover slope

| target | created heap slope | cleared heap slope | final cleared total heap | final browser RSS |
| --- | ---: | ---: | ---: | ---: |
| fgr | 3.9 KB/cycle | 2.4 KB/cycle | 2.00 MiB | 259.5 MiB |
| react | 6.4 KB/cycle | 5.0 KB/cycle | 2.50 MiB | 259.6 MiB |
| react-memo | 6.6 KB/cycle | 5.2 KB/cycle | 2.50 MiB | 259.7 MiB |
| solid | 1.3 KB/cycle | 1.1 KB/cycle | 1.75 MiB | 259.9 MiB |

FGR graph after the final clear: 4 owned links, 2 dependency edges, 0 promoted edge arrays, 3 cleanups.

## Sampled allocation and GC during operations

| op | target | sampled allocation | minor GC | major GC |
| --- | --- | ---: | ---: | ---: |
| create-1k | fgr | 1491.5 KB | 0.85 ms | 0.00 ms |
| create-1k | react | 1977.9 KB | 1.05 ms | 0.00 ms |
| create-1k | react-memo | 2230.9 KB | 1.48 ms | 0.00 ms |
| create-1k | solid | 1190.6 KB | 1.08 ms | 0.00 ms |
| create-10k | fgr | 11774.3 KB | 6.43 ms | 2.12 ms |
| create-10k | react | 17294.6 KB | 5.71 ms | 2.31 ms |
| create-10k | react-memo | 19441.5 KB | 6.68 ms | 2.03 ms |
| create-10k | solid | 10500.0 KB | 3.43 ms | 1.78 ms |
| replace-1k | fgr | 1177.7 KB | 1.16 ms | 0.00 ms |
| replace-1k | react | 1731.2 KB | 1.05 ms | 0.00 ms |
| replace-1k | react-memo | 1939.7 KB | 0.99 ms | 0.00 ms |
| replace-1k | solid | 948.9 KB | 0.73 ms | 0.00 ms |
| partial-update-10k | fgr | 574.5 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react | 13938.4 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react-memo | 12277.4 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | solid | 1198.0 KB | 0.00 ms | 0.00 ms |
| clear-1k | fgr | 16.0 KB | 0.43 ms | 0.00 ms |
| clear-1k | react | 16.0 KB | 0.35 ms | 0.00 ms |
| clear-1k | react-memo | 16.1 KB | 0.44 ms | 0.00 ms |
| clear-1k | solid | 16.0 KB | 0.00 ms | 0.00 ms |

## Deviations from PLAN.md in this run

- n=25 per cell (plan target n≥50, auto-extension not yet implemented).
- Native CPU profile only; 4x-throttled pass not included in this run.
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
- The solid arm is an idiomatic Solid port (createSignal/For/createSelector), not the shared React source; it is held to the same equivalence gate but sits outside the identical-source control.
- stage 4 on dispatch worker claremont-mac-mini, load average 3.91 on 14 cores
