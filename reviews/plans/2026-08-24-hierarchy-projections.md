# Plan: compiler-recovered hierarchy projections

Date: 2026-08-24. Status: proposed; the behavior is validated by the focused
hierarchy benchmark linked below.

## Summary

Let static child reads of reactive objects become fine-grained boundaries
without changing how developers write React:

```tsx
function Profile() {
  const [state, setState] = useState({
    user: { profile: { name: "initial" } },
    theme: "light",
  });

  return <span>{formatName(state.user.profile.name)}</span>;
}
```

The compiler should recover `state.user.profile.name` in the reactive view and
cache it with the existing `computed` primitive before `formatName`. Replacing
`state` still checks the projection, but an update to `theme` does not rerun
`formatName` when `name` is unchanged.

## Problem

Today a deep member expression can remain directly dependent on its root object.
Replacing any sibling in that object wakes downstream work even when the leaf
value used by the view is unchanged. That makes object-shaped state behave like
one coarse signal and leaves substantial work on the table.

Developers can create a cutoff manually, but requiring an explicit projection
for every leaf is verbose and contradicts react-fgr's goal of recovering the
fine-grained graph from idiomatic React source. The compiler already has the
scope and dependency information needed to place the cutoff.

## Proposed behavior

When an expression that meets the compiler's existing memoization policy
(unknown call, allocation, or equivalent nontrivial work) consumes a static
member chain rooted in a reactive local value or the component props object,
recover the member as its own equality cutoff:

```tsx
<span>{format(state.user.profile.name)}</span>
```

Conceptually lower it to:

```ts
const _$path = computed(() => readSource(state).user.profile.name, {
  equals: equalPrimitives,
});
bindText(() => format(_$path()));
```

“Projection” describes the compiler role of this derived value; it does not
require a new runtime primitive. `computed` already subscribes to the root,
reevaluates when the root changes, and stops propagation only for unchanged
primitive values. Selected objects and functions always propagate on root
invalidation because their contents can change without a new reference.
The generated names and compact-source
representation are implementation details.

Supported paths are statically knowable property chains:

- dot properties, such as `state.user.name`;
- string-literal properties, such as `state["user"].name`;
- numeric-literal properties, canonicalized to JavaScript string keys; and
- optional member chains when the complete path remains static.

Dynamic keys remain on the existing root-dependent path:

```tsx
<span>{state[selectedKey]}</span>
```

That fallback is correct and keeps this PR from inventing dynamic subscription
semantics.

A member that is already the complete value of a text, host attribute, or
conditional sink does not need another node. Those sinks already compare their
result, and keeping their shared root dependency preserves same-source sink
fusion:

```tsx
<span>{state.user.profile.name}</span>
```

## Semantic boundaries

- Property access does not become globally reactive. Recovery happens only at
  compiler-owned boundaries before additional user computation.
- Event bodies keep their existing render-snapshot semantics. Recovery stops
  at nested function boundaries so callback reads happen at invocation time.
- Assignment targets, updates, deletion, call/new callees, and tagged-template
  tags are not projections.
- Repeated source reads remain repeated projections. Deduplicating
  `state.value:state.value` would change observable getter evaluation.
- Row-local expressions remain in the row graph instead of being hoisted into
  component scope.
- Direct text, host-attribute, and conditional values keep their existing sink
  cutoff instead of receiving a redundant computed node.
- Direct list inputs stay root-dependent: their mutable references cannot
  safely provide an identity cutoff.
- Cheap scalar expressions keep fusing into their sink under the existing
  memoization policy.
- A source replacement checks every attached projection. Arbitrary
  setters therefore retain their existing behavior.
- Primitive equality uses `Object.is`, including `NaN` and signed zero. There
  is no reference cutoff or recursive comparison for objects and functions.
- Explicit `useMemo` retains its existing equality policy.

These rules preserve ordinary object, getter, and snapshot behavior. An
unsupported shape loses only the optimization; it does not need a diagnostic or
React bailout.

## PR scope

Include:

- Analysis that identifies eligible static member expressions at view sinks.
- Compiler-generated memoized derived bindings that use the existing
  `computed` runtime primitive.
- The same cutoff for an eligible local member derivation whose downstream work
  would otherwise subscribe to the root.
- Compiler tests for inline and local paths, props, optional/static literal
  keys, dynamic fallback, repeated getters, events, row scopes, and direct-sink
  fusion.
- Runtime behavior tests proving unchanged siblings stop before expensive work.
- The focused 128-leaf sparse-update and full-replacement benchmark evidence.

Non-goals:

- Optimizing dynamic member keys.
- Changing state write or transaction semantics.
- Making ordinary property access reactive outside compiler-owned sinks.
- Recursively comparing selected objects.

## Implementation shape

The compiler reuses the existing graph and computed options:

- In `src/compiler/analyze.ts`, recognize an eligible static member chain and
  emit a normal derived binding with `memoized: true`.
- Apply the same rule to named local derivations and member paths feeding work
  that meets the existing memoization policy at reactive view sinks.
- Leave a path directly owned by an equality-aware sink on its existing fused
  path.
- Keep repeated occurrences as separate derived bindings so getters retain
  their evaluation count.
- Mark inferred path bindings so lowering supplies a shared `equalPrimitives`
  comparator through `computed`'s existing `equals` option. Importing that
  helper avoids capturing a user binding named `Object` in generated code.
- Add no path subscription metadata or state-write API.

`src/runtime/signal.ts` should not change. Its existing computed node already
provides lazy evaluation, equality cutoff, ownership, disposal, errors,
transitions, and dynamic dependency tracking for getter calls.

## Performance impact

The gain comes from moving the equality cutoff ahead of expensive downstream
work. A root replacement still runs each projection's cheap property read and
equality check, but only a projection whose selected leaf changed wakes its
consumer. For a sparse update among `P` projected leaves and `C` changed leaves,
selector work remains `O(P)` while downstream work falls from `O(P)` to `O(C)`.

The original pre-review workload updates one leaf among 128 and gives every
leaf an expensive downstream computation. These historical measurements
predate the primitive-only comparator and must not be used as final PR results:

| Measurement | Root-dependent | Compiler projection | Improvement |
| --- | ---: | ---: | ---: |
| Expensive leaf calls | 128 | 1 | 99.2% fewer |
| Synchronous update and flush | 5.12 ms | 0.26 ms | 94.9% lower; 19.7x faster |
| Complete browser operation | 38.27 ms | 32.32 ms | 15.5% lower; 1.18x faster |

The synchronous result isolates graph execution and downstream computation.
It does not eliminate selector fan-out: the projection arm performed 129 cheap
graph computations for the 128 leaves, compared with 128 expensive
root-dependent computations. The complete-operation result also includes
browser event and paint overhead, so its wall-clock improvement is smaller.

This optimization is therefore strongest for sparse changes with meaningful
work after a deep read. It should be close to neutral for direct scalar sinks,
which retain their existing equality and fusion path, and for whole-root
replacement, where every selected leaf changes. The whole-root control kept
128 expensive calls in both arms and measured 38.16 ms versus 38.94 ms, a
non-significant difference (`p = 0.85`).

The compiler recovery added 768 bytes to the benchmark fixture's production
JavaScript bundle (35,695 to 36,463 bytes before compression), about 2.2% for
that deliberately small fixture. The revised implementation adds a shared
comparator helper, while retaining the existing graph primitives.

## Evidence

Target order rotates within each browser run. Identical DOM and expected call
counts are correctness gates, and whole-root replacement is the adversarial
control. The complete-operation improvement had a 95% difference interval of
`[-10.96, -1.38] ms` and Holm-adjusted `p = 0.0003`.

- [Inline recovery browser run](https://github.com/sethwebster/react-fgr/blob/8208fb9/bench/results/2026-08-23T10-15-56-962Z-hierarchy/REPORT.md)
- [Equality projection comparison](https://github.com/sethwebster/react-fgr/blob/8208fb9/bench/results/2026-08-23T11-35-18-201Z-hierarchy/REPORT.md)

## Acceptance criteria

Before opening the PR:

1. Ensure eligible inline and local static paths lower through the existing
   `computed` helper, with no new runtime primitive.
2. Keep the selected unit native and preserve the existing graph diagnostic
   vocabulary.
3. Pass typecheck, the full automated suite, production build, and package
   dry-run.
4. Run the focused hierarchy benchmark with identical DOM, sparse call-count,
   and full-replacement gates passing.
5. Verify a compiled leaf in the browser: changing one sibling must preserve
   the unchanged leaf's DOM node and avoid its expensive downstream call.
6. Confirm dynamic paths, event reads, repeated getters, and opaque setters
   retain their documented fallback behavior.
7. Confirm direct scalar sinks retain same-source sink fusion and allocate no
   redundant computed nodes.
