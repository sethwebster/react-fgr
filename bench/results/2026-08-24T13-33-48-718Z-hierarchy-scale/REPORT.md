# Hierarchy scale benchmark — 2026-08-24T13:33:48.718Z

## Correctness gate: PASS — 128/512 leaves; flat, balanced 8-way, and distributed-source shapes matched checksums and expected computation fan-out

## INCONCLUSIVE — no significant balanced-store crossover at the tested scales

Rotated runtime samples compare root-dependent reads, equality projections, inferred path hints, authoritative mutable paths, and independent sources. Times are synchronous update plus reactive flush; sample 0 is discarded. The largest scale also records a two-frame paint measurement.

### sparse-one

| shape | leaves | current | projection | inferred | mutable | distributed | mutable/projection ratio (95% diff CI ms) | copied properties |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| flat | 128 | 0.050 ms | 0.050 ms | 0.025 ms | 0.025 ms | 0.000 ms | 0.500 [-0.050, 0.000] | 129 |
| flat | 512 | 0.250 ms | 0.275 ms | 0.100 ms | 0.325 ms | 0.025 ms | 1.182 [-0.200, 0.300] | 513 |
| balanced | 128 | 0.000 ms | 0.050 ms | 0.000 ms | 0.000 ms | 0.000 ms | 0.000 [-0.050, -0.050] | 19 |
| balanced | 512 | 0.125 ms | 0.125 ms | 0.000 ms | 0.025 ms | 0.025 ms | 0.200 [-0.150, -0.050] | 25 |

### sparse-ten

| shape | leaves | current | projection | inferred | mutable | distributed | mutable/projection ratio (95% diff CI ms) | copied properties |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| flat | 128 | 0.050 ms | 0.075 ms | 0.025 ms | 0.400 ms | 0.025 ms | 5.333 [0.300, 0.350] | 1290 |
| flat | 512 | 0.375 ms | 0.575 ms | 0.500 ms | 2.13 ms | 0.000 ms | 3.696 [1.10, 2.00] | 5130 |
| balanced | 128 | 0.050 ms | 0.025 ms | 0.000 ms | 0.025 ms | 0.025 ms | 1.000 [-0.050, 0.050] | 190 |
| balanced | 512 | 0.100 ms | 0.125 ms | 0.000 ms | 0.100 ms | 0.000 ms | 0.800 [-0.050, 0.000] | 250 |

### full-replace

| shape | leaves | current | projection | inferred | mutable | distributed | mutable/projection ratio (95% diff CI ms) | copied properties |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| flat | 128 | 0.050 ms | 0.050 ms | 0.050 ms | 0.050 ms | 0.000 ms | 1.000 [-0.000, 0.000] | 1290 |
| flat | 512 | 0.175 ms | 0.200 ms | 0.250 ms | 0.325 ms | 0.200 ms | 1.625 [-0.000, 0.250] | 5130 |
| balanced | 128 | 0.050 ms | 0.075 ms | 0.050 ms | 0.050 ms | 0.000 ms | 0.667 [-0.050, 0.000] | 190 |
| balanced | 512 | 0.150 ms | 0.175 ms | 0.300 ms | 0.450 ms | 0.200 ms | 2.571 [0.050, 0.500] | 250 |

## Graph setup and approximate heap

| shape | leaves | projection setup | mutable setup | distributed setup | heap projection / mutable / distributed |
| --- | ---: | ---: | ---: | ---: | ---: |
| flat | 128 | 0.100 ms | 0.150 ms | 0.100 ms | 105 / 152 / 52.92 KiB |
| flat | 512 | 0.550 ms | 0.650 ms | 0.350 ms | 531 / 720 / 218 KiB |
| balanced | 128 | 0.100 ms | 0.200 ms | 0.100 ms | 117 / 172 / 52.92 KiB |
| balanced | 512 | 0.400 ms | 0.900 ms | 0.350 ms | 476 / 661 / 218 KiB |

## 512-leaf paint check

| shape | projection | inferred | mutable | distributed |
| --- | ---: | ---: | ---: | ---: |
| flat | 27.45 ms | 27.55 ms | 24.05 ms | 28.35 ms |
| balanced | 29.65 ms | 28.65 ms | 26.55 ms | 28.35 ms |

Bundle: 18048 B (`c47fd1ae8382`).
Load average at report time: 2.77, 3.42, 3.44.
