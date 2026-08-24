# Hierarchy projection benchmark — 2026-08-23T11:20:26.442Z

## Correctness gate: PASS — identical DOM; sparse calls 128/1/1, sparse graph computations 128/129/1

Three FGR arms update one immutable leaf among 128: root-dependent derived bindings, computed equality projections, and compiler-targeted hierarchy. Arms rotate within one browser run. Each expensive leaf performs 40,000 deterministic integer iterations. Full replacement is the adversarial control.

## INCONCLUSIVE — sparse hierarchy has no significant timing difference

| operation | current | projection | hierarchy | hierarchy/current (95% diff CI ms, adjusted p) | hierarchy/projection (95% diff CI ms, adjusted p) | verdict current / projection |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| deep-leaf-update | 35.60 ms | 29.04 ms | 28.48 ms | 0.800 [-7.72, -6.32], 1.0e-4 | 0.981 [-0.93, 0.29], 7.3e-1 | hierarchy faster / not significant |
| full-replace | 36.50 ms | 36.26 ms | 36.51 ms | 1.000 [-0.43, 0.55], 8.7e-1 | 1.007 [-0.39, 0.87], 7.3e-1 | not significant / not significant |

Bundles: current 36413 B (`6b6b9e9ed22b`), projection 38333 B (`d79cb747cb79`), hierarchy 41226 B (`75445e2bd840`).
Load average at report time: 2.38, 2.10, 2.11.
