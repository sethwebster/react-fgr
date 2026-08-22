# keyed-rows benchmark — 2026-08-22T14:56:50.358Z

Machine: Apple M4 Pro, 14 cores, 48 GB · macOS 26.5.1 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: fece37dd33 · React 19.2.8 · samples/cell: 25 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 19.7 KB | 6.8 KB | 938 ms |
| react | 191.5 KB | 51.7 KB | 593 ms |
| react-memo | 194.0 KB | 52.4 KB | 735 ms |
| solid | 11.2 KB | 4.3 KB | 429 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | solid med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 27.6 (28.7) | 26.7 (30.1) | 24.1 (30.6) | 22.5 (25.9) | 1.03 | [-8.8, 3.1] | 9.7e-2 | not significant |
| replace-1k | 25.2 (28.9) | 26.9 (32.0) | 28.0 (33.2) | 20.6 (25.5) | 0.94 | [-8.4, 1.7] | 1.0e-2 | not significant |
| partial-update | 14.9 (18.7) | 16.4 (18.6) | 16.5 (18.3) | 15.7 (18.6) | 0.91 | [-2.4, 0.4] | 2.6e-1 | not significant |
| select-row | 11.6 (17.9) | 8.5 (14.9) | 9.1 (17.5) | 11.9 (18.6) | 1.38 | [-2.7, 7.7] | 8.7e-1 | not significant |
| swap-rows | 9.5 (17.5) | 25.5 (28.7) | 25.4 (27.8) | 13.3 (18.3) | 0.37 | [-19.4, -9.2] | 5.0e-4 | fgr faster |
| remove-row | 8.4 (17.9) | 11.8 (18.0) | 11.4 (16.5) | 8.4 (17.8) | 0.71 | [-5.2, -0.9] | 9.0e-3 | fgr faster |
| append-1k | 20.8 (28.5) | 26.3 (32.5) | 29.3 (31.8) | 21.3 (27.6) | 0.79 | [-9.9, -0.4] | 1.0e-3 | fgr faster |
| clear-1k | 12.4 (17.2) | 12.9 (18.4) | 12.0 (16.6) | 12.3 (18.9) | 0.96 | [-3.9, 3.6] | 8.7e-1 | not significant |
| partial-update-10k | 92.0 (95.3) | 105 (108) | 104 (108) | 105 (109) | 0.87 | [-14.9, -11.1] | 5.0e-4 | fgr faster |
| select-row-10k | 4.5 (11.7) | 20.4 (21.2) | 8.3 (8.9) | 3.5 (7.5) | 0.22 | [-18.2, -14.2] | 5.0e-4 | fgr faster |

### fgr vs solid (same statistical machinery, own Holm family)

Solid is an idiomatic port implementing the same gate-verified DOM contract — the identical-source control does not apply to this arm.

| op | fgr/solid | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | --- |
| create-1k | 1.22 | [-4.9, 8.6] | 8.0e-2 | not significant |
| replace-1k | 1.22 | [-1.5, 7.3] | 4.0e-2 | not significant |
| partial-update | 0.95 | [-1.8, 0.9] | 1.0e+0 | not significant |
| select-row | 0.98 | [-6.1, 4.4] | 1.0e+0 | not significant |
| swap-rows | 0.71 | [-6.4, 0.6] | 3.4e-1 | not significant |
| remove-row | 1.00 | [-5.6, 2.7] | 1.0e+0 | not significant |
| append-1k | 0.98 | [-4.3, 5.7] | 1.0e+0 | not significant |
| clear-1k | 1.01 | [-3.8, 3.3] | 1.0e+0 | not significant |
| partial-update-10k | 0.87 | [-15.4, -11.3] | 5.0e-4 | fgr faster |
| select-row-10k | 1.28 | [-2.7, 2.6] | 1.0e+0 | not significant |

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
| fgr | 0.72 MiB | 1.57 MiB | 11.78 MiB | 1235 | 75.59 MiB | 1.15 MiB | 1.13 MiB |
| react | 1.12 MiB | 2.08 MiB | 16.36 MiB | 1715 | 84.13 MiB | 1.86 MiB | 1.61 MiB |
| react-memo | 1.12 MiB | 2.35 MiB | 18.89 MiB | 1981 | 84.13 MiB | 1.89 MiB | 1.63 MiB |
| solid | 0.70 MiB | 1.36 MiB | 10.54 MiB | 1105 | 75.59 MiB | 1.01 MiB | 1.27 MiB |

### 20-cycle create/clear turnover slope

| target | created heap slope | cleared heap slope | final cleared total heap | final browser RSS |
| --- | ---: | ---: | ---: | ---: |
| fgr | 3.8 KB/cycle | 3.1 KB/cycle | 1.75 MiB | 253.8 MiB |
| react | 6.8 KB/cycle | 5.5 KB/cycle | 2.50 MiB | 253.9 MiB |
| react-memo | 6.7 KB/cycle | 5.3 KB/cycle | 2.50 MiB | 254.0 MiB |
| solid | 1.3 KB/cycle | 1.1 KB/cycle | 1.75 MiB | 254.1 MiB |

FGR graph after the final clear: 4 owned links, 2 dependency edges, 0 promoted edge arrays, 3 cleanups.

## Sampled allocation and GC during operations

| op | target | sampled allocation | minor GC | major GC |
| --- | --- | ---: | ---: | ---: |
| create-1k | fgr | 1680.1 KB | 1.39 ms | 0.00 ms |
| create-1k | react | 2069.6 KB | 1.38 ms | 0.00 ms |
| create-1k | react-memo | 2187.6 KB | 0.95 ms | 0.00 ms |
| create-1k | solid | 1419.6 KB | 0.85 ms | 0.00 ms |
| create-10k | fgr | 11680.8 KB | 6.09 ms | 1.74 ms |
| create-10k | react | 17283.1 KB | 6.61 ms | 1.88 ms |
| create-10k | react-memo | 19051.0 KB | 5.35 ms | 1.90 ms |
| create-10k | solid | 10674.1 KB | 3.19 ms | 1.77 ms |
| replace-1k | fgr | 1133.9 KB | 1.39 ms | 0.00 ms |
| replace-1k | react | 1574.7 KB | 1.41 ms | 0.00 ms |
| replace-1k | react-memo | 1963.4 KB | 0.53 ms | 0.00 ms |
| replace-1k | solid | 1113.1 KB | 0.42 ms | 0.00 ms |
| partial-update-10k | fgr | 734.9 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react | 13799.3 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react-memo | 11946.7 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | solid | 1182.0 KB | 0.00 ms | 0.00 ms |
| clear-1k | fgr | 0.0 KB | 0.33 ms | 0.00 ms |
| clear-1k | react | 20.9 KB | 0.41 ms | 0.00 ms |
| clear-1k | react-memo | 16.0 KB | 0.30 ms | 0.00 ms |
| clear-1k | solid | 0.0 KB | 0.00 ms | 0.00 ms |

## Deviations from PLAN.md in this run

- n=25 per cell (plan target n≥50, auto-extension not yet implemented).
- Native CPU profile only; 4x-throttled pass not included in this run.
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
- The solid arm is an idiomatic Solid port (createSignal/For/createSelector), not the shared React source; it is held to the same equivalence gate but sits outside the identical-source control.
- dispatch claremont-mac-mini M4 Pro direct tmux (unsandboxed, node 24); load at start: 4.98 3.65 3.79
