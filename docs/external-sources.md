# External state sources

External sources are an experimental, opt-in compiler contract. A state library
owns its values, subscriptions and mutation semantics. FGR compiles consumption
sites into owned reads; the compiler does not recognize particular libraries.

## Compiler configuration

Declare `sources` alongside `hooks` and `components` in the existing `manifests`
option of `compile` or the FGR Vite plugin. `hooks` is optional:

```ts
manifests: {
  'state-library': {
    sources: [{
      factories: ['createStore'],
      readMethods: ['get'],
      methods: ['set', 'subscribe'],
      valueProperties: ['state'],
      handleProperties: ['actions'],
      setup: { module: 'state-library/fgr', export: 'registerStore' },
    }],
  },
}
```

The containing manifest key supplies the exact module specifier. Vite also loads
source declarations from the existing package manifest discovery mechanism;
application-supplied entries override package entries. Declaring a source opts
that API into compilation; ordinary packages without source metadata are unaffected.

This policy describes a library's API, rather than individual application stores.
Ordinary components continue to import their stores normally. The compiler
inserts setup before preparing readers for each consumed store. Setup must be
idempotent and preserve the supplied object's identity; its return is ignored.
Unused stores do not cause setup imports or calls. Immutable surface policies
are hoisted and shared across component instances in the generated module.
Policies must agree for the same original store and must not be mutated.

| Field | Meaning |
| --- | --- |
| `factories` | Named exports whose calls create a store |
| `curriedFactories` | Factories whose zero-argument call returns another factory |
| `constructors` | Named constructors whose `new` expressions create a store |
| `values` | Explicit named store exports when factory inference is insufficient |
| `handles` | Named escape functions receiving the original store, rather than its value |
| `readMethods` | Zero-argument methods that explicitly consume the current value |
| `methods` | Library-owned methods; the adapter prepares their original receiver/function |
| `valueProperties` | Root properties exposing the value, normalized before binding identity |
| `handleProperties` | Native metadata and API namespaces, preserving original values and method references |
| `setup` | Library-owned registration export inserted before reader preparation |

Provenance follows module-level const declarations, imports, aliases, configured
curried factories, constructors, default/named exports and ordinary barrels.
Store modules remain ordinary JavaScript; discovery does not claim them for JSX
compilation. Vite watches transitive metadata dependencies. The resolver tries
exact files first, then common `.js` to TypeScript fallbacks and extension/index
candidates. It does not implement arbitrary factory return-shape analysis or
all bundler resolution rules. Configure `values` for opaque application factories.

## Component-local factories and hooks

A direct body-level `const` initialized by a configured factory or constructor
also creates a source. FGR evaluates a plain factory once per compiled component
instance, prepares it after creation, and binds only its consumed paths. Reactive
initial arguments are read at setup; they do not recreate the store on updates.

A factory can also be a hook. Describe execution in `hooks` and the returned
source surface in `sources`:

```ts
manifests: {
  'state-library/react': {
    hooks: {
      useStore: {
        runtime: 'react',
        shape: 'value',
        fields: { value: 'value' },
      },
    },
    sources: [{
      factories: ['useStore'],
      readMethods: ['get'],
      methods: ['set'],
      setup: { module: 'state-library/fgr', export: 'registerStore' },
    }],
  },
}
```

```tsx
function Counter() {
  const store = useStore({ count: 0 });
  return <button onClick={() => store.set(s => ({ count: s.count + 1 }))}>
    {store.count.get()}
  </button>;
}
```

The library hook retains its creation and cleanup behavior in the existing React
hook boundary. A compiled hook implementation can use `runtime: 'compiled'`.
A hook absent from `hooks` uses the existing unknown-hook boundary; source
metadata still identifies its returned handle. Source declarations do not
convert a React implementation into a compiled one.

Hook results may arrive after setup. Generated references resolve the actual
handle at consumption, prepare it once per current identity, and preserve native
methods and configured handle escapes. Pending results produce undefined value
reads and empty key lists until publication. The hook-result signal represents
handle availability; there is no library subscription to an intermediate object.
A changed handle releases subscriptions to the old store as consumers rerun.
Native metadata rendered from that handle also follows its identity changes,
without subscribing to the store value.

Factories nested inside callbacks or conditional blocks and arbitrary factory
return-shape inference are outside this contract. Recognized destructured source
factory results are rejected.

Compiled custom hooks share source discovery and creation with components.
Arguments and returned paths cross compiled hook boundaries without subscribing
to intermediate objects:

```tsx
function usePerson(store, id) { return store.people[id]; }
function useName(person) { return person.name.get(); }
function Person({ store, id }) {
  const person = usePerson(store, id);
  const name = useName(person);
  return <b>{name}</b>;
}
```

Only `people[id].name` binds here. Dynamic keys and handle changes release old
consumer resources. An explicit getter still materializes its actual value;
native React hook arguments retain their existing consumption contract. Literal
argument containers preserve references too, as in `useCount({ source: store })`.
Generated memos use `computed(fn, { propagateMutations: true })`: when a dependency
publishes an object mutation with unchanged identity, object results propagate
that invalidation through memo chains. Primitive results still use equality
cutoffs, and ordinary methods and immutable snapshots retain their memoization.
An explicit `equals` comparator takes precedence over mutation propagation.
Hooks with compiler-only source bindings cannot silently fall back to React.

## Runtime registration

The optional library integration imports helpers from `react-fgr/runtime`:

```ts
registerExternalSource(originalStore, bind, read, prepareMethod);
```

- `bind(path, operation)` returns an accessor owned by the consuming computation.
  The operation is `value` or `keys`. Each library implements its own path and
  membership semantics, equality policy and subscription cleanup.
- `read(path, operation)` performs a synchronous imperative read without creating
  an FGR subscription. It must preserve the library's own tracking semantics
  when the library executes a callback in its native observer context.
- `prepareMethod(path, name)` captures the original receiver and function before
  argument evaluation, and returns a callable preserving native results/errors.

`externalComputed(readValue, connect, { equals })` creates a lazy FGR computation.
`connect(invalidate)` wires native invalidation; its optional returned disposer
runs with the owning resource. Libraries with in-place object mutation generally
need an object equality policy that propagates invalidated objects despite
unchanged identity. Immutable snapshots can use identity equality.

`createExternalSource` additionally creates a guarded, compiler-only source for
an adapter's internal use, such as parameterized atom reads. Applications do not
need a second observable wrapper. Registration also accepts callable stores.

## Consumption and ownership

Preparing or forwarding a reference never subscribes. For example:

```tsx
function App() { return <Person person={store.person} />; }
function Person({ person }) { return <b>{person.name}</b>; }
```

Only the final `person.name` consumption retains a binding. The intermediate
`person` path stays unbound. Dynamic keys are evaluated in their original scope;
changing a key or branch releases the resources no longer read. Identical
canonical `(store, path, operation)` reads share one resource within a consumer.
An explicit `store.person.get()` instead consumes the actual object, including
its identity, and intentionally owns a whole-value dependency before forwarding.

Forwarded fallbacks require that explicit consumption:

```tsx
<Person person={store.person.get() ?? store.fallback.get()} />
```

A bare external reference on the left of a forwarded `||` or `??` is rejected
at runtime before it creates a subscription. This includes aliases and paths
forwarded through props, even when the current value is null or primitive: FGR
cannot infer its value shape. Choosing between external objects needs a presence
dependency in addition to the eventual leaf; the path contract does not create
that intermediate binding implicitly. Ordinary object fallbacks and consumed
primitive expressions such as `<b>{store.count ?? 0}</b>` retain their semantics.

Reads inside imperative callbacks happen at their call sites and create no FGR
subscriptions. Native methods, metadata, namespaces and detached method references
keep their original values. Native mutations are not rewritten into new library
operations. Methods on an actual value property keep normal JavaScript receiver
and argument semantics.
Configured `methods` and `readMethods` reserve those names at every handle path,
as for observable nodes exposing the same API at each depth. Detached methods
are native references, rather than value reads. To read data bearing a reserved
name, first materialize its containing value with an explicit getter, or declare
a `valueProperties` surface; members of materialized values are ordinary data.
A library with only root methods must avoid declaring a conflicting deep-data
name in this handle surface. FGR cannot distinguish the two from syntax alone.


FGR consumer resources are disposed with their computation and reconciled after
successful or failed executions. An adapter must release native subscriptions on
cleanup and handle native activation, links, batching and errors correctly.

## Native tracking and notification boundaries

A library's native selectors must run outside the enclosing FGR dependency
collector, using `untrack` at their own selector boundary. Its imperative read
callback can then collect native dependencies without making ordinary FGR reads
participate in two tracking systems. Native observers own their subscriptions;
FGR consumers own theirs.

A native transaction may notify multiple paths sequentially. The adapter must
prevent FGR consumers from observing a mixed state. Wrap native notification
delivery in FGR `batch`, or pair `holdFlush()` with a synchronous batch-end release.
Include nested/reentrant notifications and release on errors. Native writes,
listener arguments and transaction boundaries remain owned by the library.

## Current scope

Supported integrations use explicitly configured vanilla stores and synchronous
native notification contracts. This does not automatically replace a library's
React hooks/providers, unwrap Promises, or establish SSR/hydration, Suspense and
all middleware/plugin combinations. Bare-value TypeScript typing belongs to the
library integration; normal explicit getter types remain unchanged.

Optional external paths, object/symbol keys, whole-source destructuring,
parameter-default reads, optioned `readMethods`, and opaque return-shape inference are outside the current compiler contract.
External property assignments require the native library API; they are rejected.
Recognized unsupported syntax fails explicitly. Components with external bindings
cannot silently fall back to React with compiler-only values.
