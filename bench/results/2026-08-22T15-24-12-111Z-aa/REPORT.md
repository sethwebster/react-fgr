# A/A harness control — 2026-08-22T15:24:12.064Z

Same built target ('react') on both arms. Any significant difference is a harness artifact.

## PASS — no significant differences between identical arms

| op | A med | B med | ratio | p (Holm) |
| --- | ---: | ---: | ---: | ---: |
| create-1k | 25.0 | 22.3 | 0.89 | 1.0e+0 |
| replace-1k | 26.5 | 25.6 | 0.97 | 1.0e+0 |
| partial-update | 16.7 | 16.4 | 0.98 | 1.0e+0 |
| select-row | 7.9 | 8.4 | 1.07 | 1.0e+0 |
| swap-rows | 24.4 | 24.0 | 0.99 | 1.0e+0 |
| remove-row | 11.9 | 11.2 | 0.95 | 1.0e+0 |
| append-1k | 29.3 | 29.6 | 1.01 | 1.0e+0 |
| clear-1k | 11.4 | 7.4 | 0.65 | 1.0e+0 |
| partial-update-10k | 106 | 106 | 1.00 | 1.0e+0 |
| select-row-10k | 20.7 | 20.8 | 1.00 | 1.0e+0 |
