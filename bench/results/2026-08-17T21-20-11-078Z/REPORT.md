# keyed-rows benchmark — 2026-08-17T21:20:11.008Z

Machine: Apple M4 Pro, 14 cores, 48 GB · macOS 26.5.1 · Chrome/152.0.7977.42 (headless new) · CPU throttle 1x
Commit: fde448081c · React 19.2.8 · samples/cell: 25 (+1 warmup discarded)

## Correctness gate: PASS — normalized DOM identical across all targets at every step

## Bundle size (app JS, production build)

| target | raw | brotli | build time |
| --- | ---: | ---: | ---: |
| fgr | 18.1 KB | 6.2 KB | 649 ms |
| react | 191.5 KB | 51.7 KB | 836 ms |
| react-memo | 194.0 KB | 52.4 KB | 960 ms |
| solid | 11.2 KB | 4.3 KB | 579 ms |

## Operations — click→paint from CDP trace (ms)

Ratio <1 means fgr is faster than the baseline. A comparison is `significant` only when the Holm-adjusted permutation p (family = all ops in this run) is <0.01 AND the bootstrap 95% CI of the median difference excludes zero.

| op | fgr med (p95) | react med (p95) | react-memo med (p95) | solid med (p95) | fgr/react | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 21.5 (30.3) | 24.6 (32.2) | 24.8 (32.9) | 19.5 (26.7) | 0.87 | [-4.3, -1.0] | 3.0e-3 | fgr faster |
| replace-1k | 21.3 (25.4) | 25.7 (31.2) | 26.0 (30.8) | 19.4 (22.9) | 0.83 | [-5.4, -3.2] | 5.0e-4 | fgr faster |
| partial-update | 13.4 (18.3) | 15.0 (16.6) | 14.2 (16.3) | 13.9 (20.0) | 0.89 | [-3.3, 0.3] | 6.6e-2 | not significant |
| select-row | 10.7 (20.4) | 8.6 (17.1) | 9.3 (16.9) | 11.6 (16.4) | 1.24 | [-3.3, 4.7] | 1.0e+0 | not significant |
| swap-rows | 12.2 (20.1) | 22.6 (26.9) | 21.3 (25.1) | 12.5 (17.7) | 0.54 | [-13.0, -7.3] | 5.0e-4 | fgr faster |
| remove-row | 10.8 (18.1) | 10.5 (15.1) | 10.7 (18.5) | 13.3 (20.0) | 1.03 | [-2.6, 2.8] | 1.0e+0 | not significant |
| append-1k | 21.9 (28.0) | 27.2 (33.4) | 27.2 (32.1) | 20.7 (26.0) | 0.80 | [-7.2, -2.9] | 5.0e-4 | fgr faster |
| clear-1k | 8.4 (16.6) | 8.7 (16.3) | 8.0 (15.0) | 11.7 (19.1) | 0.96 | [-4.0, 3.2] | 1.0e+0 | not significant |
| partial-update-10k | 102 (106) | 117 (122) | 117 (122) | 118 (137) | 0.87 | [-17.0, -14.7] | 5.0e-4 | fgr faster |
| select-row-10k | 4.2 (11.1) | 22.6 (25.0) | 9.7 (11.4) | 4.2 (11.1) | 0.18 | [-19.5, -15.2] | 5.0e-4 | fgr faster |

### fgr vs solid (same statistical machinery, own Holm family)

Solid is an idiomatic port implementing the same gate-verified DOM contract — the identical-source control does not apply to this arm.

| op | fgr/solid | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | --- |
| create-1k | 1.10 | [0.8, 3.4] | 2.8e-3 | solid faster |
| replace-1k | 1.10 | [0.8, 3.2] | 5.0e-4 | solid faster |
| partial-update | 0.96 | [-3.6, 1.3] | 3.9e-1 | not significant |
| select-row | 0.93 | [-6.4, 1.2] | 5.7e-1 | not significant |
| swap-rows | 0.98 | [-2.8, 5.0] | 1.0e+0 | not significant |
| remove-row | 0.82 | [-6.7, 3.2] | 1.0e+0 | not significant |
| append-1k | 1.06 | [0.1, 3.1] | 6.5e-2 | not significant |
| clear-1k | 0.72 | [-7.9, -0.4] | 1.7e-1 | not significant |
| partial-update-10k | 0.86 | [-17.8, -14.6] | 5.0e-4 | fgr faster |
| select-row-10k | 0.99 | [-2.5, 2.8] | 1.0e+0 | not significant |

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
| fgr | 0.72 MiB | 1.56 MiB | 11.77 MiB | 1234 | 75.59 MiB | 1.13 MiB | 1.12 MiB |
| react | 1.12 MiB | 2.08 MiB | 16.36 MiB | 1715 | 84.13 MiB | 1.87 MiB | 1.61 MiB |
| react-memo | 1.12 MiB | 2.35 MiB | 18.89 MiB | 1981 | 84.13 MiB | 1.89 MiB | 1.63 MiB |
| solid | 0.70 MiB | 1.36 MiB | 10.54 MiB | 1105 | 75.59 MiB | 1.01 MiB | 1.27 MiB |

### 20-cycle create/clear turnover slope

| target | created heap slope | cleared heap slope | final cleared total heap | final browser RSS |
| --- | ---: | ---: | ---: | ---: |
| fgr | 3.9 KB/cycle | 2.4 KB/cycle | 1.75 MiB | 259.1 MiB |
| react | 5.9 KB/cycle | 4.6 KB/cycle | 2.50 MiB | 262.1 MiB |
| react-memo | 6.2 KB/cycle | 4.8 KB/cycle | 2.50 MiB | 262.1 MiB |
| solid | 1.3 KB/cycle | 1.0 KB/cycle | 1.75 MiB | 262.2 MiB |

FGR graph after the final clear: 4 owned links, 2 dependency edges, 0 promoted edge arrays, 3 cleanups.

## Sampled allocation and GC during operations

| op | target | sampled allocation | minor GC | major GC |
| --- | --- | ---: | ---: | ---: |
| create-1k | fgr | 1390.9 KB | 0.95 ms | 0.00 ms |
| create-1k | react | 2120.2 KB | 1.29 ms | 0.00 ms |
| create-1k | react-memo | 2431.7 KB | 1.56 ms | 0.00 ms |
| create-1k | solid | 1238.5 KB | 0.89 ms | 0.00 ms |
| create-10k | fgr | 12048.4 KB | 6.11 ms | 2.36 ms |
| create-10k | react | 17054.9 KB | 6.16 ms | 2.22 ms |
| create-10k | react-memo | 19522.0 KB | 6.70 ms | 2.02 ms |
| create-10k | solid | 11071.3 KB | 3.63 ms | 1.77 ms |
| replace-1k | fgr | 1277.9 KB | 1.01 ms | 0.00 ms |
| replace-1k | react | 1880.0 KB | 1.13 ms | 0.00 ms |
| replace-1k | react-memo | 1811.5 KB | 0.76 ms | 0.00 ms |
| replace-1k | solid | 1030.1 KB | 0.43 ms | 0.00 ms |
| partial-update-10k | fgr | 590.6 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react | 13605.9 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | react-memo | 12350.5 KB | 0.00 ms | 0.00 ms |
| partial-update-10k | solid | 1213.8 KB | 0.00 ms | 0.00 ms |
| clear-1k | fgr | 16.0 KB | 0.35 ms | 0.00 ms |
| clear-1k | react | 16.0 KB | 0.33 ms | 0.00 ms |
| clear-1k | react-memo | 20.9 KB | 0.92 ms | 0.00 ms |
| clear-1k | solid | 16.0 KB | 0.00 ms | 0.00 ms |

## Deviations from PLAN.md in this run

- n=25 per cell (plan target n≥50, auto-extension not yet implemented).
- Native CPU profile only; 4x-throttled pass not included in this run.
- Startup metrics and 10k create/append deferred; 10k select/partial-update included as adversarial controls. Headless (new) Chrome, not headed.
- Single-day run; the plan's two-day stability check has not been performed yet.
- The solid arm is an idiomatic Solid port (createSignal/For/createSelector), not the shared React source; it is held to the same equivalence gate but sits outside the identical-source control.
- run on dispatch worker claremont-mac-mini via tmux outside the agent sandbox, load average 12.17 on 14 cores
