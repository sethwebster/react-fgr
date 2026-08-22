# A/A harness control — 2026-08-22T22:11:09.089Z

Same built target ('react') on both arms. Any significant difference is a harness artifact.

## FAIL — harness artifact: partial-update-10k

| op | A med | B med | ratio | p (Holm) |
| --- | ---: | ---: | ---: | ---: |
| create-1k | 26.7 | 29.7 | 1.11 | 1.0e+0 |
| replace-1k | 29.4 | 25.1 | 0.85 | 1.0e+0 |
| partial-update | 15.7 | 14.2 | 0.90 | 1.0e+0 |
| select-row | 7.8 | 10.5 | 1.34 | 4.8e-1 |
| swap-rows | 26.5 | 20.9 | 0.79 | 1.0e+0 |
| remove-row | 11.6 | 11.1 | 0.96 | 1.0e+0 |
| append-1k | 26.8 | 26.7 | 0.99 | 1.0e+0 |
| clear-1k | 7.0 | 6.9 | 0.99 | 1.0e+0 |
| partial-update-10k | 105 | 108 | 1.02 | 5.0e-4 |
| select-row-10k | 20.7 | 20.6 | 1.00 | 1.0e+0 |
