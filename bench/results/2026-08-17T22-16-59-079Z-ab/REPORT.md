# A/B runtime control — 2026-08-17T22:16:59.079Z

Two builds of the runtime as arms of one run, rotated per sample. This is the
comparison that answers whether a change cost anything: between separate runs,
unchanged code has drifted -41% to +16% on this hardware.

Base bundle 18462 B (`b01a0d31d8ae`) · head bundle 18519 B (`9005a567708e`) · samples/cell 25

## PASS — no operation significantly slower

| op | base med (ms) | head med (ms) | head/base | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 35.0 | 34.8 | 0.993 | [-2.9, 1.0] | 1.0e+0 | not significant |
| replace-1k | 23.2 | 24.4 | 1.051 | [-1.1, 2.5] | 1.0e+0 | not significant |
| partial-update | 13.0 | 12.4 | 0.952 | [-1.9, 1.0] | 1.0e+0 | not significant |
| select-row | 7.0 | 6.9 | 0.984 | [-2.7, 2.3] | 1.0e+0 | not significant |
| swap-rows | 9.3 | 9.6 | 1.031 | [-1.5, 4.5] | 1.0e+0 | not significant |
| remove-row | 8.8 | 8.4 | 0.960 | [-2.8, 2.2] | 1.0e+0 | not significant |
| append-1k | 22.3 | 22.3 | 0.999 | [-1.0, 1.3] | 1.0e+0 | not significant |
| clear-1k | 7.9 | 8.8 | 1.108 | [-2.5, 3.4] | 1.0e+0 | not significant |
| partial-update-10k | 101 | 99.9 | 0.991 | [-2.3, 0.3] | 6.5e-1 | not significant |
| select-row-10k | 3.4 | 3.3 | 0.965 | [-0.7, 1.8] | 1.0e+0 | not significant |
