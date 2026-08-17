# Correctness sweep work packages (planned 2026-08-16, HEAD 06b3472)

> Status: complete. All six work packages landed; the closing record with each
> validating test is in
> [`../handoffs/2026-08-16-react-semantics.md`](../handoffs/2026-08-16-react-semantics.md).

Source: planning pass over reviews/correctness/2026-08-14T201542-0400-correctness.md.
Fixed already: 001, 014, 019 (03c02e2), 020, 024. Partial: 007 (values only), 003 (claim only).

Merge order: WP-5, WP-4, WP-1, WP-6 in any order; WP-4 before WP-3; WP-2 last (absorbs
WP-6 hook names and WP-4 tables into shared tables).

## WP-1 — Event snapshot frames (RFX-COR-002) — L
Owns: signal.ts (runEvent/bindFrame + readNode cache), lower.ts::emitImperative, analyze.ts::snapshotTargets, ast.ts deferred wrap.
Defect: emitImperative snapshots per generated function; writeNode mutates immediately → `increment(); increment()` gives 2 (React 1); snapshotTargets not transitive; deferred callbacks read live.
Change: runEvent(fn) on stageWrites + per-frame read cache; bindFrame for DEFERRED_CALLEES args; transitive snapshotTargets.
Validate: test/differential/snapshot.test.ts (double increment, functional setters, setTimeout after set, .then read).
Risk: readNode hot-path branch — measure.

## WP-2 — Binding identity, hygiene, registries, anonymous defaults (004, 005, 009, 025) — L
Owns: analyze.ts surveyModule/hookNameOf/isNamespaced/resolveComponentTarget(import branch); lower.ts Emitter/temporaries/import pruning; new src/compiler/react-api.ts; ast.ts helper names; index.ts anonymous-default pre-pass.
Change: single REACT_API table; reactBindings/reactNamespaces from imports; Emitter.fresh/helper aliasing seeded from identifierNames; nameAnonymousDefaults pre-pass; prune by imported name.
Validate: compile tests (aliases, React.X, user locals named signal/_$tmpl0/readInput, anonymous default) + one differential fixture with React.useState.

## WP-3 — Component boundary contract (003, 006, 007, 010, 015) — M/L
Owns: analyze.ts readParams/analyzeProps(role)/analyzeModule(hook fixed point); ir.ts destructured {key,local}; lower.ts emitPropBindings/emitProp boundary branch; manifest.ts component modes; vite.ts/cli.ts; runtime/react.ts bridge.
Change: destructured records key+local; function literal non-on* prop → thunk (functionValue); sibling component modes → island for bailout; hook analysis iterate-until-stable; bridge lazily-populated bridged object with latest ref.
Validate: differential (aliased destructuring, format prop, reversed hook chain); compile test with resolveLocalComponent stub; react-island test for bridge shape.

## WP-4 — DOM lowering fidelity (008, 011, 012, 013, 021) — M
Owns: analyze.ts analyzeJSX namespace/analyzeChildExpression &&; lower.ts planElement/serializeElement/event ops + emitHandler; dom.ts applyProps/delegate/when; new src/shared/dom-tables.ts.
Change: thread svg namespace (foreignObject reverts); builder fallback for parser-normalizing nesting; emitHandler re-reads reactive handler selection per event; reactEventName (dblclick, Capture), currentTarget getter in delegate; `&&` renders falsy non-boolean operand.
Validate: differential (svg namespaceURI, onDoubleClick/onClickCapture trace, currentTarget, toggling handler, `{0 && …}`); compile test for table templating.

## WP-5 — Fail-closed tooling and bench integrity (016, 017, 018) — S
Owns: new src/compiler/diagnostics.ts, vite.ts transform, cli.ts exit code, bench/driver/run.mjs+build.mjs, package.json.
Change: FATAL_CODES → this.error / exit 1 (--strict for bailouts); bench builds dist before run + hashes; gate failure sets exitCode 1 and skips timing unless --allow-gate-failure (recorded).
Validate: unit tests; do a dry --skip-build bench run only when no bench is running.

## WP-6 — React 19 hook completion and lazy state (022, 023) — M
Owns: semantics.ts (useOptimistic, useActionState, action registry), runtime/index.ts (initialState, effectEvent), analyze.ts declareState/useEffectEvent + additive hook entries, engines.ts preamble, README supported list.
Change: non-literal useState initializer → initialState(expr); useEffectEvent → effectEvent(fn) untracked live reads; useOptimistic overlay cleared when owning action finishes; useActionState on useTransition, serialized.
Validate: differential fixtures for each (React 19.2 has all three).
