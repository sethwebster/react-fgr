# Mutable hierarchy benchmark — 2026-08-24T12:55:01.045Z

## Correctness gate: PASS — identical DOM; sparse calls 16/1/1/1, sparse graph computations 16/17/1/1 (current/projection/inferred/mutable)

Four FGR arms update one leaf among 16: root-dependent derived bindings, computed equality projections, inferred immutable-write hierarchy, and useMutableState with an authoritative write path. Arms rotate within one browser run. Each expensive leaf performs 1,000 deterministic integer iterations. Click-to-paint and 3-update in-page measurements are reported separately; full replacement is the adversarial control.

## INCONCLUSIVE — authoritative mutable paths show no significant sparse-update timing difference

| operation | current | projection | inferred | mutable | mutable/current (95% diff CI ms, adjusted p) | mutable/projection | mutable/inferred |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| deep-leaf-update | 29.23 ms | 29.43 ms | 27.29 ms | 29.75 ms | 1.018 [-0.93, 1.96], 1.0e+0 | 1.011 [-0.76, 1.38], 1.0e+0 | 1.090 [0.70, 4.20], 9.9e-1 |
| full-replace | 29.58 ms | 27.95 ms | 30.39 ms | 29.78 ms | 1.007 [-0.46, 0.85], 1.0e+0 | 1.065 [-0.58, 4.23], 1.0e+0 | 0.980 [-1.79, 0.56], 1.0e+0 |
| synchronous-deep-leaf-update | 0.10 ms | 0.08 ms | 0.05 ms | 0.05 ms | 0.500 [-0.07, -0.03], 9.9e-1 | 0.600 [-0.07, -0.00], 9.9e-1 | 1.000 [-0.03, 0.03], 1.0e+0 |

Bundles: current 19214 B (`8a6d971ba858`), projection 19454 B (`5ccb4379567c`), inferred 20404 B (`575a1e09599a`), mutable 22024 B (`2ae2ab16a966`).
Load average at report time: 1.88, 2.46, 2.31.
