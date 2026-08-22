# A/B runtime control — 2026-08-22T18:02:23.759Z

Two builds of the runtime as arms of one run, rotated per sample. This is the
comparison that answers whether a change cost anything: between separate runs,
unchanged code has drifted -41% to +16% on this hardware.

Base bundle 19898 B (`bd0eecd04fb6`) · head bundle 20189 B (`80a119feecbf`) · samples/cell 25

## PASS — no operation significantly slower

| op | base med (ms) | head med (ms) | head/base | 95% CI of diff (ms) | p (Holm) | verdict |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| create-1k | 34.0 | 31.4 | 0.925 | [-8.1, 1.3] | 1.0e+0 | not significant |
| replace-1k | 24.8 | 24.5 | 0.989 | [-5.5, 4.7] | 1.0e+0 | not significant |
| partial-update | 12.6 | 12.3 | 0.980 | [-2.4, 1.2] | 1.0e+0 | not significant |
| select-row | 8.5 | 9.6 | 1.133 | [-4.1, 4.8] | 1.0e+0 | not significant |
| swap-rows | 7.7 | 6.3 | 0.817 | [-4.4, 0.9] | 1.0e+0 | not significant |
| remove-row | 7.1 | 6.7 | 0.946 | [-3.0, 2.2] | 1.0e+0 | not significant |
| append-1k | 25.6 | 24.4 | 0.953 | [-6.0, 4.8] | 1.0e+0 | not significant |
| clear-1k | 7.2 | 10.4 | 1.440 | [-0.6, 7.4] | 1.0e+0 | not significant |
| partial-update-10k | 92.4 | 91.9 | 0.995 | [-3.0, 1.2] | 1.0e+0 | not significant |
| select-row-10k | 2.6 | 2.2 | 0.864 | [-2.5, 0.7] | 1.0e+0 | not significant |
