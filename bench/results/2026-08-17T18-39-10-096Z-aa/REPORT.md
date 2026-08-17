# A/A harness control — 2026-08-17T18:39:10.021Z

Same built target ('react') on both arms. Any significant difference is a harness artifact.

## PASS — no significant differences between identical arms

| op | A med | B med | ratio | p (Holm) |
| --- | ---: | ---: | ---: | ---: |
| create-1k | 22.0 | 22.0 | 1.00 | 1.0e+0 |
| replace-1k | 22.9 | 23.2 | 1.01 | 1.0e+0 |
| partial-update | 16.0 | 16.8 | 1.05 | 2.8e-1 |
| select-row | 14.0 | 15.0 | 1.07 | 1.0e+0 |
| swap-rows | 19.3 | 19.6 | 1.02 | 1.0e+0 |
| remove-row | 15.2 | 14.6 | 0.96 | 5.1e-1 |
| append-1k | 23.7 | 23.6 | 1.00 | 1.0e+0 |
| clear-1k | 15.0 | 15.0 | 1.00 | 1.0e+0 |
| partial-update-10k | 102 | 102 | 1.01 | 1.0e+0 |
| select-row-10k | 19.7 | 19.9 | 1.01 | 1.0e+0 |
