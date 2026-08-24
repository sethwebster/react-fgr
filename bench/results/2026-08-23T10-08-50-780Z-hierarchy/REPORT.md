# Hierarchy projection benchmark — 2026-08-23T10:08:50.780Z

## Correctness gate: PASS — identical DOM; expensive calls 128 → 1

Both FGR arms update one immutable leaf among 128. The current arm reads each path inside a root-dependent derived binding; the hierarchy arm uses the same paths inline in JSX and lets the compiler recover equality cutoffs. Arms rotate within one browser run.

## INCONCLUSIVE — no significant timing difference

| current median | hierarchy median | hierarchy/current | 95% CI of difference | p (Holm) |
| ---: | ---: | ---: | ---: | ---: |
| 29.55 ms | 27.93 ms | 0.945 | [-13.22, 2.60] ms | 4.2e-1 |

Bundles: current 30281 B (`ebf4309fb3c7`), hierarchy 31049 B (`4c37a7715956`).
