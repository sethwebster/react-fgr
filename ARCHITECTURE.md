# Architecture and performance review

_Reviewed against the implementation and benchmark artifacts on 2026-08-17._

## Executive summary

`react-fgr` keeps React as the authoring model but replaces React's runtime
execution model for components the compiler can lower safely.

The compiler recovers the reactive dependency graph and DOM structure implicit
in ordinary React source. It then emits a specialized program in which state,
derived values, effects, conditions, attributes, text positions, and keyed rows
update independently. A native component instance executes once during setup;
local state changes do not reconstruct JSX or reconcile a virtual DOM.

That changes the dominant update cost from:

> Re-run a component subtree, construct its next representation, compare it with
> the previous representation, and commit the discovered differences.

to:

> Propagate a write through the affected reactive edges and perform the DOM
> operations already identified by the compiler.

The strongest benchmark results are therefore work-elimination results, not
micro-optimizations to React's existing algorithm. The advantage is largest
when the changed surface is small relative to the mounted tree, such as selecting
one row in 10,000 or swapping two distant keyed rows. It narrows when every
framework must create or remove approximately the same DOM.

## The compilation pipeline

```text
Idiomatic React source
        │
        ▼
React semantic analysis
components · hooks · props · handlers · JSX
        │
        ▼
Dependency recovery
scope-aware reactive reads and writes
        │
        ▼
Reactive IR
signals · derived values · effects · views · keyed regions
        │
        ▼
Specialized lowering
signal graph · static templates · direct DOM sinks
        │
        ▼
State write → affected nodes → exact DOM mutations
```

The compiler entry point parses the module, analyzes it into Reactive IR, and
lowers that IR into JavaScript ([`src/compiler/index.ts`](./src/compiler/index.ts)).
The IR is the architectural center of the project: it represents signals,
derived bindings, imperative functions, effects, props, elements, conditions,
providers, and keyed collections independently of either Babel syntax or the
runtime implementation ([`src/compiler/ir.ts`](./src/compiler/ir.ts)).

### Recovering reactivity from ordinary JavaScript

The analyzer maintains an environment describing which names are reactive
accessors, which names are setters, and which local functions read reactive
state. Scope-aware free-variable analysis identifies the reactive inputs of
every expression without confusing a shadowed local variable with the outer
reactive binding ([`src/compiler/ast.ts`](./src/compiler/ast.ts),
[`src/compiler/analyze.ts`](./src/compiler/analyze.ts)).

Given:

```jsx
const [count, setCount] = useState(0);
const doubled = count * 2;
```

the compiler recovers:

```text
signal count
derived doubled <- count
```

The developer does not have to migrate the application to a signal-specific
API. React syntax supplies the semantic clues; the compiler turns those clues
into a graph.

The compiler also decides whether a derived value deserves a cache node. Cheap
scalar expressions used by one consumer become plain thunks, avoiding the
allocation and graph-edge cost of a memo. Expressions that allocate, call
unknown code, or feed multiple consumers become lazy `computed` nodes. Explicit
`useMemo` still receives a cache node, but diagnostics can report when the cache
is unnecessary.

This policy is important because blindly allocating a reactive node for every
expression would damage initial creation time and heap usage.

### Static structure and reactive sinks

A component such as:

```jsx
function Counter() {
  const [count, setCount] = useState(0);
  const doubled = count * 2;

  return (
    <button className="counter" onClick={() => setCount(count + 1)}>
      {count} x 2 = {doubled}
    </button>
  );
}
```

lowers conceptually to:

```js
const _$tmpl0 =
  template('<button class="counter"><!----> x 2 = <!----></button>');

function Counter(props) {
  return scope(() => untrack(() => {
    const count = source(0);
    const doubled = () => readSource(count) * 2;
    const button = _$tmpl0();
    const first = button.firstChild;
    const second = first.nextSibling.nextSibling;

    delegate(button, "click", () => runEvent(() => {
      const snapshot = readSource(count);
      return writeSource(count, snapshot + 1);
    }));

    bindText(button, () => readSource(count), first);
    bindText(button, doubled, second);
    return button;
  }));
}
```

The static button structure is parsed once and cloned for each instance. Only
the two dynamic text positions receive reactive bindings. When `count` changes,
the component does not execute again, no JSX objects are reconstructed, and no
child tree is compared. The two dependent text sinks update directly.

Template planning, static-HTML serialization, and bind-time operations live in
[`src/compiler/lower.ts`](./src/compiler/lower.ts). The cloning and DOM-binding
runtime lives in [`src/runtime/dom.ts`](./src/runtime/dom.ts).

## Reactive runtime mechanics

The core combines push invalidation with pull evaluation
([`src/runtime/signal.ts`](./src/runtime/signal.ts)):

1. A signal write first applies an equality check. Equal writes stop immediately.
2. Direct observers are marked `DIRTY`.
3. Transitive observers are marked `CHECK`, meaning they may be stale.
4. Effects are queued once rather than once per upstream write.
5. During the flush, affected computations pull their dependencies.
6. If a computed produces an equal value, invalidation stops at that cutoff.
7. Only the remaining sink effects perform DOM work.

The `CHECK` state is particularly useful for values such as `id === selected`.
A shared input may change while most derived booleans remain equal. Those paths
can be verified without waking their downstream consumers.

Synchronous event handlers batch writes so effects observe the final event state
rather than each intermediate setter call. Ownership nodes connect effects,
rows, branches, context, cleanups, Suspense, and error boundaries into disposable
subgraphs.

The resulting update cost is proportional to the affected graph rather than
automatically proportional to a component subtree.

## DOM specialization

The compiler and runtime cooperate on optimizations that a general renderer
cannot safely assume.

### Static templates

Static HTML is hoisted into a `<template>`, parsed once, and instantiated with
`cloneNode(true)`. Dynamic node paths are resolved on the pristine clone before
bindings can shift child indices. This reduces repeated `createElement`, static
attribute-setting, and event-registration work during large list creation.

### Independent dynamic slots

Every dynamic child becomes an independently owned slot. Text-only updates use
`Text.data` directly instead of replacing the node. Nested conditions get their
own slots, so changing an inner condition does not rebuild its enclosing branch.
Dynamic attributes retain their previous value and skip identical writes.

### Event delegation

Common bubbling events use one document-level listener per event type rather
than listeners on every element. A thousand rows with two click handlers do not
require two thousand native listener registrations.

### React-keyed collections

The compiler recognizes:

```jsx
items.map((item) => <Row key={item.id} item={item} />)
```

as a keyed collection. Each key owns its DOM nodes, reactive scope, item signal,
and—only when actually read—an index signal.

When a new array arrives, a surviving key preserves its row. If the item object
is unchanged, the signal equality guard stops the update. If the object changed,
only bindings that read values which produce a new result proceed to DOM writes.
Removed keys dispose their complete graph and DOM ownership.

This honors the explicit React `key` rather than using object reference identity.

### Selection specialization

The keyed-row benchmark contains:

```jsx
<Row selected={item.id === selected} />
```

The compiler recognizes a shared accessor, a row-local key, and an equality-
shaped prop crossing a component boundary. It hoists a selector that maintains
one boolean signal per used key. Moving selection from A to B writes only the
flags for A and B; it does not ask all 10,000 rows whether they are selected.

This is the direct cause of the largest win in the latest benchmark.

### Swap-aware reconciliation

The DOM reconciler trims stable prefixes and suffixes, then recognizes an
exchange of the remaining window's endpoints. Swapping rows 2 and 999 therefore
becomes two node moves instead of a long cascade of `insertBefore` calls.

MutationObserver records four child-list changes for those two moves. React and
React Compiler produce 1,994 in the benchmark.

## Preserving React's observable semantics

Running components once creates a semantic trap. Naively replacing every
`count` read with `count()` would give long-lived handlers live state, while
React handlers close over the state snapshot of a particular render.

`react-fgr` handles this explicitly. An imperative body reads every reactive
dependency once at invocation entry and uses those locals throughout:

```js
const handleClick = () => runEvent(() => {
  const snapshot = readSource(count);
  setTimeout(() => console.log(snapshot), 1000);
  writeSource(count, snapshot + 1);
});
```

Consequently:

- Reading state after setting it in one handler sees the old value.
- Deferred callbacks see the value captured when their handler began.
- Async bodies retain their starting snapshot across `await`.
- Mount effects with `[]` retain their mount-time values.

Tracked effects infer dependencies from their bodies. An explicit `[]` remains
a mount snapshot. Nonempty dependency arrays are checked against inferred
dependencies, with diagnostics when the written list omits a reactive read.

The graph runtime also implements the observable contracts needed by reducers,
context, external-store subscriptions, transitions, deferred values, IDs,
imperative handles, Suspense, error boundaries, portals, memo, and lazy
components ([`src/runtime/semantics.ts`](./src/runtime/semantics.ts)).

This is not a claim of formal equivalence to every React internal behavior, but
the divergences are enumerated rather than assumed: `test/differential/` runs
each fixture under React 19 and under the compiled runtime and asserts identical
Effect traces and DOM, and the README lists the deliberate differences that
remain (synchronous commits, coalesced passive Effects, the bridge seam's mount
ordering, and the render-count-agnostic fixture rule). Suspense is among the
constructs held to that standard: initial suspension, reveal, and re-suspension
after reveal all match React's trace.

## Compatibility boundaries

Compilation is granular:

| Mode | Meaning |
| --- | --- |
| `native` | Lowered to the fine-grained runtime. |
| `compat` | Lowered with a documented semantic warning. |
| `bailout` | Retained on React behind a compatibility boundary. |

The boundary is a separate module, so a fully native application does not
bundle React ([`src/runtime/react.ts`](./src/runtime/react.ts)).

The boundary works in both directions:

- `island()` places a foreign React subtree inside fine-grained markup.
- `bridge()` lets a React parent render a compiled subtree.

Nested foreign components remain one coherent React element tree, preserving
providers, routers, compound components, and libraries that inspect `children`.
Compiled content inside that tree uses portals and the nearest React host rather
than starting context-severing roots.

Server-rendered markup is adopted rather than rebuilt
([`src/runtime/hydrate.ts`](./src/runtime/hydrate.ts)). The constraint that
shapes it: generated code pins every node reference *before* any slot is filled,
walking the pristine clone, because an insert shifts the positions it is about
to use — so a filled server tree cannot be navigated by that same code. Rather
than emit a second navigation strategy, hydration restores the shape the code
expects. It claims the server's element, lifts each slot's content out of it,
and hands back the emptied node; whatever fills that slot then claims the same
nodes. The numbered anchors a `hydratable` build emits are what make a slot's
content distinguishable from surrounding markup, and text the parser merged
across an anchor is split on claim. The whole mechanism sits behind registered
hooks in a module of its own, so a client-only build carries 42 bytes of null
checks rather than the machinery.

The seam also works when React renders on a server. React never runs the layout
effect a bridge mounts in, so inside a `renderBridged` window each bridge asks
the server renderer for its subtree's markup and hands it to React as raw HTML.
The client half rests on a narrow fact about React: a host element returned *by
reference* on every render is one React bails out of reconciling, so it never
touches the children the compiled runtime owns — while hydration still accepts
the server's markup inside it. An empty host fails hydration outright, and a
host whose `dangerouslySetInnerHTML` React re-applies loses node identity, which
would dangle every reference the compiled subtree holds.

Context crosses the boundary in both directions, because a context object here
*is* a React context object — it carries React's own shape, so uncompiled code
consumes it with plain `useContext` and provides it with plain JSX. Going out,
the providers standing over an island are re-applied as React providers around
it. Coming in, the seam records React's values during its render — the only
moment React exposes them — and renders one consumer per context the compiled
subtree asks for, since React wakes a fiber on a context change only if that
fiber actually read it. Whichever provider is nearer wins, on either side. This
is what lets a package ship a partial compiled build: an export that had to
island still agrees with its compiled siblings about a shared provider.

External hooks have an explicit policy:

- Hooks compiled by this compiler expose generated shape manifests and run
  directly.
- Genuine React hooks with known adapters run in a hook island, but their result
  fields are published independently as accessors or stable values.
- Unknown foreign hooks run in an island and publish the whole result as one
  reactive value.
- Class components stay on React automatically. `forwardRef` does not: it is
  unwrapped to the plain component React 19 already accepts, and compiles.

The bridge coordinates flush ordering so a native external-store subscriber and
a React hook island cannot observe two versions of the same notification.

Compatibility has a real cost. Once an application needs a React island, React
re-enters the bundle and that subtree retains React's execution costs.

## Latest benchmark results

Every run is indexed in [`bench/results/index.html`](./bench/results/index.html);
the numbers below are the 2026-08-17 run under
[`bench/results/2026-08-17T06-33-12-716Z`](./bench/results/2026-08-17T06-33-12-716Z/REPORT.md)
(`d2412bf`, Apple M5 Max). Figures move a few percent between runs on the same
machine, so treat the ratios rather than the milliseconds as the claim.

Against plain React, the strict verdict is six statistically significant wins,
four operations without a significant difference, and zero significant losses.

| Operation | FGR | React | Ratio | Primary cause |
| --- | ---: | ---: | ---: | --- |
| create 1k | 18.9 ms | 21.4 ms | 0.88× | Template cloning and a smaller execution path. |
| replace 1k | 17.8 ms | 21.0 ms | 0.85× | Same, plus no diff of the discarded tree. |
| swap rows | 16.0 ms | 18.0 ms | 0.89× | 4 mutations versus 1,994. |
| append 1k | 18.0 ms | 21.6 ms | 0.83× | Existing rows retained; new rows cloned from templates. |
| partial update 10k | 80.7 ms | 92.2 ms | 0.88× | Keyed identity and direct text sinks. |
| select row 10k | 9.7 ms | 18.3 ms | 0.53× | Only the old and new selected keys wake. |

The non-wins are also informative:

- `remove-row` and `clear-1k` perform essentially the same unavoidable DOM
  removal work as the other frameworks.
- The 1,000-row update and selection cases sit close to frame/compositor timing
  boundaries, making small JavaScript savings difficult to distinguish.

The mutation metrics reinforce the explanation:

- Selection: one attribute mutation for every target.
- Partial update: 100 direct text mutations for FGR and React.
- Swap: 4 child-list mutations for FGR and Solid, 1,994 for React and React
  Compiler.
- Clear and replace: effectively the same unavoidable mutation volume across
  targets.

This is the pattern predicted by the architecture: gains grow when the changed
surface is small relative to the mounted tree and narrow when every framework
must create or remove roughly the same DOM.

## Why React Compiler does not erase the difference

React Compiler can avoid many redundant calculations and component renders, but
its output still runs inside React's Fiber, virtual-DOM, commit, and
reconciliation machinery.

That distinction is visible in the run:

- React Compiler nearly matches FGR on 10k selection: 9.6 versus 9.7 ms.
- It still produces 1,994 swap mutations and takes 17.6 ms, versus FGR's four
  mutations and 16.0 ms.
- Its benchmark bundle remains 52.4 KB Brotli, versus FGR's 5.9 KB, and it holds
  more heap per row than plain React does.

React Compiler optimizes decisions inside React's execution model. `react-fgr`
replaces that model for native units.

## The Solid comparison

Solid is the more revealing architectural control because it also uses
fine-grained reactivity and direct DOM updates.

In the latest run:

- FGR is significantly faster on the 10k immutable partial update: 80.7 versus
  92.3 ms (0.87×).
- Every other comparison, creation included, falls short of the strict
  threshold; the nine remaining operations are a statistical dead heat.
- Creation nonetheless leans Solid's way run after run (nominally 1.10× here),
  and memory confirms why: Solid allocates 1,105 bytes/row at 10k against FGR's
  1,234, and 1.3 KB per create/clear cycle against FGR's 3.9.

The creation result exposes a real FGR cost: its Set-based dependency graph
allocates more than Solid's leaner representation.

The update result exposes a real FGR advantage. The React source explicitly says
`key={item.id}`, so FGR preserves row identity even when immutable updates
replace some row objects. Idiomatic Solid `<For>` is reference-keyed, so those
replacement objects recreate their rows.

This does not establish that FGR is universally faster than Solid. It shows that
recovering React's explicit key semantics is unusually effective for immutable
React-style data flow.

## Bundle size and memory

For the fully native benchmark application, on the 2026-08-17 run:

| Target | Brotli bundle | Heap used, +1k rows | Heap used, +10k rows | Bytes/row at 10k |
| --- | ---: | ---: | ---: | ---: |
| FGR | 5.9 KB | 1.56 MiB | 11.77 MiB | 1,234 |
| Solid | 4.3 KB | 1.36 MiB | 10.54 MiB | 1,105 |
| React | 51.7 KB | 2.08 MiB | 16.36 MiB | 1,715 |
| React Compiler | 52.4 KB | 2.35 MiB | 18.89 MiB | 1,981 |

The small native bundle comes from specialization: the compiler emits the
required graph and DOM operations, and tree shaking retains only the helpers the
program uses. There is no generalized Fiber/reconciler or compatibility layer in
this build. The bundle has grown as React's semantics were implemented — 2.8 KB
brotli on 2026-08-14, 5.9 KB on 2026-08-16 — and `reviews/STATUS.md` tracks the
series, because hydration will add to it.

Memory is now a win against React and a loss against Solid: FGR holds about 28
percent less heap per row than React at 10k rows, and about 12 percent more than
Solid. The remaining gap is graph-node and Set allocation — see
[`reviews/research/2026-08-15-memory-reduction.md`](./reviews/research/2026-08-15-memory-reduction.md)
for the investigation that closed the earlier deficit, and the create/clear
turnover slope (3.9 KB/cycle against Solid's 1.3) for what is left.

## Benchmark methodology and evidence quality

The benchmark is more defensible than a typical framework demo:

- FGR, React, and React Compiler build the exact same React application source.
- Every target must produce identical normalized DOM after every scripted step.
- Each timing sample uses a fresh browser context and untimed preconditions.
- Timing comes from CDP's click-to-Paint trace rather than an application-
  controlled stopwatch.
- Arm order rotates between sampling rounds.
- Verdicts require both a bootstrap confidence interval excluding zero and a
  Holm-adjusted permutation p-value below 0.01.
- A prior A/A run produced no false significant verdicts after the harness audit.

The harness and audit are documented in [`bench/driver`](./bench/driver),
[`bench/PLAN.md`](./bench/PLAN.md), and [`bench/AUDIT.md`](./bench/AUDIT.md).

The evidence is not yet universal or publication-grade:

- The latest run has 25 samples per cell; the plan calls for at least 50 with
  automatic extension.
- Runs are headless Chrome on two machines (an M5 Max and an M4 Pro); the
  standing numbers come from one of them, and run-to-run variation on the same
  machine reaches several percent, so ratios are the claim rather than
  milliseconds.
- Startup, 10k creation, and 10k append are not included.
- The benchmark strongly exercises keyed-list behavior, where the architecture
  is especially effective.
- The DOM gate validates the specified interaction contract, not every possible
  React behavior.
- React islands can materially change both bundle size and runtime performance.

## Conclusion

`react-fgr` treats React source as a high-level declarative language from which a
more precise executable program can be recovered.

The compiler extracts state, dependency, identity, control-flow, and DOM-shape
information that React normally rediscovers during rendering. It uses that
information to generate a small, owned reactive graph connected directly to
static DOM. The runtime then performs only the work implied by changed data.

That explains why the largest gains occur on 10,000-row selection and keyed
updates, why swap behavior is dramatically cleaner, why the native bundle is
small, and why initial creation remains the clearest area for improvement.

The honest positioning is not "a universally faster React." It is:

> Idiomatic React compiled into a fine-grained, statically planned execution
> model—with explicit semantic preservation, bounded compatibility fallbacks,
> and benchmark evidence that the reduction in work reaches the browser.
