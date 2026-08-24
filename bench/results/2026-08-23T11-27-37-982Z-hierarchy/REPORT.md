# Hierarchy projection benchmark — 2026-08-23T11:27:37.982Z

## Correctness gate: PASS — identical DOM; sparse calls 128/1/1, sparse graph computations 128/129/1

Three FGR arms update one immutable leaf among 128: root-dependent derived bindings, computed equality projections, and compiler-targeted hierarchy. Arms rotate within one browser run. Each expensive leaf performs 40,000 deterministic integer iterations. Click-to-paint and 20-update in-page measurements are reported separately; full replacement is the adversarial control.

## PASS — targeted hierarchy beats current; no measurable difference from computed projections

| operation | current | projection | hierarchy | hierarchy/current (95% diff CI ms, adjusted p) | hierarchy/projection (95% diff CI ms, adjusted p) | verdict current / projection |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| deep-leaf-update | 35.30 ms | 28.89 ms | 28.79 ms | 0.816 [-7.31, -5.29], 3.0e-4 | 0.997 [-0.49, 0.86], 4.6e-1 | hierarchy faster / not significant |
| full-replace | 36.48 ms | 36.62 ms | 35.82 ms | 0.982 [-1.48, 1.79], 8.4e-1 | 0.978 [-1.73, 0.43], 4.6e-1 | not significant / not significant |
| synchronous-deep-leaf-update | 5.12 ms | 0.26 ms | 0.10 ms | 0.021 [-5.03, -5.01], 1.5e-4 | 0.404 [-0.16, -0.15], 1.5e-4 | hierarchy faster / hierarchy faster |

Bundles: current 36413 B (`6b6b9e9ed22b`), projection 38333 B (`d79cb747cb79`), hierarchy 41226 B (`75445e2bd840`).
Load average at report time: 2.08, 1.97, 2.01.
