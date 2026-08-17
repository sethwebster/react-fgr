# A/B runtime control — 2026-08-17T23:38:52.322Z

Two builds of the runtime as arms of one run, rotated per sample. This is the
comparison that answers whether a change cost anything: between separate runs,
unchanged code has drifted -41% to +16% on this hardware.

Base bundle 18462 B (`b01a0d31d8ae`) · head bundle 18519 B (`9005a567708e`) · samples/cell 25

## PASS — no operation significantly slower

| op | base med (ms) | head med (ms) | head/base | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 35.1 | 33.8 | 0.963 | [-2.4, 0.9] | 1.0e+0 | not significant |
| replace-1k | 21.8 | 21.0 | 0.962 | [-1.6, 0.4] | 1.0e+0 | not significant |
| partial-update | 10.8 | 11.1 | 1.035 | [-0.4, 1.2] | 1.0e+0 | not significant |
| select-row | 7.9 | 7.7 | 0.980 | [-2.6, 3.3] | 1.0e+0 | not significant |
| swap-rows | 8.9 | 10.0 | 1.124 | [-1.6, 4.0] | 1.0e+0 | not significant |
| remove-row | 7.3 | 6.7 | 0.926 | [-2.9, 1.1] | 1.0e+0 | not significant |
| append-1k | 23.6 | 24.5 | 1.037 | [-2.1, 3.5] | 1.0e+0 | not significant |
| clear-1k | 7.2 | 8.2 | 1.136 | [-2.6, 3.5] | 1.0e+0 | not significant |
| partial-update-10k | 102 | 102 | 0.996 | [-1.9, 0.8] | 1.0e+0 | not significant |
| select-row-10k | 4.0 | 4.3 | 1.062 | [-1.0, 2.6] | 1.0e+0 | not significant |
