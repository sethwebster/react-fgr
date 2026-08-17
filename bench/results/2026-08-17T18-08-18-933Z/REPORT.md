# keyed-rows benchmark — 2026-08-17T18:08:18.867Z

Machine: Apple M5 Max, 18 cores, 128 GB · macOS 26.5.2 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: 9a8593f813 (dirty tree) · React 19.2.8 · samples/cell: 25 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 18.0 KB | 6.1 KB | 458 ms |
| react | 191.5 KB | 51.7 KB | 636 ms |
| react-memo | 194.0 KB | 52.4 KB | 711 ms |
| solid | 11.2 KB | 4.3 KB | 443 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | solid med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 18.5 (24.7) | 22.5 (28.5) | 22.3 (27.5) | 17.1 (24.1) | 0.82 | [-7.4, -2.0] | 5.0e-4 | fgr faster |
| replace-1k | 19.9 (26.7) | 22.8 (33.7) | 22.1 (31.8) | 17.8 (24.4) | 0.87 | [-4.8, -1.0] | 2.0e-3 | fgr faster |
| partial-update | 16.8 (18.2) | 15.5 (17.3) | 16.0 (17.5) | 15.9 (18.0) | 1.08 | [-0.5, 2.9] | 4.9e-1 | not significant |
| select-row | 15.2 (16.3) | 14.6 (16.0) | 14.4 (16.0) | 14.9 (16.5) | 1.04 | [-1.2, 1.4] | 1.0e+0 | not significant |
| swap-rows | 16.6 (17.9) | 18.8 (22.7) | 18.2 (22.1) | 15.2 (17.4) | 0.88 | [-3.9, -1.3] | 5.0e-4 | fgr faster |
| remove-row | 13.4 (16.6) | 9.4 (16.4) | 14.8 (16.2) | 15.0 (16.5) | 1.43 | [-10.3, 6.5] | 6.8e-1 | not significant |
| append-1k | 19.6 (20.9) | 23.4 (25.7) | 22.9 (25.7) | 18.1 (20.2) | 0.84 | [-4.2, -3.3] | 5.0e-4 | fgr faster |
| clear-1k | 15.3 (16.7) | 15.6 (16.8) | 15.0 (16.5) | 14.6 (16.6) | 0.98 | [-4.4, 2.2] | 1.0e+0 | not significant |
| partial-update-10k | 86.0 (90.9) | 98.1 (103) | 96.7 (102) | 99.7 (105) | 0.88 | [-13.7, -9.4] | 5.0e-4 | fgr faster |
| select-row-10k | 8.3 (10.7) | 21.3 (24.0) | 9.6 (11.1) | 7.5 (11.0) | 0.39 | [-14.8, -11.4] | 5.0e-4 | fgr faster |

### fgr vs solid (same statistical machinery, own Holm family)

Solid is an idiomatic port implementing the same gate-verified DOM contract — the identical-source control does not apply to this arm.

| op | fgr/solid | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | --- |
| create-1k | 1.08 | [0.8, 2.5] | 2.8e-3 | solid faster |
| replace-1k | 1.12 | [-0.6, 4.0] | 5.6e-2 | not significant |
| partial-update | 1.05 | [-0.9, 4.9] | 1.0e+0 | not significant |
| select-row | 1.02 | [-1.5, 1.3] | 1.0e+0 | not significant |
| swap-rows | 1.09 | [-0.7, 14.0] | 3.3e-1 | not significant |
| remove-row | 0.89 | [-10.6, 10.5] | 1.0e+0 | not significant |
| append-1k | 1.08 | [1.2, 1.9] | 5.0e-4 | solid faster |
| clear-1k | 1.05 | [-2.9, 9.0] | 1.0e+0 | not significant |
| partial-update-10k | 0.86 | [-15.5, -11.5] | 5.0e-4 | fgr faster |
| select-row-10k | 1.11 | [-1.0, 2.2] | 1.0e+0 | not significant |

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
| react | 1.12 MiB | 2.08 MiB | 16.36 MiB | 1715 | 84.13 MiB | 1.87 MiB | 1.61 MiB |
| react-memo | 1.12 MiB | 2.35 MiB | 18.89 MiB | 1981 | 84.13 MiB | 1.95 MiB | 1.63 MiB |
| solid | 0.70 MiB | 1.36 MiB | 10.54 MiB | 1105 | 75.59 MiB | 1.01 MiB | 1.27 MiB |

### 20-cycle create/clear turnover slope

| target | created heap slope | cleared heap slope | final cleared total heap | final browser RSS |
| --- | ---: | ---: | ---: | ---: |
| fgr | 4.0 KB/cycle | 2.6 KB/cycle | 1.75 MiB | 262.9 MiB |
| react | 7.0 KB/cycle | 5.7 KB/cycle | 2.50 MiB | 263.6 MiB |
| react-memo | 6.4 KB/cycle | 5.0 KB/cycle | 2.75 MiB | 263.7 MiB |
| solid | 1.3 KB/cycle | 1.0 KB/cycle | 1.75 MiB | 263.8 MiB |

FGR graph after the final clear: 4 owned links, 2 dependency edges, 0 promoted edge arrays, 3 cleanups.

## Sampled allocation and GC during operations

| op | target | sampled allocation | minor GC | major GC |
| --- | --- | ---: | ---: | ---: |
| create-1k | fgr | 1508.5 KB | 1.08 ms | 0.00 ms |
| create-1k | react | 2075.1 KB | 1.30 ms | 0.00 ms |
| create-1k | react-memo | 2395.8 KB | 1.29 ms | 0.00 ms |
| create-1k | solid | 1414.2 KB | 1.10 ms | 0.00 ms |
| create-10k | fgr | 12028.4 KB | 6.20 ms | 2.21 ms |
| create-10k | react | 16960.1 KB | 6.38 ms | 1.89 ms |
| create-10k | react-memo | 19545.7 KB | 6.18 ms | 1.95 ms |
| create-10k | solid | 10968.8 KB | 3.87 ms | 2.15 ms |
| replace-1k | fgr | 1302.1 KB | 1.16 ms | 0.00 ms |
| replace-1k | react | 1611.9 KB | 1.08 ms | 0.00 ms |
| replace-1k | react-memo | 1988.2 KB | 0.63 ms | 0.00 ms |
| replace-1k | solid | 1061.7 KB | 0.64 ms | 0.00 ms |
| partial-update-10k | fgr | 558.7 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react | 13973.5 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react-memo | 11901.9 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | solid | 1126.8 KB | 0.00 ms | 0.00 ms |
| clear-1k | fgr | 0.0 KB | 0.49 ms | 0.00 ms |
| clear-1k | react | 0.0 KB | 0.41 ms | 0.00 ms |
| clear-1k | react-memo | 16.0 KB | 0.37 ms | 0.00 ms |
| clear-1k | solid | 0.0 KB | 0.00 ms | 0.00 ms |

## Deviations from PLAN.md in this run

- n=25 per cell (plan target n≥50, auto-extension not yet implemented).
- Native CPU profile only; 4x-throttled pass not included in this run.
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
- **This run's timings were taken on a loaded machine** (load average 21 on 18
  cores; unrelated user applications). The correctness gate, bundle sizes and
  mutation counts are unaffected, but the timing arm should not be read as a
  clean measurement, and in particular should not be compared against another
  run — see the drift note in `reviews/STATUS.md`. The paired A/A control
  (`…-aa`) and the within-run A/B were used to draw conclusions instead.
- The solid arm is an idiomatic Solid port (createSignal/For/createSelector), not the shared React source; it is held to the same equivalence gate but sits outside the identical-source control.
