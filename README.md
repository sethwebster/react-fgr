# react-fgr

Keep the React programming model. Replace the React execution model.

`react-fgr` accepts idiomatic React source, statically recovers the reactive
dependency graph implicit in it, and emits code where state, derived values,
effects, conditions, attributes and rendered expressions update independently.
Components do not re-run. There is no virtual DOM diff for a local update.

```jsx
function Counter() {
  const [count, setCount] = useState(0);
  const doubled = count * 2;
  return (
    <button onClick={() => setCount(count + 1)}>
      {count} x 2 = {doubled}
    </button>
  );
}
```

compiles to

```js
function Counter(props) {
  return untrack(() => {
    const count = signal(0);
    const doubled = () => count() * 2;
    return h("button", {
      onClick: () => {
        const _$count = count();
        count.set(_$count + 1);
      }
    }, [count, " x 2 = ", doubled]);
  });
}
```

When `count` changes, `Counter` does not run again. The two text nodes update.

## Quick start

```bash
npm install
npm test            # 67 tests: reactive core, compiler, example app, React boundary
npm run demo        # the example app in a browser, with live component-call counts
npx rfx examples/app.tsx --graph
```

## The pipeline

```
React source (JSX/TS)
        │
        ▼
   React semantic analysis        components, hooks, props, JSX
        │
        ▼
   Reactive dependency analysis   scope-aware free-variable analysis
        │
        ▼
      Reactive IR  ───────────────► the actual product
        │
        ▼
   Backend lowering               signals + DOM bindings
        │
        ▼
   Executable program
```

`src/compiler/ir.ts` is the centre of the design. A component is an ordered list
of reactive bindings plus a view tree whose leaves name what they depend on.
Nothing in the frontend knows about the DOM; nothing in the IR knows about
signals. `rfx <file> --graph` prints what was recovered:

```
component App  [native]
  signal      todos
  signal      query
  hook        useFilteredTodos -> visible, remaining
  event       toggle (snapshots todos)
  effect      tracked <- remaining
  view
    <main>
      <Stats/> remaining<-remaining total<-todos
      when <- visible
        <ul>
          each <- visible (keyed)
            <Row/> todo<-todo onToggle=fn
```

## What it decides

**Derived values are inferred, not declared.** `const doubled = count * 2` is
reactive because `count` is. Whether it earns a cache node is a compiler
decision: cheap scalar expressions are fused into their consumers, while
anything that allocates, calls, or feeds more than one consumer gets a `computed`
node. `useMemo` still works and is honoured, but it is now a hint — the compiler
reports when it is unnecessary.

**Effect dependencies are inferred from the body.** The dependency array is no
longer the source of truth. `[]` is still respected: it means React's mount
snapshot, and the compiler says so rather than silently making it live.

**Props are reactive inputs, not per-render snapshots.** A parent passes
accessors, so a child updates without the parent rebuilding anything. Handler
props (`onX`) stay plain functions on both sides of the boundary.

**Lists are keyed collections.** `items.map(item => <Row key={item.id} …/>)`
becomes a keyed collection: a row that keeps its key keeps its DOM nodes and its
reactive scope, so a reorder moves nodes and an unrelated edit touches nothing.

**Conditionals are reactive regions.** `{cond ? <A/> : <B/>}` re-creates content
only when the condition's truthiness flips. Nested conditionals get their own
slots, so an inner flip does not rebuild the outer branch.

**Custom hooks become graph fragments.** A hook is compiled once into signals
and derived nodes; the call site destructures accessors. The hook costs nothing
per update.

## Snapshot semantics

This is the hard part, and it is treated as a design constraint rather than an
edge case. React freezes props and state for the duration of a render, and every
handler closes over that frozen view:

```jsx
function handleClick() {
  setTimeout(() => console.log(count), 1000);   // logs the count from *this* render
  setCount(count + 1);
}
```

Naively rewriting `count` to `count()` changes the meaning. So every imperative
body — event handler, effect, callback — reads the reactive values it needs
**once, on entry**, and uses those locals throughout:

```js
const handleClick = () => {
  const _$count = count();
  setTimeout(() => console.log(_$count), 1000);
  count.set(_$count + 1);
};
```

This reproduces React exactly, including the parts people find surprising:
reading state after writing it in the same handler yields the old value, a `[]`
effect keeps its mount-time capture, and an `async` body sees the values from
when it started. It also makes tracked effects work across `await`, because
every read happens synchronously at entry.

## Compilation outcomes

Compilation is per-unit and granular. One incompatible component does not stop
the rest of the file.

| mode | meaning |
| --- | --- |
| `native` | the transformation provably preserves the relevant semantics |
| `compat` | lowered, with a warning about something that differs |
| `bailout` | not lowered; kept on React and mounted behind a compatibility boundary |

The compiler refuses rather than guesses. JSX spread props, unknown third-party
hooks, `useReducer`/`useContext`, rest props, and reassignable bindings holding
reactive values all bail out with a diagnostic naming the reason, because in each
case the reactive shape cannot be known statically.

```
error: [unknown-hook] app.tsx:4:17 (App)
  `useThirdParty` is not defined in this module, so its reactive shape is
  unknown. Compile it alongside, or move the call behind a compatibility boundary.
```

## The compatibility boundary

A bailed-out component keeps React's execution model. The compiler transforms its
JSX to `React.createElement` — so the emitted module is still valid JavaScript —
and wires it to the graph at a defined seam, in both directions:

```
fine-grained application
        │  island(Legacy, { count: () => count() })
        ▼
 React compatibility island
        │  bridge(Leaf)
        ▼
fine-grained application
```

`island()` mounts a React root and reads its props inside an effect, so the
island re-renders exactly when a value it was given changes — which is what a
React component expects. `bridge()` goes the other way: each prop becomes a
signal written on every React render, and handlers get a stable identity, so a
compiled subtree keeps updating fine-grained even though its React parent
re-renders wholesale. Children cross in both directions, via a portal on the way
down.

The demo carries one deliberately incompatible component. Its counter climbs on
every prop change while its fine-grained neighbours stay at one call:

```
component function calls since load: app 1 · stats 1 · row 4 · legacy (React) 3
```

React is only imported by modules that actually contain a bailout, and only from
a separate runtime entry — an application with no bailouts never pulls it in.
The example app is 8 kB with the boundary unused, and 202 kB once one island
drags React in, which is the real cost of keeping a component on React.

## Layout

```
src/runtime/signal.ts     reactive core: signals, lazy glitch-free computeds, effects, scopes
src/runtime/dom.ts        DOM backend: bindings, keyed collections, reactive branches
src/compiler/ir.ts        the Reactive IR
src/compiler/ast.ts       scope-aware traversal, free-variable analysis, read rewriting
src/compiler/analyze.ts   React semantics -> IR
src/compiler/lower.ts     IR -> JavaScript
src/runtime/react.ts      React compatibility boundary: island() and bridge()
src/compiler/react-compat.ts  JSX -> React.createElement for bailed-out components
src/vite.ts               Vite plugin
src/cli.ts                rfx
```

The runtime is about 600 lines; the compiled example app ships at 8 kB total,
runtime included.

## Supported today

`useState`, `useEffect`/`useLayoutEffect`, `useMemo`, `useCallback`, `useRef`,
custom hooks, destructured and object props, prop defaults, `children`, early
returns of markup, ternary and `&&` conditionals, keyed `.map()` lists, event
handlers, dynamic attributes, fragments, and SVG.

Bailed-out components run on React behind the compatibility boundary described
above, in either direction and nested arbitrarily.

Not yet lowered to the graph: `useReducer`, `useContext`, `Suspense`, error
boundaries, portals, and spread props. These are not blockers — each one bails
out cleanly and keeps working on React — but each is a component that has not
been moved onto the graph yet. `useReducer` is the most tractable next step: it
is a signal plus a pure transition function, which the IR can already express.
