# Hierarchy projection benchmark — 2026-08-23T11:16:49.895Z

## Correctness gate: PASS — identical DOM; sparse calls 128/1/1, sparse graph computations 128/129/1

Three FGR arms update one immutable leaf among 128: root-dependent derived bindings, computed equality projections, and compiler-targeted hierarchy. Arms rotate within one browser run. Each expensive leaf performs 40,000 deterministic integer iterations. Full replacement is the adversarial control.

## INCONCLUSIVE — sparse hierarchy has no significant timing difference

| operation | current | projection | hierarchy | hierarchy/current (95% diff CI ms, adjusted p) | hierarchy/projection (95% diff CI ms, adjusted p) | verdict current / projection |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| deep-leaf-update | 35.14 ms | 28.71 ms | 27.93 ms | 0.795 [-7.81, 0.16], 1.1e-1 | 0.972 [-1.65, 1.16], 5.4e-1 | not significant / not significant |
| full-replace | 35.63 ms | 35.27 ms | 36.77 ms | 1.032 [-0.06, 4.46], 1.1e-1 | 1.042 [-0.56, 6.87], 1.9e-1 | not significant / not significant |

Bundles: current 36413 B (`6b6b9e9ed22b`), projection 38333 B (`d79cb747cb79`), hierarchy 41226 B (`75445e2bd840`).
Load average at report time: 1.73, 1.96, 2.08.
