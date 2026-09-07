# Status: what is defensible, what is partial, what is next

Living document. Last revised 2026-08-28, against the body-level props
destructuring regression and the v0.2.25 release candidate.

**The rule for this file:** a capability is *ready* only if something in the
repository proves it — a test, a benchmark run, or a browser pass — and the
evidence is named on the same line. Anything else is partial or not started, no
matter how finished it feels. When a claim here and the code disagree, the code
is right and this file is stale; fix it.

**And when React is the oracle, the evidence has to be React.** A claim about
React semantics does not reach *ready* on our own output alone: it belongs in
Partial with a linked issue naming the plan to reach compatibility, and it comes
back once a differential test proves it. `test/differential/` is where that
proof lives — the same fixture under React 19 and under the compiled runtime,
compared.

This was added on 2026-08-20 after a week in which every claim checked against
React for the first time turned out to have a fault in it, eight for eight. The
worst of them, `onChange` firing on blur, had three tests *asserting* the
divergence, because they were written against our own behaviour and passed for
months.

The rule is narrow on purpose. A claim about this toolchain — `rfx build`,
`compile-deps`, the calling convention, HMR, the Vite plugin — has no React to
compare against, and our own output *is* the thing being claimed. Those are
ready on their own evidence, and a rule that demanded otherwise would be noise
people learn to skip.

## Ready

| Capability | Evidence |
| --- | --- |
| State, context, refs, `useReducer`, `useMemo`/`useCallback`, `useSyncExternalStore`, `useId`, `useImperativeHandle` | `test/differential/core-hooks.test.ts` (asserted against React 19), plus `test/semantics.test.ts`, `test/compile.test.ts` |
| Effect phases and commit ordering: insertion → refs → layout → passive, on mount, update, deletion and remount | `test/differential/lifecycle.test.ts` |
| Lazy `useState` initializers, `useEffectEvent`, and the `React.` namespace forms | `test/differential/hooks.test.ts` |
| Suspense, `use()`, `lazy`, error boundaries, portals, `memo` | `test/semantics.test.ts`, `test/differential/async.test.ts`, `test/differential/boundary.test.ts` |
| Transitions, `useOptimistic`, `useActionState`, React 19 async Actions | `test/transition.test.ts`, `test/differential/hooks.test.ts`, `test/differential/async.test.ts` |
| Ordering guarantees under deletion and re-entrancy (the "zombie child" class of bug) | `test/differential/zombie.test.ts`, `test/differential/lifecycle.test.ts` |
| `forwardRef` compiles natively — ref as a prop, callback refs, imperative handles, `memo(forwardRef(…))` | `test/differential/forward-ref.test.ts`, `test/compile.test.ts` |
| React interop both directions: React component inside compiled code (island), compiled component inside React (bridge), including reactive children and presence changes | `test/react-island.test.ts`, `test/differential/bridge.test.ts` |
| Real ecosystem libraries end to end — zustand, jotai, valtio, Redux Toolkit, immer, TanStack Query/Table, SWR, react-hook-form, react-router, react-select, Radix, react-hot-toast, framer-motion (incl. `AnimatePresence` exit animations), react-use, usehooks-ts, react-i18next, date-fns | `test/ecosystem-*.test.ts` |
| Cross-module compilation: relative hooks and components resolve by analysis, in any transform order | `test/cross-module.test.ts` |
| Vite links direct named imports and default JSX imports from ordinary React modules to compiled exports in explicitly included files. The sibling manifest decides per export, so a component bailout stays React. The generated module owns the bridge; consumer source stays unchanged, including under Strict Mode and reactive prop updates | `test/vite-react-import-link.test.ts` (production Vite build and Chromium) |
| A bridged compiled subtree that suspends past every compiled boundary — a runtime `lazy` rendered by a bailed-out parent under React's `Suspense`, or a compiled `use(promise)` at the bridge root — suspends through React's boundary: fallback shown, host hidden, subtree rebuilt once on settle, under Strict Mode, with no uncaught promise | `test/react-island.test.ts` ("React Suspense over a bridged compiled subtree"), `test/vite-bridge-suspense.test.ts` (production Vite build and Chromium) |
| A runtime `lazy` renders what it loaded by its kind: a compiled target is called in the compiled convention, a bailout or never-compiled React component is islanded so its hooks run in a React render — under a native parent and under a bailed-out parent's bridge alike | `test/semantics.test.ts` ("lazy under a compiled parent"), `test/react-island.test.ts` ("renders a lazy bailout target through React"), `test/vite-bridge-suspense.test.ts` (production Vite build and Chromium) |
| Vite plugin with HMR that updates a compiled leaf without refreshing its React parent | `test/hmr.test.ts` (real Vite + Chromium) |
| The composite demo app works in a real browser and compiled components run once | `test/ecosystem-demo.test.ts` (real Vite + Chromium) |
| Performance against React 19 at v0.2.8: five significant wins (swap-rows 0.37×, select-row-10k 0.22×, remove-row 0.71×, append-1k 0.79×, partial-update-10k 0.87×), no significant losses, DOM-equivalence gate passing; create/replace at statistical parity under that run's conditions | `bench/results/2026-08-22T14-56-50-415Z` (M4 Pro; paired A/A `…T15-24-12-111Z-aa` passing) · prior baseline `…2026-08-17T21-20-11-078Z` |
| The always-on DOM seam guards cost nothing measurable: two production builds differing by exactly the two `guardValue` call sites, arms of one run, no operation significantly slower — guards stay universal | `bench/results/2026-08-22T18-02-23-759Z-ab` |
| Server rendering to HTML without a DOM (`react-fgr/server`) | `test/differential/server.test.ts` (asserted against `react-dom/server`) |
| A compiled subtree inside a React server render emits its markup (`renderBridged`), and the client adopts it — surviving later React re-renders above the seam | `test/differential/bridge-server.test.ts`; gate and A/A pass on the stage-4 commit, `bench/results/2026-08-17T22-44-41-873Z` and `…T23-13-16-977Z-aa` |
| React children passed into a bridge server-render into the slot and hydrate without a mismatch or duplication; the portal defers past React's hydration pass (React's `HostPortal` never resets hydration state). Stated limit: the server preview of those children renders with default React context values — the client copy, which replaces it pre-paint, has the real ones | `test/differential/bridge-server.test.ts` ("a bridge given React children") |
| A seam value arrives as a value in every representation a bridge can hand out — including an accessor returning a compact source (whole props object forwarded into a hook), the fourth real-app crash. DOM seams fail loudly by name if an internal representation ever escapes again | `test/differential/seam-representation.test.ts`, `test/signal.test.ts` ("readInput at a component seam") |
| An island inside a bridged subtree claims its server `<fgr-island>` host at hydration, so the next compiled component's template claim stays aligned; the portal's children replace the server copy pre-paint. Stated limit: a legacy-`renderToString` *outer* pass (not Next's Fizz) cannot nest component-holding island/children markup — the legacy renderer's module state is not re-entrant | `test/differential/island-bridge.test.ts` (proven failing on the prior runtime with the fifth real-app crash's exact error) |
| The generated differential fuzzer: seeded idiomatic fixtures drawn from the seam families behind every wild crash, run under React and the compiled runtime (plus a bridge arm and a server-parity leg) and compared observable-for-observable at mount and after every click. 80 cases in the suite; `FGR_FUZZ_CASES` sweeps, `FGR_FUZZ_SEED` replays. 2000-case sweep clean after its first find. Member value-reads off hook positional parameters normalize through `readInput` (the sixth seam family, found at seed 71 of the first run) | `test/fuzz/fuzz.test.ts`, `test/fuzz/generator.ts`; the find pinned in `test/differential/seam-representation.test.ts` |
| Fuzzer robustness pass: plan/realize split with verified greedy shrinking (minimal repro printed on failure); driven props from a stateful Root (present-value and update paths, incl. React-writes-bridge-props), presence toggles, context updates, effect/cleanup trace oracle across unmount, hydration leg (server HTML → adopt → click script), bridge arm on normalized DOM; nightly 5000-case sweep in CI. Its first hour found the seventh family: provider children now mount as per-item slots so hydration claims in document order | `test/fuzz/`, `.github/workflows/fuzz.yml`; the find pinned in `test/differential/hydrate.test.ts` ("a context provider inside hydrated markup") |
| `next/image` compiles: the default import resolves to a compiled adapter over Next's pure `getImgProps` and default loader — srcset/sizes/fill/blur/priority-preload semantics are upstream code executing unchanged; the store renders an Image through the adapter and the real component with identical output across all three arms. Stated limit: `getImageProps` importers keep the real package | `test/next-loader.test.ts` ("the next/image adapter"), `test/next-store.test.ts` (`markImages` observable) |
| `next/link` compiles: the default import resolves to a compiled-convention adapter executing Next's own prefetch and navigation internals unchanged; the store's purchase flow drives a real Link click identically under Turbopack, webpack and mainline React, and its census went to 12 native, 0 compat, zero islands. Stated limits: `legacyBehavior` throws; `useLinkStatus` importers keep the real package | `test/next-loader.test.ts` ("the next/link adapter"), `test/next-store.test.ts` |
| Spread and rest props compile (#41): `{ label, ...rest }` binds a reactive remainder record over the props input (per-key reads subscribe individually; key additions/removals propagate, including across a bridge); `<input {...rest} />` reconciles the merged attribute set in source order with later-wins, routing events, controlled values, class and style through their existing paths and removing keys that disappear; a spread onto a compiled component forwards the record through the ordinary accessor seam and an island snapshots it to plain values per commit. Server render emits the merged attributes and hydration adopts without rewriting equal ones (MutationObserver-verified). Stated limits (rest reads since superseded by the #55 row): a rest binding read as a value keeps the narrowed `rest-props` refusal; JSX spread children keep `spread-child`; `key` inside a spread does not key a compiled list row; a ref arriving through a spread attaches once and does not re-attach on change | `test/spread-props.test.ts`, `test/spread-hydrate.test.ts`, `test/differential/spread-props.test.ts` (asserted against React 19), fuzzer `spread` segment in `test/fuzz/generator.ts` (400-case sweep clean) |
| Static-key reads off a rest binding (#55): `rest.value` and `rest["aria-label"]` normalize onto the props-object read path before the body is analyzed, so a wrapper that reads one key and forwards the remainder compiles whole — reactive per key in a view (an unrelated key's change re-runs nothing), snapshotted at invocation in a handler, key-level dependencies in an effect (`[rest.defaultValue, rest.value]` re-runs on the read key and not on a forwarded one), `undefined` for an absent key and for one the pattern destructured, and a plain value across an island seam. The value adopts on hydration without a rewrite. `rest-props` now names what it refuses: a computed key, enumeration, a write through the record, and an escape into an opaque call — and a unit that bails for an unrelated reason is re-emitted from unmodified source. Two holes on the shared props path were fixed to get there: a bracketed key (`props["aria-label"]`) reached the DOM as its accessor, and a handler's snapshot prelude called the prop, which throws for the compact sources a bridge hands down | `test/rest-reads.test.ts` (17 tests: claim/refuse taxonomy, per-key granularity, handler snapshots, effect re-run counts, island delivery, bridge snapshot), `test/spread-hydrate.test.ts` ("adopts an attribute whose value came from a rest read"), `test/differential/spread-props.test.ts` (two fixtures asserted against React 19, including a key that appears and disappears) |
| The compilation census (#29): counts by mode, islands by import specifier, React-fallback modules with causing diagnostics; one-line summary per build, JSON artifact on demand, and a committed-baseline regression gate that fails the build when a native unit deopts. Diagnostics print once per file content (the per-layer duplication is gone) | `test/census.test.ts`, `test/next-store.test.ts` (the store's breakdown pinned), README ("The compilation census") |
| The Phase 0 runtime-work control distinguishes compiler coverage from who performs an update: a compiled shell around one bare-package React app reports one compiled setup but zero compiled recomputations, two React app entries, one React-owned text mutation, retained node identity, one island at alternating depth 1, zero measured host-owner transitions, matching observer totals, and byte-identical repeat artifacts. The React control reports the shell itself as React work; hydration and bundle bytes are explicitly unavailable in this client-mount, source-evaluated fixture | `docs/runtime-work-report.md`, `test/corpus/runtime-work.test.ts`, `test/corpus/runtime-work-control.test.ts` |
| The first deterministic field input trace is provenance-backed to `vercel/chatbot` commit `c2f8235` / blob `efcc7a1`: the upstream mock weather model's exact start, nine word deltas, 10 ms clock advances, end, finish, usage, and literal content identity replay without sleeping. Independent cursors receive byte-identical canonical inputs, and the real chatbot arm runner binds their model events to stock, candidate, and reference UI streams under the exact frozen Next config, source/package identity, and launch mode. Missing, extra, wrong, or out-of-order reads fail; browser replay verifies initial absence and prompt-before-weather order while the input test separately verifies the 90 ms schedule | `test/corpus/fixtures/chatbot-weather.json`, `test/corpus/recorded-inputs.test.ts`, `test/corpus/chatbot-arm-runner.ts`, `test/corpus/fixtures/chatbot-arm-manifest.json`, `test/corpus/fixtures/chatbot-next.config.ts.txt` |
| Phase 0 current-artifact normalization is deterministic without repairing invalid output: the full server token stream preserves text/whitespace, namespace-sensitive case, raw Flight scripts, ordinary/Suspense/FGR markers and order while normalizing attributes plus named Next request/asset metadata. A separate cross-build body digest removes framework resources/volatile IDs but preserves tag, text, class, stable attribute, and structural-marker changes; mutants prove each boundary. Current package/module manifests normalize checkout roots and discovery order while preserving ABI, modes, hook roles and runtime convention | `test/corpus/canonical-artifacts.test.ts`, `docs/runtime-work-report.md` |
| The cumulative corpus is machine-registered rather than implied and Phase 0A is passed: compiled-shell, chatbot recording, RSC storefront, Next store, ecosystem browser, React differential/fuzz, and immutable #50 (`124dfb5`) / #60 (`a14d152`) reference arms. Clean provenance-bound replay proves stock React fully passes; standalone #50 preserves #58's old empty SSR, standalone #60 reaches #50's caught context failure, and composed #50+#60 observes prompt-before-weather then preserves #51's `HTMLDivElement` React-child failure. The active `c744187` candidate includes the prompt in server HTML, finds an interactive input at the first query after settled navigation, and completes the ordered weather turn with zero empty slots and no error page, then exposes #80's body-props source error and #81's reserved-key warning. The field arm does not prove DOM identity; minimized bridge/RSC tests do. The cumulative consumer gate remains blocked by #80/#81 | `test/corpus/fixtures/corpus.json`, `test/corpus/corpus-registry.test.ts`, `test/corpus/fixtures/chatbot-arm-results.json`, `test/corpus/chatbot-arm-results.test.ts` |
| Phase 1 ownership policy is explicit and executable without lowering changes: five owner constraints resolve arbitrary complete fact sets with stable cause IDs; 64 owner/knowledge/role crossings select one strategy; SCC edge kinds decide propagation and terminate independent of order; scheduling permits live publication only in named committed phases; and every supported bundler/HMR integration shares one invalidation relation. The glossary and ADR keep owner, knowledge, and strategy distinct | `docs/ownership-plan.md`, `test/ownership-plan-spec.ts`, `test/ownership-plan.test.ts`, `CONTEXT.md`, `docs/adr/0001-one-immutable-ownership-plan.md` |
| Phase 2's minimal production plan slice resolves #48/#49/#52 through one deferred-edge registry: serialized Next include constraints govern loaders and sibling lookups; every React-owned fallback reason runs the same compiled-hook refusal before returning; cached sibling manifests relink on source/policy changes; importer/exporter and webpack/Turbopack projections are canonical; and later `memo(local)` aliases are collected before JSX analysis without moving source or changing TDZ behavior. The unrelated declaration remains native | `packages/next/src/ownership-plan.ts`, `packages/next/src/index.ts`, `src/compiler/manifest.ts`, `src/compiler/analyze.ts`, `test/next-ownership-plan.test.ts`, `test/next-loader.test.ts`, `test/later-memo-binding.test.ts` |
| Phase 3 proves a public React-slot mechanism: the smallest slot-bearing host closure stays in the outer React tree while real fine-grained signals own computation and publish committed snapshots. Server markup matches a React control; hydration retains the region and keyed child; context and ref survive a compiled local update; compiled parent setup remains one; compiled DOM mutations remain zero | `docs/adr/0002-react-owned-slot-host-closures.md`, `test/react-slot-feasibility.test.ts` |
| Phase 4 context adapters are directional and edge-local: known React-provider identities seed bridges through public `useContext` and publish only on commit; React 19 `use(Context)` handles only late server discovery; abandoned Suspense work cannot leak; server snapshots avoid renderer-private slots; compiled providers preserve nearest scope, `Object.is`, and cleanup for compiled consumers; React consumers receive a real Provider while an unrelated declaration remains native. The audit records `b17b4be` clearing both field provider-context errors; immutable `c744187` evidence carries a server-represented, interactive PromptInput flow through an ordered chat turn without either error, while minimized bridge/RSC tests carry hydration identity | `docs/adr/0003-context-adapters-publish-committed-values.md`, `src/runtime/react.ts`, `src/compiler/analyze.ts`, `src/compiler/lower.ts`, `test/foreign-context.test.ts`, `test/package-manifest.test.ts`, `test/next-ownership-plan.test.ts`, `test/corpus/fixtures/chatbot-arm-results.json` |
| Phase 5 adapts escaping JSX at the callback edge: the #51/sonner shape returns a keyed React element while `Toast` remains native behind one bridge; the same key retains DOM identity and one setup; compiled component and hook callers stay lowered as `compat`; compiled calls to ordinary React-value helpers create one narrow reactive island; unrelated state/view remains native. Known non-render/deferred callbacks and direct opaque DOM sinks refuse by name instead of receiving a guessed value. Clean `c744187` evidence reaches the real weather-toast turn; its remaining `data-type` failure is #80's body-props source role, not a renderable-value escape | `docs/adr/0004-escape-jsx-as-react-values-at-callback-edges.md`, `src/compiler/analyze.ts`, `src/compiler/lower.ts`, `src/runtime/react.ts`, `test/escaping-renderable.test.ts`, `test/next-ownership-plan.test.ts`, `test/corpus/fixtures/chatbot-arm-results.json` |
| Phase 6A keeps a stateless stable linear foreign descriptor chain outer-composable only when exact incoming children provably reach its leaf. Phase 6B–6D mark mixed child carriers separately without changing native mode: one prepared object graph supplies the hydration snapshot and committed live state, the outer React render owns exact hosts, and committed stores publish object mutations and later opaque children. Tests cover exact server topology, zero hydration recovery, compiled/package/ambient context, Strict Mode, controlled input, refs/effects/cleanup, raw HTML, parent/provider updates, deletion, keyed and HMR identity, Fizz fallback/reveal/rejection, React retry, and a Vite RSC shell retaining its server node, local state, and one setup through four later payloads. A fresh `e51c563` predecessor and `c744187` share lock `93c79b…`; only `c744187` server-renders the prompt, and two candidate runs find an interactive input at the first query after settled navigation and preserve the ordered turn with only #80/#81. The field arm does not claim DOM identity; the minimized tests carry that proof. Production Turbopack candidate/control both typecheck and pass 18 routes, while webpack candidate/control compile and reject the same consumer `getStreamContext` export. Phase 6's consumer boundary passes; cumulative Phase 0B remains open | `docs/adr/0002-react-owned-slot-host-closures.md`, `docs/adr/0005-compose-stateless-foreign-slot-closures.md`, `src/compiler/analyze.ts`, `src/compiler/lower.ts`, `src/runtime/react-projection.ts`, `src/runtime/react.ts`, `test/differential/bridge-server.test.ts`, `test/differential/stream.test.ts`, `test/react-island.test.ts`, `test/rsc.test.ts`, `test/hmr.test.ts`, `test/corpus/fixtures/chatbot-arm-results.json`, `test/corpus/fixtures/chatbot-build-results.json` |
| #76 preserves direct hook forwarding without fallback: compiled and built-in results retain their value/array/object roles and argument convention; an unknown foreign hook still crosses through one hook island; state/reducer/memo/context updates stay live. No-result hooks and JSX-hidden callbacks refuse by name. The audit records `3d41cd2` removing the old `attachments.files` error and `b17b4be` clearing the later provider errors; immutable `c744187` evidence completes the ordered turn without regressing either hook or provider path. The next exact source-role failure is #80 | `docs/adr/0006-forward-direct-hook-results.md`, `src/compiler/analyze.ts`, `test/direct-hook-forward.test.ts`, `test/external-hooks.test.ts`, `test/foreign-context.test.ts`, `test/corpus/fixtures/chatbot-arm-results.json` |
| Production JS byte attribution is implemented and exact-total: each minified Vite/Rollup chunk is counted once, exact UTF-8 bytes are apportioned by pre-minification module rendered-length weights with deterministic largest-remainder rounding, and React runtime + compiled runtime + named adapters + application reconciles to the emitted total. Category shares are explicitly estimates after minification. Real React and compiled-runtime production builds pin classification and zero-cross-runtime controls | `test/corpus/bundle-attribution.test.ts`, `test/corpus/bundle-attribution.ts`, `docs/runtime-work-report.md` |
| A React (bailed) unit calling a sibling-compiled hook goes through `useCompiledHook`: the compiled graph runs in its own root under React's lifecycle, arguments flow through post-commit source refreshes, accessor outputs re-render the caller, and the caller sees plain values by manifest role — the ninth field crash (a truthy `isActive` accessor walked a React guard into `document` during prerender). Same-module cases still demote via convention-follows-caller | `test/compiled-hook-adapter.test.ts`, `test/compiled-hook-adapter-server.test.ts`, `test/next-store.test.ts` (/focus page, three arms) |
| An island mounted mid-`materialize` no longer drains a sibling slot's unparented marker (the eighth field crash: false conditional + island-holding-a-bridge fragment sibling under prerender); `pendingSlots` is stashed around `islandMount` | `test/differential/island-slot-sibling.test.ts` (fails pre-fix), `test/next-store.test.ts` (/expand page) |
| The diagnostics sidechannel (#30): advisory diagnostics render as one grouped block (summary line, then per-file advisories) instead of interleaving with bundler output — loaders append JSONL events to a per-project, per-phase tmpdir file; a first-claimant-elected watcher in Next's main process prints per dev burst and exactly once at build end, under Turbopack and webpack alike (the old Turbopack no-summary limit is gone); Vite buffers in-process and prints from `buildEnd`. Fatals stay inline; `diagnostics: "inline"` restores per-transform warnings. Stated limit: the dev burst boundary is a 400ms quiet heuristic | `test/diagnostics-sidechannel.test.ts`, `test/census.test.ts` (Vite build-end block), `test/next-store.test.ts` (exactly one summary line per compiled arm) |
| tsconfig `paths` aliases in the Next loader: an aliased local hook compiles in the compiled convention instead of hook-islanding its module back to React; an aliased component follows the sibling rules (a clientBoundary sibling's compiled unit binds direct through its raw export — see the #36 row — a directive-less local module islands as local code, and the compiled-hook refusal names aliased seams). JSONC and `extends` chains parse; the tsconfig chain becomes a bundler dependency of every compiled dependent. Stated limits: a `paths` target inside `node_modules` is refused (a remapped package is not application code), and bare-`baseUrl` resolution without a `paths` pattern is not attempted | `test/next-loader.test.ts` ("tsconfig paths aliases"), `test/next-store.test.ts` (aliased hook and component through all three arms) |
| A compiled importer of a client-boundary sibling calls the raw compiled export directly (#36): the seam exports each compiled unit under `rawExportNameOf(name)` beside its bridge, the sibling manifest carries the true mode in `boundary`, and the lowered import binds the raw name — no bridge round trip, `client-boundary-direct` info diagnostic. A module the Next loader leaves on React (#59) instead keeps a fallback manifest with no compiled hooks or raw boundary exports, including when its importer transforms first, so callers island the ordinary export rather than requesting a nonexistent `__fgr$raw$X`. Islanding forced by the seam alone (a member-expression target) warns as `client-boundary-island` instead of staying invisible. The fragment claim-order fix this exposed: an eager child after a lazy slot now becomes a slot itself, so hydration claims in document order | `test/client-boundary-sibling.test.ts`, `test/next-loader.test.ts` ("aliased sibling", "a component imported from a React-fallback sibling"), `test/hydrate-claim-order.test.ts` ("eager sibling after a lazy slot"), `test/next-store.test.ts` (/expand, three arms) |
| A React island renders on the server (`react-fgr/runtime/react-server`) and is adopted by `hydrateRoot` on the client, with a compiled provider's context reaching it | `test/differential/island-server.test.ts` |
| Extended control flow in unit bodies (#43): a body is a guard tree — guard ladders of early returns (multiple guards, statements between them, branch-local `const`s, `if`/`else` where a side returns) lower to nested `when` with branch-scoped bindings; `switch` with literal case labels lowers to `match` with typed keys so strict comparison survives (`case 1` ≠ `case "1"`); `const a = []; for (const x of list) a.push(<jsx key/>)` rendered once folds to the list machinery; the same guard tree folds to one nested-conditional return in hooks — which also fixed a silent bug where a hook's early return was dropped and the final branch always won. Conditional hook calls (in a branch or after a guard) refuse under the dedicated `conditional-hook` code; post-branch reassignment and near-miss shapes refuse by name under the existing code family. Effects across branch switches follow `when`/`match` ownership (cleanup → next setup), and guard ladders hydrate by adoption exactly as the equivalent ternary | `test/control-flow.test.ts` (claim/refuse taxonomy, claim/refuse taxonomy, branch toggles, DOM identity, effect/cleanup traces across `when` and `match` switches, hydration roundTrips), `test/throw-guard.test.ts` (message taxonomy) |
| A conditional narrowing several `let`s compiles (#56): an `if`/`else if`/`else` chain whose every branch only assigns `let`s declared immediately above it folds each name into its own derived value over the same conditions — the ternary chain per value, written for you. Reactive names become per-read thunks and non-reactive ones stay setup constants, so a consumer reading one narrowed value re-runs only when that value changes (asserted against React 19's own dep comparison); no branch taken keeps the declared initializer; an `else` covering every path drops it. Hook bodies included, so the field shape's consumers resolve it natively and the `cross-module-hook` cascade clears. Composition with #43 is explicit: a chain that returns from a branch belongs to the guard tree, a chain that only assigns belongs to this fold, and a set narrowed *inside* a returning branch compiles. Refusals name what they saw: a condition the compiler cannot prove pure once more than one name narrows (one name still folds — nothing is duplicated), a branch doing anything beyond assigning, a nested conditional inside a branch (with the flattening spelled out), a name assigned elsewhere, an effectful initializer standing in for a skipping branch, a name read while it still holds its initializer, and post-view reassignment. A hook call in a branch keeps refusing as `conditional-hook` | `test/control-flow.test.ts` ("a conditional narrowing several lets", "narrowing refusals": 16 tests incl. the field fixture, effect-granularity trace, DOM identity, cross-module manifest round trip), `test/differential/compiler-coverage.test.ts` ("a conditional narrowing several lets", React 19 as oracle across every arm) |
| Hydration (`react-fgr/runtime/hydrate`): server markup is adopted by identity, not rebuilt; the result matches both a fresh client render and React's, and the graph stays fine-grained afterwards | `test/differential/hydrate.test.ts`; costs nothing measurable — `bench/results/2026-08-17T22-16-59-079Z-ab` |
| Publishing a compiled package: `rfx build`, the `react-fgr` export condition, consumer-side manifest discovery | `test/package-manifest.test.ts`, `test/diagnostics.test.ts` (cli: package build) |
| Compiling an installed dependency that ships no compiled build (`rfx compile-deps`), and resolving the result only for compiled importers | `test/compile-deps.test.ts`, including `usehooks-ts` compiled and run end to end |
| Compiled artifacts carry the calling convention they were built against, and a consumer refuses a mismatch | `test/package-manifest.test.ts` |
| React's injection protections: `javascript:` URLs neutralized and handler-shaped attributes dropped, in static templates, dynamic bindings and server output (RFX-SEC-001) | `test/differential/injection.test.ts` |
| Context crosses the React seam both ways: a compiled provider reaches a React island, a React provider reaches a compiled subtree, the nearest provider wins either way, and a package may mix compiled and islanded exports around one context | `test/differential/context-seam.test.ts`, `test/package-manifest.test.ts` |
| React Server Components: a compiled `"use client"` module publishes its components as bridges, the `react-server` graph is left to React, and a Server Component's props change a compiled child that keeps its state and its DOM | `test/rsc.test.ts` (a real dev server in Chromium), `examples/rsc` |
| `useImperativeHandle` lifecycle and defaulted forwardRef refs (#45): attach/detach ordering traced — detach (null or the function ref's returned cleanup) before reattach on a dep change, null on dispose — for function and box refs alike; a written deps array that omits a factory read reports `deps-inferred` and is tracked; a non-array deps argument refuses (`deps-shape`); `forwardRef((props, ref = null) => …)` unwraps and compiles native (absent ref reads null); remaining pattern/default shapes island with the shape named in `forwardref-island`; the handle crosses the bridge via the ref-as-prop path under Strict Mode replay | `test/imperative-handle.test.ts`, `test/differential/forward-ref.test.ts` (React as oracle), `test/differential/core-hooks.test.ts` |
| JSX in arbitrary expression positions (#42): render props compile — a function-valued prop (or function-as-children) whose return is a view lowers to a view-returning function behind the `renderProp` marker; a compiled callee calls it and materializes the result (keys, reorder identity, argument-driven re-materialization), a React island receives an element-producing callback and the produced view updates fine-grained in place. `const x = <jsx/>` locals inline per view-position use (multi-use = independent materializations, prop position included), composing in guard branches, list rows, and through the guarded-`let` fold; a stored `.map()` pipeline claims; a local JSX-returning helper compiles as part of the unit (`.map(renderRow)` by reference inlines to the keyed list, view-position calls materialize). Callback-produced views claim at materialize position under hydration. `jsx-expression`/`jsx-in-function` now fire only for opaque escapes (arguments to opaque calls, mutated collections, handler captures, host-element function children), with messages naming the supported rewrites — this also closed a silent hole where a guard-branch or list-row JSX `const` emitted raw JSX with mode native | `test/render-props.test.ts` (19 tests), `test/jsx-locals.test.ts` (10 tests), `test/differential/render-props.test.ts` (React as oracle: per-row invocation, updates, reorder, presence/keyed identity inside callback rows, JSX locals), `test/hydrate-claim-order.test.ts` ("render-prop views claim at materialize position") |
| Direct view-position calls to local JSX helpers preserve their subtree across argument updates (#101). Keyed avatar refreshes retain loaded image nodes without additional requests; text, status, selection, defaults, separate call sites, reorder, URL changes and cleanup stay live. Ordinary React, native rendering and a development StrictMode bridge agree; hydration retains server nodes. Render props crossing another component still use plain arguments. | `test/local-helper-refresh.test.ts`, `test/differential/local-helper-refresh.test.ts`, `test/local-helper-browser.test.ts` (production Vite build, uncached image server), `test/hydrate-claim-order.test.ts` |
| An inline IIFE in a view position compiles as a guard tree (#57): a call whose callee is a literal arrow/function with no arguments is a named local helper without the name, so its body goes through #43's guard-tree machinery — leading `const`s become a scope around the produced view (reactive ones as per-read thunks), early returns lower to nested `when`, `switch` to `match`, `return null` to the empty branch — and the frame disappears: nothing is re-invoked per update, and a branch's own reads update its DOM in place. An expression-bodied IIFE is the view itself; one returning a non-JSX value stays an ordinary dynamic slot; one inside a `.map()` row takes row-scoped locals. #42's read-counting escape check sees the body's JSX as claimed, so a unit-level JSX `const` or helper consumed inside an IIFE claims once and a genuine escape refuses once, not twice. Claim order is unchanged — the produced view is a slot, claiming at materialize position. Refusals keep their codes and name the rewrite: arguments or declared params, `async`/generator, `this`/`arguments`, a callee that is not a literal at the call site (deliberately a syntactic shape, not an inlining pass), a fall-through `if`, a missing final `return`, and a hook call inside (`conditional-hook`) | `test/inline-iife.test.ts` (22 tests: claim/refuse taxonomy, branch flips, DOM identity across updates, switch arms, row-scoped locals, claims accounting), `test/differential/inline-iife.test.ts` (React as oracle: the field word-count shape, switch arms, per-row IIFEs), `test/hydrate-claim-order.test.ts` ("inline IIFE views claim at materialize position", incl. behind a lazy conditional slot) |
| `createPortal(children, container)` lowers to the runtime portal (#47): bare/aliased/namespace forms, react-dom import pruned, `react-import-unknown` gone for it (and kept for `preload`), react-side units keep the real call; content renders in the target with fine-grained updates, presence toggles, a reactive container moving the portal, and hydration building portal content fresh while the host markup is adopted. Stated limit: events bubble through the real DOM, not the component tree — reported as the `portal-events` warning, so lowered calls are `compat` | `test/create-portal.test.ts` |
| Hook shape limits closed (#46): `return { ...base, extra }` claims by default (`allowHookObjectSpread` is a no-op escape hatch for one release), the manifest publishes the `rest` role and a consumer resolves spread-provided fields through it with a missing field reading `undefined` as React's destructuring would; island results take rest patterns (a remainder record over declared fields) and defaults (the `defaulted` wrapper); hook deps arrays resolve by identifier when a unit-local or module-level `const` array literal, refusing `let`/imported/shadowed/opaque by name under the hook-neutral `deps-shape` diagnostic, with direct resolver/refusal coverage for Effect, imperative handle, `useMemo`, and `useCallback`; `useContext` results destructure flat with aliases and defaults (the FormTextArea shape) and `useState`'s destructured value takes defaults — nested and rest spellings refuse by name. Stated limit: spread keys are captured at hook setup, so a key the spread source gains later stays `undefined` where React would surface it | `test/hook-object-spread.test.ts` (limit pinned by name), `test/hook-island-destructuring.test.ts`, `test/deps-shape-identifier.test.ts`, `test/context-state-binding-shapes.test.ts`, `test/convention-consistency.test.ts` (demotion fixpoint unchanged) |
| Dynamic component tags (#44): a computed tag whose value set is statically enumerable (`const Tag = cond ? A : "button"`, nested chains, tag aliases, the guarded-`let` idiom) lowers to a branch of the ordinary per-value lowerings — string → element (full element semantics, incl. svg namespace), compiled local → direct call, foreign import → island — with no runtime dispatch; a tag arriving as data (`{ as: Tag = "div" }`, defaults applied) lowers to the runtime `dynamicTag` dispatch: string values render as claimed elements reconciled through `spreadProps` (events, controlled values, `...rest` composition), any other value mounts as a React island under the `dynamic-tag-island` warning (compat). Tag identity change replaces the DOM node and runs unmount/mount effect order, while the component holding the state does not remount — asserted against React 19. Both shapes hydrate by adoption per arm. Refusals name the accepted evidence: opaque calls, member-expression initializers, and reassignable bindings keep `unknown-component` with the rewrite spelled out | `test/dynamic-tags.test.ts` (25 tests: arm taxonomy, refusals, remount traces, roundTrips incl. the island arm), `test/differential/dynamic-tags.test.ts` (React as oracle for tag switching and `as` identity change) |

## Partial — works, with a stated limit

- **Body-level props destructuring (#80) now covers the reported guarded
  derivation crash, not the whole ticket.** A flat
  `const { bot, shares } = props` becomes lazy per-key input reads, so a
  compiled parent can pass accessors, the null guard wins, and
  `shares.filter(...)` runs only after `bot` is populated. The exact mounted
  parent/child reproduction reports the child `native`, renders nothing while
  `bot` is null, then renders 1 and 2 as the parent updates. Unsupported rest,
  defaults, handlers, mutable bindings, whole-props aliases/copies/assignments,
  rest, nested, computed, nested-statement, dynamic-member, syntax-wrapped
  record-spread/hook-argument, `children`, props writes, hidden `arguments` or
  direct-eval reads, computed-method-key escapes, and props-shadowing body
  patterns bail under `props-destructure` rather than emitting
  accessor-as-value code. A whole-body
  check still admits established static member, bare JSX-spread, and bare
  custom-hook conventions. Static handler member presence across a bridge is an
  existing #80 limit and is not claimed fixed here.
  Type-only references and class-local `var props` bindings remain native; they
  neither consume nor shadow the runtime props record.
  Bare whole-props forwarding to a custom hook remains limited to hook bodies
  whose own supported member/destructuring analysis preserves the record; #80
  still owns opaque enumeration or escape from that hook parameter.
  `test/control-flow.test.ts` pins the supported path, transparent TypeScript
  wrappers, aliases, and the refusal matrix. #80 remains open for its wider
  bridge, default/rest, reserved-prop, and consumption-position matrix.

- **Phase 7A urgent event transactions are partially implemented.** A scripted
  compiled delegated capture/target/bubble dispatch now shares one entry
  snapshot and one first-write microtask checkpoint. The immutable React 19.2.8
  development and production Chromium arms and the compiled arm reproduce the
  same nine-step
  capture/native-target/throw/bubble/after-dispatch/layout/passive/caller-
  microtask trace and final DOM twice per build for scripted `dispatchEvent`.
  A separately frozen trusted `page.click` row proves React and react-fgr both
  publish capture's `1` before the native target, then bubble's `3`; it is not
  normalized into the scripted one-checkpoint trace. Trusted rows also preserve
  the removed native path, refresh a handler replaced by capture's committed
  state, fire controlled text `onChange` once, and compose a functional updater
  queued before the first write to one commit at `6`; live spread and React-
  owned projection controls cover capture handler storage. Separate scripted
  rows preserve the same removed path but run the original handler before its
  replacement commits. The immutable React development/production row
  freezes equality/work attribution: inert equal writes, the discarded
  `1 -> 0` render attempt, synchronous direct-call checkpoint membership,
  `Object.is` edge values, same-shape object work, and a two-source reversion.
  Its repeated compiled arm now matches every logical source, trace, DOM,
  mutation, recomputation, layout/passive, and updater fields, including the
  checkpoint membership visible in trace ordering, while correctly recording
  zero compiled component re-entry. The compiled arm positively asserts eight
  mount-time setup increments before resetting its per-event counter, so that
  zero is wired evidence rather than a structural constant. Written Effect and `useMemo` dependency
  identity is preserved even when the body
  reads an equal projection or does not read that entry itself; dependency
  expressions compare their projected value. An omitted `useMemo` factory read
  reports `memo-deps-inferred`/`compat`, because inferred tracking can change the
  compiled value where React retains its previous memo. Only a direct identifier
  or direct prop member covers that identity; a projected written dependency
  still warns when the factory tracks its source directly. `useEffect` and
  `useImperativeHandle` keep `[]` as a mount snapshot, so empty arrays neither
  report nor track omitted body/factory reads there. A nonempty projected Effect
  dependency retains the informational `deps-inferred` note when the body tracks
  its source directly. `useCallback` keeps its existing stable-identity limit
  and reports `useCallback-identity`/`compat` with no dependency array, a
  written reactive dependency, or another dependency whose stability cannot
  be proven; expression inputs are attributed to their projected dependency
  value and direct prop members by name. A reactive body read omitted from any
  written array reports `callback-deps-inferred`/`compat`: `[]` retains React's
  mount closure, while a nonempty array refreshes that captured value only when
  one of its written dependencies changes. Dedicated React/FGR arms pin both
  divergences: mount `0` versus live `1`, then partial refresh after the written
  dependency changes. Only `[]` without an omitted
  reactive read keeps the separate `useCallback-redundant` note; nonempty
  literal arrays stay silent. Direct identifiers and prop members use the same
  dependency identity resolver for Effect, memo, callback, and imperative
  handle, so an omitted prop is not hidden by an unrelated written prop. The
  differential harness pins both each expected compat unit and its exact
  `useCallback-identity` warning code, so an unrelated warning cannot satisfy
  these arms, including the opaque `env.mode` ref callback in the throwing
  cleanup/ref differential cases.
  Dependency shapes shared by Effects, memo, callback, and imperative handle
  refuse under the hook-neutral `deps-shape` code, including callback arrays
  that are reassignable, imported, opaque, or spread. The full #92 matrix is
  still open: propagation, all 13 discrete event types, checkpoint failures
  outside the controlled-text row, and general later-event reuse are not yet
  claimed. Controlled text input now
  has a separate immutable scripted row: write-free `onInput` + semantic
  `onChange` restores the committed value synchronously, while a queued
  transformed value, its one observed output mutation record, and
  layout/passive work commit
  before `dispatchEvent` returns in React 19.2.8 development and production.
  The compiled arm repeats both cases twice, invokes the writing handlers once
  and the same write-free value's handlers twice, leaves no queued replay, and
  matches the immutable later three-handler click. The trusted input row now
  writes `CAPTURED` from native capture; React restores the controlled `seed`
  at that checkpoint, suppresses semantic `onChange`, and a later document
  listener observes both committed values. The same immutable trusted row has
  an ordinary controlled input with no capture write: its bubble-only semantic
  handler transforms `seedX` to `SEEDX`, and the document listener observes
  both the committed output and restored host as `SEEDX` in React and compiled
  development/production arms. A
  separate immutable interleaving proves that a writing controlled event
  flushes its own replacement with an earlier pending click; a second immutable
  interleaving proves that a write-free controlled event also flushes the
  earlier click before restoring `fixed`. The trusted row additionally records
  write-free handlers seeing `fixedX` before the document listener sees the
  restored `fixed`. A distinct immutable scripted arm dispatches `input`
  without changing that controlled host: native `onInput` fires, semantic
  `onChange` does not, its own unrelated handler write and the earlier click
  both remain pending until the original microtask, and React/compiled
  development/production runs match. Scripted restoration also proves a native
  value write made after dispatch return survives the obsolete capture
  microtask. Removing a
  spread `value` prop releases
  the same host from restoration. Focused runtime tests cover caught
  layout/passive failure retirement; uncontrolled semantic change flushes an
  earlier click while an unchanged uncontrolled input leaves it pending. The
  real-browser checkpoint-failure
  channel remains open and is not claimed
  (`test/react-event-transaction-oracle.test.ts`,
  `test/event-transaction.test.ts`,
  `test/differential/fixtures/react-event-transaction-oracle.json`).
- **The SyntheticEvent surface remains partial.** Compiled delegated and direct
  DOM handlers now expose the underlying browser event through
  `event.nativeEvent`, including composition state, with React 19 differential
  evidence in `test/differential/dom.test.ts`. This closes the v0.2.24 Crew
  submission failure without claiming the rest of Phase 7C's event-object,
  mixed-boundary, portal, passive-table, or priority semantics.
- **Field coverage still does not close Phase 8.** Setter-argument lowering now
  carries the active lexical scope into its recursive rewrite, so a local in a
  named async handler that shadows component state remains the local value
  instead of becoming an outer `readSource` call. `test/compile.test.ts` pins
  both the v0.2.24 emitted-code failure and the committed runtime value. This
  closes the Crew `Invalid Date` and stale optimistic-copy cause, not the
  remaining #79, #80, or #81 field gates.
- **Server rendering, hydration and the bridge seam** work together, so a
  compiled tree renders and hydrates on its own *and* inside a React tree.
  What is missing around them: nothing named. Streaming works — a compiled
  subtree that is not ready is streamed in behind React's fallback — and a
  compiled `Suspense` that suspends again on the client hydrates against the
  markup that arrived. A React island now renders too, given
  `react-fgr/runtime/react-server` in the server entry — without it the island
  is refused by name, since `react-dom/server` costs a browser bundle a great
  deal and buys it nothing. Hydration needs the build compiled `hydratable`; a build without it
  is refused by name. A framework that calls `react-dom/server` itself needs no
  wrapper: the Vite plugin injects the server entry *and* a
  `declareServerEnvironment()` call into every module it builds for a server
  environment, so the realm is stated by the build rather than inferred. A realm
  with no `document` still counts as a server; that test alone used to be the
  whole answer, and it is wrong wherever a server has a DOM loaded — the bridge
  then emitted an empty host silently (`test/differential/server-environment.test.ts`).
  `renderBridged` remains for a bundle that deliberately holds both halves. Verified end to end against
  `@vitejs/plugin-rsc` and `waku`; a hook island still refuses on the server
  (`useReactHook` throws under `isServerRendering()`).

  Three small gaps here are open and are not phases, verified against `src/` on
  2026-08-19. **`getServerSnapshot` is done** (#17): the server reads it, a
  server render that finds no server snapshot refuses by name as React's does,
  and the client adopts the server's value before switching to the live one in
  the following commit, so the markup it claims matches
  (`test/differential/server-snapshot.test.ts`). **The `useId` collision is done
  too** (#18): all three root entry points take an `identifierPrefix`, which
  cannot be inferred — a counter per `render()` would fix the client and break
  hydration, since nothing makes the two sides mount their roots in the same
  order (`test/differential/identifier-prefix.test.ts`). And a form submitted before hydration is dropped rather
  than replayed — the inert `action` sentinel keeps it from navigating away and
  losing the page, but React's replay script has no counterpart here.
  `reviews/plans/2026-08-16-rsc-ssr-followup.md` is closed and records where each
  came from.
- **React Server Components** work through `@vitejs/plugin-rsc`. The plugin
  leaves any `react-server` environment entirely to React, sets
  `resolve.dedupe: ["react", "react-dom"]` per environment (without it two React
  copies land in the server bundle and the bridge reads the one whose dispatcher
  is null), and bridges a compiled `"use client"` module's exports itself, so
  nobody hand-writes `export const X = bridge(Impl)`. Both of those were open
  questions here until 2026-08-18. Both of the cases recorded here as untested
  are covered now, and both turned out to be silent faults rather than gaps
  (Phase 4, `test/rsc-boundary-cases.test.ts`): an inline `"use server"` is
  refused by name instead of having its directive dropped, and a `"use client"`
  re-export of a compiled sibling is rewritten into an import plus a bridged
  export instead of passing the raw compiled function to React.
- **Form Actions** (`<form action={fn}>`, `formAction`) are ready, against React
  19 in Chromium: `test/form-actions.test.ts` mounts both engines from one
  fixture source in one Vite app and one page. It refuses to compare unless
  React's arm recorded something first, which is the point — happy-dom cannot
  produce a submission at all, so a comparison written there passes against an
  empty React arm. Covered: `FormData` with the Action's writes, every
  uncontrolled default surviving the reset, a submitter's `formAction`
  overriding the form's, a rejection reaching the error boundary, and all three
  triggers a consumer can use.

  The harness found three divergences on its first run, all now fixed. Two are
  the same mistake: `defaultValue` and `defaultChecked` were resolved to the
  `value`/`checked` *properties* before anything decided property-or-attribute,
  so `form.reset()` — which restores the attribute — emptied the field, and
  `defaultChecked={true}` wrote nothing at all. The third is React's rule that a
  submitter naming an Action is not also a field of the form, so its name and
  value stay out of the `FormData`.

- **Security review findings** RFX-SEC-002 through RFX-SEC-006 remain open:
  development-toolchain advisories, the publicly exported `template()` raw-HTML
  sink (which generated code needs, so it cannot simply be withdrawn), benchmark
  report escaping, a shell-assembled metadata command, and incomplete CI
  guardrails. All are Medium or Low and none is in the shipped runtime path.
- **Compiled packages** may now be partial — an export the compiler cannot take
  islands on its own, and still agrees with its compiled siblings about a shared
  context. `rfx compile-deps` produces such a build for a package that ships no
  `react-fgr` entry, from the transpiled ESM it actually installed. How partial,
  after Phase 8: `usehooks-ts` compiles 30 of 32 units and `@uidotdev/usehooks`
  36 of 39. Reproduce with `npx rfx compile-deps usehooks-ts @uidotdev/usehooks
  --out /tmp/fgr-deps`. Five units remain and none of them is pending work:
  `usePrevious`, `useIsFirstRender`, `useRenderInfo` and `useDebounceValue`
  adjust state during render, which is refused by decision, and
  `useIntersectionObserver` is blocked by the package's own build rather than by
  a React shape (below).
- **Legacy React** runs, it does not compile. A class component islands itself —
  its compiled children still run fine-grained, so the blast radius is one
  component, not the subtree.
- **Transparent integration** (claiming relative dependencies automatically) is
  behind `experimentalTransparentIntegration` and backed only by the spike in
  `prototype/transparent-integration`, whose own VERDICT says automatic
  ownership claiming is not production shape yet. Direct React import linking
  for components already selected by an explicit include predicate is stable
  and always enabled.
- **Vite is the supported integration**, and the only one with HMR and the
  `react-fgr` resolve condition. The plugin also runs under Rollup unchanged and
  under esbuild through a small adapter (Phase 7). Both the Vite transform and
  `rfx --source-maps` emit maps.

## Not started

Ordered as phases. Each is sized by what it unblocks, not by how hard it looks,
and each names the evidence that would close it. A phase is not started until
the one above it is done or explicitly skipped.

**Phase 1 — Hook-parameter coverage. DONE 2026-08-18.** `usehooks-ts` went from
7 of 32 units to 16, `@uidotdev/usehooks` from 26 of 45 to 33, and `hook-params`
is gone from both. Three pieces, each with the behavioural test that holds its
guarantee rather than its compilation:

- A module-level alias of an effect hook (`useIsomorphicLayoutEffect`) resolves
  to the hook it names; branches that disagree take the earliest and report
  `effect-alias`, so the unit is `compat` (`test/effect-alias.test.ts`).
- A latest-ref write (`ref.current = value` in setup) lowers to a render effect,
  eager and re-run on change, so a mount-only effect reaches the newest value
  (`test/latest-ref.test.ts`).
- Hook parameters may carry defaults and destructure an options object; each
  bound name becomes an accessor whose default is re-checked per read, because
  an argument can change without the hook running again
  (`test/hook-params.test.ts`).

What the fix uncovered, previously masked by `hook-params` erroring first:
`destructure-shape` (6) and `mutable-reactive` (3) in `usehooks-ts`, and
`control-flow` (6) in `@uidotdev/usehooks`. Those are the next coverage target,
and this is the second time the report has named its own successor.

**Phase 2 — Streaming. DONE 2026-08-18.** A compiled subtree that is not ready
ships React's fallback with the shell and is streamed in when it settles —
measured in `examples/rsc` at 0 ms for the shell and ~120 ms for the
recommendation, in dev and in the production build, and asserted in
`test/rsc.test.ts` (chunk ordering) and `test/differential/stream.test.ts`
(the runtime, including a chain of thenables and the no-cost case).

The premise recorded here was half wrong. A compiled subtree with *no* boundary
of its own already streamed before any of this work: its thenable propagated out
of the server renderer and React suspended on it. What did not stream was a
compiled `Suspense`, which caught the thenable and emitted its fallback with
nothing to reveal it later. The server renderer now reports what a pass waited
on (`renderToStringPending`), and the bridge suspends outward to React's nearest
boundary rather than making one of its own — a boundary the server emits and the
client does not is a hydration mismatch, and the client cannot know whether a
given subtree waited.

The cost is stated rather than hidden: the fallback that reaches the browser is
React's, not the compiled boundary's, and the retry re-renders the whole bridged
subtree rather than the one boundary that waited. The compiled runtime hands
React a single string, so that is the finest seam available here.

**Phase 3 — Hydrating a compiled `Suspense` that suspends again on the client.
DONE 2026-08-18.** A compiled boundary holds the server's markup untouched while
its content is in flight and adopts those same nodes when it can render —
standalone, inside a bridge, and with markup delivered by React's streaming
swap. Asserted in `test/differential/hydrate-suspense.test.ts` and
`test/differential/hydrate-streamed.test.ts` by node identity, a single copy, and
an update only a live client render could produce. `examples/rsc` now passes a
promise across the `"use client"` seam again — the shape Phase 2 had to abandon —
and hydrates with no console error in dev and in the production build.

Four fixes, and the order in which they were found is the story:

- `comment()` returned a fresh node unconditionally, so a boundary's own start
  and end markers were never the server's, and every claim after them in that
  subtree read a document the server had not written.
- A discarded first content render left the claim cursor advanced over nodes it
  had not kept (`Claims.checkpoint`).
- A boundary that cannot render defers: it keeps its slot's one adopting run,
  takes the server nodes its slot would have claimed — bounded by its own end
  anchor — puts them back on the page, and re-enters `claiming` with exactly
  those nodes on the retry. The frame *stack* need not survive; one slot's run
  is enough, which is what `claiming` already rebuilds.
- The last one was an ordering fault, not a deferral one. `insert` recognizes a
  host slot and mounts it directly; `materialize` did not, so a boundary
  reaching a slot as a *value* — what a root-level boundary does — was given an
  anchor claimed *before* the host mounted, while the server writes that anchor
  *last*. Every comment after it bound one early. `materialize` now positions
  with a fresh anchor and the server's is consumed after the mount, in the order
  the server wrote them.

**Phase 4 — The two untested RSC cases. DONE 2026-08-18.** Both claims recorded
here were wrong, and wrong in the same direction: the compiler did something
silent where it should have done something visible.
`test/rsc-boundary-cases.test.ts` covers both.

- A `"use server"` function inside a compiled unit had its directive **dropped**.
  The directive marks a function the *framework* turns into a server reference
  by reading the emitted module; lowering rewrites that body into client code,
  so it cannot be honored — and dropping it meant the framework never saw it,
  never raised its own error, and the function quietly ran in the browser.
  It is now refused by name (`use-server`), which leaves the unit on React with
  its directive intact, where React's own rule against this shape applies.
- A `"use client"` module re-exporting a component was **not** "reported as
  React's and islanded", as recorded here. The raw compiled function went
  straight through, and React would have called it and been handed a DOM node.
  A re-export does have a value to bridge once it is imported first, so the
  compiler now rewrites `export { X } from "./x"` into an import plus a bridged
  export — but only when the sibling is compiled; a React sibling is already a
  React component and is left alone.

**Phase 5 — waku, and frameworks that own their entries. DONE 2026-08-18.**
Verified by a browser pass on a waku 1.0.0-beta.9 harness: the static
`dist/public/index.html` carries the compiled subtree, the client adopts those
nodes by identity, two clicks move the count 0 to 2, the compiled component runs
once, and the console is clean.

The server half was already fixed — a journal entry recorded that on 2026-08-18
and the phase text here was written from the older one that preceded it. The
half still broken was the mirror image: waku owns the *client* entry too, so an
application there has nowhere to import `react-fgr/runtime/hydrate`, and a
bridged subtree given server markup refused by name. A compiled module built for
the browser now carries that import itself, and only when the build is
`hydratable` — the flag that says this application has a server side whose
markup will need adopting (`test/package-manifest.test.ts`).

**Phase 6 — Source maps. DONE 2026-08-18.** A compiled component's stack frame
resolves to the line the developer wrote — verified by decoding the map rather
than reading a browser stack, since a runtime stack string carries *generated*
positions and it is the consumer that applies the map
(`test/source-maps.test.ts`).

Three things had to change:

- The deep clone in `rewrite` dropped source positions, deliberately, on the
  reasoning that lowering emitted no map. That is why the first map produced
  collapsed every mapping in a module onto the component's declaration line.
  Positions are kept when a map is asked for, and only then — the clone costs a
  position object per node otherwise.
- The HMR pass re-parsed the emitted code and regenerated it, which threw away
  every position. It mutates the lowered program instead, so a module is
  generated once and the dev server — where a map is worth most — keeps one.
- Babel opens a source slot it never attributes anything to, which serializes as
  a leading `null` in `sources` and reads to a bundler as a real file. It is
  dropped, which means shifting each segment's source index down by one; the
  index is a delta, so only the first segment carrying one changes.

The plugin's injected registrations push the code down, and the map is shifted
by the same number of rows. `rfx --source-maps` writes `<file>.map` beside each
output and points the code at it by bare file name — a map is read relative to
the file naming it, so an absolute path would not survive being moved. Output
going to stdout has no file to name, so the map rides along inline.

**Phase 7 — Non-Vite. DONE 2026-08-18.** Rollup and esbuild both compile the
`examples/rsc` client component set, and the Rollup bundle is executed and
mounted into a DOM rather than only inspected (`test/non-vite.test.ts`). Two
bundlers rather than one because Vite builds *with* Rollup, so Rollup alone
would not have shown the plugin is portable; esbuild shares none of that API.

What it took was less than expected. Rollup accepts the plugin object unchanged
— it ignores `config`, `configEnvironment` and `enforce` rather than rejecting
them — and the sibling resolver reads relative imports off disk, so transform
order never arises. esbuild needs an adapter, and it is one `onLoad` handler
calling the same `transform`: about fifteen lines, which is what an `unplugin`
wrapper would generate.

The per-bundler work is the ownership handoff, exactly as recorded. Neither
bundler strips TypeScript on its own, and the compiler deliberately leaves TS in
its output for the toolchain to remove, so a consumer supplies that step after
this plugin — and a file the plugin does not claim falls through to it. Not
done: an actual `unplugin` package, HMR outside Vite, and the resolve conditions
a compiled dependency needs (`react-fgr`), which Vite contributes today.

**Phase 8 — Compiler coverage. DONE 2026-08-19.** `usehooks-ts` went from 16 of
32 units to 30 and `@uidotdev/usehooks` from 33 of 45 to 36 of 39. The plan is
`reviews/plans/2026-08-19-compiler-coverage.md`; it grouped the units still on
React by source shape rather than by diagnostic code, which is what made the
order obvious — three separate shapes reported `control-flow`, and one reported
`control-flow` and `mutable-reactive` on the same three units.

Six pieces, each with the behavioural test that holds its guarantee rather than
its compilation:

- A `use*` function that is never called is not a unit. The convention swept up
  the subscribe function `useSyncExternalStore` takes and the reducer
  `useReducer` takes, which is why the `@uidotdev` denominator was 45 and is now
  39. The rule needs positive evidence in both directions: called anywhere means
  hook, because a compiled caller passes accessors even when the body calls
  nothing; only ever handed to a call means plain (`test/plain-functions.test.ts`).
- A hook called for its effects — `useEventListener("click", h)` as a statement
  — is a hook call whose result is discarded, and it lowers through the path a
  bound call already used. `HookBinding.pattern` is nullable
  (`test/hook-statement.test.ts`).
- `let { x = d } = options; if (SERVER) { x = false }` folds to a conditional
  const before analysis sees it. The guards must follow the declaration
  immediately and account for every write to the binding
  (`test/guarded-let.test.ts`).
- A throwing argument guard becomes a render effect when its test is reactive
  and an ordinary setup statement when it is not, reusing the latest-ref
  lowering (renamed `RenderEffectBinding`). The update-ordering divergence is in
  the README (`test/throw-guard.test.ts`).
- `control-flow` keeps its code and says which shape it matched. The old message
  described the shape the analyzer wanted, not the one it found
  (`test/throw-guard.test.ts`).
- A default in a destructuring of a reactive value is re-checked per read, and
  `useState` may destructure its value into derived fields
  (`test/destructure-defaults.test.ts`). This was the largest single move: five
  units in `usehooks-ts` and two in `@uidotdev`.

Neither package reaches its full count, and neither remainder is work:

- Four units adjust state during render. That is refused by decision and
  documented in the README's divergence list, not deferred. Three of them have a
  rewrite that compiles `native`, checked by compiling and running it; the
  JOURNAL entry of 2026-08-19 gives the shape for each. The rewrites belong
  upstream or in a consumer's own code, so none of them is in this repository.
- `useIntersectionObserver` is blocked by `usehooks-ts` shipping ES2019
  output. Its `state.entry?.isIntersecting` arrives as `var _a; (_a =
  state.entry) == null ? void 0 : _a.isIntersecting`, and the bare `var _a;`
  refuses as `uninitialized`. The identical hook written with `?.` compiles
  native, so the blocker is the package's build target. Supporting it means
  matching a transpiler's output shape, which is not the same thing as
  supporting a React shape.

**Corrected 2026-08-21:** those counts predate the convention-consistency
partition, which found that no React-mode caller's calls into compiled sibling
hooks were ever rewritten — the mixed modules were latently unsound on those
edges. Under the consistent partition usehooks-ts is 11 native + 3 compat + 18
bailout. The runtime tests pass under both regimes because they exercised the
clean part of the graph.

So the honest ceiling before that correction was 30 of 32 and 36 of 39, and Risk 1 below still
applies to both: React ships the moment one export islands, so neither package
yet gives a consumer a bundle without React. Closing that needs the render-phase
units refused *by the library*, not by us.

**Phase 9 — The RSC tail. Done 2026-08-21.** `reviews/plans/2026-08-19-rsc-tail.md`.
Three items the closed RSC follow-up never did, verified against `src/` at
`38aa2b2`. `getServerSnapshot` (#17): the compiler already declared three
arguments for the hook, so a call written with one compiled and the
two-parameter runtime dropped it — `examples/rsc`'s own cart passes three. The
`useId` collision between two roots (#18): `render`, `hydrate` and
`renderToString` each take an `identifierPrefix`, defaulting to empty so a
single-root application's ids are unchanged. A form submitted before hydration
(#19): the server renderer now emits an inline replay script, once per pass and
only when that pass rendered a function Action, and the runtime drains what it
parked as each Action attaches. Small and unrelated to each other. Worth a phase
because every other difference from React here is in the README's list with a
reason, and these were gaps rather than divergences.

#19 was finished together with #27 and #28 rather than on its own: all three are
the same subsystem, and #19 could not be shown to work without the Chromium
harness #27 built.

**Phase 10 — Non-Vite adoptability. First slice done 2026-08-21: Next.js.**
Redirected by Seth from the original "unplugin, HMR outside Vite" sketch to
production Next. Next 16.3.2 App Router works end to end under webpack — Server
Components, SSR, hydration, server actions — through `withReactFgr` in
`next.config.mjs` and a loader — since extracted to `packages/next` as
`@react-fgr/next`, separate now and intended for upstreaming once react-fgr
ships as a default — that mirrors
the `@vitejs/plugin-rsc` shape: the `rsc` layer untouched, `"use client"`
modules compiled with `clientBoundary`, server/hydrate registrations per layer.
The application is idiomatic React with no react-fgr imports; `REACT_FGR=0`
flips the same source to mainline React, and `test/next-store.test.ts` runs one
purchase flow through both production builds of `examples/next-store` and holds
every observable equal while requiring the machinery to differ. Plan and
decisions: `reviews/plans/2026-08-21-next-integration.md`. Explicitly out:
dev-mode HMR semantics, pages router, edge runtime. Turbopack — Next 16's
default — was out for a day and is now in: its rule *conditions*
(`browser`/`node` plus a `content` match on the `"use client"` directive) carry
everything the loader needs, and the rsc-graph copy of a compiled client module
is inert by construction, since the client-reference proxy takes only the
directive and export names. `withReactFgr` emits both bundlers' wiring;
`test/next-store.test.ts` runs three arms — compiled-Turbopack,
compiled-webpack, mainline React — and holds them equal.

It also flushed out a latent runtime bug no Vite harness had reached: a nested
server render — a bridge inside a React island inside a bridged subtree —
restored `globalThis.document` on exit, unbinding the outer pass's document on
a browserless server. `renderToStringPending` now saves and restores the
current bindings (`currentDocument()`), for the document and the
server-rendering flag both.

**Phase 11 — Devtools.** Risk 3 below, and the only one of the three with no
plan and no work. Compiled components are not React fibers, so React DevTools
shows nothing and no replacement exists. Largest unknown on this list and needs
a design pass before a plan can be written.

**Unphased — Class components.** Deferred 2026-08-19, below all three phases
above.
 `reviews/plans/2026-08-17-class-components.md`.
The `state` + `render` + `componentDidMount`/`WillUnmount` subset is mechanical;
`shouldComponentUpdate` returning false and the `UNSAFE_*` render-phase
lifecycles are refusals, not translations. Deliberately out of the ordering: a
class component islands itself today and the blast radius is one component, so
this competes with nothing above it.

## Known divergences from React (deliberate, documented in the README)

Synchronous commits rather than time-sliced ones; passive Effects coalesced per
flush (correct end state, fewer invocations); fixtures must be
render-count-agnostic; the bridge seam's mount ordering. A `flushSync` warning
can appear in development when a foreign library is mid-render.

## Measured facts worth watching

**First paint is the browser's floor, not ours.** The `examples/rsc` storefront
was measured against a control: the byte-identical server HTML with every script
and modulepreload stripped, so zero JavaScript runs. Median of seven loads each,
Chromium headless.

| CPU throttle | control (no JS) | storefront | cost of all JS |
| --- | ---: | ---: | ---: |
| 1x | 40 ms | 40 ms | 0 ms |
| 4x | 108 ms | 112 ms | 4 ms |
| 6x | 152 ms | 188 ms | 36 ms |

A DevTools-attached trace reports ~95 ms of "LCP render delay" on this page and
it is trace overhead: the document is interactive at 8 ms and the control pays
the same 40 ms. What appears at 6x is the 243 kB React + RSC client, not the
9.85 kB compiled chunk. There is no hydration or bridge-mount cost to chase
here, which is the point of recording it — the number looked alarming and was
not, and the control is the only thing that could show that.


**Bundle, brotli.** Two apps, for a reason recorded below the table: `keyed-rows`
is the one whose number is comparable to published figures, and `market-grid` is
the one that can see a change at all. `node bench/driver/build.mjs` prints both.

| app | fgr | React |
| --- | ---: | ---: |
| keyed-rows | 6.6 KB | 51.7 KB |
| market-grid | 10.4 KB | 52.9 KB |

**Bundle, keyed-rows app, brotli** — the win is large and the trend is the thing
to watch, because hydration, native context and class support all add runtime:

| date | commit | fgr | React |
| --- | --- | ---: | ---: |
| 2026-08-14 | `a5b0bf0` | 2.8 KB | 51.6 KB |
| 2026-08-15 | `618a187` | 3.2 KB | 51.6 KB |
| 2026-08-15 | `4ecff6a` | 4.5 KB | 51.6 KB |
| 2026-08-16 | `65a0fb4` | 5.6 KB | 51.7 KB |
| 2026-08-16 | `f007fee` | 5.9 KB | 51.7 KB |
| 2026-08-17 | `d2412bf` | 5.9 KB | 51.7 KB |
| 2026-08-18 | `34b35a6` | 6.2 KB | 51.7 KB |
| 2026-08-19 | `70aefeb` | 6.2 KB | 51.7 KB |
| 2026-08-20 | `e0ac322` | 6.5 KB | 51.7 KB |
| 2026-08-20 | `8b269f1`+ | 6.6 KB | 51.7 KB |
| 2026-08-21 | form Actions | 6.6 KB | 51.7 KB |

The runtime roughly doubled while React semantics were filled in, and held flat
through the 2026-08-17 work (a regression to 6.8 KB was found by the benchmark
and fixed in `d2412bf`).

Phase 8 added two runtime helpers, `guarded` and `defaulted`, both a few lines
and both reached only by the shapes it taught. The keyed-rows bundle uses
neither, so they tree-shake out and it is not merely the same size but the same
bytes: 18624 raw, sha256 `006692e847e3`, identical at `07afba3` (the commit
before the phase) and after every correction to it.

The `onChange` fix is the first thing in a while that moved it, 6.2 to 6.5 KB
brotli (18624 to 19403 raw). React's `onChange` chooses its native event per
target, so the rules and the value tracker live inside `delegate` and every
application pays for them whether or not it has an input. Worth naming as Risk 2
below rather than shrugging at: this is a semantic feature costing runtime, and
it is 5% of the bundle for correctness on a pattern almost every form has.

No benchmark was run, deliberately. Identical bytes settle this more firmly than
a statistical A/B could, and `ab.mjs` refuses two identical arms by design — the
same reasoning recorded for the bridge server seam below.

**Every zero in the column above is suspect, and two of them were wrong.**
`keyed-rows` never links `setProp`: its one dynamic prop is a `className` that
compiles to `selector`, and the bundle contains no `srcObject`, `playbackRate`
or `allowFullScreen`, which are the giveaways. Most of the DOM prop table lives
behind `setProp`, so a change to it registers as zero here by construction
rather than by virtue.

Re-measured on 2026-08-21 against `market-grid`, which does link it. Each pair
is a commit and its parent, built in worktrees with today's app and driver
copied in, so the only thing that varies is `src/`:

| commit | change | raw | brotli |
| --- | --- | ---: | ---: |
| `2254388` | before #21 | 25870 | 8651 |
| `842b81f` | #21, SVG attribute names | 28856 | **9684** (+1033) |
| `428bc91` | before #25 | 30372 | 10188 |
| `59645d8` | #25, style units | 31567 | **10556** (+368) |
| `3631c0e^` | before form Actions | 31645 | 10577 |
| `3631c0e` | form Actions | 31766 | **10627** (+50) |

#21 was recorded here as "byte-identical at 19403". It cost a kilobyte. #25 was
never given a number, and the sentence above it — "it costs nothing where it is
not used" — is false as a reader will take it: `market-grid` renders no SVG and
writes no `style={}`, and pays for both tables anyway.

That is the finding worth keeping. **The tables are unconditional.**
`bindProp` references `bindStyle`, which reaches `cssValue` and its 71 unitless
names; `setProp` reaches `attributeName` and its 87 entries. One dynamic prop of
any kind links all of it. Resolving static names at compile time was the right
half of the design and it is not the half that matters here. Making the tables
reachable only when a build needs them is real work and is not planned.

The form-Actions commit is the small one on that list: `DEFAULT_PROPS`, its
branch in `setProp`, and `defaultChecked` in `BOOLEAN_ATTRIBUTES`. The replay
script is free everywhere, being a string in `src/runtime/server.ts` that a
browser build never imports.

Across the audit the runtime went 8.5 to 10.4 KB brotli on this app, about 23%,
for six correctness fixes. Worth it and worth seeing.

**Interaction speed** is a tie on small operations and a win where React
re-checks work it does not need to. Measured again on 2026-08-18 at `34b35a6`
(`bench/results/2026-08-19T02-30-58-374Z`, M4 Pro, gate PASS): selecting a row in
a 10k list runs at 0.16× React's time, swap-rows at 0.57×, partial-update-10k at
0.88×, create/replace/append 0.83-0.87×. Six operations significant, none
significantly slower. No A/A control was run alongside it, so those comparisons
rest on the earlier paired control rather than one of their own.

**A change that cannot regress the benchmark.** The bridge server seam adds no
bytes to a client-only build — the keyed-rows bundle is byte-identical across
the hydration and stage-4 commits (18519 B, sha `9005a567708e`), because the
seam lives in the React compatibility entry that such a build never imports.
Identical bytes settle the question more firmly than a statistical A/B could;
`ab.mjs` in fact refuses two identical arms by design.

**Compare within a run, never between two.** Measured on 2026-08-17: across two
runs on the same machine, the *React* arm — whose code did not change — drifted
by −41% to +16% per operation. Anything smaller than that observed between runs
is drift, not signal. Two earlier notes fell into exactly this trap and are
withdrawn: the `partial-update-10k` "2-3% slower, direction repeated, worth a
look" caveat (the within-run A/B puts it at 0.997), and a pair of fgr-vs-solid
verdicts that appeared to flip.

The harness has both controls needed to do this properly. `run.mjs --aa` runs
one build against itself, so any significant result is a harness artifact — it
passes even under machine load, which is what makes within-run comparisons
trustworthy. `ab.mjs` runs two builds of the runtime as arms of a single run,
rotating them per sample; that is the measurement that answers "did this change
cost anything", and it is the one to run before claiming no regression.

## Which claims have React as their oracle

Audited 2026-08-20. Of the 23 Ready claims carrying test evidence, 8 rest on
`test/differential/`, which runs the fixture under React 19 and under the
compiled runtime and compares; 5 are mixed; 10 rested on our own output alone.

Most of that 10 is fine, because React is not the oracle for it: cross-module
compilation, HMR, package publishing, `compile-deps`, the calling convention,
the RSC plugin wiring and the demo app are all claims about this toolchain, and
the ecosystem suites run real libraries whose own behaviour is the standard.

Two were pure React semantics with nothing comparing them to React, which is the
shape the `onChange` fault had:

- **The core hook surface** now has `test/differential/core-hooks.test.ts`:
  state and reducers under batching, lazy initializers, nested context
  providers, `forwardRef` with `useImperativeHandle`, `useSyncExternalStore`,
  `useMemo`/`useCallback`, and `useId`. Everything matches React except one
  inherent difference, now in the README's divergence list and bounded by a
  test: a `useCallback`'s identity is stable for the life of the component, so
  an Effect keyed on it runs once here and twice in React. Calling it gives the
  same answer, which is the whole reason React changes the identity.
- **Form Actions could not be checked in happy-dom at all**, and the way that
  read was itself misleading. React's machinery is wired there — it renders its
  own `javascript:throw` sentinel into the form — but neither `requestSubmit()`
  nor a button click reaches it, so React's arm ran nothing. That looked like
  React declining the trigger, and #28 was filed on it. In Chromium React
  responds to all three triggers, including a bare dispatched `submit` event:
  its plugin listens at the root container and a bubbling submit reaches it like
  any other event. Closed on the measurement rather than on a fix. The three
  real divergences the same harness found are in the table above.

The lesson underneath is narrower than "write more tests". A test written
against our own output is not neutral: three in `test/app.test.ts` were
*asserting* the `onChange` divergence, and they passed for months. When React is
the oracle, run React.

## Where the React surface breaks

A full audit of React 19.2.8's exports and DOM prop surface against what the
compiler and runtime deliver ran on 2026-08-20:
`reviews/correctness/2026-08-20-react-surface-audit.md`. Fifteen of seventeen
DOM prop cases match React exactly, and events and refs come through clean,
including React 19's ref-cleanup form. Six silent faults came out of it, all
filed, and none is a limit of the fine-grained model:

| what | where | issue |
| --- | --- | --- |
| `onChange` fires on blur, so a controlled text input ignores typing | client | #26, fixed |
| SVG camelCase attributes emitted verbatim, so the drawing is wrong | client and server | #21, fixed |
| a controlled `<select value>` selects the wrong option | client only | #22, fixed |
| an unrecognised React export compiles clean, costing semantics or the bundle | any | #23, fixed |
| `suppressHydrationWarning` rendered as an attribute, and inert | any | #24, fixed |
| a numeric style value serialises without units | client and server | #25, fixed |
| `defaultValue`/`defaultChecked` written as properties, so `form.reset()` empties the field | client | #27, fixed |
| a submitter naming an Action is also counted as a field of the form | client | #27, fixed |

**#26 is fixed.** `delegate` listens on `input`, `change` and `click` and chooses
per target as React does — text input and textarea while typing, checkbox and
radio on click, select and file input on `change` — with React's value tracker
so a click that toggles nothing stays quiet
(`test/differential/change-events.test.ts`, six cases against React 19). Three
tests in `test/app.test.ts` were asserting the old behaviour and now click a
checkbox rather than dispatching a bare `change` event at it.

Auditing the rest of React's handler names found one more, also fixed:
`onGotPointerCapture` and `onLostPointerCapture` resolved to capture-phase
listeners for `gotpointer` and `lostpointer`, events that do not exist, because
the phase-suffix rule ate part of the name (`test/event-names.test.ts`). Every
other handler name agrees with React. `onFocus`, `onBlur`, `onMouseEnter` and
`onMouseLeave` differ from React's mapping on purpose and work: React rewrites
them to bubbling equivalents because it delegates at a root, and the compiler
attaches non-bubbling handlers directly to the element instead.

**#21 is fixed.** `ATTRIBUTE_NAMES` in `src/shared/dom-tables.ts` now carries
React's own 87-entry mapping, extracted from `react-dom` rather than
transcribed, and both emission paths use it: the compiler for a static
attribute baked into the `template()` string, and `setProp` for a bound one.
Namespaced names go through `setAttributeNS`, which the server DOM gained too.
Verified in Chromium: `stroke-width` computes `2px` where it computed `1px`, and
`xlink:href` resolves through the xlink namespace
(`test/differential/svg-attributes.test.ts`, five cases against React 19
including the server markup).

It costs nothing where it is not used, *if* an application has no dynamic
attributes at all: a static attribute is resolved at compile time and `setProp`
then tree-shakes, which is why the keyed-rows bundle is byte-identical at 19403.
One dynamic prop anywhere and the whole 87-entry table links, SVG or not — 1033
bytes brotli, measured on `market-grid` and recorded with the bundle table
above. This paragraph originally stopped at the keyed-rows number and read as
though the table were free.

**#22 is fixed.** A `<select>`'s value names one of its options, so it cannot be
applied before they exist — and compiled setup fills a parent's props before its
children's, with list-built options arriving later still. The assignment is
retried in the insertion phase, after the DOM is placed and before paint, which
is where React does the same thing in `postMountWrapper`. A value naming no
option is left alone rather than clearing the selection, because assigning it
sets `selectedIndex` to -1 where React leaves the browser's default
(`test/differential/select-value.test.ts`, seven cases: static, bound and
updated, list-built options, `defaultValue`, `multiple` with an array, and the
no-match case).

Those tests read `select.value` and which options report `selected`, never the
markup. The markup was already right — it carried `selected=""` on the correct
option — which is why an attribute-shaped sweep passed straight over this.

**#23 is fixed**, in two parts. `startTransition` is lowered rather than
reported: React's marks an update by setting a flag its own scheduler reads, and
a compiled write never reaches that scheduler, so importing React's compiled
cleanly and did nothing. The runtime exports its own now — `useTransition`'s
second element without the pending flag, which is the only difference between
the two in React either (`test/differential/start-transition.test.ts`).

Everything else unhandled is reported, with two codes because the fixes differ.
`react-import-unknown` says the call reaches React's own and may work, and the
cost is that React or react-dom stays in a bundle that might have had none of
it — Risk 1 below, which used to fire with nothing said. `react-import-inert`
says the export resolves and does nothing, because it acts on React's tree or
scheduler. Both are read off `REACT_API`, so supporting a construct removes its
diagnostic by adding one entry, and a test imports every name in that table at
once to hold it (`test/react-imports.test.ts`).

**#20 is fixed and #24 half is.** `dangerouslySetInnerHTML` was worse than
recorded — not dropped but serialised as
`dangerouslysetinnerhtml="[object Object]"` — and now writes the HTML verbatim,
matching React on the client and in server markup, sanitizing nothing because
that is what the name promises. `suppressHydrationWarning`,
`suppressContentEditableWarning` and `innerHTML` no longer reach the DOM at all.

The sweep those prompted found four more rules, all boolean-shaped and all now
matching React: an unknown boolean-valued prop is dropped rather than written as
`name=""`, `data-` and `aria-` booleans carry the word `"true"`/`"false"`, a
known boolean attribute carries its presence, and eight enumerated attributes
(`contentEditable`, `spellCheck`, `draggable` and the SVG four) carry the word
including `false` — a missing `spellcheck` inherits from the parent where
`spellcheck="false"` does not (`test/differential/react-only-props.test.ts`).

**#24 is fixed, and measuring it changed what the fix had to be.** The gap was
not a missing warning-suppressor. Without recovery a subtree whose text
legitimately differs — a clock, a locale-formatted number — *threw*, and
`hydrate()` removes the container's children before claiming, so the page went
blank. React recovers either way: it keeps the client's value and reports, or
with the flag keeps the server's and says nothing.

Both halves now hold. A refusal restores the server's markup before rethrowing,
so an unintended divergence is loud without also being blank, which the policy
at the top of `hydrate.ts` never asked for. And a marked subtree keeps the
server's text and reports nothing, as React's does
(`test/differential/suppress-hydration.test.ts`, both cases against React 19).

The mark reaches hydration without appearing anywhere: the compiler writes a
private attribute into the template string, `template()` records which prototype
elements carry it and strips it before anything is cloned or serialized, and
suppression is read off the frame stack rather than the node — by claim time the
node may be detached, and a sole text child needs no anchor at all. Only a
`hydratable` build emits it, so a client-only one carries no marker.

Audit item 8, the `contentEditable` markup casing, is closed with it: React
spells it `contentEditable` and ours is lowercased by the template parse, and
Chromium reports the same attribute name and the same behaviour for both, so the
difference exists only in the raw string.

**#25 is fixed, and it was never server-only.** The audit recorded the client as
fine because Chromium coerced `style.marginTop = 4` to `4px` — measured in
`about:blank`, which is quirks mode. With a doctype Chromium rejects it: the
attribute is absent and the computed value is `0px`, on both the property setter
and `setProperty`. So `style={{ marginTop: 4 }}` produced no margin at all, on
either side, silently. React's unitless-property table now lives in
`src/shared/dom-tables.ts` and `cssValue` applies it at both call sites
(`test/differential/style-units.test.ts`). The exceptions are the point: 71
properties take a bare number, `lineHeight`, `flexGrow`, `zIndex` and `opacity`
were already correct, and a custom property is exempt because `--gap: 4` is not
a length.

**#27 found two more of the same class, and closed #28 without a fix.** Building
the Chromium harness was the whole finding: on its first run React disagreed
with us three times, in a file whose happy-dom predecessor had been green for
weeks. Two are one mistake — `defaultValue` and `defaultChecked` resolved to the
`value`/`checked` properties before anything decided property-or-attribute, so
`form.reset()` restored an attribute nobody had written, and
`defaultChecked={true}` wrote nothing at all. `<select>` and `<textarea>` keep
the React spelling through to the runtime, because their default is an option
and a text node rather than an attribute. The third is React's rule that a
submitter naming an Action is not also a field of the form.

#28 is the one that was not a fault. It was filed on the reading that React
ignores a dispatched `submit` event where we run the Action. React does not
ignore it; happy-dom simply could not produce a submission by any means, and an
empty React arm reads the same as a React that declined. Closed on the
measurement.

That closes the audit. All six findings are fixed, and the two behind them —
`dangerouslySetInnerHTML` and the `contentEditable` casing — with them.

`dangerouslySetInnerHTML` (#20) was found the day before and belongs to the same
class: a prop React gives meaning to, with no entry here, reaching the DOM as if
it were an attribute.

What the audit did *not* find is as much the point. Every case above is a table
entry or an ordering fix. The genuine model breaks are the ones already in the
README's divergence list — a body that runs once cannot express a render count,
cannot discard a render, and cannot give a guard an edge to the bindings below
it.

## Risks

1. **The bundle win is a threshold, not a gradient.** React ships the moment one
   dependency islands, so nine compiled dependencies and one holdout still pay
   the full React cost. This is the strongest argument for `compile-deps`.
2. **Bundle trend.** See the table. Each remaining semantic feature adds runtime;
   the 9× headline is not automatically durable.
3. **Tooling gap.** React DevTools cannot see compiled components, since they are
   not React fibers. No replacement exists.

## Repository hygiene

Historical records, kept deliberately, not live documents: everything under
`reviews/correctness/`, `reviews/research/` (which now holds the
memory-reduction investigation and the benchmark strategy review, moved out of
the repository root on 2026-08-17) and `reviews/security/` (latest:
`2026-08-17-security-review.md`), plus
`prototype/transparent-integration` — the spike behind the
`experimentalTransparentIntegration` flag, whose VERDICT is the reason that flag
is still experimental.

The root holds only live documents: `README.md`, `ARCHITECTURE.md`, `AGENTS.md`.
