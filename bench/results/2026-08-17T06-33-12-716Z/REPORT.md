# keyed-rows benchmark — 2026-08-17T06:33:12.664Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: d2412bf22a · React 19.2.8 · samples/cell: 25 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 17.6 KB | 5.9 KB | 430 ms |
| react | 191.5 KB | 51.7 KB | 598 ms |
| react-memo | 194.0 KB | 52.4 KB | 667 ms |
| solid | 11.2 KB | 4.3 KB | 401 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | solid med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 18.9 (23.9) | 21.4 (26.1) | 22.3 (26.6) | 17.1 (20.0) | 0.88 | [-4.0, -0.1] | 6.2e-3 | fgr faster |
| replace-1k | 17.8 (22.9) | 21.0 (28.1) | 20.8 (23.0) | 17.1 (20.6) | 0.85 | [-4.8, -1.2] | 9.0e-4 | fgr faster |
| partial-update | 16.3 (18.4) | 16.4 (18.2) | 16.2 (17.9) | 16.3 (18.7) | 1.00 | [-7.1, 0.9] | 1.0e+0 | not significant |
| select-row | 14.8 (16.4) | 14.9 (16.4) | 14.9 (16.2) | 14.9 (17.0) | 0.99 | [-0.9, 1.2] | 1.0e+0 | not significant |
| swap-rows | 16.0 (18.0) | 18.0 (22.8) | 17.6 (21.4) | 16.9 (18.5) | 0.89 | [-4.5, -1.1] | 5.0e-4 | fgr faster |
| remove-row | 15.6 (17.5) | 15.9 (17.6) | 15.0 (16.9) | 15.5 (17.1) | 0.98 | [-1.6, 1.5] | 1.0e+0 | not significant |
| append-1k | 18.0 (20.2) | 21.6 (27.3) | 23.0 (26.9) | 17.5 (21.4) | 0.83 | [-4.3, -2.9] | 5.0e-4 | fgr faster |
| clear-1k | 15.9 (17.0) | 15.3 (17.4) | 15.5 (17.3) | 15.2 (17.6) | 1.04 | [-0.5, 1.3] | 1.0e+0 | not significant |
| partial-update-10k | 80.7 (83.6) | 92.2 (95.9) | 90.9 (95.8) | 92.3 (94.9) | 0.88 | [-13.4, -10.7] | 5.0e-4 | fgr faster |
| select-row-10k | 9.7 (11.3) | 18.3 (19.7) | 9.6 (11.8) | 10.3 (12.2) | 0.53 | [-9.2, -7.8] | 5.0e-4 | fgr faster |

### fgr vs solid (same statistical machinery, own Holm family)

Solid is an idiomatic port implementing the same gate-verified DOM contract — the identical-source control does not apply to this arm.

| op | fgr/solid | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | --- |
| create-1k | 1.10 | [-0.4, 4.4] | 2.4e-2 | not significant |
| replace-1k | 1.04 | [-1.4, 2.5] | 9.6e-2 | not significant |
| partial-update | 1.00 | [-6.7, 1.2] | 7.8e-1 | not significant |
| select-row | 1.00 | [-1.1, 1.8] | 1.0e+0 | not significant |
| swap-rows | 0.95 | [-2.5, 0.5] | 7.8e-1 | not significant |
| remove-row | 1.01 | [-1.3, 1.3] | 1.0e+0 | not significant |
| append-1k | 1.03 | [-0.5, 1.1] | 7.5e-1 | not significant |
| clear-1k | 1.04 | [-0.1, 1.7] | 7.8e-1 | not significant |
| partial-update-10k | 0.87 | [-13.2, -10.0] | 5.0e-4 | fgr faster |
| select-row-10k | 0.94 | [-1.4, 0.3] | 7.8e-1 | not significant |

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
| react | 1.12 MiB | 2.08 MiB | 16.36 MiB | 1715 | 84.13 MiB | 1.86 MiB | 1.61 MiB |
| react-memo | 1.12 MiB | 2.35 MiB | 18.89 MiB | 1981 | 84.13 MiB | 1.89 MiB | 1.63 MiB |
| solid | 0.70 MiB | 1.36 MiB | 10.54 MiB | 1105 | 75.59 MiB | 1.01 MiB | 1.27 MiB |

### 20-cycle create/clear turnover slope

| target | created heap slope | cleared heap slope | final cleared total heap | final browser RSS |
| --- | ---: | ---: | ---: | ---: |
| fgr | 3.9 KB/cycle | 3.0 KB/cycle | 1.75 MiB | 267.4 MiB |
| react | 6.6 KB/cycle | 5.3 KB/cycle | 2.50 MiB | 267.5 MiB |
| react-memo | 6.4 KB/cycle | 5.0 KB/cycle | 2.50 MiB | 268.2 MiB |
| solid | 1.3 KB/cycle | 1.0 KB/cycle | 1.75 MiB | 268.3 MiB |

FGR graph after the final clear: 4 owned links, 2 dependency edges, 0 promoted edge arrays, 3 cleanups.

## Sampled allocation and GC during operations

| op | target | sampled allocation | minor GC | major GC |
| --- | --- | ---: | ---: | ---: |
| create-1k | fgr | 1729.3 KB | 0.92 ms | 0.00 ms |
| create-1k | react | 1981.8 KB | 0.88 ms | 0.00 ms |
| create-1k | react-memo | 2402.1 KB | 1.30 ms | 0.00 ms |
| create-1k | solid | 1338.1 KB | 1.02 ms | 0.00 ms |
| create-10k | fgr | 11128.0 KB | 5.20 ms | 1.49 ms |
| create-10k | react | 15848.4 KB | 6.43 ms | 1.64 ms |
| create-10k | react-memo | 18908.5 KB | 5.02 ms | 1.68 ms |
| create-10k | solid | 10838.0 KB | 3.07 ms | 1.53 ms |
| replace-1k | fgr | 1205.9 KB | 1.00 ms | 0.00 ms |
| replace-1k | react | 1780.0 KB | 1.00 ms | 0.00 ms |
| replace-1k | react-memo | 1892.2 KB | 0.73 ms | 0.00 ms |
| replace-1k | solid | 1061.5 KB | 0.51 ms | 0.00 ms |
| partial-update-10k | fgr | 526.6 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react | 13906.8 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react-memo | 12848.7 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | solid | 1165.6 KB | 0.00 ms | 0.00 ms |
| clear-1k | fgr | 16.0 KB | 0.56 ms | 0.00 ms |
| clear-1k | react | 16.0 KB | 0.40 ms | 0.00 ms |
| clear-1k | react-memo | 32.2 KB | 0.41 ms | 0.00 ms |
| clear-1k | solid | 0.0 KB | 0.00 ms | 0.00 ms |

## Deviations from PLAN.md in this run

- n=25 per cell (plan target n≥50, auto-extension not yet implemented).
- Native CPU profile only; 4x-throttled pass not included in this run.
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
- The solid arm is an idiomatic Solid port (createSignal/For/createSelector), not the shared React source; it is held to the same equivalence gate but sits outside the identical-source control.
