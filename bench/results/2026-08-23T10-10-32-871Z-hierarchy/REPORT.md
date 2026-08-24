# Hierarchy projection benchmark — 2026-08-23T10:10:32.871Z

## Correctness gate: PASS — identical DOM; expensive calls 128 → 1

Both FGR arms update one immutable leaf among 128. The current arm reads each path inside a root-dependent derived binding; the hierarchy arm uses the same paths inline in JSX and lets the compiler recover equality cutoffs. Arms rotate within one browser run. Each expensive leaf performs 40,000 deterministic integer iterations.

## PASS — recovered hierarchy is faster

| current median | hierarchy median | hierarchy/current | 95% CI of difference | p (Holm) |
| ---: | ---: | ---: | ---: | ---: |
| 37.26 ms | 32.92 ms | 0.884 | [-6.04, -0.24] ms | 4.2e-3 |

Bundles: current 30281 B (`b1b0effd8ae7`), hierarchy 31049 B (`d5fc4a63f087`).
Load average at report time: 3.19, 3.27, 3.46.
