# Hierarchy projection benchmark — 2026-08-23T10:15:56.962Z

## Correctness gate: PASS — identical DOM; sparse calls 128 → 1, full-replace calls 128 → 128

Both FGR arms update one immutable leaf among 128. The current arm reads each path inside a root-dependent derived binding; the hierarchy arm uses the same paths inline in JSX and lets the compiler recover equality cutoffs. Arms rotate within one browser run. Each expensive leaf performs 40,000 deterministic integer iterations.

## PASS — sparse hierarchy is faster with no significant full-replace loss

| operation | current median | hierarchy median | hierarchy/current | 95% CI of difference | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| deep-leaf-update | 38.27 ms | 32.32 ms | 0.845 | [-10.96, -1.38] ms | 3.0e-4 | hierarchy faster |
| full-replace | 38.16 ms | 38.94 ms | 1.020 | [-1.63, 2.16] ms | 8.5e-1 | not significant |

Bundles: current 35695 B (`243689f69e96`), hierarchy 36463 B (`2b496d87b9f1`).
Load average at report time: 3.85, 3.70, 3.61.
