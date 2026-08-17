# A/A harness control — 2026-08-17T23:13:16.916Z

Same built target ('react') on both arms. Any significant difference is a harness artifact.

## PASS — no significant differences between identical arms

| op | A med | B med | ratio | p (Holm) |
| --- | ---: | ---: | ---: | ---: |
| create-1k | 23.8 | 23.8 | 1.00 | 1.0e+0 |
| replace-1k | 25.3 | 25.7 | 1.02 | 1.0e+0 |
| partial-update | 16.5 | 16.7 | 1.01 | 1.0e+0 |
| select-row | 7.4 | 9.5 | 1.28 | 1.0e+0 |
| swap-rows | 22.0 | 22.1 | 1.00 | 1.0e+0 |
| remove-row | 10.4 | 10.6 | 1.02 | 1.0e+0 |
| append-1k | 27.0 | 26.6 | 0.98 | 1.0e+0 |
| clear-1k | 9.1 | 10.8 | 1.19 | 1.0e+0 |
| partial-update-10k | 118 | 117 | 1.00 | 1.0e+0 |
| select-row-10k | 22.5 | 22.7 | 1.01 | 1.0e+0 |
