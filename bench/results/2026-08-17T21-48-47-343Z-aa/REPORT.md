# A/A harness control — 2026-08-17T21:48:47.278Z

Same built target ('react') on both arms. Any significant difference is a harness artifact.

## PASS — no significant differences between identical arms

| op | A med | B med | ratio | p (Holm) |
| --- | ---: | ---: | ---: | ---: |
| create-1k | 26.1 | 27.0 | 1.04 | 1.0e+0 |
| replace-1k | 26.3 | 26.1 | 0.99 | 1.0e+0 |
| partial-update | 14.3 | 14.5 | 1.01 | 1.0e+0 |
| select-row | 10.4 | 10.8 | 1.05 | 1.0e+0 |
| swap-rows | 23.1 | 23.1 | 1.00 | 1.0e+0 |
| remove-row | 12.0 | 9.6 | 0.80 | 9.7e-2 |
| append-1k | 26.4 | 26.8 | 1.02 | 1.0e+0 |
| clear-1k | 9.9 | 11.0 | 1.11 | 1.0e+0 |
| partial-update-10k | 115 | 116 | 1.01 | 5.9e-1 |
| select-row-10k | 23.1 | 22.7 | 0.98 | 1.0e+0 |
