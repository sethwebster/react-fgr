# Ownership plan and minimum scheduling contract

Status: Phase 1 specification, schema version 1. This document defines policy. It does not change analysis, lowering, runtime behavior, or diagnostics.

## Purpose

The compiler must make one ownership decision from complete facts, then derive lowering, manifests, and diagnostics from that decision. It must not let each projection reinterpret imports, inclusion, or compatibility independently.

The plan keeps three domains separate:

- Execution owner: `react` or `compiled`.
- Value knowledge: `known` or `opaque`.
- Crossing strategy: `direct-value`, `reactive-input`, `bridge`, `island`, `react-owned-slot`, `context-adapter`, `callback-adapter`, or `refusal`.

These domains do not form one enum or a lattice. In particular, an opaque value does not imply React ownership, and React ownership does not identify the value role. There is no general join operator. The planner accumulates finite facts monotonically, then applies the decision tables below.

## Public plan interface

The planner is a deep module. Its raw fact graph and worklist are private. Consumers use only these immutable queries:

- `ownerOf(declaration)` returns the final execution owner. It fails for a refused declaration rather than inventing an owner.
- `contractFor(edge)` returns the value role, knowledge, and one crossing strategy.
- `causesFor(decision)` returns the sorted minimal facts that are sufficient for that decision.
- Canonical manifest, diagnostic, and lowering projections read those queries. They cannot inspect raw facts or resolve policy again.

Fact collection, fixed-point resolution, and projections are separate implementations behind this interface.

## Stable identities and ordering

A module identity is its normalized resolved module path or package specifier. A declaration identity is the module identity plus exported binding, local binding kind, and a lexical discriminator for anonymous declarations. An edge identity is its producer declaration, consumer declaration or sink, value role, and lexical discriminator among parallel edges.

Every module, declaration, edge component, lexical discriminator, fact, source, subject, and decision identity is nonblank after trimming. A crossing edge identity is the canonical tuple `source-module#declaration -> sink-module#declaration : value-role : lexical-discriminator`; the role component must match its contract. An edit may replace an identity. Discovery order may not. Every projection sorts strings by UTF-16 code-unit order, deduplicates cause IDs, and preserves chronological trace arrays. Locale-aware sorting is forbidden.

A fact has a stable ID, kind, subject identity, and source identity. One collector-wide registry covers owner and crossing facts; reusing an ID anywhere is invalid. A decision ID names its subject and decision kind. Parallel edge IDs additionally include the value role and lexical discriminator. Cause sets contain fact IDs, not formatted messages.

## Owner constraints

The executable vocabulary is:

| Constraint | Meaning |
| --- | --- |
| `default-react` | The declaration is outside compiled eligibility unless another fact changes that result. |
| `include-eligible` | Configuration and syntax permit compiled ownership. This is not permission to ignore semantic facts. |
| `explicit-exclude` | Configuration requires React ownership. |
| `compiled-unsupported` | A proven semantic fact makes compiled execution invalid for this declaration or SCC. |
| `compiled-required` | A compiled-only convention requires compiled ownership; React has no valid representation at this declaration edge. |

### Conflict precedence

The following order is normative:

1. `compiled-required` plus either React-forcing constraint is a refusal.
2. `compiled-unsupported` selects React.
3. `explicit-exclude` selects React.
4. `compiled-required` selects compiled.
5. `include-eligible` selects compiled.
6. `default-react` selects React.

The full pair table is executable in `test/ownership-plan-spec.ts`. This compact matrix shows `outcome[cause]`; `X[a,b]` is refusal:

| × | default | include | exclude | unsupported | required |
| --- | --- | --- | --- | --- | --- |
| default | R[default] | C[include] | R[exclude] | R[unsupported] | C[required] |
| include |  | C[include] | R[exclude] | R[unsupported] | C[required] |
| exclude |  |  | R[exclude] | R[unsupported] | X[exclude,required] |
| unsupported |  |  |  | R[unsupported] | X[required,unsupported] |
| required |  |  |  |  | C[required] |

When two facts independently force the same result, precedence chooses the one-fact minimal explanation. A refusal keeps both conflicting causes because neither fact alone explains impossibility. Adding facts never removes a fact; resolution may replace a provisional result only until the complete finite fact set is known.

Resolution always consumes the complete fact set, not only pairs. If `compiled-required`, `explicit-exclude`, and `compiled-unsupported` coexist, the canonical refusal uses `compiled-required` plus `compiled-unsupported`; a semantic impossibility outranks a redundant configuration exclusion. For repeated facts of one kind, the lowest fact ID by code-unit order supplies the cause. The executable resolver returns stable fact IDs and is invariant to input order.

### Include and exclude

Include and exclude are constraints, not separate classifiers. Exclude wins an overlap with include. Include never suppresses a semantic refusal. A compiled-only dependency crossing an excluded declaration is refused at that edge instead of emitting a mixed convention. Bare-package components and hooks normally create edge contracts; they do not force an enclosing application declaration to React.

## Crossing contracts

The producer and sink owners, expected value role, and source knowledge select one strategy. Each cell below is `known / opaque`.

Abbreviations: D direct value, RI reactive input, B bridge, I island, S React-owned slot, C context adapter, A callback adapter, X refusal.

| Role | React → React | React → compiled | compiled → React | compiled → compiled |
| --- | --- | --- | --- | --- |
| plain | D / D | D / D | D / D | D / D |
| reactive | D / D | RI / I | B / I | D / I |
| React-renderable | D / D | S / S | D / I | S / I |
| compiled view | D / D | X / X | A / A | D / X |
| compiled component | B / I | D / X | B / I | D / X |
| context | D / D | C / X | C / X | D / X |
| render callback | D / D | A / A | A / A | A / A |
| DOM node | D / D | D / X | D / X | D / X |

Rules:

- A direct value carries no reactive publication promise. A React render snapshot is not a live compiled input.
- A reactive input publishes only a committed React value into a compiled cell.
- A bridge publishes compiled reactive state to React and owns subscription cleanup.
- An island keeps opaque React execution at the named value edge.
- A React-owned slot keeps a React-renderable value in the ambient React tree. It cannot create a nested root or detached render.
- A context adapter requires one known context identity. Opaque context identity is refused.
- A callback adapter converts the result at the callback edge. Unknown render callbacks default to React-renderable output. A DOM result requires an explicit known DOM contract.
- A compiled component declaration crossing into a React sink uses the component `bridge`. It is distinct from a callback-produced compiled view, which uses a callback adapter to produce a React value.
- Refusal is an edge result with a cause set. It is not permission to demote an enclosing module silently.

Every cross-owner transfer, non-direct strategy, and refusal carries a finite cause set. Only a same-owner direct value may have an empty compatibility cause set because no compatibility decision occurred.

Table rows name required cause kinds. The schema vocabulary is: committed reactive input; compiled component to React or another convention; compiled reactive publication; compiled view to React value; cross-owner plain value; explicit DOM contract; known React-renderable; missing compiled or React representation; opaque component, compiled component, compiled contract, DOM sink, React-renderable, React semantics, reactive source, or render callback; React-renderable value; React value in compiled topology; render callback contract; and shared context identity. `contractFor(edge)` replaces each required kind with the lowest matching stable fact ID for that edge, exposes only those IDs, and refuses an incomplete cause set. Compatibility causes therefore remain source facts rather than formatted result labels.

## SCC and termination rules

The planner collects facts before resolving ownership. It computes strongly connected components from the canonical edge set before propagating any fact; a one-way edge between components cannot transfer facts. For each component:

1. Register every declaration identity before following edges.
2. Classify every SCC edge using the transfer table below.
3. For each unsplittable edge inside the SCC, union facts in both directions. Add each fact to each declaration at most once by fact ID. Distinct facts of the same kind retain their source IDs.
4. Stop when one complete pass adds no fact.
5. Resolve owner constraints once for the final SCC fact set.
6. Resolve non-propagating value edges independently through `contractFor`.

| SCC edge kind | Propagates owner facts | Reason |
| --- | --- | --- |
| Same-runtime direct call | yes, bidirectionally inside the SCC | Caller and callee share one unsplittable calling convention. |
| Shared-hook convention | yes, bidirectionally inside the SCC | Every caller in the hook cycle must use one hook convention. |
| Value crossing | no | The explicit crossing contract owns compatibility at the edge. |
| Ordinary import | no | Module dependency alone does not transfer execution ownership. |

The termination measure is the number of missing `(declaration, fact)` pairs. Each worklist step strictly decreases that finite number. The upper bound is declaration count multiplied by fact count. Source, importer, and edge discovery order therefore cannot change the result.

Compatibility propagates through an SCC only for the two named unsplittable edge kinds. A mere import or value crossing does not propagate declaration ownership. Executable fixtures bind every non-direct crossing strategy and refusal to source/sink declarations whose resolved owners match the contract, while an unrelated declaration remains compiled.

## Minimum scheduling contract

Phase 1 names only the phases required by later adapters:

| Operation | Phase | Live publication | Support |
| --- | --- | --- | --- |
| Read during React render | speculative React render | no | supported as a snapshot only |
| Attempt compiled write during speculative React render | speculative React render | no | unsupported |
| Attempt compiled write from abandoned React work | discard | no | unsupported |
| Publish committed React input | post-React-commit | yes, one compiled batch | supported |
| Compiled local update | compiled batch | yes | supported |
| Revoke a deleting owner | ownership-detach | no | supported |
| Discard work after error or before retry | discard | no | supported |
| Install retry result | React commit | no compiled publication before commit | supported |
| React-driven Suspense retry | React render | no compiled publication before commit | supported only on the named React path |

`post-react-commit` is a named later phase. It does not claim execution inside React's commit. All compiled inputs from one owning React commit publish in one compiled batch before an adapter exposes the next stable observation.

`ownership-detach` first revokes future mutation authority and subscriptions. The host owner then performs host removal. Each runtime performs its own ref, layout, and passive cleanup in its native scheduled phase. Cleanup cannot restore ownership or publish into a detached graph. Retry and error paths discard unpublished work before installing a replacement owner.

A thrown promise participates in Suspense only on the named React-driven render or retry path. A promise thrown from a compiled-local batch is unsupported.

## Unsupported concurrency in schema version 1

The plan refuses or diagnoses:

- compiled publication derived from speculative or abandoned React renders;
- Offscreen or transition work that requires transactional compiled state;
- compiled-local thrown promises entering Suspense;
- guarantees about exact React stacks, recovery timing, or callback counts outside named React-driven phases.

Phase 7 may add abortable transactions or deferrable commits. It cannot reinterpret this version silently.

## Canonical projections

The canonical plan includes schema version, declaration decisions, edge contracts, causes, and dependency identities. It excludes absolute checkout roots, process IDs, timestamps, discovery order, caches, and formatted diagnostic prose. Constraint tuples, cause sets, invalidation targets, cache-key inputs, and integration names sort by code-unit order; phase and precedence arrays preserve semantic order.

Importer-first and exporter-first module discovery must produce byte-identical declarations, dependency edges, crossing contracts, plans, and manifests. Diagnostics and lowering consume the same decision IDs and cause sets. No projection has a fallback resolver.

## Invalidation and HMR obligations

Every integration implements the same invalidation relation:

| Edit | Invalidates | Required cache-key inputs |
| --- | --- | --- |
| Local source fact | declaration, containing SCC, dependent decisions | source hash, planner schema |
| Import/export shape | exporter, importer closure, projections | resolved export shape, dependency plan hash |
| Include/exclude constraint | matched declarations, containing SCC, dependents | normalized configuration, planner schema |
| Dependency manifest | package consumers, importer closure, projections | manifest content, ABI, dependency plan hash |
| Planner schema | all plans and projections | planner schema version |

Phase 2 chooses deferred local-edge resolution through the build integration's process-wide registry. Vite, webpack, Turbopack, and HMR still share these obligations. An ownership-changing edit invalidates the affected source/policy/dependency entries and relinks the consulted closure before its projection is reused. A failed relink keeps the previous generation or requests a full reload; it cannot mix old and new ownership decisions.

For Next, both bundlers invoke the ownership audit for every client module.
The serialized include constraint selects execution ownership inside that
audit; it is not a bundler rule that hides excluded importers. Excluded modules
return unchanged, but their compiled-hook edges are still resolved and refused,
and consulted dependencies survive on thrown diagnostics so an ownership edit
retries the failed edge.

## Field mapping and non-goals

- #50 maps to known context identities and context-adapter edges. It does not justify whole-module fallback.
- #51 maps to a callback result edge. It does not justify moving unrelated view or state work to React.
- #58 maps to a React-owned RSC slot in the outer render. It forbids detached rendering and nested roots.
- #48, #49, and #52 map to complete facts, canonical identities, and shared projections in Phase 2.

Phase 1 itself does not change compiler modes, lowering, runtime adapters, manifests, diagnostics, or consumer behavior. Phase 2 implements only the binding, include/fallback, hook-edge, and canonical projection slice without adding a join or scheduler phase. Reference fallbacks remain comparison arms.

## Phase 6A outer-composable slot slice

A stateless component whose entire view is already foreign React topology may
project its opaque children directly into the outer React tree. Its bridge
consumes `react-owned-slot`; React owns the closure on server, hydration, and
later updates, while compiled callers retain the raw descriptor convention.
The projection is ineligible when the component has bindings, effects, or
compiled host DOM. This closes the provider-wrapper vertical slice. See ADR
0005.

## Phase 6B/6C mixed host projection

A native component whose incoming bridge children reach mixed host topology
publishes `react-fgr.react-owned-slot` as an informational capability. Its
compiled graph targets an object DOM; the outer React tree renders that graph's
exact element projection on the server, adopts it during hydration, and owns
later real-DOM commits. The compiled graph retains state, computation, context,
handlers, and effects, but mutates only the object graph. Object mutations and
later opaque children publish through separate committed external stores.
Prepared commit-phase work becomes visible only after React attaches projected
refs. Unrelated declarations and ordinary compiled callers retain their modes.
See ADR 0002.

## Phase 6D streaming and later payloads

The client prepares one detached object graph during the hydration render and
activates that same graph after React commits its refs. It does not run setup a
second time. Opaque Suspense children stay in the outer Fizz tree, so Fizz owns
fallback, reveal, and rejection reporting. React error boundaries own client
retry. Later RSC payloads publish new opaque children through the committed
child store while the projected shell's host identity, local state, and setup
remain unchanged.

## Phase 3 feasibility decision

A known React-renderable value selected by compiled topology uses a
`react-owned-slot` contract at the smallest host closure containing that slot.
React owns the closure's exact author DOM topology in the outer server render,
hydration, and later commits. Compiled execution may own computation behind the
closure, but publishes committed plain snapshots and performs zero DOM
mutations inside it. This keeps context, keys, refs, and hydration identity in
one React tree without moving unrelated declarations to React. See
`docs/adr/0002-react-owned-slot-host-closures.md` and
`test/react-slot-feasibility.test.ts`.

## Phase 4 context-adapter decision

A cross-owner context edge selects `context-adapter` only when the shared
context identity is known. The contract carries role `context`, knowledge
`known`, and cause `shared-context-identity`; an opaque identity is refused
rather than guessed. Known React-provider values seed through public
`useContext`; React 19's loop-safe `use(Context)` handles late server discovery.
Values publish to compiled cells only during layout commit. Compiled providers
remain accessor-backed for compiled consumers and become real React Providers
for React consumers. No direction changes the owner of an unrelated
declaration. See ADR 0003 and the directional regressions in
`test/foreign-context.test.ts` and `test/package-manifest.test.ts`.

## Phase 5 callback-adapter decision

An escaping JSX callback result uses role `render-callback` and strategy
`callback-adapter`. Unknown callback sinks default to React-renderable output;
the callback's JSX becomes React elements and compiled component references
bridge at that edge. Known collection/deferred callbacks require an explicit
invocation-phase contract and otherwise refuse. JSX passed directly to an
opaque call is not assumed to be renderable: DOM sinks need an explicit DOM
contract. The enclosing component and unrelated declarations keep their
execution owners. A compiled view that calls an ordinary React-value producer
uses role `compiled-view` and the same callback adapter through one narrow React
island. Only child position adapts; attributes and opaque consumers refuse.
See ADR 0004 and `test/escaping-renderable.test.ts`.
