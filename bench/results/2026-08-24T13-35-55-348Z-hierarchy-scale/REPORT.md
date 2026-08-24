# Hierarchy scale benchmark — 2026-08-24T13:35:55.348Z

## Correctness gate: PASS — 128/512/2048/8192 leaves; flat, balanced 8-way, and distributed-source shapes matched checksums and expected computation fan-out

## PASS — balanced hierarchy reveals the mutable-path scaling advantage

Rotated runtime samples compare root-dependent reads, equality projections, inferred path hints, authoritative mutable paths, and independent sources. Times are synchronous update plus reactive flush; sample 0 is discarded. The largest scale also records a two-frame paint measurement.

### sparse-one

| shape | leaves | current | projection | inferred | mutable | distributed | mutable/projection ratio (95% diff CI ms) | copied properties |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| flat | 128 | 0.021 ms | 0.025 ms | 0.003 ms | 0.036 ms | 0.000 ms | 1.440 [0.010, 0.013] | 129 |
| flat | 512 | 0.103 ms | 0.113 ms | 0.021 ms | 0.150 ms | 0.000 ms | 1.333 [0.037, 0.043] | 513 |
| flat | 2048 | 0.370 ms | 0.400 ms | 0.150 ms | 0.640 ms | 0.000 ms | 1.600 [0.230, 0.240] | 2049 |
| flat | 8192 | 1.68 ms | 1.78 ms | 0.960 ms | 2.72 ms | 0.001 ms | 1.528 [0.900, 0.980] | 8193 |
| balanced | 128 | 0.019 ms | 0.019 ms | 0.001 ms | 0.004 ms | 0.000 ms | 0.194 [-0.016, -0.016] | 19 |
| balanced | 512 | 0.062 ms | 0.075 ms | 0.001 ms | 0.005 ms | 0.000 ms | 0.063 [-0.070, -0.064] | 25 |
| balanced | 2048 | 0.245 ms | 0.300 ms | 0.001 ms | 0.005 ms | 0.000 ms | 0.018 [-0.305, -0.294] | 29 |
| balanced | 8192 | 1.04 ms | 1.16 ms | 0.002 ms | 0.007 ms | 0.001 ms | 0.006 [-1.153, -1.133] | 35 |

### sparse-ten

| shape | leaves | current | projection | inferred | mutable | distributed | mutable/projection ratio (95% diff CI ms) | copied properties |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| flat | 128 | 0.039 ms | 0.041 ms | 0.028 ms | 0.355 ms | 0.002 ms | 8.606 [0.309, 0.315] | 1290 |
| flat | 512 | 0.275 ms | 0.270 ms | 0.205 ms | 1.51 ms | 0.002 ms | 5.593 [1.23, 1.25] | 5130 |
| flat | 2048 | 1.60 ms | 1.62 ms | 1.45 ms | 4.72 ms | 0.002 ms | 2.914 [3.08, 3.11] | 20490 |
| flat | 8192 | 8.46 ms | 8.80 ms | 8.14 ms | 22.34 ms | 0.003 ms | 2.539 [13.08, 13.90] | 81930 |
| balanced | 128 | 0.015 ms | 0.018 ms | 0.006 ms | 0.032 ms | 0.002 ms | 1.800 [0.014, 0.015] | 190 |
| balanced | 512 | 0.050 ms | 0.058 ms | 0.007 ms | 0.040 ms | 0.002 ms | 0.686 [-0.020, -0.017] | 250 |
| balanced | 2048 | 0.200 ms | 0.230 ms | 0.009 ms | 0.049 ms | 0.002 ms | 0.211 [-0.186, -0.181] | 290 |
| balanced | 8192 | 0.860 ms | 0.940 ms | 0.011 ms | 0.060 ms | 0.003 ms | 0.064 [-0.900, -0.880] | 350 |

### full-replace

| shape | leaves | current | projection | inferred | mutable | distributed | mutable/projection ratio (95% diff CI ms) | copied properties |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| flat | 128 | 0.015 ms | 0.026 ms | 0.034 ms | 0.037 ms | 0.009 ms | 1.432 [0.009, 0.012] | 256 |
| flat | 512 | 0.080 ms | 0.120 ms | 0.155 ms | 0.127 ms | 0.037 ms | 1.062 [0.005, 0.010] | 1024 |
| flat | 2048 | 0.490 ms | 0.640 ms | 0.730 ms | 0.660 ms | 0.150 ms | 1.031 [0.000, 0.030] | 4096 |
| flat | 8192 | 2.36 ms | 2.78 ms | 3.24 ms | 3.32 ms | 0.600 ms | 1.194 [0.420, 0.560] | 16384 |
| balanced | 128 | 0.016 ms | 0.024 ms | 0.028 ms | 0.032 ms | 0.009 ms | 1.358 [0.004, 0.010] | 274 |
| balanced | 512 | 0.063 ms | 0.095 ms | 0.113 ms | 0.128 ms | 0.037 ms | 1.342 [0.030, 0.037] | 1096 |
| balanced | 2048 | 0.350 ms | 0.460 ms | 0.520 ms | 0.580 ms | 0.150 ms | 1.261 [0.100, 0.140] | 4388 |
| balanced | 8192 | 1.44 ms | 2.06 ms | 2.48 ms | 2.60 ms | 0.600 ms | 1.262 [0.500, 0.560] | 17554 |

## Graph setup and approximate heap

| shape | leaves | projection setup | mutable setup | distributed setup | heap projection / mutable / distributed |
| --- | ---: | ---: | ---: | ---: | ---: |
| flat | 128 | 0.100 ms | 0.100 ms | 0.100 ms | 92.85 / 132 / 47.92 KiB |
| flat | 512 | 0.400 ms | 0.300 ms | 0.200 ms | 501 / 657 / 196 KiB |
| flat | 2048 | 0.900 ms | 1.00 ms | 0.700 ms | 1602 / 2219 / 805 KiB |
| flat | 8192 | 3.00 ms | 3.40 ms | 1.90 ms | 6082 / 8574 / 3171 KiB |
| balanced | 128 | 0.100 ms | 0.100 ms | 0.100 ms | 107 / 147 / 47.92 KiB |
| balanced | 512 | 0.300 ms | 0.400 ms | 0.200 ms | 428 / 587 / 196 KiB |
| balanced | 2048 | 1.10 ms | 1.20 ms | 0.700 ms | 1799 / 2431 / 805 KiB |
| balanced | 8192 | 3.90 ms | 4.60 ms | 1.90 ms | 7662 / 10085 / 3171 KiB |

## 8192-leaf paint check

Descriptive only: headless requestAnimationFrame phase noise dominates these sub-frame runtime differences, so paint values do not affect the verdict.

| shape | projection | inferred | mutable | distributed |
| --- | ---: | ---: | ---: | ---: |
| flat | 11.10 ms | 15.40 ms | 16.80 ms | 16.90 ms |
| balanced | 5.60 ms | 7.30 ms | 4.20 ms | 16.90 ms |

Bundle: 18232 B (`d48653dcb009`).
Load average at report time: 3.70, 3.48, 3.46.
