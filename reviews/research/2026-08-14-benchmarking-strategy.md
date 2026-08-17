# Benchmarking strategy review

> Historical record of the 2026-08-14 review. Findings it raised were fixed and
> confirmed in [`../../bench/AUDIT.md`](../../bench/AUDIT.md).

Date: 2026-08-14  
Scope: the benchmark plan, keyed-rows application, build/gate/timing/statistics/reporting code, and all committed results under `bench/results/`.

## Executive summary

The strategy is unusually thoughtful for an early benchmark: one application source is compiled through three execution models, FGR compilation is gated on native lowering, interactions are interleaved, timing comes from Chrome traces, DOM equivalence is checked, multiple comparisons are corrected, A/A controls exist, unfavorable cases are explicitly planned, and reports disclose several deviations from the plan.

The implementation is nevertheless an **exploratory benchmark, not yet a publication-grade evidence pipeline**. The main issue is not that the favorable timings are necessarily wrong; it is that the repository cannot yet prove exactly what was measured, re-derive the measurements from primary artifacts, or enforce the plan's sample-size, warmup, stability, correctness, and environment requirements.

There is also one concrete invalid headline in the current reports: bundle size excludes a JavaScript file loaded by every benchmark page. On the current build, including `stats.js` changes FGR's page-loaded JavaScript from about 3.2 KB to 5.7 KB Brotli and changes the React/FGR ratio from roughly 16x to 9.8x. The overlay should be removed from benchmark builds; merely relabeling the current number would not fix future startup measurements.

**Verdict:** keep the current results as engineering signals and regression hypotheses. Do not use them as public comparative claims until the critical and high-priority findings below are closed and a clean, two-day publishable run is produced.

## What is already strong

- **Controlled source comparison.** `bench/apps/keyed-rows/src/App.tsx` is shared by FGR, React, and React Compiler. The small entry shims are the only application-level target divergence.
- **Native-mode gate.** `bench/driver/build.mjs:16-25` rejects FGR builds containing non-native units, preventing a silent React bailout from contaminating the FGR arm.
- **Outcome-oriented timing.** `bench/driver/bench.mjs` uses `EventDispatch` through a traced paint/commit/layout event rather than an in-app timer that would omit browser work.
- **Interleaving and falsification.** Target order rotates per sampling round, and `--aa` runs identical React builds on both arms.
- **Stricter inference than most ad hoc benchmarks.** The harness uses a seeded permutation test, a bootstrap interval for the median difference, Holm correction over the operation family, and a two-part significance rule.
- **Mechanism evidence.** The untimed correctness pass records DOM mutations, which has already helped explain the keyed-swap improvement.
- **Transparent reports.** Reports explicitly identify low sample counts, missing startup cases, headless Chrome, and the missing two-day stability check.

These are good foundations. The recommended work below strengthens the existing design rather than replacing it.

## Prioritized findings

### Critical 1 — The bundle headline omits JavaScript that the page loads

`bench/apps/keyed-rows/index.html:20` loads `./stats.js` unconditionally. The file exits early without `?stats`, but it is still downloaded, parsed, and executed far enough to perform that check. `bench/driver/build.mjs:38-48` scans only `dist/<target>/assets/*.js`, so the copied public script is absent from the reported raw and Brotli totals.

Current build evidence:

| target | reported Brotli | all page-loaded JS Brotli | reported raw | all page-loaded JS raw |
| --- | ---: | ---: | ---: | ---: |
| fgr | 3,233 B | 5,657 B | 8,713 B | 15,405 B |
| react | 52,888 B | 55,312 B | 196,020 B | 202,712 B |
| react-memo | 53,568 B | 55,992 B | 198,569 B | 205,261 B |

This disproportionately flatters FGR because the omitted fixed cost is large relative to its runtime.

**Recommendation:** generate separate demo and benchmark HTML. The benchmark build should not copy or reference `stats.js`. Independently, compute transfer size by walking every script requested by the production page, and report application, framework/runtime, and harness bytes separately. Add a test that compares the build manifest with the page's script graph.

### Critical 2 — No committed result is exactly reproducible from its manifest

All nine non-A/A result manifests have `dirty: true`. The current repository is also ahead of the commits recorded in the reports. More importantly, the three later throttled runs all report commit `1e34f595f0` while their FGR bundle hashes differ:

- `23:05`: `232f9f95c2ee…`
- `23:19`: `27626e12d4eb…`
- `23:36`: `002932ec28ad…`

The bundle hash proves that the artifact changed, but it cannot reconstruct the dirty source, compiler build, benchmark driver, or configuration that produced it. Older runs do not include bundle hashes at all. This makes the reports auditable only as historical snapshots, not reproducible experiments.

**Recommendation:** add `--publish` mode that refuses a dirty tree and requires the built compiler to match the current source. Archive the exact measured bundles, lockfile hash, benchmark-driver hash, source/config hash, and compiler report. For exploratory dirty runs, store `git diff --binary` or a source tarball and mark the report non-publishable in its title and machine-readable metadata.

### High 1 — The current app is inspired by js-framework-benchmark, not directly comparable to its published table

The plan says the keyed suite will use the upstream exact operation set and make results directly comparable. The implementation currently uses custom HTML/CSS and a simplified row structure, does not run upstream validation, omits timed create-10k, append-1k-to-10k, and clear-10k, and adds a 50k control. Its custom click-to-paint harness is also not the upstream result pipeline.

The upstream project requires the reference DOM structure and shared CSS, distinguishes warmup policies by operation, and provides build/behavior/keyed validation commands. See the [official js-framework-benchmark repository](https://github.com/krausest/js-framework-benchmark).

**Recommendation:** describe the current suite as `keyed-rows` or `js-framework-benchmark-inspired`. For direct table comparability, create an upstream-compatible app directory, pass upstream build/behavior/`isKeyed` checks, run the upstream driver, and publish those results separately from the repository's click-to-paint experiment.

### High 2 — Sampling and warmup do not implement the declared stopping policy

The plan requires at least 50 retained samples, at least five discarded warmups for update metrics, and automatic extension until the CI half-width is below 2% of the baseline median, capped at 200. The code defaults to 25 samples (`bench/driver/run.mjs:22`), records one discarded warmup (`run.mjs:46`), and performs no precision horizon. Recent throttled reports use 15 samples.

`runTimed` also creates a fresh browser context and page for every retained observation (`bench/driver/bench.mjs:65-94`). Discarding the first sampling round therefore does not warm the page or JIT used by later observations. The retained workload is closer to a cold-page operation than the planned warmed update workload.

**Recommendation:** define two explicit protocols:

1. cold navigation/startup: fresh browser instance, no warmup;
2. steady-state update: fresh page per block, at least five untimed executions of that operation on the same page or an equivalent controlled state reset, followed by retained executions.

Implement the n=50/CI-horizon/n=200 rule in code, store the stopping reason per cell, and make underpowered runs visibly `smoke` or `exploratory` rather than merely adding a deviation footnote.

### High 3 — Primary trace evidence is discarded, and trace selection is under-scoped

The plan promises zipped CDP traces. The repository stores only `{ms, method, bounded}` per observation. A parser correction cannot be applied retrospectively, and an external reviewer cannot verify which `EventDispatch` or `Paint` produced a number.

`parseTrace` (`bench/driver/bench.mjs:22-49`) finds the first click dispatch and then the last matching paint/commit/layout event before a broad readiness limit. It does not constrain events to the measured renderer process, main thread, frame, or interaction ID. A/A passing reduces concern about systematic ordering bias, but does not validate event attribution.

**Recommendation:** retain compressed traces for publishable runs, or at minimum retain a lossless event slice containing IDs, timestamps, process/thread/frame identifiers, selected start/end events, and parser version. Scope parsing to the measured target/frame and add fixture-based parser tests for unrelated paints, multiple clicks, missing marks, fallbacks, and renderer-process noise.

### High 4 — The analysis ignores the blocked/interleaved structure of collection

Each sampling round visits every target in rotated order, which naturally forms a randomized block. `opComparisons` then treats target arrays as independent groups and uses an unpaired bootstrap and unrestricted label permutation (`bench/driver/stats.mjs`). That discards useful pairing and assumes exchangeability that sequential, thermally correlated measurements may not have.

**Recommendation:** store `round`, target order, page/browser identity, and timestamps on every sample. Estimate per-round target differences and use a paired/block bootstrap plus within-block sign-flip or permutation test. Keep Holm correction over the predeclared operation family. Report effect size in addition to ratio and p-value, as the plan already requires.

### High 5 — The correctness gate is narrower than its PASS wording and does not block timing

The gate proves normalized `#main` DOM equality after ten selected steps. It does not implement the planned event-order log, focus/input state checks, in-browser semantic assertions, initial-state comparison, accessibility state, or scenario-specific data invariants. Normalization also deliberately erases empty attributes and framework-specific structure, so “normalized DOM identical” must not be read as full behavioral equivalence.

If the gate fails, `bench/driver/run.mjs:191-210` still runs the timed and memory suites and prints complete comparison tables. The Markdown says they are invalid, but machine consumers and readers can still extract apparent verdicts.

**Recommendation:** make a gate failure terminate before timing and emit only a failure artifact with full diffs. Add explicit behavioral oracles shared by the gate and driver: row IDs/order/labels, selected ID, event log, focus, input values/selections, and any relevant effect observations. Rename the status to “tested scenario equivalence” rather than an unqualified correctness PASS.

### High 6 — The implemented evidence covers only a small slice of the plan

Only keyed-rows exists. Missing planned evidence includes:

- micro, adversarial, and macro suites;
- startup/interactive, scripting, blocking time, GC, allocation, and retained-memory metrics;
- component-execution counts in a controlled mechanism pass;
- cold and warm build distributions;
- native and throttled profiles in one linked publishable run;
- two-day stability enforcement;
- CI correctness/smoke/regression workflows.

The reports disclose several of these gaps, which is good, but `PLAN.md` currently reads partly as implemented methodology and partly as a roadmap.

**Recommendation:** add an implementation-status column or split it into `METHODOLOGY.md` and `ROADMAP.md`. Until the adversarial and macro suites exist, public claims should be scoped to this one keyed workload and machine profile.

### Medium 1 — `npm run bench` is not a clean-clone one-command workflow

`buildAll` imports `dist/compiler/index.js`, while `dist/` is ignored and the `bench` script does not run `npm run build` first. A clean clone after `npm install` therefore lacks the compiler required by the advertised command. The documented `--scenario` and `--targets` options are also not parsed.

**Recommendation:** add `prebench: npm run build`, or have the orchestrator build the compiler from source. Validate unknown flags, implement the documented filters, and add a clean-checkout reproducibility job.

### Medium 2 — Environment capture and the “low-end” interpretation are incomplete

The manifest records useful basics, but omits power source, thermal state, viewport/window dimensions, browser executable path/hash, launch flags, display state, and background-load checks promised by the plan. `puppeteer.launch({ headless: true })` does not set the planned flags or a fixed viewport. CDP's 4x CPU throttle slows renderer CPU; it does not recreate a low-end device's memory, cache, GPU, compositor, or operating-system behavior.

**Recommendation:** capture and enforce the declared environment, set viewport and launch arguments explicitly, and call this a “4x renderer-CPU-throttled profile,” not a low-end-device simulation. Prefer a real second low-end machine for external-validity claims.

### Medium 3 — Memory and build-time rows are descriptive, not comparative evidence

Memory uses five pages per target, targets run sequentially, and the report shows only the median V8 heap after create-1k. There are no intervals, interleaving, retained-growth repetitions, browser-process memory, or user-agent-specific memory. Build time is one fixed-order `npx vite build` per target and includes process/tool startup; it is neither a cold/warm distribution nor statistically analyzed.

**Recommendation:** label both as pilot metrics until the planned protocols exist. Interleave repeated memory/build blocks, report intervals and raw distributions, separate cold and warm builds, and measure retained deltas and GC behavior.

### Medium 4 — Harness logic lacks automated tests and positive controls

There are extensive compiler/runtime tests, but no tests for trace parsing, normalization, operation readiness, bootstrap/permutation/Holm behavior, report regeneration, or artifact enumeration. A/A is a valuable negative control, but only tests that an identical React path does not produce positives at the chosen power. There is no calibrated positive control proving that a known injected delay is detected with the expected effect and CI.

**Recommendation:** add unit fixtures for every statistics and trace edge case, an end-to-end A/A control for each target, and an A/B positive control with an injected deterministic delay. Make these prerequisites for publish mode.

## Plan-to-implementation status

| Strategy element | Status | Review |
| --- | --- | --- |
| One source, three targets | Implemented | Strong control; entries are appropriately small. |
| Zero-bailout/native FGR gate | Implemented | Strong; also archive the actual compiler report. |
| Scenario behavioral equivalence | Partial | DOM snapshots and action completion only. |
| Trace click-to-paint | Partial | Useful method; primary traces and strict event attribution missing. |
| Interleaved sampling | Implemented | Rotation is good; analysis should honor blocks. |
| n/CI stopping horizon | Not implemented | Current runs are under the declared minimum. |
| Multiple-comparison correction | Implemented | Seeded permutation + Holm is a meaningful improvement. |
| Effect size | Not implemented | Required by plan but absent from reports. |
| A/A falsification | Partial | React-only negative control; no positive calibration. |
| Mechanism metrics | Partial | DOM writes only; component calls/allocations absent. |
| Bundle size | Incorrect as reported | Public `stats.js` is loaded but omitted. |
| Memory | Pilot only | V8 heap, n=5, sequential, median only. |
| Build cost | Pilot only | Single fixed-order measurement. |
| Native + 4x profiles | Partial | Separate exploratory runs, not linked publishable evidence. |
| Two-day stability | Not implemented | No publishable stability decision. |
| Micro/adversarial/macro suites | Not implemented | Generalization is currently unsupported. |
| CI smoke/regression gate | Not implemented | No `.github` workflow exists. |
| Raw-data reproducibility | Partial | Parsed samples exist; traces and exact dirty source do not. |
| Threats-to-validity report | Partial | Deviations exist, but no standing comprehensive section. |

## Recommended order of work

1. **Restore truthfulness and provenance.** Remove `stats.js` from benchmark pages, make correctness failure fatal, add clean publish mode, archive exact source/config/bundles, and make `npm run bench` work from a clean clone.
2. **Make timing re-auditable.** Save compressed traces, scope the parser to the target renderer/frame, and add trace fixtures.
3. **Implement the declared statistical protocol.** Separate cold and steady-state modes, add real warmups, n/precision auto-extension, paired block inference, effect sizes, and machine-readable stopping decisions.
4. **Expand correctness and controls.** Add behavioral oracles, target-specific A/A runs, and a known-delay positive control.
5. **Earn broader claims.** Add adversarial and macro suites, complete memory/GC/startup/build metrics, run on two days and a second machine, and use upstream js-framework-benchmark for separately labeled directly comparable results.
6. **Automate regression protection.** Add CI gate/smoke jobs and tests for statistics, traces, reporting, artifact enumeration, and clean-clone operation.

## Publishable-run exit criteria

A run should be labeled publishable only when all of the following are machine-enforced:

- clean source tree and exact source/config/lock/compiler/bundle provenance;
- correctness and behavior gate passes before any timing starts;
- no unapproved fallbacks or unattributed trace events;
- predeclared operations, warmups, sample minimum, stopping horizon, and maximum are satisfied;
- paired inference, multiplicity correction, CI, and effect size are present;
- A/A negative and known-delay positive controls pass;
- all page-loaded bytes are accounted for, with harness bytes separated;
- native and throttled profiles are linked to the same source artifacts;
- second-day drift is at or below the declared threshold, or the metric is marked unstable;
- report contains a complete threats-to-validity section and all unfavorable results from the declared suite.

Until then, the safest summary is: **the harness provides promising, internally useful evidence that FGR can reduce work in this keyed-row workload; it does not yet support general or publication-grade performance claims.**

## Evidence reviewed

- `bench/PLAN.md`, `bench/AUDIT.md`, and `README.md`
- all files under `bench/driver/`, `bench/apps/keyed-rows/`, and `bench/toolchain/`
- all committed manifests, reports, and sample JSON under `bench/results/`
- current `bench/dist/build-meta.json` and the JavaScript files requested by the built pages
- package scripts, Git history/status, ignored build artifacts, and existing test coverage
- upstream requirements and operation definitions in the [official js-framework-benchmark repository](https://github.com/krausest/js-framework-benchmark)
