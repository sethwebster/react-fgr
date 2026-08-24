# Hierarchical state experiments

> Historical record of the hierarchy investigation completed on 2026-08-24.
> It records explored designs and the evidence behind the recommended first-PR
> scope; it does not describe the current shipped API.

_The compiler/runtime prototypes and 128-leaf browser evidence are preserved at
`8208fb9` on `codex/hierarchy-experiments`. The scale investigation and its
reproducible evidence are preserved at `618e306` on that branch._

## Decision

The first hierarchy PR should recover static property reads and place ordinary
equality projections at those boundaries. It should not introduce
`useMutableState`, mutable assignment syntax, or authoritative changed-path
updates. The exact proposed change and its acceptance criteria live in the
[hierarchy projections PR plan](../plans/2026-08-24-hierarchy-projections.md).

In source, developers should still be able to write either a direct leaf sink
or further computation over a leaf:

```tsx
const [state, setState] = useState(initialState);

return <span>{formatName(state.user.profile.name)}</span>;
```

The compiler can treat the static member expression as a cached projection of
`state` before running `formatName`. When the root changes, the projection reads
the property chain and uses equality to decide whether its consumer needs to
run. A direct text or host-attribute leaf keeps the existing sink cutoff instead
of allocating a redundant node. This provides the important hierarchy behavior
without adding a public state model or changing JavaScript property semantics.

Selector fan-out remains: every projection attached to a changed root performs
its cheap property read and equality check. The scale benchmark shows that this
cost is real but generally modest. At 8,192 projections it was about 1.16 ms
for a balanced object. That is not enough evidence to justify the substantially
larger write-tracking design in the first PR.

## Goals

The experiments tested whether react-fgr could support nested state while
preserving its existing principles:

- Keep ordinary React authoring rather than requiring signals, accessors, or
  `.get()` calls.
- Make a leaf read reactive without making ordinary JavaScript property access
  globally reactive.
- Prevent an unchanged sibling from rerunning expensive downstream work.
- Avoid proxies and recursive object equality.
- Recover paths in the compiler where that is safe.
- Keep opaque updates correct, even when they cannot be optimized.
- Determine whether eliminating projection fan-out is worth additional
  compiler and runtime machinery.

## Approaches tried

### 1. Root-dependent reads

This is the baseline. Every deep read ultimately depends on the root source:

```tsx
const value = state.user.profile.name;
```

Replacing any part of `state` invalidates every consumer attached to that root.
For a sparse update among 128 expensive leaves, all 128 consumers ran.

Upsides:

- It is the simplest implementation.
- All JavaScript update shapes work.
- There is no projection graph or path metadata.

Downsides:

- Unchanged siblings rerun.
- Sparse updates scale with all root consumers.
- It loses most of the benefit of fine-grained execution for object-shaped
  state.

### 2. Equality projections

The first prototype gave member-expression derivations a cached equality
cutoff. The compiler then learned to recover the same cutoff from static paths
used directly in view expressions.

Conceptually, the compiler turns this:

```tsx
<span>{state.user.profile.name}</span>
```

into a graph shaped like this:

```ts
project(state, value => value.user.profile.name);
```

The selector still checks whenever the root changes, but downstream work runs
only when the selected leaf changes. The implementation uses ordinary property
reads and equality; it does not recursively compare objects.

The initial focused test reduced expensive calls from 64 to 1. The browser
benchmark with 128 leaves reduced sparse expensive calls from 128 to 1 and
improved the measured operation from 38.27 ms to 32.32 ms. Replacing the whole
root still ran all 128 leaves and showed no significant regression.

Upsides:

- It solves the user-visible hierarchy problem with a small mechanism.
- Source stays idiomatic; explicit `project()` calls need not be required for
  static view paths.
- It preserves snapshot semantics and ordinary JavaScript objects.
- Dynamic reads and arbitrary setters remain correct.
- There are no proxies, write restrictions, or recursive equality rules.
- Equality projections are a sound fallback for future path optimizations.

Downsides:

- Every projection on the changed root still executes its selector.
- Setup and memory scale with the number of projected leaves.
- Dynamic keys cannot be recovered as static paths, although they can remain
  root-dependent.

### 3. Inferred immutable-write paths

The next prototype added a source-owned path trie. Compiler-recovered reads
registered their static paths without subscribing to the root. For recognized
immutable object-spread updates, the compiler also emitted the paths it
believed had changed. The runtime then invalidated only equal, ancestor, and
descendant paths.

An unknown update shape fell back to invalidating every projection, preserving
correctness.

At 128 leaves, sparse graph computations fell from 129 for equality projections
to 1. Synchronous update and flush time fell from 0.26 ms to 0.11 ms. The
click-to-paint measurements, 28.45 ms and 28.55 ms respectively, could not
distinguish the two optimized approaches.

Upsides:

- It removes selector fan-out when both read and write paths are known.
- It needs no runtime proxy.
- It composes with equality projections as a correctness fallback.
- It was the fastest monolithic-object representation in the scale benchmark.

Downsides:

- Correct optimization depends on proving what a write changed.
- Object spreads are not authoritative evidence in the presence of accessors,
  proxies, or previously mutated values.
- Opaque setters must fall back to full invalidation.
- The path trie adds runtime registration, invalidation, disposal, and testing
  complexity for an improvement that did not appear in paint timing.
- It makes compiler correctness depend on more of JavaScript's object and
  mutation semantics.

This remains a promising future optimization if a real workload demonstrates
that selector fan-out is material, but it is not necessary for the first
hierarchy PR.

### 4. Authoritative mutable writes

`useMutableState` tested whether compiler-owned assignment syntax could provide
reliable changed paths:

```tsx
const [state, setState] = useMutableState(initialState);

state.user.profile.name = "changed";
```

The compiler lowered the assignment to an immutable, copy-on-write update and
an authoritative path hint. It used no runtime proxy. Transaction staging made
subsequent reads and setter calls observe writes from the same event.

This removed the ambiguity of inferred object spreads, but required fatal
diagnostics for unsupported cases such as aliases, dynamic keys, compound
assignments, deletion, mutating methods, and render-time writes. Falling back
to React for those cases would silently mutate a snapshot, so a permissive
bailout was not safe.

At 128 leaves, sparse computation counts matched targeted paths, but synchronous
time was 0.25 ms: effectively the same as equality projections at 0.26 ms and
slower than inferred paths at 0.11 ms. End-to-end paint was also indistinguishable
at 29.66 ms versus 29.59 ms for inferred paths.

Larger tests showed that its value depends on object shape:

- With 8,192 leaves in a balanced 8-way tree, one deep write copied 35
  properties and took 0.007 ms, versus 1.16 ms for equality projections.
- With 8,192 leaves in one flat object, the same operation copied 8,193
  properties and took 2.72 ms, versus 1.78 ms for equality projections.
- Ten balanced writes took 0.060 ms versus 0.940 ms for projections.
- Ten flat writes took 22.34 ms versus 8.80 ms because the wide parent was
  copied repeatedly.
- A full balanced-root replacement took 2.60 ms versus 2.06 ms for equality
  projections.

Upsides:

- Static assignments provide trustworthy changed paths.
- Balanced trees can avoid nearly all selector fan-out at large scale.
- The syntax is concise and familiar.
- Copy-on-write retains immutable root snapshots without a proxy.

Downsides:

- It introduces a new hook and a second state model.
- The compiler must own and restrict writes, aliases, methods, and transaction
  behavior.
- Its performance depends on tree shape; wide objects and repeated writes can
  be slower than selector fan-out.
- It uses more graph memory than equality projections: about 9.8 MiB versus
  7.5 MiB at 8,192 balanced leaves in the benchmark.
- Its restrictions and diagnostics are too much API and compiler complexity
  for the measured general benefit.

The experiment proved that compiler-authored mutable syntax can be safe and
fine-grained, but it should be left out of the hierarchy PR.

### 5. Independent FGR sources

The scale benchmark also modeled each leaf as its own source. This is not a new
hierarchical object API; it is the native fine-grained representation and acts
as a useful ceiling.

At 8,192 leaves, sparse updates took roughly 0.001–0.003 ms and graph memory was
about 3.1 MiB. It was faster and smaller than every monolithic-object approach.

Upsides:

- Updates are naturally targeted, with no selector sweep or path trie.
- It is the simplest and most efficient runtime model.
- It already fits react-fgr's fine-grained execution philosophy.

Downsides:

- It does not by itself provide a single ordinary object snapshot.
- Existing object-shaped stores and APIs may not naturally split into one
  source per leaf.
- Materializing or passing a complete object can reintroduce aggregation work.

## Benchmark comparison

The 128-leaf browser workload included expensive downstream computation and
verified identical DOM output. Synchronous values isolate update plus reactive
flush; paint values include browser scheduling and rendering.

| Sparse update, 128 leaves | Root-dependent | Equality projection | Inferred paths | Mutable paths |
| --- | ---: | ---: | ---: | ---: |
| Expensive leaf calls | 128 | 1 | 1 | 1 |
| Graph computations | 128 | 129 | 1 | 1 |
| Synchronous time | 5.13 ms | 0.26 ms | 0.11 ms | 0.25 ms |
| End-to-end measurement | 36.47 ms | 29.20 ms | 29.59 ms | 29.66 ms |

The runtime-only scale workload shows the shape-dependent crossover at 8,192
leaves:

| Operation | Equality projection | Mutable paths | Independent sources |
| --- | ---: | ---: | ---: |
| Flat tree, one write | 1.78 ms | 2.72 ms | 0.001 ms |
| Balanced tree, one write | 1.16 ms | 0.007 ms | 0.001 ms |
| Flat tree, ten writes | 8.80 ms | 22.34 ms | 0.003 ms |
| Balanced tree, ten writes | 0.940 ms | 0.060 ms | 0.003 ms |
| Balanced tree, full replacement | 2.06 ms | 2.60 ms | 0.600 ms |

These are microbenchmark runtime costs, not expected application frame times.
The browser measurements found the large root-dependent cost, but could not
reliably distinguish equality projections from targeted paths once expensive
downstream work had already been eliminated.

## Resulting PR

The investigation recommends a read-side-only first change: recover static
member paths at reactive view sinks and insert ordinary equality cutoffs. The
separate [hierarchy projections PR plan](../plans/2026-08-24-hierarchy-projections.md)
owns the exact proposed behavior, scope, non-goals, evidence, and acceptance
criteria so this historical record does not become a second source of truth for
the PR.

## Evidence

- [Inline equality projection benchmark](https://github.com/sethwebster/react-fgr/blob/8208fb9/bench/results/2026-08-23T10-15-56-962Z-hierarchy/REPORT.md)
- [Equality projection versus inferred paths](https://github.com/sethwebster/react-fgr/blob/8208fb9/bench/results/2026-08-23T11-35-18-201Z-hierarchy/REPORT.md)
- [Authoritative mutable-path benchmark](https://github.com/sethwebster/react-fgr/blob/8208fb9/bench/results/2026-08-24T13-01-51-027Z-hierarchy/REPORT.md)
- [Hierarchy scale benchmark](https://github.com/sethwebster/react-fgr/blob/618e306/bench/results/2026-08-24T13-35-55-348Z-hierarchy-scale/REPORT.md)
