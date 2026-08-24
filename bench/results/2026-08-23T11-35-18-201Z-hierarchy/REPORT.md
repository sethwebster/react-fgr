# Hierarchy projection benchmark — 2026-08-23T11:35:18.201Z

## Correctness gate: PASS — identical DOM; sparse calls 128/1/1, sparse graph computations 128/129/1

Three FGR arms update one immutable leaf among 128: root-dependent derived bindings, computed equality projections, and compiler-targeted hierarchy. Arms rotate within one browser run. Each expensive leaf performs 40,000 deterministic integer iterations. Click-to-paint and 20-update in-page measurements are reported separately; full replacement is the adversarial control.

## PASS — targeted hierarchy beats current; no measurable difference from computed projections

| operation | current | projection | hierarchy | hierarchy/current (95% diff CI ms, adjusted p) | hierarchy/projection (95% diff CI ms, adjusted p) | verdict current / projection |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| deep-leaf-update | 35.48 ms | 28.45 ms | 28.55 ms | 0.805 [-7.66, -5.87], 1.5e-4 | 1.003 [-0.72, 1.43], 1.0e+0 | hierarchy faster / not significant |
| full-replace | 36.53 ms | 36.49 ms | 36.55 ms | 1.000 [-0.42, 0.33], 9.2e-1 | 1.002 [-0.38, 0.37], 1.0e+0 | not significant / not significant |
| synchronous-deep-leaf-update | 5.12 ms | 0.26 ms | 0.11 ms | 0.021 [-5.02, -5.01], 1.5e-4 | 0.404 [-0.16, -0.15], 1.5e-4 | hierarchy faster / hierarchy faster |

Bundles: current 36409 B (`ac20501d583b`), projection 38329 B (`b24949bcf615`), hierarchy 41211 B (`beeb52ed4675`).
Load average at report time: 2.50, 2.23, 2.15.
