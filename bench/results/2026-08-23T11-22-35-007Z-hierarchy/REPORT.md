# Hierarchy projection benchmark — 2026-08-23T11:22:35.007Z

## Correctness gate: PASS — identical DOM; sparse calls 128/1/1, sparse graph computations 128/129/1

Three FGR arms update one immutable leaf among 128: root-dependent derived bindings, computed equality projections, and compiler-targeted hierarchy. Arms rotate within one browser run. Each expensive leaf performs 40,000 deterministic integer iterations. Click-to-paint and 20-update in-page measurements are reported separately; full replacement is the adversarial control.

## INCONCLUSIVE — sparse hierarchy has no significant timing difference

| operation | current | projection | hierarchy | hierarchy/current (95% diff CI ms, adjusted p) | hierarchy/projection (95% diff CI ms, adjusted p) | verdict current / projection |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| deep-leaf-update | 34.78 ms | 28.61 ms | 28.17 ms | 0.810 [-7.44, -6.16], 3.0e-1 | 0.984 [-1.21, 1.39], 1.0e+0 | not significant / not significant |
| full-replace | 35.72 ms | 35.91 ms | 36.94 ms | 1.034 [-5.52, 5.56], 7.0e-1 | 1.028 [-5.96, 2.36], 1.0e+0 | not significant / not significant |
| synchronous-deep-leaf-update | 5.11 ms | 0.26 ms | 0.11 ms | 0.023 [-5.00, -4.91], 3.0e-1 | 0.451 [-0.16, -0.08], 3.0e-1 | not significant / not significant |

Bundles: current 36413 B (`6b6b9e9ed22b`), projection 38333 B (`d79cb747cb79`), hierarchy 41226 B (`75445e2bd840`).
Load average at report time: 1.76, 1.90, 2.02.
