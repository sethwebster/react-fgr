# Hierarchy projection benchmark — 2026-08-23T11:30:15.542Z

## Correctness gate: PASS — identical DOM; sparse calls 128/1/1, sparse graph computations 128/129/1

Three FGR arms update one immutable leaf among 128: root-dependent derived bindings, computed equality projections, and compiler-targeted hierarchy. Arms rotate within one browser run. Each expensive leaf performs 40,000 deterministic integer iterations. Click-to-paint and 20-update in-page measurements are reported separately; full replacement is the adversarial control.

## INCONCLUSIVE — sparse hierarchy has no significant timing difference

| operation | current | projection | hierarchy | hierarchy/current (95% diff CI ms, adjusted p) | hierarchy/projection (95% diff CI ms, adjusted p) | verdict current / projection |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| deep-leaf-update | 32.69 ms | 26.88 ms | 28.26 ms | 0.865 [-12.22, -2.04], 3.0e-1 | 1.051 [-6.27, 4.28], 1.0e+0 | not significant / not significant |
| full-replace | 34.98 ms | 36.48 ms | 36.20 ms | 1.035 [-3.84, 1.96], 7.0e-1 | 0.992 [-4.54, 5.47], 1.0e+0 | not significant / not significant |
| synchronous-deep-leaf-update | 5.15 ms | 0.26 ms | 0.11 ms | 0.021 [-5.06, -4.93], 3.0e-1 | 0.423 [-0.19, -0.14], 3.0e-1 | not significant / not significant |

Bundles: current 36409 B (`ac20501d583b`), projection 38329 B (`b24949bcf615`), hierarchy 41211 B (`beeb52ed4675`).
Load average at report time: 2.95, 2.53, 2.24.
