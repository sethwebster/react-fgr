# Runtime-work report contract

This document specifies the Phase 0 evidence artifact for [#61](https://github.com/sethwebster/react-fgr/issues/61). It measures which runtime performed work. It does not infer runtime work from compiler modes.

The machine-readable contract is `test/corpus/runtime-work.ts`. Schema version 1 is test infrastructure, not a package export.

## Cumulative corpus status

`test/corpus/fixtures/corpus.json` is the canonical registry for Phase 0. It names the compiled-shell control, recorded chatbot inputs, RSC storefront, Next store, ecosystem browser, React differential/fuzz runners, and the immutable #50/#60 reference commits. `test/corpus/corpus-registry.test.ts` verifies every active-tree path and refuses duplicate identities, malformed references, or a false completion claim.

`phase0Foundation` is `passed`; `consumerGate` is `blocked`. The real chatbot characterization uses one pinned upstream checkout, committed copy of the exact integration config, and input identity: stock React passes; standalone #50 retains the historical #58 empty slot; standalone #60 restores non-empty SSR but reaches #50's caught context failure; the explicitly composed #50+#60 reference observes the submitted prompt before the complete weather text, then preserves #51's React-renderable failure; and the active `c744187` candidate clears #58, direct-hook role loss, both mixed-slot provider-context errors, the missing host-spread prompt child, and #75's mixed server representation. A fresh `e51c563` predecessor arm uses the same current normalized consumer lock as `c744187` and retains the client-only prompt, isolating the server-representation change to the package candidate. Under `c744187` the prompt is present in server HTML; the browser finds an interactive input at the first query after settled navigation, submits, and renders the ordered weather response with no empty slot or error page. The timing observation does not distinguish retained server markup from a fast client mount, and the field arm does not claim DOM identity; minimized bridge, RSC, and HMR tests supply the Phase 6 hydration identity and setup proofs. The remaining diagnostics are #80's body-destructured prop source at `data-type` and #81's reserved `key` warning. The result artifact preserves the runner's literal provenance, status, route anchor, build-specific raw byte count and canonical server hash observations, structural slot signature, browser booleans, and raw errors except that React's recognized parameterized `key` warning is canonicalized to a named semantic marker. The semantic digest and behavioral fields prove repeatability; raw bytes and the canonical hash preserve exact per-run observations rather than cross-run stability keys. This proves reproducibility and reference behavior, not candidate or reference success. The cumulative consumer gate remains blocked by #80/#81.

The same immutable consumer/package pair passes the production Next Turbopack build in both candidate and `REACT_FGR=0` control modes, including TypeScript and all 18 generated routes. The webpack candidate and control both compile and then fail at the same consumer-owned route check: `getStreamContext` is not a valid export from `app/(chat)/api/chat/route.ts`. `test/corpus/fixtures/chatbot-build-results.json` and `test/corpus/chatbot-arm-results.test.ts` pin both control comparisons rather than repairing the consumer.

## Run boundary

A report describes one arm, fixture, named trace, and recorded-input identity. The run envelope starts immediately before the initial render or hydration and stops after the trace's last named settle point and cleanup. Counters that use a narrower window state it explicitly; all others cover the whole run envelope. The trace definition specifies Strict Mode, server or client environment, bundler, build mode, input recording, update interval, and settle rules.

The three arm roles are:

- `react-control`: uncompiled source under the repository's pinned React version.
- `candidate`: the active ownership and lowering policy.
- `reference-50` or `reference-60`: the preserved broad fallback, only for a field case that it covers.

An arm may use another stable name, but comparisons state which role it fills. All compared arms carry the same `recordedInputs` content identity and consume that replayed sequence.

## Observation states

Every counter is an observation:

- `observed` carries a measured value. Zero means the collector ran and observed no work.
- `unavailable` means this harness did not collect the metric.
- `unsupported` means the arm cannot represent the measured behavior.
- `invalid` means collection ran but its attribution or integrity check failed.

The last three states require a non-blank reason. Each fixture declares the fields its exit gate requires. `compareRuntimeWorkReports` fails when one of those fields is not `observed`; it does not coerce another state to zero. A report missing any schema field is malformed. A source-evaluated fixture may therefore declare shipped bytes unavailable while a production-bundle fixture requires them observed.

## Counter definitions

| Field | Unit and observation window |
| --- | --- |
| `reactComponentEntries` | Function-body entries by stable, non-integer component identifier. Count every execution attempt, including Strict Mode replay, retries, and abandoned renders, because each consumed runtime work. The fixture declares the complete probe set, including explicit zeroes. A later scheduling artifact may classify attempts by commit outcome; it must not subtract them from this total. |
| `compiledSetupEntries` | Calls to compiled component setup functions by stable, non-integer identifier. Count attempts as work, and retain explicit zeroes from the fixture's declared probe set. A setup reached from abandoned React work is also a scheduling violation recorded by the trace; it is not erased from this total. |
| `compiledReactiveRecomputations` | Executions of compiled reactive nodes from the first settle point through the final named update settle point. Include computed and effect nodes; exclude their initial evaluation, component setup, plain signal writes, cleanup callbacks, and unmount. |
| `domMutations` | `childList`, `attributes`, and `characterData` operations from the first settle point through the final named update settle point, attributed to the runtime whose mutation call committed them. Initial construction and final cleanup are deliberately outside this counter. A `MutationObserver` can validate totals; it cannot attribute a mixed-runtime mutation by itself. Mixed arms remain `invalid` until call-site attribution and observer totals agree. |
| `domMutationObserverTotal` | Aggregate observer counts over exactly the `domMutations` interval. The comparison validator requires each category to equal the sum of its React and compiled attributed counts. |
| `bridges` | Distinct mounted React-to-compiled boundary instances. Creating a wrapper type is not an entry. Remounting a disposed instance creates another entry. |
| `islands` | Distinct mounted compiled-to-React boundary instances. Several React components under one island root count once; separately mounted islands count separately. |
| `maximumAlternatingOwnershipDepth` | Largest number of React/compiled owner changes on a logical render path. The outer owner starts at depth zero; same-owner nesting does not increase it. A portal continues the creator's logical path and does not reset depth at its host container. |
| `hostOwnershipTransitions` | Transfers of mutation authority for an existing host node. Creation has no transition. Adopting server markup into its sole client owner counts once. Moving a node in the DOM without changing its mutation owner does not count. |
| `retainedDomNodeIdentity` | Stable names of explicit identity probes, partitioned into `retained` and `replaced` after the named update. Unprobed nodes make no claim. A name cannot appear in both sets. |
| `hydrationRecoverableErrors` | Calls to the arm's recoverable hydration-error channel during the run. Console text is supporting evidence, not the counter source. |
| `compatibilityDecisions` | One record per compatibility or refusal decision: stable decision ID, crossing edge, final owner, crossing strategy, and a non-empty finite cause set. Duplicate IDs are invalid. |
| `shippedBytes` | Raw production output bytes partitioned into React runtime, compiled runtime, named adapters, and application code, plus their checked total. Source maps and compression are excluded. Shared chunks are counted once per arm. Module attribution comes from the bundler graph, not substring matching. |

Timing is outside schema version 1. A later timing contract must name the instrumented build, warm-up, repetition count, environment controls, and variance threshold.

`test/corpus/bundle-attribution.ts` implements shipped-JS attribution method version 1. It takes each emitted Vite/Rollup chunk once, uses the exact minified UTF-8 chunk length as the total, and apportions all chunk bytes—including wrapper/minifier overhead that has no surviving boundary—across module categories in proportion to Rollup's pre-minification `renderedLength` weights with deterministic largest-remainder rounding. Classification is scoped to explicit react-fgr workspace roots or installed `react-fgr` / `@react-fgr/next` package roots, so similarly named consumer directories remain application code. React runtime, compiled runtime, named adapters, and application reconcile exactly to emitted bytes. Category shares are attribution estimates because minification removes exact per-module byte boundaries; the total is exact. Source maps, CSS, and compression are outside this counter.

## Attribution and scheduling

Function entries count attempts because attempted work still costs time. DOM mutation and retained identity describe committed host state. The trace records whether React work committed, was replayed, or was abandoned when that distinction is observable. Until Phase 7 defines concurrent ownership, an arm fails its scheduling gate if abandoned React work causes compiled cells or live DOM to change.

Exactly one runtime owns mutation of a host node at a time. Component ancestry does not supply attribution. In particular, a compiled shell does not make mutations inside its React island compiled mutations.

Portals follow logical ownership for alternating-depth calculation and physical mutation ownership for DOM attribution. A portal host outside the creator's DOM subtree therefore changes neither rule.

## Canonical artifacts

All persisted text uses UTF-8 and one trailing newline. Re-normalizing a canonical artifact must reproduce the same bytes.

### Runtime-work JSON

`canonicalRuntimeWorkReport` validates every schema field, sorts strings by explicit UTF-16 code-unit order, sorts compatibility decisions by ID, and sorts and deduplicates cause sets and identity names. It rejects integer-index map keys, which JSON would reorder numerically, and sparse arrays, which JSON would convert to `null`. It verifies idempotence before returning. Trace step arrays, when added to a surrounding corpus artifact, preserve chronological order.

`compareRuntimeWorkReports` supplies the checks that one report cannot perform. The caller names required observed fields. Requiring `domMutations` also requires `domMutationObserverTotal`. The validator requires one fixture, trace, and recorded-input identity; checks attributed mutations against the observer total; and requires repeated reports for the same arm to be byte-identical. Different arms may have different work counts.

### Recorded inputs and traces

Record network responses, model tokens, clock reads, random values, and external-store emissions at the boundary where the application observes them. Each record carries a fixture-local sequence number. Replay uses that sequence, not wall time. Object keys are sorted; event and token arrays retain recorded order. Secrets and transport-only headers are excluded before persistence.

`test/corpus/fixtures/chatbot-weather.json` records the weather response and 10 ms word-stream clock advances from `vercel/chatbot` commit `c2f8235`, Git blob `efcc7a1`. Its network channel is explicitly `none`. `test/corpus/recorded-inputs.test.ts` drives three independent replay cursors through one shared consumer under the reserved labels `react-control`, `candidate`, and `reference`. Every cursor sees the same canonical artifact without sleeping, and wrong, missing, extra, or out-of-order reads fail by label and sequence. Identity is computed over validated canonical bytes, not the source formatting of the JSON file.

`test/corpus/chatbot-arm-runner.ts` binds those model events to real stock, candidate, and reference chatbot arms. It validates the consumer commit and exact dirty-file set, normalized package/lock hashes, resolved React/Next/AI versions, config bytes, `REACT_FGR` mode, package commit/overlay, and equality between built source and installed package artifacts. It clears only the disposable consumer's generated `.next` cache, launches with an explicit environment allowlist and sole deterministic preload, awaits process-group shutdown with bounded SIGTERM/SIGKILL cleanup, and closes Chromium in `finally`. `chatbot-arm-manifest.json` records the portable construction recipes and all five source identities; its runner uses the repository's exact `tsx` development dependency. The runner preserves provider event order and validates the terminal stop/usage event, then translates that provider stream into the AI SDK UI-message envelope consumed by `/api/chat`.

The browser installs a sampled mutation trace before submission and independently inspects the intercepted `/api/chat` POST body. Both stock and the composed reference prove weather was absent initially, the exact prompt was requested and rendered in an earlier mutation sample than the complete weather text, and the composed arm records #51's error-page replacement in a still later sample. Browser checks cover content and order, not timing: the recorded 90 ms clock schedule remains proven by the input replay test and is deliberately not slept in browser runs. Non-local requests and data APIs are stubbed, the root response must be HTTP 200 with the documented Pyodide layout script anchor, every outcome is fail-closed, and every stable live field must equal the exact validated `chatbot-arm-results.json` record.

Next dev generates a new Turbopack module identity on each clean compilation. Canonicalization parses before it normalizes: per-request IDs propagate only inside script text, and exact Next asset URLs normalize only as parsed attribute values. The runner requires two requests against one compiled server to be byte-identical after normalization. Stored byte counts and full canonical hashes identify that specific clean compilation and are intentionally excluded from cross-compilation equality. A separate body-structure digest removes the head plus script, style, template, and Next resource-link nodes; drops ordinary comments and volatile `id`/`style`/`nonce`; normalizes generated relationship IDs; and preserves body element order, authored text, stable attributes such as class/ARIA/data, and Suspense/FGR markers. Tag, text, and class mutants prove that digest remains an exact cross-compilation semantic gate. Route, slot signature, browser trace, errors, consumer package/lock hashes, resolved React/Next/AI versions, and all package provenance are also exact gates.

### Server HTML and Suspense markers

Canonicalization preserves text, element order, namespaces, meaningful whitespace, and React's structural Suspense comments (`$`, `$?`, `$!`, and `/$`). It normalizes attribute order and quoting and removes only an explicitly versioned allowlist of framework metadata. It must not parse through a browser DOM, because browser repair could hide invalid server output. Runtime-private empty anchors may be represented by a stable token; they are not silently deleted.

`canonicalServerHtml` in `test/corpus/canonical-artifacts.ts` emits a versioned token artifact rather than reparsed HTML. It preserves Suspense, FGR slot, ordinary comment, text, tag-case, namespace-sensitive attributes, and raw script bytes in order. Attribute order/quotes normalize, as do only Next's request identity inside script text and exact parsed Next asset attribute values. The tokenizer validates balanced generated markup and fails by byte offset. It intentionally does not claim full HTML5 error recovery. `canonicalServerStructure` is the separately named cross-compilation body projection described above; it is not a replacement for the full artifact.

### Manifests; plans remain blocked on Phase 1

Normalize path separators to `/` and replace the declared corpus root with `<root>`. Sort modules by normalized path, declarations and edges by stable source identity, diagnostics by `(file, location, code, decision)`, and every cause set lexically after deduplication. Omit elapsed time, process IDs, absolute temporary paths, discovery order, and cache timestamps. Importer-first and exporter-first runs must then produce byte-identical output.

`canonicalManifestSet` applies the path and discovery-order rules to the current `ManifestSet` shape while preserving ABI, modes, hook shapes, roles, and runtime convention. Ownership plans and cause sets are not normalized yet: Phase 1 must define their schema before a canonicalizer can preserve rather than invent their semantics.

## Compiled-shell falsification control

The Phase 0 instrumentation fixture `compiled-shell-react-app` has a compiled `CompiledShell` and one bare-package, React-owned `ReactApp` island. `test/corpus/runtime-work-control.test.ts` runs it beside its React control. Its `mount-update` trace mounts once, settles, resets the update-window counters, updates state once without replacing the probed output node, settles, and unmounts outside the update window.

Without Strict Mode, the required report is:

- React entries: `ReactApp = 2` (mount and update).
- Compiled setups: `CompiledShell = 1`.
- Compiled reactive recomputations: `0` after initial settle.
- DOM mutations for the update: React `characterData = 1`; every compiled mutation count is `0`; the observer total agrees.
- Bridges: `0`; islands: `1`; maximum alternating depth: `1`.
- Host ownership transitions: `0`; the React output probe is retained.
- Hydration errors and shipped bytes are explicitly unavailable in this client-mount, source-evaluated fixture.

The compatibility record attributes the island to the crossing edge and its finite causes. A compiler census may call the shell native, but this report shows that the useful update remained React-owned.

## Failure rules

A corpus comparison gate fails when:

- a fixture-declared required observation is not observed;
- canonicalization is not idempotent;
- repeated runs differ after normalization;
- observer mutation totals disagree with attributed mutation calls;
- an identity probe is both retained and replaced;
- byte partitions do not sum to `total`;
- a compatibility decision has no cause or a duplicate ID;
- or compared arms carry different recorded-input identities.

Schema validation enforces malformed values, sparse arrays, identity contradictions, byte totals, and compatibility causes. `compareRuntimeWorkReports` enforces required observations, repeated-run equality, mutation-total agreement, and recorded-input equality. The future corpus harness supplies the independent repeated runs and observer/call-site measurements to those pure validators. These failures cannot be converted to warnings when claiming a Phase 0 or later exit gate.
