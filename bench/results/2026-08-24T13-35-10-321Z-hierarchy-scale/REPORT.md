# Hierarchy scale benchmark — 2026-08-24T13:35:10.321Z

## Correctness gate: PASS — 128/512 leaves; flat, balanced 8-way, and distributed-source shapes matched checksums and expected computation fan-out

## INCONCLUSIVE — no significant balanced-store crossover at the tested scales

Rotated runtime samples compare root-dependent reads, equality projections, inferred path hints, authoritative mutable paths, and independent sources. Times are synchronous update plus reactive flush; sample 0 is discarded. The largest scale also records a two-frame paint measurement.

### sparse-one

| shape | leaves | current | projection | inferred | mutable | distributed | mutable/projection ratio (95% diff CI ms) | copied properties |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| flat | 128 | 0.023 ms | 0.025 ms | 0.004 ms | 0.037 ms | 0.001 ms | 1.500 [0.007, 0.014] | 129 |
| flat | 512 | 0.107 ms | 0.119 ms | 0.025 ms | 0.167 ms | 0.001 ms | 1.398 [0.030, 0.051] | 513 |
| balanced | 128 | 0.016 ms | 0.020 ms | 0.001 ms | 0.004 ms | 0.001 ms | 0.193 [-0.016, -0.015] | 19 |
| balanced | 512 | 0.068 ms | 0.079 ms | 0.001 ms | 0.005 ms | 0.001 ms | 0.063 [-0.083, -0.070] | 25 |

### sparse-ten

| shape | leaves | current | projection | inferred | mutable | distributed | mutable/projection ratio (95% diff CI ms) | copied properties |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| flat | 128 | 0.041 ms | 0.045 ms | 0.029 ms | 0.375 ms | 0.002 ms | 8.250 [0.303, 0.357] | 1290 |
| flat | 512 | 0.310 ms | 0.320 ms | 0.206 ms | 1.50 ms | 0.002 ms | 4.688 [1.17, 1.38] | 5130 |
| balanced | 128 | 0.016 ms | 0.018 ms | 0.007 ms | 0.034 ms | 0.002 ms | 1.932 [0.014, 0.018] | 190 |
| balanced | 512 | 0.052 ms | 0.063 ms | 0.008 ms | 0.038 ms | 0.002 ms | 0.615 [-0.028, -0.021] | 250 |

### full-replace

| shape | leaves | current | projection | inferred | mutable | distributed | mutable/projection ratio (95% diff CI ms) | copied properties |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| flat | 128 | 0.015 ms | 0.028 ms | 0.034 ms | 0.038 ms | 0.009 ms | 1.359 [-0.002, 0.012] | 256 |
| flat | 512 | 0.086 ms | 0.123 ms | 0.150 ms | 0.167 ms | 0.042 ms | 1.354 [0.035, 0.044] | 1024 |
| balanced | 128 | 0.016 ms | 0.025 ms | 0.029 ms | 0.034 ms | 0.009 ms | 1.364 [0.009, 0.011] | 274 |
| balanced | 512 | 0.065 ms | 0.100 ms | 0.123 ms | 0.145 ms | 0.042 ms | 1.455 [0.033, 0.066] | 1096 |

## Graph setup and approximate heap

| shape | leaves | projection setup | mutable setup | distributed setup | heap projection / mutable / distributed |
| --- | ---: | ---: | ---: | ---: | ---: |
| flat | 128 | 0.100 ms | 0.100 ms | 0.100 ms | 92.80 / 142 / 47.92 KiB |
| flat | 512 | 0.600 ms | 0.500 ms | 0.200 ms | 501 / 661 / 198 KiB |
| balanced | 128 | 0.100 ms | 0.100 ms | 0.100 ms | 107 / 163 / 47.92 KiB |
| balanced | 512 | 0.400 ms | 0.400 ms | 0.200 ms | 428 / 593 / 198 KiB |

## 512-leaf paint check

| shape | projection | inferred | mutable | distributed |
| --- | ---: | ---: | ---: | ---: |
| flat | 21.50 ms | 21.60 ms | 21.80 ms | 21.90 ms |
| balanced | 21.90 ms | 21.80 ms | 21.70 ms | 21.90 ms |

Bundle: 18232 B (`d48653dcb009`).
Load average at report time: 3.28, 3.38, 3.42.
