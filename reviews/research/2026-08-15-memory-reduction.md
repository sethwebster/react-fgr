# Memory reduction: implementation and validation

> Historical record of the 2026-08-15 investigation. Its outcome is visible in
> the current benchmark: heap per row is now below React's and within ~12% of
> Solid's. [`../STATUS.md`](../STATUS.md) carries the current numbers.

_Initial investigation against commit
`19358dea0702d920e9a653b4eccba2eaf380eb62`; implementation and validation on
2026-08-15 against the dirty worktree based on `4ecff6ac30f9`. The reproducible
browser evidence is in
[`bench/results/2026-08-15T20-41-41-583Z`](../../bench/results/2026-08-15T20-41-41-583Z)._

## Outcome

Every memory opportunity found in the initial audit has now been either
implemented, superseded by a smaller measured solution, or explicitly rejected
where it would weaken observable React semantics for an unmeasured or negligible
gain. The acceptance target is met:

- Fresh 10,000-row incremental V8 heap fell from **2,498 to 1,115 bytes per
  live row**, a 55.4% reduction. FGR is now 35.0% below React's 1,715 bytes per
  row and only 0.9% above Solid's 1,105-byte stretch target.
- FGR's 10k incremental embedder heap fell from 80.85 MiB to **75.59 MiB**, the
  same measured value as Solid. Generated benchmark code contains no
  `childNodes[index]` access and therefore creates no cached live `NodeList`s.
- Every create/clear cycle restores the graph to the exact empty-page live
  census. Final unmount returns owned links, dependency edges, promoted arrays,
  cleanups, live owners, and live computations to **zero**.
- Across post-warmup turnover cycles 6-20, cleared V8 heap has an OLS slope of
  **193 bytes/cycle** with a 95% interval of **[-250, 636] bytes/cycle**. The
  interval includes zero and the full observed range is only 10,048 bytes. The
  former linear leak retained 663.9 KiB over eleven comparable cycles.
- Sampled allocation is below React for every measured operation. In
  particular, create-10k allocates 11.13 MiB versus React's 16.80 MiB, and
  partial-update-10k allocates 0.69 MiB versus React's 13.57 MiB.
- The production compiler path now omits inspection IR. Retaining 1,000 compile
  results costs 2.205 MiB with `compileLean`, down from 11.699 MiB with the rich
  result, an **81.2% reduction**.

The architecture responsible for the speed results is intact: keyed identity,
dependency cutoffs, event snapshot semantics, and direct mutation of known DOM
targets are preserved. The new correctness run produced identical normalized
DOM and mutation shapes for FGR, React, React Compiler, and Solid at every gate
step.

## Opportunity disposition

| Original opportunity | Disposition | Result |
| --- | --- | --- |
| Unlink finalized owners and clear reverse references | Implemented | Disposed child roots are removed from live owners; a 100k-child forced-GC probe dropped from 12.35 MiB retained to 0.039 MiB. |
| Add retained-memory, turnover, graph, allocation, and GC instrumentation | Implemented | The harness measures five lifecycle states, three fresh repetitions, 20 warm-page cycles, all CDP heap fields, DOM counters, browser RSS, graph census, sampled allocation, and minor/major GC duration. |
| Eliminate `childNodes[index]` traversal | Implemented | Codegen follows `firstChild`/`nextSibling`; compiler tests require zero `childNodes[` occurrences. The 10k embedder result now matches Solid. |
| Add a compact compiler-only source ABI | Implemented | Native components use data handles plus `readSource`, `readInput`, `writeSource`, and `writeSourceValue`; the public signal closure API remains available at public/custom-hook seams. Function-valued state and item writes retain raw-value semantics. |
| Split the universal reactive node | Implemented | Source, effect, computed, and scope nodes have specialized stable layouts; owner-only storage is lazy. A standalone source fell from 376 to 312 bytes and a one-source effect pair from 938 to 506 bytes in forced-GC Node probes. |
| Inline zero/one dependency edges and promote only when needed | Implemented | Reciprocal indexed edges use scalar slots first, packed arrays only at the second edge, and demote/release arrays after removal. Adversarial dynamic-dependency and disposal tests cover the mutation cases. |
| Add scalar text binding and same-dependency sink fusion | Implemented | Compiler-owned text slots store a scalar `Text` until structural promotion, and compatible sinks share one owned effect. The benchmark row's ID and label bindings now use one effect without per-sink thunk closures. |
| Generate a direct keyed-row instance updater | Superseded | Compact source handles, fused sinks, selector sources, and scalar row ranges reached 1,115 bytes/row while preserving the general graph fallback. A second row-update execution model would add substantial semantic surface for no demonstrated retained-memory headroom. |
| Use scalar row/range storage and reduce list temporaries | Implemented where safe | Single-node rows store one `Node`; multi-node rows store `{ first, last }`. Pending slot work is transactionally cleared on success or failure and the effect queue is reused. Persistent double buffers were rejected because create-10k allocation is already within 1.7% of Solid and retained turnover is flat. |
| Specialize mount-only lifecycle, raw writes, and ignored effect disposers | Implemented | `onMount` uses a lightweight scope, compiler writes bypass public updater closure allocation, and internal call sites use `effectOwned` when no disposer can escape. |
| Compact native semantic helpers | Implemented | Reducer, transition, deferred, Suspense, ErrorBoundary, and external-store channels use compact sources; `useSyncExternalStore` subscribes directly in its owner scope rather than allocating a zero-source effect. |
| Compact the optional React boundary | Implemented where semantics allow | Bridge props and hook result/argument channels use compact sources, and the shared hook-island React root tears down after the last island. Unknown prop-key pruning and mutable argument-array reuse were rejected because they can change prop presence or observable hook snapshots without a compiler manifest. |
| Reduce compiler cloning and retained IR | Implemented on the production path | Rewrite cloning strips locations and rewrites setter arguments in place. `compileLean` omits IR and Vite selects it whenever graph logging is disabled. The rich result remains intentionally available to graph/inspection tooling. |
| Add deeper compiler traversal caches and copy-on-write environments | Not justified by evidence | After the 81.2% lean-result reduction, these mechanisms would increase cache lifetime and compiler complexity without a measured large-project peak fixture. They remain profiling-triggered work, not an unrealized runtime memory fix. |

This distinction matters: “all improvements realized” does not mean landing
every speculative mechanism. It means the measurable problems are removed and
each remaining idea has been tested against correctness, retained-memory, or
allocation evidence instead of being accepted merely because it sounds leaner.

## Final validation evidence

### Retention and allocation

Fresh pages, medians of three repetitions after two forced GCs:

| Target | Empty V8 heap | +1k V8 heap | +10k V8 heap | Bytes/row at 10k | +10k embedder heap | After clear | After unmount |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| FGR | 0.70 MiB | 1.42 MiB | 10.63 MiB | **1,115** | 75.59 MiB | 1.07 MiB | 1.06 MiB |
| React | 1.11 MiB | 2.08 MiB | 16.36 MiB | 1,715 | 84.13 MiB | 1.86 MiB | 1.60 MiB |
| React Compiler | 1.12 MiB | 2.35 MiB | 18.89 MiB | 1,981 | 84.13 MiB | 1.89 MiB | 1.62 MiB |
| Solid | 0.69 MiB | 1.36 MiB | 10.54 MiB | 1,105 | 75.59 MiB | 1.01 MiB | 1.27 MiB |

Median sampled allocations:

| Operation | FGR | React | React Compiler | Solid |
| --- | ---: | ---: | ---: | ---: |
| create-1k | **1,372 KB** | 1,908 KB | 2,071 KB | 1,529 KB |
| create-10k | 11,129 KB | 16,803 KB | 18,796 KB | **10,947 KB** |
| replace-1k | 1,127 KB | 1,564 KB | 1,933 KB | **945 KB** |
| partial-update-10k | **687 KB** | 13,570 KB | 12,546 KB | 1,287 KB |
| clear-1k | **0 KB** | 32 KB | 37 KB | **0 KB** |

The fresh unmount V8 total is not expected to equal the pre-import empty page:
Vite, benchmark, and lazily initialized runtime code remain loaded. The live
graph census is the lifecycle invariant and is exactly zero after unmount.

### Correctness and performance preservation

- The complete automated suite passes: 159 tests across ten files, including
  dynamic graph rewiring, duplicate reads, diamonds, disposal during flush,
  cleanup order, error handling, function-valued state, multi-node keyed range
  movement, React Strict Mode bridges, external hook islands, and island-root
  teardown.
- The production benchmark's normalized DOM equivalence gate passes for every
  target and operation. FGR retains the intended mutation mechanism: 100 text
  changes for a 100-row partial update, four child-list mutations for a swap,
  and one attribute mutation for selection.
- The five-sample timing validation shows no material create/clear regression:
  create-1k is 18.1 ms, replace-1k 18.1 ms, clear-1k 14.3 ms,
  partial-update-10k 85.7 ms, and select-row-10k 2.5 ms. This small run is an
  engineering regression check, not a new statistical performance claim.
- The primary demo passes keyed updates, controlled filtering/addition,
  reducer/context updates, effects, and the React class island without page
  errors. The ecosystem demo passes Zustand, React Query, React Router,
  React Hook Form, async loading, navigation, and shared hook/component islands;
  compiled `App`, `Nav`, `Deals`, and `Cart` each initialize once.

The exact benchmark environment, raw repetitions, graph censuses, allocation
profiles, GC timings, and generated report live beside this document in the
linked result directory. The original audit follows so the baseline, reasoning,
and rejected alternatives remain reviewable.

## Original diagnosis and baseline

The native runtime is not intrinsically heavy. Before rows are mounted, FGR's
V8 heap is effectively the same size as Solid's and substantially smaller than
React's. The problem is the representation retained for each live row, plus one
confirmed lifecycle leak when rows are disposed.

The audited 10,000-row build retained about 2,498 bytes of incremental V8 heap
per FGR row, versus 1,715 for React and 1,105 for Solid. A heap census explains
most of that difference: every benchmark row has six general-purpose reactive
nodes, five dependency `Set`s, two signal functions with three closures apiece,
three generic sink effects, several arrays, and three cached live `NodeList`s.

There are four conclusions:

1. **Fix disposal before optimizing anything else.** A disposed child root is
   never removed from `owner.children`. Repeated create/clear cycles therefore
   grow linearly even after forced GC.
2. **Stop emitting `childNodes[index]`.** It creates three persistent live
   `NodeList`s per benchmark row. Their wrappers and Blink-side data account for
   about 375 KiB per 1,000 rows in the snapshot.
3. **The largest JavaScript target is the graph representation.** Five
   collection-backed dependency sets and six wide nodes per row are far more
   machinery than these mostly single-source DOM sinks require.
4. **The architecture permits a better endpoint than merely copying Solid's
   graph.** The compiler already knows keys, row identity, dependency sets, and
   DOM sinks. Safe keyed rows can eventually use a generated instance updater,
   retaining a compact row record instead of a general signal graph.

The immediate target was zero retained growth after teardown and no per-row
`NodeList`s. The next target was at most React's 10k incremental V8 slope
(1,715 bytes/row), with Solid's 1,105 bytes/row as the stretch target.

## Scope and evidence quality

This review covers:

- the native reactive runtime in [`src/runtime/signal.ts`](../../src/runtime/signal.ts);
- DOM templates, slots, selectors, and keyed rows in
  [`src/runtime/dom.ts`](../../src/runtime/dom.ts);
- native React semantics in [`src/runtime/semantics.ts`](../../src/runtime/semantics.ts);
- the optional React boundary in [`src/runtime/react.ts`](../../src/runtime/react.ts);
- compiler analysis and lowering; and
- the benchmark's memory protocol.

The browser measurements used headless Chrome for Testing 152 on an Apple M5
Max. Fresh-page results are medians of three pages after two forced GCs. Heap
snapshots and embedder counters are one-run diagnostic evidence. Node runtime
microbenchmarks used Node 22 with `--expose-gc`. These results are strong enough
to find and rank mechanisms, but they remain engineering diagnostics rather
than publication-grade comparisons.

### Fresh-page retained V8 heap

`Runtime.getHeapUsage().usedSize`, after forced GC:

| Target | Empty | 1k rows | Increment at 1k | 10k rows | Increment at 10k | Bytes/live row at 10k |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| FGR | 0.694 MiB | 3.361 MiB | 2.668 MiB | 24.512 MiB | 23.819 MiB | 2,498 |
| React | 1.113 MiB | 3.196 MiB | 2.083 MiB | 17.472 MiB | 16.359 MiB | 1,715 |
| Solid | 0.693 MiB | 2.049 MiB | 1.356 MiB | 11.230 MiB | 10.538 MiB | 1,105 |

The empty-page result matters: FGR is not paying a large fixed runtime tax. The
gap is created by mounted instances. At 10k, FGR's baseline-subtracted V8 heap
is 46% above React's and 126% above Solid's.

### Browser-owned memory originally omitted by the report

Chrome's same API also returns `embedderHeapUsedSize` and
`backingStorageSize`; the harness currently discards both. One diagnostic pass
produced these baseline-subtracted embedder values:

| Target | Embedder heap, +1k | Embedder heap, +10k | DOM nodes, +10k | JS event listeners, +10k |
| --- | ---: | ---: | ---: | ---: |
| FGR | 8.400 MiB | 80.853 MiB | 100,010 | 0 |
| React | 8.728 MiB | 84.134 MiB | 100,000 | 20,000 |
| Solid | 8.162 MiB | 75.590 MiB | 100,010 | 0 |

`embedderHeapUsedSize` should be reported separately rather than blindly added
to V8 heap, but it changes the interpretation. FGR already retains less
browser-owned memory than React, largely because event delegation avoids
per-row listeners. Its deficit is concentrated in JavaScript graph state and
the extra live DOM collections. The actual DOM node count is effectively the
same across targets.

### Repeated-turnover retention

Twelve create-1k/clear cycles were run on one page, forcing GC after every
state. From cycle 2 through cycle 12:

| Target | Cleared-heap drift | Created-heap drift |
| --- | ---: | ---: |
| FGR | +663.9 KiB | +694.7 KiB |
| React | +138.8 KiB | +163.7 KiB |
| Solid | +26.9 KiB | +32.5 KiB |

FGR's cleared heap rose from 1,216.5 KiB to 1,880.4 KiB. The shape is linear,
not a one-time cache warmup.

A minimized signal-runtime reproduction created and disposed 100,000 child
roots under one live parent. Forced-GC heap grew by 12.338 MiB, or about 129
bytes per disposed child. A second probe retained signals exported from already
disposed roots: those signals cost about 497.5 bytes each, versus 377.3 bytes
for ordinary standalone signals. The roughly 120-byte difference is the
disposed owner that each source still retains.

### Heap-snapshot census

The most useful fresh-page snapshot differences after creating 1,000 rows were:

| Heap entry | FGR added | Solid added | FGR minus Solid | Interpretation |
| --- | ---: | ---: | ---: | --- |
| Anonymous closures | 16,023 | 9,023 | +7,000 | Matches two three-closure signals plus a row disposer closely. |
| Plain `Object` | 10,032 | 5,029 | +5,003 | Wide graph nodes, selector entries, and row records. |
| `Set` | 5,004 | about 4 fixed | about +5,000 | Exactly the three sink source sets and two source observer sets per row. |
| `Array` objects | 6,002 | 2,005 | +3,997 | Ownership, cleanup, row-node, and dynamic-slot arrays. |
| Object-element backing arrays | 6,003 | 2,009 | +3,994 | Collection and closure-context storage. |
| Cached native `NodeList` | 3,000 | 0 | +3,000 | Three distinct `childNodes` parents touched per row. |
| `blink::NodeListsNodeData` | 3,000 | 0 | +3,000 | Blink-side support for the same live collections. |
| `PropertyArray` | 4,043 | 2,041 | +2,002 | Strongly matches two signal function objects with `.set` and `.peek` per row. |

The `NodeList` wrappers and their Blink data have 383,936 bytes of shallow size
per 1,000 rows. Snapshot shallow sizes are not retained-size forecasts and the
rows above must not be summed as if independent, but the counts map directly to
the generated program.

## The original per-row bill

The compiled benchmark row makes the allocation pattern unusually explicit:

| Retained structure | Approximate count per row | Why it exists |
| --- | ---: | --- |
| General `Node` records | 6 | One row owner, one item source, one selector flag source, three sink effects. |
| Dependency `Set`s | 5 | A `sources` set for each sink and `observers` sets for item and selector flag. |
| Reactive edges | 4, stored twice | Item to three sinks; selector flag to the class sink. |
| Signal API closures | 6 | `read`, `.set`, and `.peek` on the item and selector signals. |
| Sink effects | 3 | Class, ID text, and label text. |
| Live `NodeList`s | 3 | Generated `childNodes[index]` paths touch three distinct parents. |
| Persistent array-like stores | At least 6 | Owner children, owner cleanups, selector cleanup, row nodes, and two text-slot `current` arrays. |
| Selector entry | 1 | `{ flag, uses }` plus one `Map` entry and cleanup closure. |
| Event closures | 2 | Select and remove handlers capture the row item accessor. |

This is why a small core can still exceed React after enough rows: the compiler
eliminates rendering work but currently realizes each recovered relationship
through the most general runtime representation.

## Original ranked roadmap

| Priority | Opportunity | Expected effect | Confidence | Implementation risk |
| --- | --- | --- | --- | --- |
| P0 | Unlink finalized nodes from their owners and clear reverse owner references | Stops unbounded turnover growth; releases about 64-130 bytes per removed row root in current probes | Confirmed | Medium: unlink must remain linear overall and preserve disposal order |
| P0 | Add memory regression instrumentation and lifecycle scenarios | Prevents optimizing against a misleading single post-create number | Confirmed gap | Low |
| P1 | Emit collection-free template paths | Removes three `NodeList`s per benchmark row, about 375 KiB/1k in snapshot shallow size | Confirmed | Low-medium |
| P1 | Give generated code a compact internal source API | Removes `.peek`, function property storage, and avoidable setter/read closures from compiler-created signals | High | Medium |
| P1 | Split source, computation, and owner layouts | Stops every node paying for 13 mostly irrelevant fields | High | Medium-high: watch hidden-class and dispatch costs |
| P1 | Replace per-node `Set`s with zero/one inline edges that promote to packed indexed arrays | Attacks the largest repeated graph collection: about 5,000 sets/1k rows | Confirmed driver | High: dynamic dependency correctness is non-negotiable |
| P1 | Add a scalar `bindText` path and fuse sinks with identical dependencies | Removes two generic slot arrays/cleanups and can remove one item effect per row | High | Medium |
| P2 | Generate compact keyed-row instance updaters and fuse keyed equality sinks | Can eliminate most item signals, effects, edges, selector flags, and closure layers for safe rows | Architectural opportunity | High |
| P2 | Use scalar node/range storage and reduce list-update temporaries | Removes one row array and lowers update peak/GC pressure | High | Medium |
| P2 | Specialize mount-only lifecycles, raw writes, and ignored effect disposers | Removes empty graph nodes and transient updater/disposer closures | High | Low-medium |
| P2 | Compact React-boundary state only when that entry point is present | Reduces island/bridge overhead without burdening native builds | High for compat workloads | Medium |
| P3 | Reduce compiler AST cloning, repeated traversal, and retained IR | Lowers build-process peak memory, not browser runtime memory | Confirmed compiler cost | Low-medium |

## Detailed opportunities

### 1. Correct ownership disposal

`adopt()` appends every computation, scope, and root to
`node.owner.children` ([`signal.ts:65`](../../src/runtime/signal.ts#L65)). Final
disposal recursively clears a node's children, cleanups, sources, observers,
function, and state, but it never removes that node from its parent's array and
never clears `node.owner` ([`signal.ts:294`](../../src/runtime/signal.ts#L294)).

That is exactly the keyed-row leak. `each()` creates every row root under the
collection's long-lived owner and calls `row.dispose()` when the key disappears
([`dom.ts:438`](../../src/runtime/dom.ts#L438)). The disposed root becomes small, but
the application root still holds it forever.

The fix should satisfy all of these conditions:

- final disposal unlinks the node from its parent in amortized O(1), then sets
  `node.owner = null`;
- a parent first detaches its owned collection before recursively disposing it,
  so children unlinking cannot skip siblings during iteration;
- sibling cleanup order remains defined and tested;
- repeated disposal is idempotent; and
- direct child disposal does not make a 10k clear O(n²).

Plain `indexOf` plus `splice` is a tempting patch but would make repeated row
teardown quadratic. Better candidates are an indexed/tombstoned owned array
with threshold compaction, or an ownership-specific linked representation. A
doubly linked list gives O(1) deletion but adds two pointers to every adopted
live node, so it must be measured against the memory goal. Tombstoned slots
preserve order with one child index, release the child immediately, and can be
compacted once after bulk disposal.

Pure source signals should not receive an owner pointer at all. They are not
adopted, do not route errors, and do not need ownership for reads or writes.
Computed/effect owner pointers should be nulled on final disposal so an exported
accessor or disposer cannot keep a dead owner alive.

### 2. Collection-free template traversal

The compiler resolves template paths with:

```js
parent.childNodes[index]
```

at [`lower.ts:483`](../../src/compiler/lower.ts#L483). Browsers cache the live
`NodeList` returned by `childNodes` on the parent. The generated `Row` contains
five such accesses but touches three distinct parents, producing exactly three
live collections per instance.

Resolve pristine-clone paths with `firstChild` and `nextSibling` instead. The
emitter already caches path locals and resolves every reference before any
insertion shifts nodes, so it can resolve siblings in document order and reuse
the previous sibling local. This preserves the critical pre-mutation behavior
without materializing a collection.

Tests must cover adjacent text coalescing, comments used as dynamic anchors,
fragments, SVG, empty elements, and high sibling indices. Track generated code
size as a guard; a helper or hybrid traversal may be better than a long repeated
`.nextSibling` chain for unusually wide templates.

### 3. A compact internal signal ABI

The public `Signal<T>` is one callable object with `.set` and `.peek` methods
([`signal.ts:10`](../../src/runtime/signal.ts#L10)). Creating one signal allocates a
wide node plus three closures, and adding the two method properties appears to
create one `PropertyArray`. There are two such signals per benchmark row. No
production code in this repository uses `.peek`.

Keep the ergonomic public API, but stop using it as the compiler/runtime ABI:

- represent compiler-created state as an internal source handle;
- let generated code call shared `readSource(source)` and
  `writeSource(source, value)` helpers, or emit a compact read closure only at a
  boundary that truly requires an accessor;
- provide a raw write path so `each()` can store a function-valued item without
  allocating `() => item` as an updater wrapper;
- use one module-level `alwaysUnequal` comparator for `equals: false`, rather
  than allocating `() => false` per source; and
- expose `.peek` only through the public adapter.

The benchmark row's item and selector flag are entirely internal. Neither
needs a public method-bearing function. This change should remove two function
property arrays and several closures per row without changing user-facing
semantics.

### 4. Split the universal node

Every node currently carries:

```text
value · fn · state · isEffect · sources · observers · cleanups · owner
children · equals · contexts · catcher · optional name
```

([`signal.ts:22`](../../src/runtime/signal.ts#L22)). Sources do not need functions,
state, child lists, cleanups, contexts, or catchers. Owners do not need a value,
comparator, observers, or sources. Effects do not need a comparator or an
observer collection. Yet every instance reserves all fields.

Use stable, purpose-specific shapes:

- **Source:** value, observers, optional comparator;
- **Computation/effect:** function, state/kind, sources, owner, cleanup payload;
- **Owner scope:** parent, owned children, cleanup payload, optional context and
  catcher; and
- **Computed source:** the explicit combined shape needed by both sides.

Do not implement this by repeatedly adding/deleting ad hoc properties; that can
trade field bytes for polymorphic hidden-class and inline-cache costs. A small
set of fixed shapes or tagged compact records should be benchmarked. Context
and boundary payloads should remain lazy and owner-only.

### 5. Compact dynamic edges

Each tracked read performs two `Set.add` calls
([`signal.ts:212`](../../src/runtime/signal.ts#L212)). Sets are convenient because
they deduplicate arbitrary read order and make deletion simple, but the common
case here is one source per sink. Paying for five hash-backed collections per
row is disproportionate.

The best general design is likely:

1. zero or one source/observer stored inline;
2. promotion to packed arrays only on the second edge; and
3. reciprocal slot indexes for O(1) unlink by swap-delete.

This is the shape used by mature fine-grained runtimes, but it cannot be copied
mechanically. FGR's `CLEAN`/`CHECK`/`DIRTY` propagation, lazy computed cutoff,
dynamic dependencies, duplicate reads, cleanup reentrancy, and effects that
dispose while an observer list is being traversed all need adversarial tests.
An object-per-edge linked graph may look elegant but can be larger than packed
arrays; measure it before adopting it.

Also release empty high-water structures. When a source loses its last
observer, it currently retains an empty `Set`; final disposal clears a node's
`sources` but does not set it to `null`. This matters for long-lived signals
whose dynamic subscriber set once grew much larger than its steady state.

### 6. Specialized DOM sinks and sink fusion

`insert(parent, accessor)` is a fully general child reconciler. Even when the
compiler knows a position is scalar text, it retains a `Node[]`, an owner
cleanup closure, an effect, and general materialization/reconciliation state
([`dom.ts:277`](../../src/runtime/dom.ts#L277)). The benchmark has two such slots per
row.

Add a compiler-only `bindText(textNodeOrParent, accessor)` path that retains one
`Text` reference and its last value. For a text node owned by a static template,
the surrounding row or branch already owns structural removal, so the binding
does not need a second array of nodes or a per-slot removal cleanup.

The IR also knows each sink's dependencies. The ID and label sinks in the
benchmark both depend only on `item`; they can share one computation that reads
the item once and updates both text nodes with identical-write guards. Grouping
sinks with exactly the same static dependency vector removes one effect node
and one source collection per row without increasing invalidation work.

Longer term, emit static subscription descriptors for expressions whose
dependencies are proven. Retain listener-based dynamic tracking as the fallback
for branch-dependent or opaque reads. Static sinks must still route thrown
values through the correct Suspense/error owner and preserve cleanup order.

### 7. Generated keyed-row instance updaters

This is the highest-upside use of information React source gives the compiler.
`each()` already knows when a key survives and whether its item object changed.
For a safe, statically planned row, it does not need to write an item signal and
let three effects rediscover what to update.

The compiler can generate a compact row instance:

```text
key · current item · root/range · needed DOM references · optional index
```

plus one shared updater for all instances of that row shape. A surviving key
with a new item calls the updater directly; the updater evaluates the known
item-dependent sinks and applies their existing equality guards. This can
remove the per-row item signal, its observer set, item-dependent sink nodes,
source sets, accessor layers, and much closure context.

The keyed equality specialization can be fused too. If `item.id === selected`
feeds only a class sink, the selector can map the old and new key directly to
their row instances and update those two sinks. It does not need one public
boolean signal, `{ flag, uses }` entry, cleanup closure, and observer set per
row ([`dom.ts:369`](../../src/runtime/dom.ts#L369)).

This optimization should be gated to rows whose dependencies and effects are
fully understood. Nested dynamic branches, custom hooks, opaque calls, portals,
and context/error boundaries retain the general graph. Event handlers must read
the row's current item once when invoked so React's per-invocation snapshot
semantics remain intact across async work.

### 8. Keyed-list and materialization storage

The current row always stores `nodes: Node[]`, even though the benchmark row has
one root node ([`dom.ts:421`](../../src/runtime/dom.ts#L421)). Use `Node | Node[]`, or
a `{ first, last }` range for multi-node rows. A range permits moves and removal
by walking siblings without retaining an array of every node.

Every list update also allocates a new `Map`, a new output array, and one updater
closure per surviving row (`row.item.set(() => item)`) at
[`dom.ts:453`](../../src/runtime/dom.ts#L453). These are mostly peak/GC costs rather
than post-GC retained heap. Opportunities include:

- raw internal writes with an unchanged-item fast path;
- one persistent key map plus generation marks and a removed-row list;
- reusable or double-buffered output storage;
- a keyed-specific reconciler that consumes row ranges directly; and
- avoiding `new Set(next)` in generic reconciliation when identity/range data
  already answers membership.

Reusing the same output array in place is unsafe if reconciliation still needs
the old ordering; use explicit double buffers or a range-aware algorithm.

### 9. Ownership, cleanup, and queue small-object paths

Several lower-volume changes become worthwhile after the structural work:

- Store the first cleanup or owned child inline, promoting only when needed.
- Implement mount-only effects without a permanent zero-source effect node.
  `onMount()` currently creates a full effect solely to run untracked setup and
  hold its cleanup ([`runtime/index.ts:65`](../../src/runtime/index.ts#L65)).
- Add an internal effect constructor that returns no disposer when generated
  code ignores it; the current `effect()` always allocates a disposer closure.
  This lowers allocation pressure, not retained post-GC heap.
- Reuse effect and pending-slot queue buffers rather than assigning a new empty
  array every drain.
- Ensure `pendingSlots` is transactionally cleared on exceptional paths so a
  failed materialization cannot leave markers, functions, and owners in a
  module-global queue.
- Consider threshold-based compaction after a signal, selector, or owner drops
  from a very large high-water mark to near zero.

### 10. Generated closure reduction

Generated rows contain accessor layers for component props, per-sink thunks,
two event handlers, an `untrack(() => ...)` callback, and a template IIFE. Only
some are retained, but all contribute to peak allocation and GC during large
creates.

Useful compiler transformations include:

- flattening accessor props across native component boundaries when the target
  and dependency are known;
- specializing or inlining small native row components while keeping the row
  owner boundary;
- lifting shared sink/update functions and keeping state in a compact instance
  record;
- emitting template setup statements directly instead of an immediately
  invoked arrow where the surrounding lowering can accept statements; and
- using a shared `untrackCall(fn, arg)` form so every component invocation does
  not allocate a one-shot wrapper.

Event-handler closure replacement is not an automatic win. A `WeakMap`, tuple,
or DOM-side data record can cost more than one closure context. FGR's delegation
already produces a substantial embedder-memory advantage over React, so retain
that design and require a heap experiment before changing handler storage.

### 11. Native semantic helpers

The semantics layer is not the keyed benchmark's main cost, but it has a few
clear special cases:

- `useSyncExternalStore` creates a zero-source effect around a one-time
  subscription. Subscribe directly under the current owner and register the
  unsubscribe cleanup.
- Mount effects and imperative-handle cleanup can use the compact owner cleanup
  path rather than a computation.
- Deferred/transition microtasks should avoid retaining disposed scopes or
  obsolete values longer than the queued turn; a generation/cancel flag is
  enough where cancellation is semantically allowed.
- Context `Map`s, Suspense's `WeakSet`, and catcher state are already lazy. Keep
  them off source and ordinary effect shapes rather than trying to micro-optimize
  the rare boundary itself.

### 12. React compatibility boundary

This entry point is tree-shaken out of a fully native application, so its
memory must be measured separately and must not make the native node layout
heavier.

Opportunities in [`src/runtime/react.ts`](../../src/runtime/react.ts) include:

- `bridge()` keeps `signals` and `handlers` maps for every prop key ever seen and
  constructs `bridged` only once. Dynamic spread keys can therefore remain
  retained. Use the compiled prop manifest to allocate only consumed fields, or
  prune removed keys and update the bridged record safely.
- All top-level hook islands share one hidden React root, which is the correct
  amortization strategy. When the final island unmounts, optionally tear down
  that root/container after a debounce so occasional hook use does not retain a
  permanent React tree. Avoid mount/unmount thrash.
- The current hook adapter retains one whole-result source and emits derived
  field thunks for destructured accessors. Inline single-use field reads into
  their consumers where possible. If per-field sources are later added for
  update isolation, allocate only fields the compiled consumer actually reads;
  do not create one signal for every manifest field.
- `stableField()` creates a Proxy and binds method properties on every read.
  Return the real stable value when synchronous publication made it available;
  reserve the proxy for the hosted one-commit gap.
- `resolvedArgs()` allocates a new array on every argument effect. Reuse storage
  only if React's snapshot and equality behavior remain explicit.
- Immutable `entries = [...entries, entry]` and `filter` updates in nested/shared
  hosts create temporary arrays. They are secondary to React's own retained
  tree, but indexed mutable backing plus a published snapshot can reduce churn
  for hook-heavy workloads.

### 13. Compiler and build-process memory

Compiler memory does not affect browser runtime, but it matters for large builds
and editor/watch processes. One synthetic 1,000-component probe (153 KiB input,
541 KiB output) retained an additional 16.36 MiB while its full `CompileResult`
was live. This is a single diagnostic run, not a build benchmark.

The concrete opportunities are:

- `rewrite()` deep-clones every emitted expression with source locations, then
  recursively clones setter arguments again
  ([`ast.ts:243`](../../src/compiler/ast.ts#L243)). Rewrite the first clone in place,
  avoid the second argument clone, and clone without locations because the Vite
  integration currently emits no source map.
- `CompileResult.ir` keeps original Babel nodes for bailout/reporting after code
  generation. Add a lean build API or `retainIR: false` option so Vite can keep
  only code, diagnostics, report, and manifest. Preserve the rich API for
  inspection tooling.
- Hooks are fully analyzed twice so later declarations resolve
  ([`analyze.ts:1769`](../../src/compiler/analyze.ts#L1769)). Use a lightweight
  signature prepass or iterate only unresolved signatures instead of allocating
  and discarding the first full IR.
- `freeIdentifiers`, reactivity checks, snapshot discovery, memoization checks,
  and lowering dependency scans revisit overlapping AST subtrees. Cache
  scope-independent facts in `WeakMap`s and filter them through the current
  environment, with a bounded per-compilation lifetime.
- `Env.fork()` copies four sets/maps for nested analysis. Use immutable parent
  frames or copy-on-write overlays.
- `countUses()` stores counts for every identifier although it only drives
  memoization decisions for candidate bindings. Count the relevant names or
  accumulate use counts during the main body walk.
- On-demand sibling manifest analysis can parse/analyze a file and then parse it
  again when Vite transforms it. Cache only the compact manifest by content hash
  unless a bounded AST cache demonstrably lowers peak memory.
- Generated template IIFEs and untrack/batch wrapper arrows affect application
  allocation pressure; remove them in codegen independently of compiler heap.

Peak RSS, warm-watch retained heap, and per-file compile distributions should
be measured before ranking these against runtime work.

## Recommended implementation sequence

### Phase 0 — make memory falsifiable

1. Extend the harness with empty, create-1k, create-10k, clear, unmount, and
   20-cycle create/clear states.
2. Record all `Runtime.getHeapUsage` fields, `Memory.getDOMCounters`, process
   RSS/working set, and raw samples.
3. Add a test-only graph census: live sources, computations, owners, edges,
   owned links, and cleanups. Compile it out of production builds.
4. Add allocation sampling and GC count/time for create, update-10k, clear, and
   replace. Forced-GC retained heap alone hides important churn.

### Phase 1 — confirmed low-coupling fixes

1. Fix owned-node unlinking and owner nulling.
2. Replace `childNodes[index]` codegen.
3. Add raw internal writes, a shared `alwaysUnequal`, empty-collection release,
   and direct mount cleanup.
4. Re-run correctness, timing, heap census, 1k/10k slope, and turnover tests
   after each change rather than landing them as one batch.

### Phase 2 — compact general runtime

1. Introduce internal source/computation/owner shapes.
2. Move zero/one edges inline and promote to indexed arrays.
3. Adapt the public `signal` API at the boundary.
4. Add scalar cleanup/ownership storage where the measured distributions
   justify it.

Run adversarial graph tests before performance tests: dynamic dependency swaps,
duplicate reads, diamond cutoffs, nested disposal, disposal during propagation,
error routing, Suspense, and cleanup ordering.

### Phase 3 — compiler-planned instances

1. Add `bindText` and same-dependency sink fusion.
2. Add scalar row/range storage.
3. Prototype the generated keyed-row updater on the benchmark behind a feature
   flag.
4. Fuse keyed equality sinks only after the generic selector remains available
   as a correctness fallback.

### Phase 4 — secondary surfaces

Optimize React-boundary state under a separate benchmark, then compiler peak
memory under a large-project fixture. Neither should delay the native P0/P1
work.

## Acceptance gates

The memory project is complete only when automated evidence answers retention,
peak pressure, and correctness separately.

### Retention gates

- After warmup, 20 create-1k/clear cycles have no statistically meaningful
  positive cleared-heap slope.
- Test-only live-owner and owned-link counts return exactly to baseline after
  every clear and unmount.
- Fresh 10k incremental V8 heap is at or below React's current 1,715 bytes/row;
  the stretch target is Solid's 1,105 bytes/row.
- Generated benchmark rows create zero cached `NodeList`s.
- Removed signals with no subscribers retain no empty high-water observer
  collection.

### Peak/allocation gates

- Report total sampled allocation and minor/major GC time for create-1k,
  create-10k, partial-update-10k, replace, and clear.
- Do not accept a retained-heap win that materially regresses create or clear
  latency; this is especially important for ownership unlink and packed-edge
  designs.
- Track V8 `totalSize` and browser-process working set after clear, because a
  low live heap can still leave large committed pages behind.

### Correctness gates

- Preserve `CLEAN`/`CHECK`/`DIRTY` cutoff behavior and glitch-free diamonds.
- Preserve keyed identity, duplicate-key errors, index updates, and multi-node
  row moves.
- Preserve cleanup order, context lookup, catcher routing, portals, and nested
  scope disposal.
- Preserve React handler snapshot behavior and function-valued state/items.
- Run the DOM equivalence gate before collecting any comparative memory result.

Use medians, distributions, and confidence intervals with interleaved target
order. The current five sequential pages and one median in
[`bench/driver/bench.mjs`](../../bench/driver/bench.mjs) are a useful smoke test, not
a regression decision.

## What not to optimize first

- **Static template prototypes:** they are fixed per shape, tree-shaken, and the
  empty FGR page is already lean. Measure multi-document/HMR lifecycle before
  complicating them.
- **Event delegation:** it keeps FGR's embedder heap below React's and avoids
  20,000 listeners at 10k rows. Change handler storage only with direct heap
  evidence.
- **Unavoidable DOM nodes:** node counts are already equivalent. The delta is in
  graph and collection representation.
- **Rare context/Suspense fields in isolation:** split them off ordinary nodes,
  but do not spend early effort micro-optimizing already-lazy maps and weak sets.
- **More memo nodes:** the compiler's existing thunk-versus-computed policy is
  memory-aware. Any new cache must earn its retained node and edges.

## Bottom line

The memory gap is tractable because it is not one mysterious large object. It
is a repeatable bill attached to every compiled row, and the counts line up with
specific source constructs.

The first two changes are unambiguous: dispose ownership correctly and stop
creating live DOM collections. The next layer is a compact internal graph with
purpose-specific nodes and inline common-case edges. The final layer is where
this compiler can outperform a general fine-grained runtime: use recovered key,
dependency, and DOM information to generate compact row instances that update
their known sinks directly.

That sequence reduces memory without surrendering the mechanism responsible
for the speed results: preserve row identity, wake only affected dependencies,
and mutate the already-known DOM targets.
