# keyed-rows benchmark — 2026-08-16T22:14:08.054Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: f007feace8 · React 19.2.8 · samples/cell: 25 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 17.6 KB | 5.9 KB | 396 ms |
| react | 191.5 KB | 51.7 KB | 553 ms |
| react-memo | 194.0 KB | 52.4 KB | 652 ms |
| solid | 11.2 KB | 4.3 KB | 380 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | solid med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 17.0 (25.6) | 26.1 (28.4) | 23.3 (28.6) | 16.2 (23.5) | 0.65 | [-10.8, -4.5] | 5.0e-4 | fgr faster |
| replace-1k | 20.7 (26.0) | 20.9 (28.6) | 22.2 (27.5) | 17.6 (23.3) | 0.99 | [-6.6, 3.6] | 2.3e-1 | not significant |
| partial-update | 16.5 (18.3) | 15.7 (18.4) | 16.1 (18.0) | 15.6 (18.0) | 1.05 | [-0.7, 1.6] | 6.3e-1 | not significant |
| select-row | 14.4 (16.0) | 15.4 (17.2) | 14.6 (16.7) | 13.5 (16.3) | 0.93 | [-2.6, 1.6] | 6.2e-1 | not significant |
| swap-rows | 15.7 (17.5) | 21.7 (24.2) | 17.5 (23.7) | 15.4 (17.7) | 0.72 | [-7.7, -1.5] | 5.0e-4 | fgr faster |
| remove-row | 14.9 (17.8) | 15.7 (17.6) | 14.8 (17.0) | 14.4 (17.3) | 0.95 | [-2.3, 0.4] | 6.3e-1 | not significant |
| append-1k | 18.3 (26.0) | 21.4 (28.3) | 21.4 (29.2) | 18.8 (23.3) | 0.85 | [-6.9, 1.0] | 5.1e-3 | not significant |
| clear-1k | 14.4 (17.4) | 15.1 (17.0) | 16.0 (17.4) | 14.6 (17.0) | 0.95 | [-2.4, 0.9] | 6.3e-1 | not significant |
| partial-update-10k | 78.7 (81.4) | 90.3 (92.5) | 89.8 (92.5) | 89.6 (93.9) | 0.87 | [-12.9, -10.9] | 5.0e-4 | fgr faster |
| select-row-10k | 9.2 (10.9) | 17.4 (18.7) | 8.9 (10.9) | 10.2 (12.2) | 0.53 | [-9.3, -7.3] | 5.0e-4 | fgr faster |

### fgr vs solid (same statistical machinery, own Holm family)

Solid is an idiomatic port implementing the same gate-verified DOM contract — the identical-source control does not apply to this arm.

| op | fgr/solid | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | --- |
| create-1k | 1.05 | [-1.0, 1.5] | 1.6e-1 | not significant |
| replace-1k | 1.17 | [-1.4, 6.7] | 2.1e-1 | not significant |
| partial-update | 1.06 | [-0.7, 2.2] | 8.8e-1 | not significant |
| select-row | 1.07 | [-1.2, 2.3] | 1.0e+0 | not significant |
| swap-rows | 1.02 | [-0.3, 1.3] | 1.0e+0 | not significant |
| remove-row | 1.04 | [-1.2, 1.5] | 1.0e+0 | not significant |
| append-1k | 0.97 | [-2.8, 3.9] | 1.0e+0 | not significant |
| clear-1k | 0.99 | [-1.8, 0.9] | 1.0e+0 | not significant |
| partial-update-10k | 0.88 | [-11.7, -9.9] | 5.0e-4 | fgr faster |
| select-row-10k | 0.91 | [-2.4, 0.5] | 5.4e-1 | not significant |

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
| fgr | 0.71 MiB | 1.56 MiB | 11.76 MiB | 1234 | 75.59 MiB | 1.13 MiB | 1.11 MiB |
| react | 1.12 MiB | 2.08 MiB | 16.36 MiB | 1715 | 84.13 MiB | 1.86 MiB | 1.61 MiB |
| react-memo | 1.12 MiB | 2.35 MiB | 18.89 MiB | 1981 | 84.13 MiB | 1.89 MiB | 1.63 MiB |
| solid | 0.70 MiB | 1.36 MiB | 10.54 MiB | 1105 | 75.59 MiB | 1.01 MiB | 1.27 MiB |

### 20-cycle create/clear turnover slope

| target | created heap slope | cleared heap slope | final cleared total heap | final browser RSS |
| --- | ---: | ---: | ---: | ---: |
| fgr | 3.4 KB/cycle | 2.7 KB/cycle | 1.75 MiB | 271.9 MiB |
| react | 6.6 KB/cycle | 5.3 KB/cycle | 2.50 MiB | 272.7 MiB |
| react-memo | 6.4 KB/cycle | 5.0 KB/cycle | 2.50 MiB | 272.8 MiB |
| solid | 1.3 KB/cycle | 1.0 KB/cycle | 1.75 MiB | 272.9 MiB |

FGR graph after the final clear: 4 owned links, 2 dependency edges, 0 promoted edge arrays, 3 cleanups.

## Sampled allocation and GC during operations

| op | target | sampled allocation | minor GC | major GC |
| --- | --- | ---: | ---: | ---: |
| create-1k | fgr | 1398.2 KB | 1.34 ms | 0.00 ms |
| create-1k | react | 2055.3 KB | 0.88 ms | 0.00 ms |
| create-1k | react-memo | 1963.3 KB | 1.48 ms | 0.00 ms |
| create-1k | solid | 1442.6 KB | 1.48 ms | 0.00 ms |
| create-10k | fgr | 12180.0 KB | 6.66 ms | 1.55 ms |
| create-10k | react | 16815.3 KB | 5.69 ms | 1.61 ms |
| create-10k | react-memo | 19744.8 KB | 5.78 ms | 1.65 ms |
| create-10k | solid | 10848.3 KB | 3.55 ms | 1.47 ms |
| replace-1k | fgr | 1194.7 KB | 0.95 ms | 0.00 ms |
| replace-1k | react | 1811.7 KB | 1.55 ms | 0.00 ms |
| replace-1k | react-memo | 1879.1 KB | 0.78 ms | 0.00 ms |
| replace-1k | solid | 1141.2 KB | 0.46 ms | 0.00 ms |
| partial-update-10k | fgr | 623.9 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react | 13743.5 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react-memo | 11904.9 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | solid | 1261.9 KB | 0.00 ms | 0.00 ms |
| clear-1k | fgr | 0.0 KB | 0.44 ms | 0.00 ms |
| clear-1k | react | 32.1 KB | 0.34 ms | 0.00 ms |
| clear-1k | react-memo | 20.9 KB | 1.17 ms | 0.00 ms |
| clear-1k | solid | 16.0 KB | 0.00 ms | 0.00 ms |

## Deviations from PLAN.md in this run

- n=25 per cell (plan target n≥50, auto-extension not yet implemented).
- Native CPU profile only; 4x-throttled pass not included in this run.
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
- The solid arm is an idiomatic Solid port (createSignal/For/createSelector), not the shared React source; it is held to the same equivalence gate but sits outside the identical-source control.
