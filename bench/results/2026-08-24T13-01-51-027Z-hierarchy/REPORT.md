# Mutable hierarchy benchmark — 2026-08-24T13:01:51.027Z

## Correctness gate: PASS — identical DOM; sparse calls 128/1/1/1, sparse graph computations 128/129/1/1 (current/projection/inferred/mutable)

Four FGR arms update one leaf among 128: root-dependent derived bindings, computed equality projections, inferred immutable-write hierarchy, and useMutableState with an authoritative write path. Arms rotate within one browser run. Each expensive leaf performs 40,000 deterministic integer iterations. Click-to-paint and 20-update in-page measurements are reported separately; full replacement is the adversarial control.

## FAIL — mutable slower on synchronous-deep-leaf-update vs hierarchy

| operation | current | projection | inferred | mutable | mutable/current (95% diff CI ms, adjusted p) | mutable/projection | mutable/inferred |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| deep-leaf-update | 36.47 ms | 29.20 ms | 29.59 ms | 29.66 ms | 0.813 [-7.45, -5.95], 1.5e-4 | 1.016 [-0.52, 1.97], 1.9e-1 | 1.003 [-0.82, 0.91], 1.0e+0 |
| full-replace | 37.52 ms | 37.45 ms | 37.09 ms | 36.99 ms | 0.986 [-1.86, 0.23], 2.2e-1 | 0.988 [-1.77, 0.20], 1.9e-1 | 0.998 [-1.41, 0.74], 1.0e+0 |
| synchronous-deep-leaf-update | 5.13 ms | 0.26 ms | 0.11 ms | 0.25 ms | 0.049 [-4.88, -4.87], 1.5e-4 | 0.943 [-0.02, -0.01], 4.5e-4 | 2.273 [0.14, 0.14], 1.5e-4 |

Bundles: current 36409 B (`ac20501d583b`), projection 38329 B (`b24949bcf615`), inferred 41211 B (`beeb52ed4675`), mutable 43166 B (`b6a3b29a8024`).
Load average at report time: 2.10, 2.20, 2.24.
